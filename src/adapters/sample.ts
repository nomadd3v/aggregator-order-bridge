// In-memory demo POS adapter. Stands in for a real POS so the whole pipeline
// runs with no external system. Menu ids regenerate per instance.

import { randomUUID } from 'node:crypto';
import type { PosAdapter, PosMenuItem, PosOrder } from '../types.ts';

const SEED: Array<[string, number]> = [
  ['Calamari', 14.99],
  ['Bruschetta', 11.99],
  ['Caesar Salad', 12.99],
  ['Margherita Pizza', 16.99],
  ['Pepperoni Pizza', 18.99],
  ['Classic Burger', 15.99],
  ['Bacon Cheeseburger', 17.99],
  ['Ribeye Steak', 34.99],
  ['Grilled Salmon', 26.99],
  ['Chicken Alfredo', 19.99],
  ['Spaghetti Bolognese', 17.99],
  ['Fish & Chips', 18.99],
  ['Buffalo Wings', 13.99],
  ['Mozzarella Sticks', 9.99],
  ['French Fries', 5.99],
  ['Onion Rings', 6.99],
  ['Draft Beer', 6.99],
  ['House Wine', 8.99],
  ['Tiramisu', 8.99],
  ['Cheesecake', 7.99],
];

export class SamplePosAdapter implements PosAdapter {
  readonly menu: PosMenuItem[] = SEED.map(([name, price]) => ({ id: randomUUID(), name, price }));
  readonly received: Array<{ id: string; order: PosOrder }> = [];

  async listMenu(): Promise<PosMenuItem[]> {
    return this.menu;
  }

  async submitOrder(order: PosOrder): Promise<string> {
    const id = randomUUID();
    this.received.push({ id, order });
    return id;
  }
}
