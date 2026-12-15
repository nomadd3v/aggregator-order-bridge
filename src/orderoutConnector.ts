// Inbound webhook receiver for an aggregator's push_order webhook.
//
//   push_order -> verify shared secret -> normalize -> menu lookup
//              -> map to PosOrder -> reconcile money -> adapter.submitOrder
//
// The POS is reached only through the PosAdapter interface.

import { createServer, type Server, type IncomingMessage, type ServerResponse } from 'node:http';
import { createHash, timingSafeEqual } from 'node:crypto';
import { mapOrder, reconcileTotals, type Reconciliation } from './mapper.ts';
import { normalize } from './normalize.ts';
import type { PosAdapter } from './types.ts';

const MAX_BODY_BYTES = 256 * 1024;

export interface ConnectorOptions {
  pos: PosAdapter;
  /** Shared secret replayed by the aggregator in the Authorization header.
   *  REQUIRED: the receiver fails closed. Opt out only with allowUnauthenticated
   *  (local experiments). */
  webhookSecret?: string;
  allowUnauthenticated?: boolean;
  path?: string;
  onResult?: (r: ConnectorResult) => void;
}

export interface ConnectorResult {
  ok: boolean;
  orderNumber: string;
  deliveryCompany?: string;
  itemsIn: number;
  itemsMapped: number;
  unmatched: string[];
  posOrderId?: string;
  externalReferenceId?: string;
  total: number;
  reconciliation?: Reconciliation;
  duplicate?: boolean;
  error?: string;
}

export interface ConnectorHandle {
  url: string;
  path: string;
  results: ConnectorResult[];
  close: () => Promise<void>;
}

/** Constant-time string compare (hash both sides so lengths do not leak). */
function safeEqual(a: string, b: string): boolean {
  const ha = createHash('sha256').update(a).digest();
  const hb = createHash('sha256').update(b).digest();
  return timingSafeEqual(ha, hb);
}

async function processWebhook(
  raw: unknown,
  opts: ConnectorOptions,
  seen: Map<string, ConnectorResult>,
): Promise<ConnectorResult> {
  const agg = normalize(raw);
  const orderNumber = String(agg.source.orderNumber ?? '');
  if (!orderNumber) throw new Error('missing order number');

  // Idempotency: aggregators retry webhooks. Never submit the same order twice.
  const prior = seen.get(orderNumber);
  if (prior?.ok) return { ...prior, duplicate: true };

  const result: ConnectorResult = {
    ok: false,
    orderNumber,
    deliveryCompany: agg.source.deliveryCompany?.name,
    itemsIn: agg.payload.order.items.length,
    itemsMapped: 0,
    unmatched: [],
    total: agg.payload.order.total,
  };

  const menu = await opts.pos.listMenu();
  const { payload, unmatched } = mapOrder(agg, menu);
  result.itemsMapped = payload.lines.length;
  result.unmatched = unmatched;
  result.externalReferenceId = payload.externalReferenceId;

  // Do not submit an order whose item subtotal fails to reconcile.
  const reconciliation = reconcileTotals(agg, payload);
  result.reconciliation = reconciliation;
  if (!reconciliation.reconciled) {
    result.error = `reconciliation failed: ${reconciliation.reasons.join('; ')}`;
    return result;
  }
  // Do not submit partial orders either.
  if (unmatched.length > 0) {
    result.error = `unmatched items: ${unmatched.join(', ')}`;
    return result;
  }

  result.posOrderId = await opts.pos.submitOrder(payload);
  result.ok = Boolean(result.posOrderId);
  if (result.ok) seen.set(orderNumber, result);
  return result;
}

export function startConnector(opts: ConnectorOptions, port = 0): Promise<ConnectorHandle> {
  if (!opts.webhookSecret && !opts.allowUnauthenticated) {
    throw new Error('webhookSecret is required (or set allowUnauthenticated for local experiments)');
  }
  const path = opts.path ?? '/webhooks/orderout/push_order';
  const results: ConnectorResult[] = [];
  const seen = new Map<string, ConnectorResult>();

  const readBody = (req: IncomingMessage): Promise<string> =>
    new Promise((resolve, reject) => {
      let size = 0;
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => {
        size += c.length;
        if (size > MAX_BODY_BYTES) {
          reject(Object.assign(new Error('payload too large'), { status: 413 }));
          req.destroy();
          return;
        }
        chunks.push(c);
      });
      req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
      req.on('error', reject);
    });

  const server: Server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
    const url = (req.url ?? '').split('?')[0];
    const json = (code: number, body: unknown) => {
      res.writeHead(code, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body));
    };

    if ((req.method ?? '') !== 'POST' || url !== path) return json(404, { error: 'not found' });
    if (opts.webhookSecret) {
      const given = String(req.headers.authorization ?? '');
      if (!safeEqual(given, opts.webhookSecret)) return json(401, { error: 'invalid webhook secret' });
    }

    let raw: unknown;
    try {
      raw = JSON.parse((await readBody(req)) || '{}');
    } catch (err) {
      const status = (err as { status?: number }).status;
      return status === 413
        ? json(413, { error: 'payload too large' })
        : json(400, { error: 'invalid JSON' });
    }

    let result: ConnectorResult;
    try {
      result = await processWebhook(raw, opts, seen);
    } catch (err) {
      // Keep detail server-side; the caller only learns the order was rejected.
      result = {
        ok: false,
        orderNumber: 'unknown',
        itemsIn: 0,
        itemsMapped: 0,
        unmatched: [],
        total: 0,
        error: err instanceof Error ? err.message : String(err),
      };
    }

    results.push(result);
    opts.onResult?.(result);
    json(result.ok ? 200 : 422, {
      ok: result.ok,
      posOrderId: result.posOrderId,
      externalReferenceId: result.externalReferenceId,
      duplicate: result.duplicate,
      reconciliation: result.reconciliation,
      error: result.ok ? undefined : 'order rejected',
    });
  });

  // Slowloris / hung-client limits.
  server.headersTimeout = 10_000;
  server.requestTimeout = 15_000;

  return new Promise((resolve) => {
    server.listen(port, '127.0.0.1', () => {
      const addr = server.address();
      const boundPort = typeof addr === 'object' && addr ? addr.port : port;
      resolve({
        url: `http://127.0.0.1:${boundPort}`,
        path,
        results,
        close: () => new Promise((r) => server.close(() => r())),
      });
    });
  });
}
