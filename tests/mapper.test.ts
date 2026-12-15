// Unit tests for the name to menu-id mapper (src/mapper.ts).
// Built-in node test runner only — run with `node --test`.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { mapOrder, resolveMenuItem, reconcileTotals } from '../src/mapper.ts';
import type { AggregatorOrder, PosMenuItem } from '../src/types.ts';

const MENU: PosMenuItem[] = [
  { id: 'uuid-calamari', name: 'Calamari', price: 14.99 },
  { id: 'uuid-bacon-cheeseburger', name: 'Bacon Cheeseburger', price: 17.99 },
  { id: 'uuid-margherita', name: 'Margherita Pizza', price: 16.99 },
  { id: 'uuid-wings', name: 'Buffalo Wings', price: 13.99 },
  { id: 'uuid-fries', name: 'French Fries', price: 5.99 },
  { id: 'uuid-beer', name: 'Draft Beer', price: 6.99 },
  { id: 'uuid-classic-burger', name: 'Classic Burger', price: 15.99 },
];

function order(
  items: AggregatorOrder['payload']['order']['items'],
  orderNumber = 'OO-test',
): AggregatorOrder {
  return {
    event: 'received',
    destination: { restaurantId: 'r1', restaurantName: 'Test' },
    payload: {
      customer: { customerName: 'Tester', phoneNumber: '0000' },
      order: { orderType: 'DELIVERY', subtotal: 0, tax: 0, total: 0, items },
    },
    source: { orderNumber, placedOn: '2026-06-13T00:00:00Z' },
  };
}

test('resolveMenuItem: exact (normalized) name match', () => {
  assert.equal(resolveMenuItem('Calamari', MENU)?.id, 'uuid-calamari');
  // case + whitespace insensitive
  assert.equal(resolveMenuItem('  bacon   CHEESEBURGER ', MENU)?.id, 'uuid-bacon-cheeseburger');
});

test('resolveMenuItem: fuzzy/contains fallback match', () => {
  // aggregator name is a superset of the menu name
  assert.equal(resolveMenuItem('Buffalo Wings (12pc)'.replace(' (12pc)', ' Wings'), MENU)?.id, 'uuid-wings');
  // menu name contains the shorter aggregator name
  assert.equal(resolveMenuItem('Margherita', MENU)?.id, 'uuid-margherita');
  // aggregator name contains the menu name
  assert.equal(resolveMenuItem('Large French Fries', MENU)?.id, 'uuid-fries');
});

test('resolveMenuItem: no match returns undefined', () => {
  assert.equal(resolveMenuItem('Lobster Thermidor', MENU), undefined);
});

test('mapOrder: exact match resolves menuItemId', () => {
  const { payload, unmatched } = mapOrder(
    order([{ id: 'i1', name: 'Calamari', price: 14.99, quantity: 1, total: 14.99 }]),
    MENU,
  );
  assert.equal(unmatched.length, 0);
  assert.equal(payload.lines.length, 1);
  assert.equal(payload.lines[0].menuItemId, 'uuid-calamari');
  assert.equal(payload.lines[0].name, 'Calamari');
});

test('mapOrder: collects unmatched item names and skips them', () => {
  const { payload, unmatched } = mapOrder(
    order([
      { id: 'i1', name: 'Calamari', price: 14.99, quantity: 1, total: 14.99 },
      { id: 'i2', name: 'Unicorn Steak', price: 99.0, quantity: 1, total: 99.0 },
    ]),
    MENU,
  );
  assert.deepEqual(unmatched, ['Unicorn Steak']);
  assert.equal(payload.lines.length, 1);
  assert.equal(payload.lines[0].menuItemId, 'uuid-calamari');
});

test('mapOrder: maps modifiers onto modifiers with resolved ids', () => {
  const { payload } = mapOrder(
    order([
      {
        id: 'i1',
        name: 'Bacon Cheeseburger',
        price: 17.99,
        quantity: 1,
        total: 23.98,
        modifiers: [{ id: 'm1', name: 'French Fries', price: 5.99, quantity: 1 }],
      },
    ]),
    MENU,
  );
  const mods = payload.lines[0].modifiers;
  assert.equal(mods.length, 1);
  assert.equal(mods[0].name, 'French Fries');
  assert.equal(mods[0].menuItemId, 'uuid-fries');
  assert.equal(mods[0].quantity, 1);
  assert.equal(mods[0].price, 5.99);
  // modifier price is folded into the line total (17.99 base + 5.99 fries)
  assert.equal(payload.lines[0].lineTotal, 23.98);
});

test('mapOrder: unresolved modifier gets empty menuItemId but item still maps', () => {
  const { payload } = mapOrder(
    order([
      {
        id: 'i1',
        name: 'Bacon Cheeseburger',
        price: 17.99,
        quantity: 1,
        total: 17.99,
        modifiers: [{ id: 'm1', name: 'Gold Flakes', price: 50, quantity: 1 }],
      },
    ]),
    MENU,
  );
  assert.equal(payload.lines.length, 1);
  assert.equal(payload.lines[0].modifiers[0].menuItemId, '');
  // even an unresolved modifier's price is still charged (17.99 + 50 = 67.99)
  assert.equal(payload.lines[0].lineTotal, 67.99);
});

