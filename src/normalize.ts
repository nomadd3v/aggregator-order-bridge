// Vendor-native -> normalized AggregatorOrder converters.
//
// The mapper (src/mapper.ts) consumes the single normalized `AggregatorOrder`
// shape (see src/types.ts), which mirrors the OrderOut push_order "received"
// webhook. OrderOut already arrives in that shape, so it needs no conversion.
// Ordatic and Flipdish emit their own native payloads; the functions here lift
// each into `AggregatorOrder` so the SAME mapper handles all three vendors.
//
// Shape assumptions are documented per-fixture in fixtures/ordatic-order.json
// and fixtures/flipdish-order.json (modeled on each vendor's public docs).

import type { AggregatorOrder, AggregatorItem, AggregatorModifier } from './types.ts';

// ---- Ordatic ----------------------------------------------------------------
// Native shape: { channel, store, order: { id, type, notes, customer{name,phone},
//   totals{subtotal,tax,total}, products[]{ name, price, units, total,
//   supplements[]{ name, price, units } } } }. Ordatic uses `units` for quantity
// and `supplements` for add-on modifiers.

interface OrdaticSupplement {
  id?: string;
  reference?: string;
  name: string;
  price: number;
  units: number;
}
interface OrdaticProduct {
  id?: string;
  reference?: string;
  name: string;
  price: number;
  units: number;
  total?: number;
  notes?: string;
  supplements?: OrdaticSupplement[];
}
export interface OrdaticOrder {
  channel?: { id?: string; name?: string };
  store?: { id?: string; name?: string };
  order: {
    id: string;
    created_at?: string;
    type?: string;
    notes?: string;
    customer?: { name?: string; phone?: string };
    totals?: { subtotal?: number; tax?: number; total?: number };
    products: OrdaticProduct[];
  };
}

export function normalizeOrdatic(raw: OrdaticOrder): AggregatorOrder {
  const o = raw.order;
  const items: AggregatorItem[] = o.products.map((p) => {
    const modifiers: AggregatorModifier[] = (p.supplements ?? []).map((s) => ({
      id: s.id ?? '',
      external_id: s.reference,
      name: s.name,
      price: s.price,
      quantity: s.units,
    }));
    return {
      id: p.id ?? '',
      external_id: p.reference,
      name: p.name,
      price: p.price,
      quantity: p.units,
      total: p.total ?? p.price * p.units,
      note: p.notes,
      modifiers,
    };
  });

  return {
    event: 'received',
    destination: {
      restaurantId: raw.store?.id ?? '',
      restaurantName: raw.store?.name ?? '',
    },
    payload: {
      customer: {
        customerName: o.customer?.name ?? '',
        phoneNumber: o.customer?.phone ?? '',
      },
      order: {
        orderType: (o.type ?? 'PICKUP').toUpperCase(),
        subtotal: o.totals?.subtotal ?? 0,
        tax: o.totals?.tax ?? 0,
        total: o.totals?.total ?? 0,
        orderNotes: o.notes,
        items,
      },
    },
    source: {
      orderNumber: o.id,
      placedOn: o.created_at ?? '',
      deliveryCompany: raw.channel?.name ? { name: raw.channel.name } : undefined,
    },
  };
}

// ---- Flipdish ---------------------------------------------------------------
// Native shape: { EventName, Body: { Order: { OrderId(number), DeliveryType,
//   ChefNote, Customer{Name,PhoneNumber}, SubTotal, Tax, Amount,
//   OrderItems[]{ MenuItemName, Price, Quantity, OrderItemOptions[]{ Name,
//   Price, Quantity } } } } }. OrderId is an integer -> stringified.

