// End-to-end tests: vendor fixture -> normalize -> map -> sample POS adapter.
// Proves the same mapper handles OrderOut, Ordatic and Flipdish shapes.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

import { SamplePosAdapter } from '../src/adapters/sample.ts';
import { mapOrder } from '../src/mapper.ts';
import { normalize } from '../src/normalize.ts';

const here = dirname(fileURLToPath(import.meta.url));
const fixturesDir = join(here, '..', 'fixtures');

async function loadFixture(name: string): Promise<unknown> {
  return JSON.parse(await readFile(join(fixturesDir, name), 'utf8'));
}

const CASES: Array<{ vendor: string; file: string; expectedItems: number }> = [
  { vendor: 'orderout', file: 'orderout-order.json', expectedItems: 3 },
  { vendor: 'ordatic', file: 'ordatic-order.json', expectedItems: 3 },
  { vendor: 'flipdish', file: 'flipdish-order.json', expectedItems: 3 },
];

for (const c of CASES) {
  test(`e2e: ${c.vendor} fixture -> normalize -> map -> inject -> reconcile`, async () => {
    const pos = new SamplePosAdapter();
    const menu = await pos.listMenu();
    assert.ok(menu.length > 0, 'expected a non-empty menu');

    const agg = normalize(await loadFixture(c.file));
    const { payload, unmatched } = mapOrder(agg, menu);
    assert.deepEqual(unmatched, [], `all ${c.vendor} items should resolve against the sample menu`);
    assert.equal(payload.lines.length, c.expectedItems);
    for (const l of payload.lines) assert.ok(l.menuItemId, `item ${l.name} should resolve`);

    const orderId = await pos.submitOrder(payload);
    assert.ok(orderId && orderId.length > 0);
    assert.ok(pos.received.some((r) => r.order.externalReferenceId === agg.source.orderNumber));
  });
}

test('e2e: normalizer maps each vendor onto the same AggregatorOrder shape', async () => {
  for (const c of CASES) {
    const agg = normalize(await loadFixture(c.file));
    assert.equal(agg.event, 'received');
    assert.ok(agg.source.orderNumber, `${c.vendor} should carry a source.orderNumber`);
    assert.equal(agg.payload.order.items.length, c.expectedItems);
    for (const it of agg.payload.order.items) {
      assert.equal(typeof it.name, 'string');
      assert.equal(typeof it.quantity, 'number');
      assert.equal(typeof it.price, 'number');
    }
  }
});
