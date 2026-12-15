# aggregator-order-bridge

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
- **POS adapter** (`src/types.ts`): `listMenu()` and `submitOrder()`. Only an in-memory
  `SamplePosAdapter` ships here; implement the interface for a real POS.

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
