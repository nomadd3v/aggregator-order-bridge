// Example "real" POS adapter: talks to a generic REST POS over HTTP using fetch.
// The endpoint shapes (GET /menu, POST /orders) are a documented contract for this
// example, not any specific vendor's API; adapt the two methods to your POS.

import type { PosAdapter, PosMenuItem, PosOrder } from '../types.ts';

export interface HttpPosOptions {
  /** Base URL of the POS API, e.g. https://pos.example.test/api */
  baseUrl: string;
  /** Bearer token for the POS API (read it from the environment, never hard-code). */
  apiKey: string;
  /** Per-request timeout in milliseconds. Default 8000. */
  timeoutMs?: number;
}

/**
 * PosAdapter over a REST POS.
 *  - `listMenu()` -> GET {baseUrl}/menu, expects `{ items: [{ id, name, price }] }`.
 *  - `submitOrder()` -> POST {baseUrl}/orders with the PosOrder as JSON, expects `{ id }`.
 * The aggregator order id is sent as `Idempotency-Key` so a retried webhook cannot
 * create a second POS order if the POS honours the header.
 */
export class HttpPosAdapter implements PosAdapter {
  private readonly base: string;
  private readonly headers: Record<string, string>;
  private readonly timeoutMs: number;

  constructor(opts: HttpPosOptions) {
    if (!opts.baseUrl) throw new Error('HttpPosAdapter: baseUrl is required');
    if (!opts.apiKey) throw new Error('HttpPosAdapter: apiKey is required');
    this.base = opts.baseUrl.replace(/\/+$/, '');
    this.headers = { authorization: `Bearer ${opts.apiKey}`, 'content-type': 'application/json' };
    this.timeoutMs = opts.timeoutMs ?? 8000;
  }

  async listMenu(): Promise<PosMenuItem[]> {
    const body = (await this.request('GET', '/menu')) as { items?: unknown };
    if (!Array.isArray(body.items)) throw new Error('POS /menu: expected { items: [...] }');
    return body.items.map((raw, i) => {
      const it = raw as Partial<PosMenuItem>;
      if (typeof it.id !== 'string' || typeof it.name !== 'string' || typeof it.price !== 'number') {
        throw new Error(`POS /menu: item ${i} must have string id, string name, numeric price`);
      }
      return { id: it.id, name: it.name, price: it.price };
    });
  }

  async submitOrder(order: PosOrder): Promise<string> {
    const body = (await this.request('POST', '/orders', order, {
      'idempotency-key': order.externalReferenceId,
    })) as { id?: unknown };
    if (typeof body.id !== 'string' || !body.id) throw new Error('POS /orders: response had no id');
    return body.id;
  }

  private async request(
    method: string,
    path: string,
    payload?: unknown,
    extra: Record<string, string> = {},
  ): Promise<unknown> {
    const res = await fetch(this.base + path, {
      method,
      headers: { ...this.headers, ...extra },
      body: payload === undefined ? undefined : JSON.stringify(payload),
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    if (!res.ok) throw new Error(`POS ${method} ${path} failed: HTTP ${res.status}`);
    return res.json();
  }
}