test('mapOrder: totals summation uses per-item lineTotal', () => {
  const { payload } = mapOrder(
    order([
      { id: 'i1', name: 'Calamari', price: 14.99, quantity: 1, total: 14.99 },
      { id: 'i2', name: 'Draft Beer', price: 6.99, quantity: 2, total: 13.98 },
    ]),
    MENU,
  );
  assert.equal(payload.itemsTotal, 14.99 + 13.98);
});

test('reconcileTotals: passes when injected subtotal equals source subtotal (incl modifiers)', () => {
  const o = order([
    {
      id: 'i1',
      name: 'Bacon Cheeseburger',
      price: 17.99,
      quantity: 1,
      total: 17.99,
      modifiers: [{ id: 'm1', name: 'French Fries', price: 5.99, quantity: 1 }],
    },
    { id: 'i2', name: 'Margherita Pizza', price: 16.99, quantity: 1, total: 16.99 },
  ]);
  o.payload.order.subtotal = 40.97; // 17.99 + 5.99 + 16.99 — includes the modifier
  o.payload.order.tax = 3.0;
  o.payload.order.total = 43.97;
  const { payload } = mapOrder(o, MENU);
  const rc = reconcileTotals(o, payload);
  assert.equal(payload.itemsTotal, 40.97);
  assert.equal(rc.reconciled, true);
  assert.equal(rc.deltaCents, 0);
});

test('reconcileTotals: fails when subtotal omits a modifier (the bug it guards)', () => {
  const o = order([
    {
      id: 'i1',
      name: 'Bacon Cheeseburger',
      price: 17.99,
      quantity: 1,
      total: 17.99,
      modifiers: [{ id: 'm1', name: 'French Fries', price: 5.99, quantity: 1 }],
    },
  ]);
  o.payload.order.subtotal = 17.99; // wrong: drops the $5.99 modifier
  const { payload } = mapOrder(o, MENU);
  const rc = reconcileTotals(o, payload);
  assert.equal(payload.itemsTotal, 23.98);
  assert.equal(rc.reconciled, false);
  assert.equal(rc.deltaCents, 599);
  assert.ok(rc.reasons[0].includes('subtotal'));
});

test('mapOrder: externalReferenceId passes through from source.orderNumber', () => {
  const { payload } = mapOrder(
    order([{ id: 'i1', name: 'Calamari', price: 14.99, quantity: 1, total: 14.99 }], 'OO-RECON-123'),
    MENU,
  );
  assert.equal(payload.externalReferenceId, 'OO-RECON-123');
});

test('mapOrder: sets generic prepaid order flags', () => {
  const { payload } = mapOrder(
    order([{ id: 'i1', name: 'Calamari', price: 14.99, quantity: 1, total: 14.99 }]),
    MENU,
  );
  assert.equal(payload.orderType, 'delivery');
  assert.equal(payload.prepaid, true);
});

test('mapOrder: external_id mapping overrides name resolution (disambiguates duplicates)', () => {
  // name "Calamari" would resolve to uuid-calamari, but the external_id map
  // forces uuid-wings — proving explicit mapping wins over the name.
  const o = order([
    { id: 'i1', external_id: 'oo-x', name: 'Calamari', price: 14.99, quantity: 1, total: 14.99 },
  ]);
  const map = { 'oo-x': 'uuid-wings' };
  const { payload, resolution } = mapOrder(o, MENU, map);
  assert.equal(payload.lines[0].menuItemId, 'uuid-wings');
  assert.equal(resolution[0].via, 'external_id');
});

test('mapOrder: falls back to name when external_id has no mapping entry', () => {
  const o = order([
    { id: 'i1', external_id: 'oo-unknown', name: 'Calamari', price: 14.99, quantity: 1, total: 14.99 },
  ]);
  const { payload, resolution } = mapOrder(o, MENU, { 'oo-other': 'uuid-wings' });
  assert.equal(payload.lines[0].menuItemId, 'uuid-calamari');
  assert.equal(resolution[0].via, 'name');
});

test('mapOrder: maps aggregator orderType to POS (delivery, pickup, else dine_in)', () => {
  const items = [{ id: 'i1', name: 'Calamari', price: 14.99, quantity: 1, total: 14.99 }];
  const del = order(items);
  del.payload.order.orderType = 'DELIVERY';
  const pick = order(items);
  pick.payload.order.orderType = 'PICKUP';
  const other = order(items);
  other.payload.order.orderType = 'DINE_IN';
  assert.equal(mapOrder(del, MENU).payload.orderType, 'delivery');
  assert.equal(mapOrder(pick, MENU).payload.orderType, 'pickup');
  assert.equal(mapOrder(other, MENU).payload.orderType, 'dine_in');
});

test('mapOrder: rejects negative or fractional quantities and negative prices', () => {
  for (const bad of [
    { id: 'i', name: 'Calamari', price: 14.99, quantity: -1, total: 0 },
    { id: 'i', name: 'Calamari', price: 14.99, quantity: 1.5, total: 0 },
    { id: 'i', name: 'Calamari', price: -5, quantity: 1, total: 0 },
    { id: 'i', name: 'Calamari', price: Number.NaN, quantity: 1, total: 0 },
  ]) {
    assert.throws(() => mapOrder(order([bad]), MENU), /invalid quantity\/price/);
  }
});
