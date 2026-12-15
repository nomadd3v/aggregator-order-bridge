// Inbound-path tests: webhook -> connector -> sample POS adapter.
// Covers auth, reconciliation guard, retry idempotency and input limits.
// Run with the built-in runner: `node --test`.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { SamplePosAdapter } from '../src/adapters/sample.ts';
import { startConnector } from '../src/orderoutConnector.ts';
import { loadSampleOrder, pushOrder } from '../mock/orderout-mock.ts';

const SECRET = 'test-webhook-secret';

async function setup() {
  const pos = new SamplePosAdapter();
  const connector = await startConnector({ pos, webhookSecret: SECRET }, 0);
  return { pos, connector, url: () => `${connector.url}${connector.path}` };
}

test('inbound: push_order webhook -> connector -> POS submit -> reconcile', async () => {
  const { pos, connector, url } = await setup();
  try {
    const order = await loadSampleOrder();
    const push = await pushOrder(url(), order, { authHeader: SECRET });
    assert.equal(push.status, 200);
    const res = connector.results.at(-1)!;
    assert.equal(res.ok, true);
    assert.equal(res.itemsMapped, order.payload.order.items.length);
    assert.equal(pos.received.at(-1)?.order.externalReferenceId, order.source.orderNumber);
  } finally {
    await connector.close();
  }
});

test('inbound: price mismatch is blocked by the reconciliation guard (422, no submit)', async () => {
  const { pos, connector, url } = await setup();
  try {
    const order = await loadSampleOrder();
    order.payload.order.subtotal += 10;
    const push = await pushOrder(url(), order, { authHeader: SECRET });
    assert.equal(push.status, 422);
    assert.equal(connector.results.at(-1)!.reconciliation?.reconciled, false);
    assert.equal(pos.received.length, 0);
  } finally {
    await connector.close();
  }
});

test('inbound: wrong webhook secret is rejected with 401 (no submit)', async () => {
  const { pos, connector, url } = await setup();
  try {
    const push = await pushOrder(url(), await loadSampleOrder(), { authHeader: 'bogus' });
    assert.equal(push.status, 401);
    assert.equal(connector.results.length, 0);
    assert.equal(pos.received.length, 0);
  } finally {
    await connector.close();
  }
});

test('inbound: missing Authorization header is rejected with 401', async () => {
  const { pos, connector, url } = await setup();
  try {
    const push = await pushOrder(url(), await loadSampleOrder());
    assert.equal(push.status, 401);
    assert.equal(pos.received.length, 0);
  } finally {
    await connector.close();
  }
});

test('inbound: a retried webhook is not submitted twice', async () => {
  const { pos, connector, url } = await setup();
  try {
    const order = await loadSampleOrder();
    assert.equal((await pushOrder(url(), order, { authHeader: SECRET })).status, 200);
    assert.equal((await pushOrder(url(), order, { authHeader: SECRET })).status, 200);
    assert.equal(pos.received.length, 1, 'second delivery is deduplicated');
  } finally {
    await connector.close();
  }
});

test('inbound: oversized body gets 413, malformed JSON gets 400', async () => {
  const { pos, connector, url } = await setup();
  try {
    const big = await fetch(url(), {
      method: 'POST',
      headers: { authorization: SECRET },
      body: 'x'.repeat(300 * 1024),
    }).catch(() => null);
    assert.ok(big === null || big.status === 413);
    const bad = await fetch(url(), { method: 'POST', headers: { authorization: SECRET }, body: '{not json' });
    assert.equal(bad.status, 400);
    assert.equal(pos.received.length, 0);
  } finally {
    await connector.close();
  }
});

test('startConnector refuses to run without a secret unless explicitly allowed', () => {
  assert.throws(() => startConnector({ pos: new SamplePosAdapter() }, 0), /webhookSecret is required/);
});
