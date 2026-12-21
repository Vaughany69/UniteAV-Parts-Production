import { PO_LINE_NON_STOCK, PO_LINE_STOCK, type PoLineType } from "@/lib/constants";

/**
 * What makes a purchase-order line a part, and what makes it a charge.
 *
 * The database enforces the same split with PurchaseOrderLine_shape_check:
 * STOCK requires an item, NON_STOCK requires a description and no item.
 * Callers that move stock or reprice a part go through `isStockLine` so a
 * missing item is skipped rather than thrown on.
 */

export interface PoLineIdentity {
  lineType?: string | null;
  itemId?: string | null;
}

/** A part line. Anything else — a charge, or a row with no item — is not stock. */
export function isStockLine<T extends PoLineIdentity>(line: T): line is T & { itemId: string } {
  if (line.lineType === PO_LINE_NON_STOCK) return false;
  return typeof line.itemId === "string" && line.itemId.length > 0;
}

/** Item ids that a cost sync or an on-order total is allowed to see. */
export function stockItemIds(lines: readonly PoLineIdentity[]): string[] {
  const ids: string[] = [];
  const seen = new Set<string>();
  for (const line of lines) {
    if (!isStockLine(line) || seen.has(line.itemId)) continue;
    seen.add(line.itemId);
    ids.push(line.itemId);
  }
  return ids;
}

export function sumLineAmounts(lines: readonly { qtyOrdered: number; unitCost: number }[]): number {
  return lines.reduce((sum, line) => sum + line.qtyOrdered * line.unitCost, 0);
}

/** Stock lines first, by part number. Charges follow, by their description. */
export function comparePoLines(
  a: PoLineIdentity & { description?: string | null; item?: { partNumber: string } | null },
  b: PoLineIdentity & { description?: string | null; item?: { partNumber: string } | null },
): number {
  const rank = (line: typeof a) => (isStockLine(line) ? 0 : 1);
  const key = (line: typeof a) =>
    isStockLine(line) ? (line.item?.partNumber ?? "") : (line.description ?? "").trim();
  const byRank = rank(a) - rank(b);
  if (byRank !== 0) return byRank;
  return key(a).localeCompare(key(b));
}

export interface NonStockLineData {
  itemId: null;
  description: string;
  lineType: PoLineType;
  qtyOrdered: number;
  unitCost: number;
}

/**
 * The row a charge line is inserted as. Quantity has to be positive and the
 * description has to survive a trim — the same rule the check constraint applies
 * with btrim.
 */
export function nonStockCreateData(input: {
  description: string;
  qty: number;
  unitCost: number;
}): { ok: true; data: NonStockLineData } | { ok: false; error: string } {
  const description = input.description.trim();
  if (!description) return { ok: false, error: "A non-inventory line needs a description." };
  if (!Number.isFinite(input.qty) || input.qty <= 0) {
    return { ok: false, error: "Quantity must be greater than zero." };
  }
  if (!Number.isFinite(input.unitCost) || input.unitCost < 0) {
    return { ok: false, error: "Unit cost must be zero or more." };
  }
  return {
    ok: true,
    data: {
      itemId: null,
      description,
      lineType: PO_LINE_NON_STOCK,
      qtyOrdered: input.qty,
      unitCost: input.unitCost,
    },
  };
}

export function cleanChargeDescription(raw: string): { ok: true; description: string } | { ok: false; error: string } {
  const description = raw.trim();
  if (!description) return { ok: false, error: "A non-inventory line needs a description." };
  return { ok: true, description };
}

export const STOCK_LINE_TYPE = PO_LINE_STOCK;
