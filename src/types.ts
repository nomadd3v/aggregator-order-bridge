// Shared types: generic POS model, the PosAdapter interface and the aggregator order shape.

/** A menu item as exposed by a POS adapter. */
export interface PosMenuItem {
  id: string; // the POS's own menu-item id; the value names must resolve to
  name: string;
  price: number;
}

export interface PosOrderModifier {
  menuItemId: string; // '' when the modifier name did not resolve
  name: string;
  quantity: number;
  price: number;
}

export interface PosOrderLine {
  menuItemId: string;
  name: string;
  quantity: number;
  unitPrice: number;
  lineTotal: number; // unitPrice * quantity + modifiers
  note?: string;
  modifiers: PosOrderModifier[];
}

export type PosOrderType = 'dine_in' | 'pickup' | 'delivery';

/** Generic order handed to a PosAdapter. */
export interface PosOrder {
  orderType: PosOrderType;
  externalReferenceId: string; // aggregator order id, the reconciliation key
  prepaid: boolean;
  itemsTotal: number;
  lines: PosOrderLine[];
}

/** The only surface the bridge needs from a POS. Implement it for a real system. */
export interface PosAdapter {
  listMenu(): Promise<PosMenuItem[]>;
  /** Submit an order, return the POS order id. */
  submitOrder(order: PosOrder): Promise<string>;
}

// ---- Aggregator (OrderOut / Ordatic / Flipdish) inbound order shape ----
// Normalized to the OrderOut push_order "received" webhook payload.

export interface AggregatorOrder {
  event: string; // "received" | "cancelled"
  destination: { restaurantId: string; restaurantName: string };
  payload: {
    customer: { customerName: string; phoneNumber: string };
    order: {
      orderType: string; // PICKUP | DELIVERY
      subtotal: number; // sum of item prices + modifiers, before tax/fees/tip
      tax: number; // amount, not rate
      total: number; // subtotal + tax + fees + tip - discount (customer-paid)
      deliveryCharge?: number;
      serviceFee?: number;
      gratuity?: number;
      surcharge?: number;
      discount?: number;
      driverComp?: number;
      orderNotes?: string;
      items: AggregatorItem[];
    };
  };
  source: {
    orderNumber: string;
    placedOn: string;
    deliveryCompany?: { name: string };
  };
}

export interface AggregatorItem {
  id: string;
  external_id?: string;
  name: string;
  price: number;
  quantity: number;
  total: number;
  note?: string;
  modifiers?: AggregatorModifier[];
}

export interface AggregatorModifier {
  id: string;
  external_id?: string;
  name: string;
  price: number;
  quantity: number;
}
