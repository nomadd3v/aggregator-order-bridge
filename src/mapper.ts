// Maps a normalized aggregator order onto a generic PosOrder.
// The hard part is resolving aggregator line-item NAMES to POS menu-item ids.

import type { AggregatorOrder, PosMenuItem, PosOrder, PosOrderLine, PosOrderType } from './types.ts';

const norm = (s: string) => s.trim().toLowerCase().replace(/\s+/g, ' ');

// Money helpers: work in cents to avoid float drift.
const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
const cents = (n: number) => Math.round(n * 100);

export interface MapResult {
  payload: PosOrder;
  unmatched: string[]; // aggregator item names with no POS menu match
  resolution: { name: string; menuItemId: string; via: 'external_id' | 'name' }[];
}

/** external_id -> menuItemId. Authoritative mapping that disambiguates
 *  duplicate / size-variant names which name-matching cannot resolve. */
export type MenuMap = Record<string, string>;

/** Resolve a name against the menu: exact (normalized) first, then contains. */
export function resolveMenuItem(name: string, menu: PosMenuItem[]): PosMenuItem | undefined {
  const target = norm(name);
  if (!target) return undefined;
  const exact = menu.find((m) => norm(m.name) === target);
  if (exact) return exact;
  return menu.find((m) => {
    const mn = norm(m.name);
    return mn.includes(target) || target.includes(mn);
  });
}

const isMoney = (n: unknown) => typeof n === 'number' && Number.isFinite(n) && n >= 0;
const isQty = (n: unknown) => typeof n === 'number' && Number.isInteger(n) && n > 0 && n <= 1000;

function toOrderType(t: string | undefined): PosOrderType {
  const u = (t ?? '').toUpperCase();
  return u === 'DELIVERY' ? 'delivery' : u === 'PICKUP' ? 'pickup' : 'dine_in';
}

export function mapOrder(agg: AggregatorOrder, menu: PosMenuItem[], menuMap: MenuMap = {}): MapResult {
  const unmatched: string[] = [];
  const lines: PosOrderLine[] = [];
  const resolution: MapResult['resolution'] = [];

  for (const item of agg.payload.order.items) {
    // Reject malformed numbers up front: negative or fractional quantities and
    // NaN/negative prices would otherwise reach the POS as real money.
    if (!isQty(item.quantity) || !isMoney(item.price)) {
      throw new Error(`invalid quantity/price on item "${String(item.name).slice(0, 60)}"`);
    }
    let match: PosMenuItem | undefined;
    let via: 'external_id' | 'name' = 'name';
    const mappedId = item.external_id ? menuMap[item.external_id] : undefined;
    if (mappedId) {
      match = menu.find((m) => m.id === mappedId);
      if (match) via = 'external_id';
    }
    if (!match) match = resolveMenuItem(item.name, menu);
    if (!match) {
      unmatched.push(item.name);
      continue;
    }
    resolution.push({ name: item.name, menuItemId: match.id, via });
    const modifiers = (item.modifiers ?? []).map((mod) => {
      if (!isQty(mod.quantity) || !isMoney(mod.price)) {
        throw new Error(`invalid quantity/price on modifier "${String(mod.name).slice(0, 60)}"`);
      }
      const modMatch = resolveMenuItem(mod.name, menu);
      return { menuItemId: modMatch?.id ?? '', name: mod.name, quantity: mod.quantity, price: mod.price };
    });
    // Compute the line total from components; aggregators disagree on whether
    // their own `total` includes modifiers.
    const modifiersTotal = modifiers.reduce((s, m) => s + m.price * m.quantity, 0);
    lines.push({
      menuItemId: match.id,
      name: item.name,
      quantity: item.quantity,
      unitPrice: item.price,
      lineTotal: round2(item.price * item.quantity + modifiersTotal),
      note: item.note,
      modifiers,
    });
  }

  const itemsTotal = round2(lines.reduce((sum, l) => sum + l.lineTotal, 0));
  const payload: PosOrder = {
    orderType: toOrderType(agg.payload.order.orderType),
    externalReferenceId: agg.source.orderNumber,
    prepaid: true,
    itemsTotal,
    lines,
  };
  return { payload, unmatched, resolution };
}

export interface Reconciliation {
  reconciled: boolean;
  computedSubtotal: number;
  sourceSubtotal: number;
  deltaCents: number;
  tax: number;
  fees: number; // deliveryCharge + serviceFee + surcharge
  tip: number;
  discount: number;
  sourceTotal: number;
  reasons: string[];
}

/**
 * Money guard. Our computed item subtotal must equal the aggregator's
 * `subtotal` within 1 cent. Catches a dropped modifier or mis-summed line
 * before the order lands. A source subtotal of 0 means "not provided".
 * Tax, fees, tip and discounts are surfaced for audit, not injected.
 */
export function reconcileTotals(agg: AggregatorOrder, payload: PosOrder): Reconciliation {
  const o = agg.payload.order;
  const computed = payload.itemsTotal;
  const deltaCents = Math.abs(cents(computed) - cents(o.subtotal));
  const reasons: string[] = [];
  if (cents(o.subtotal) > 0 && deltaCents > 1) {
    reasons.push(
      `item subtotal $${computed.toFixed(2)} != source subtotal $${o.subtotal.toFixed(2)} ` +
        `(delta ${deltaCents} cents)`,
    );
  }
  const fees = round2((o.deliveryCharge ?? 0) + (o.serviceFee ?? 0) + (o.surcharge ?? 0));
  return {
    reconciled: reasons.length === 0,
    computedSubtotal: computed,
    sourceSubtotal: o.subtotal,
    deltaCents,
    tax: o.tax ?? 0,
    fees,
    tip: o.gratuity ?? 0,
    discount: o.discount ?? 0,
    sourceTotal: o.total,
    reasons,
  };
}