interface FlipdishOption {
  MenuItemOptionSetItemId?: number;
  Name: string;
  Price: number;
  Quantity?: number;
}
interface FlipdishItem {
  MenuItemId?: number;
  MenuItemName: string;
  Price: number;
  Quantity: number;
  ChefNote?: string;
  OrderItemOptions?: FlipdishOption[];
}
export interface FlipdishOrder {
  EventName?: string;
  Body: {
    Order: {
      OrderId: number;
      PlacedTime?: string;
      DeliveryType?: string;
      ChefNote?: string;
      PickupLocationName?: string;
      RestaurantId?: number;
      Customer?: { Name?: string; PhoneNumber?: string };
      SubTotal?: number;
      Tax?: number;
      Amount?: number;
      OrderItems: FlipdishItem[];
    };
  };
}

export function normalizeFlipdish(raw: FlipdishOrder): AggregatorOrder {
  const ord = raw.Body.Order;
  const items: AggregatorItem[] = ord.OrderItems.map((it, idx) => {
    const modifiers: AggregatorModifier[] = (it.OrderItemOptions ?? []).map((opt) => ({
      id: opt.MenuItemOptionSetItemId != null ? String(opt.MenuItemOptionSetItemId) : '',
      name: opt.Name,
      price: opt.Price,
      quantity: opt.Quantity ?? 1,
    }));
    const modTotal = modifiers.reduce((s, m) => s + m.price * m.quantity, 0);
    return {
      id: it.MenuItemId != null ? String(it.MenuItemId) : `item_${idx}`,
      name: it.MenuItemName,
      price: it.Price,
      quantity: it.Quantity,
      total: it.Price * it.Quantity + modTotal,
      note: it.ChefNote,
      modifiers,
    };
  });

  // Flipdish DeliveryType is "Delivery" | "Pickup" | "DineIn"; normalize to the
  // PICKUP | DELIVERY vocabulary the rest of the pipeline uses.
  const dt = (ord.DeliveryType ?? '').toLowerCase();
  const orderType = dt === 'delivery' ? 'DELIVERY' : 'PICKUP';

  return {
    event: 'received',
    destination: {
      restaurantId: ord.RestaurantId != null ? String(ord.RestaurantId) : '',
      restaurantName: ord.PickupLocationName ?? '',
    },
    payload: {
      customer: {
        customerName: ord.Customer?.Name ?? '',
        phoneNumber: ord.Customer?.PhoneNumber ?? '',
      },
      order: {
        orderType,
        subtotal: ord.SubTotal ?? 0,
        tax: ord.Tax ?? 0,
        total: ord.Amount ?? 0,
        orderNotes: ord.ChefNote,
        items,
      },
    },
    source: {
      orderNumber: String(ord.OrderId),
      placedOn: ord.PlacedTime ?? '',
      deliveryCompany: { name: 'Flipdish' },
    },
  };
}

// ---- Dispatch ---------------------------------------------------------------
// Detect a vendor-native payload and normalize it. An already-normalized
// OrderOut/AggregatorOrder (has top-level `payload.order.items`) passes through.

export type Vendor = 'orderout' | 'ordatic' | 'flipdish';

export function detectVendor(raw: unknown): Vendor {
  const r = raw as Record<string, unknown>;
  if (r && typeof r === 'object') {
    if ('Body' in r || 'EventName' in r) return 'flipdish';
    if ('order' in r && 'products' in ((r.order as object) ?? {})) return 'ordatic';
    if ('payload' in r && 'source' in r) return 'orderout';
  }
  throw new Error('normalize: unrecognized aggregator payload shape');
}

export function normalize(raw: unknown): AggregatorOrder {
  switch (detectVendor(raw)) {
    case 'flipdish':
      return normalizeFlipdish(raw as FlipdishOrder);
    case 'ordatic':
      return normalizeOrdatic(raw as OrdaticOrder);
    case 'orderout': {
      const o = raw as AggregatorOrder;
      // Untrusted input: require the fields the pipeline dereferences.
      if (!Array.isArray(o.payload?.order?.items) || typeof o.source?.orderNumber !== 'string') {
        throw new Error('normalize: malformed orderout payload');
      }
      return o;
    }
  }
}
