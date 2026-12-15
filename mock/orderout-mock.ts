// Aggregator emulator: pushes a `push_order` "received" webhook to a registered
// endpoint the way a marketplace would. Used by the demo and tests; no network
// beyond the target URL.

import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import type { AggregatorOrder } from '../src/types.ts';

const here = dirname(fileURLToPath(import.meta.url));

export interface PushResult {
  status: number;
  body: string;
}

/** Load a synthetic sample order from fixtures/. */
export async function loadSampleOrder(name = 'orderout-order.json'): Promise<AggregatorOrder> {
  return JSON.parse(await readFile(join(here, '..', 'fixtures', name), 'utf8')) as AggregatorOrder;
}

/** POST a push_order webhook, replaying the Authorization header configured at registration. */
export async function pushOrder(
  webhookUrl: string,
  order: AggregatorOrder,
  opts: { authHeader?: string } = {},
): Promise<PushResult> {
  const headers: Record<string, string> = {
    'content-type': 'application/json',
    'user-agent': 'OrderOut-Webhook/1.0',
  };
  if (opts.authHeader) headers.authorization = opts.authHeader;

  const res = await fetch(webhookUrl, {
    method: 'POST',
    headers,
    body: JSON.stringify(order),
  });
  return { status: res.status, body: (await res.text()).trim() };
}
