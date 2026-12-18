/**
 * What a built production run actually moved, read from its stock ledger.
 *
 * planRun() answers a different question: how much of a quantity today's on-hand
 * would cover. Once a run is built, that on-hand is whatever is left on the shelf,
 * so fromStock and short describe today rather than the run. The ledger rows written
 * at build time are the run: BUILD_CONSUMPTION is what left the shelf,
 * BUILD_OUTPUT is the board stock an SMD run put back.
 */

export type RunLedgerTxn = {
  itemId: string;
  qtyDelta: number;
  type: string;
};

export type BuiltRunLedger = {
  /** Absolute quantity taken out of stock, per item, from BUILD_CONSUMPTION. */
  consumedByItem: Map<string, number>;
  /** Quantity posted into stock, per item, from BUILD_OUTPUT. Sum of the deltas. */
  outputByItem: Map<string, number>;
};

export function summarizeBuiltRunLedger(txns: RunLedgerTxn[]): BuiltRunLedger {
  const consumedByItem = new Map<string, number>();
  const outputByItem = new Map<string, number>();
  for (const txn of txns) {
    if (txn.type === "BUILD_CONSUMPTION") {
      const taken = Math.abs(txn.qtyDelta);
      consumedByItem.set(txn.itemId, (consumedByItem.get(txn.itemId) ?? 0) + taken);
    } else if (txn.type === "BUILD_OUTPUT") {
      outputByItem.set(txn.itemId, (outputByItem.get(txn.itemId) ?? 0) + txn.qtyDelta);
    }
  }
  return { consumedByItem, outputByItem };
}

export function sumLedger(quantities: Map<string, number>): number {
  let total = 0;
  for (const qty of quantities.values()) total += qty;
  return total;
}

export type PlannedRequirement = {
  itemId: string;
  partNumber: string;
  name: string;
  required: number;
  onHand: number;
};

export type LedgerItemInfo = {
  id: string;
  partNumber: string;
  name: string;
  type: string;
  onHand: number;
};

export type BuiltConsumptionRow = {
  itemId: string;
  partNumber: string;
  name: string;
  /** Units the current BOM requires for the quantity built. Null when the item is only in the ledger. */
  required: number | null;
  /** On hand today. This is not what the run took. */
  onHand: number;
  /** Absolute BUILD_CONSUMPTION for this item on this run. */
  consumed: number;
};

/**
 * Rows for a built run's boards table or its parts table.
 *
 * The requirement list supplies names and how many the current BOM needs for the
 * quantity that was built. Consumed comes only from the ledger. An item the run
 * consumed that the current BOM no longer lists is appended. Part number order
 * keeps a row from rising to the top just because the shelf is empty today.
 */
export function builtConsumptionRows(
  planned: PlannedRequirement[],
  ledgerOnlyItems: LedgerItemInfo[],
  consumedByItem: Map<string, number>,
  kind: "boards" | "parts",
): BuiltConsumptionRow[] {
  const rows: BuiltConsumptionRow[] = planned.map((row) => ({
    itemId: row.itemId,
    partNumber: row.partNumber,
    name: row.name,
    required: row.required,
    onHand: row.onHand,
    consumed: consumedByItem.get(row.itemId) ?? 0,
  }));

  const seen = new Set(planned.map((row) => row.itemId));
  for (const item of ledgerOnlyItems) {
    if (seen.has(item.id)) continue;
    const isBoard = item.type === "ASSEMBLY";
    if (kind === "boards" ? !isBoard : isBoard) continue;
    const consumed = consumedByItem.get(item.id) ?? 0;
    if (consumed === 0) continue;
    seen.add(item.id);
    rows.push({
      itemId: item.id,
      partNumber: item.partNumber,
      name: item.name,
      required: null,
      onHand: item.onHand,
      consumed,
    });
  }

  rows.sort((a, b) => a.partNumber.localeCompare(b.partNumber) || a.itemId.localeCompare(b.itemId));
  return rows;
}
