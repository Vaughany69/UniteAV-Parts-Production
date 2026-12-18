export type StockMovement = { itemId: string; qty: number };

/**
 * One on-hand delta per item.
 *
 * A run's ledger can hold several rows for the same item — a board consumed by one
 * line and produced by another, or the same part required twice. Postgres updates a
 * target row from only one `VALUES` row when ids repeat, so the other deltas would
 * never reach `onHand`. Callers still insert every ledger row; only the balance
 * update uses this net.
 */
export function netOnHandDeltas(movements: StockMovement[]): StockMovement[] {
  const net = new Map<string, number>();
  for (const m of movements) {
    net.set(m.itemId, (net.get(m.itemId) ?? 0) + m.qty);
  }
  return [...net.entries()]
    .filter(([, qty]) => qty !== 0)
    .map(([itemId, qty]) => ({ itemId, qty }));
}
