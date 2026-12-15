# aggregator-order-bridge

[![CI](https://github.com/nomadd3v/aggregator-order-bridge/actions/workflows/ci.yml/badge.svg)](https://github.com/nomadd3v/aggregator-order-bridge/actions/workflows/ci.yml)

Receives delivery-marketplace order webhooks (OrderOut `push_order`, plus Ordatic and
Flipdish shapes), normalizes them to one order model, resolves line items to POS menu
ids, checks the money adds up, and submits the order through a pluggable `PosAdapter`.

## What it does

- **Webhook receiver** (`src/orderoutConnector.ts`): shared-secret check (constant-time,
  fails closed), body size limit, JSON validation, request timeouts, idempotent on
  retried deliveries, loopback bind by default.
- **Normalizer** (`src/normalize.ts`): three vendor payload shapes to one `AggregatorOrder`.
- **Mapper** (`src/mapper.ts`): name to menu-id resolution (explicit `external_id` map first,
  then exact, then contains match), line totals from components, rejects negative or
  fractional quantities and bad prices.
- **Money guard**: the computed item subtotal must equal the source subtotal within 1 cent
  or nothing is submitted; unmatched items also block submission.
- **POS adapter** (`src/types.ts`): `listMenu()` and `submitOrder()`. Two adapters ship:
  an in-memory `SamplePosAdapter` for the demo, and `HttpPosAdapter`
  (`src/adapters/http.ts`), a worked example of a networked POS (bearer auth, timeout,
  response validation, `Idempotency-Key` from the aggregator order id), tested against a
  local stub server. Its `GET /menu` / `POST /orders` contract is an example, not a real
  vendor API; adapt the two methods to your POS.

## Order flow

```mermaid
sequenceDiagram
  participant A as Aggregator
  participant C as Connector (webhook)
  participant N as Normalizer + Mapper
  participant P as PosAdapter
  A->>C: POST push_order (secret header)
  C->>C: check secret, size, JSON, duplicate order id
  C->>N: vendor payload
  N->>P: listMenu()
  P-->>N: menu items
  N->>N: resolve names to menu ids, compute subtotal
  alt unmatched item or subtotal off by more than 1 cent
    N-->>C: reject, nothing submitted
    C-->>A: 4xx
  else ok
    N->>P: submitOrder(PosOrder)
    P-->>C: POS order id
    C-->>A: 200
  end
```

## Run

Node 22.6+ (runs TypeScript directly, no build, no dependencies).

```
npm run demo   # mock aggregator -> connector -> sample POS adapter
npm test       # node --test
```

## Notes

Fixtures are synthetic. Vendor payload shapes are modeled on each vendor's public docs.
Not affiliated with OrderOut, Ordatic or Flipdish. Set a real random webhook secret in
any deployment and put the receiver behind TLS.

## Development history

This public copy starts with a fresh history. The product was built in a private repository; this card is generated from that repository's git log (all branches) and GitHub's language stats on 2026-12-14.

![Development history](docs/development-history.svg)
