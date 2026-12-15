// Tests HttpPosAdapter against a local stub POS (node:http, ephemeral port).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';

import { HttpPosAdapter } from '../src/adapters/http.ts';
import { mapOrder } from '../src/mapper.ts';
import { normalize } from '../src/normalize.ts';
import { readFile } from 'node:fs/promises';
import type { PosOrder } from '../src/types.ts';

const KEY = 'test-pos-key';

async function withStubPos(fn: (base: string, seen: { order?: PosOrder; idem?: string }) => Promise<void>) {
  const seen: { order?: PosOrder; idem?: string } = {};
  const server = createServer(async (req: IncomingMessage, res) => {
    if (req.headers.authorization !== `Bearer ${KEY}`) {
      res.writeHead(401).end();
      return;
    }
    if (req.method === 'GET' && req.url === '/menu') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ items: [{ id: 'm1', name: 'Calamari', price: 14.99 }] }));
      return;
    }
    if (req.method === 'POST' && req.url === '/orders') {
      let raw = '';
      for await (const chunk of req) raw += chunk;
      seen.order = JSON.parse(raw);
      seen.idem = String(req.headers['idempotency-key']);
      res.writeHead(201, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ id: 'pos-42' }));
      return;
    }
    res.writeHead(404).end();
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  try {
    await fn(`http://127.0.0.1:${(server.address() as AddressInfo).port}`, seen);
  } finally {
    server.close();
  }
}

test('http adapter: lists the menu and submits an order with an idempotency key', async () => {
  await withStubPos(async (base, seen) => {
    const pos = new HttpPosAdapter({ baseUrl: base, apiKey: KEY });
    const menu = await pos.listMenu();
    assert.deepEqual(menu, [{ id: 'm1', name: 'Calamari', price: 14.99 }]);

    const fixture = JSON.parse(await readFile(new URL('../fixtures/orderout-order.json', import.meta.url), 'utf8'));
    const agg = normalize(fixture);
    const { payload } = mapOrder(agg, await new (await import('../src/adapters/sample.ts')).SamplePosAdapter().listMenu());
    const id = await pos.submitOrder(payload);
    assert.equal(id, 'pos-42');
    assert.equal(seen.idem, agg.source.orderNumber);
    assert.equal(seen.order?.externalReferenceId, agg.source.orderNumber);
  });
});

test('http adapter: bad key and bad config fail loudly', async () => {
  await withStubPos(async (base) => {
    await assert.rejects(new HttpPosAdapter({ baseUrl: base, apiKey: 'wrong' }).listMenu(), /HTTP 401/);
  });
  assert.throws(() => new HttpPosAdapter({ baseUrl: '', apiKey: 'x' }), /baseUrl/);
  assert.throws(() => new HttpPosAdapter({ baseUrl: 'http://x', apiKey: '' }), /apiKey/);
});
