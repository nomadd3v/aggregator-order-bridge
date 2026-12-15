// End-to-end demo: mock aggregator push_order -> connector -> sample POS adapter.
//   npm run demo

import { SamplePosAdapter } from './adapters/sample.ts';
import { startConnector } from './orderoutConnector.ts';
import { loadSampleOrder, pushOrder } from '../mock/orderout-mock.ts';

const WEBHOOK_SECRET = 'demo-shared-secret'; // placeholder, demo only

async function main() {
  const pos = new SamplePosAdapter();
  const connector = await startConnector({ pos, webhookSecret: WEBHOOK_SECRET }, 0);
  const order = await loadSampleOrder();
  console.log(
    `[mock aggregator] push_order ${order.source.orderNumber} (${order.payload.order.items.length} items)`,
  );

  const push = await pushOrder(`${connector.url}${connector.path}`, order, { authHeader: WEBHOOK_SECRET });
  const res = connector.results.at(-1);
  const rc = res?.reconciliation;
  console.log(`[connector] HTTP ${push.status}, mapped ${res?.itemsMapped}/${res?.itemsIn} items`);
  if (rc) {
    console.log(
      `[connector] item subtotal $${rc.computedSubtotal.toFixed(2)} vs source $${rc.sourceSubtotal.toFixed(2)}: ` +
        (rc.reconciled ? 'reconciled' : 'MISMATCH'),
    );
    console.log(
      `[connector] not injected: tax $${rc.tax.toFixed(2)}, fees $${rc.fees.toFixed(2)}, tip $${rc.tip.toFixed(2)}`,
    );
  }
  const landed = pos.received.at(-1);
  const ok = push.status === 200 && landed?.order.externalReferenceId === order.source.orderNumber;
  console.log(ok ? `[sample POS] order landed, id=${landed?.id}` : 'FAILED');
  await connector.close();
  process.exit(ok ? 0 : 1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
