/**
 * Turn "N of this product" into leaf-part quantities using the live BOM walk
 * (`BomTree.leavesOf`), not the one-level netting a production run uses.
 *
 * A run stops at boards because those boards are already stock and exploding
 * them would count their parts twice. A hand-entered forecast is the opposite
 * question — what has to be on the shelf for that month — so a product added
 * there is walked all the way to leaves. The caller stores the result; it is
 * not recomputed on read.
 *
 * Planned production runs do not use this. The forecast reads those one level
 * down (`from-runs.ts`), and an SMD run supplies the board instead of
 * exploding it a second time.
 */

export interface LeafLookup {
  childrenOf(itemId: string): readonly { childItemId: string; qtyPer: number }[];
  leavesOf(itemId: string): ReadonlyMap<string, number>;
}

/** Leaf lines for `qty` of `productId`, or null when the item has no BOM to walk. */
export function explodeProductQty(
  tree: LeafLookup,
  productId: string,
  qty: number,
): { itemId: string; qty: number }[] | null {
  if (qty <= 0 || tree.childrenOf(productId).length === 0) return null;
  const lines: { itemId: string; qty: number }[] = [];
  for (const [itemId, per] of tree.leavesOf(productId)) {
    if (itemId === productId) continue;
    const total = per * qty;
    if (total > 0) lines.push({ itemId, qty: total });
  }
  return lines.length > 0 ? lines : null;
}
