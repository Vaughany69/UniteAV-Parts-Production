import { prisma } from "@/lib/prisma";
import { CLOSED_PO_STATUSES, OPEN_PO_STATUSES } from "@/lib/po-status";
import type { Prisma } from "@prisma/client";

/**
 * Rows for the purchase-order lists.
 *
 * The open list is draft, ordered, and partial. Received and cancelled orders
 * are the other list. Both keep the newest-first order the open list always used.
 * Line totals include a non-inventory charge as well as a part.
 */
const purchaseOrderListInclude = {
  supplier: { select: { name: true } },
  lines: { select: { qtyOrdered: true, unitCost: true } },
} satisfies Prisma.PurchaseOrderInclude;

export type PurchaseOrderListRow = Prisma.PurchaseOrderGetPayload<{
  include: typeof purchaseOrderListInclude;
}>;

export type PurchaseOrderSection = "open" | "closed";

function sectionWhere(section: PurchaseOrderSection): Prisma.PurchaseOrderWhereInput {
  const statuses = section === "closed" ? CLOSED_PO_STATUSES : OPEN_PO_STATUSES;
  return { status: { in: [...statuses] } };
}

/** One list, plus a count of the other, so the tabs can show both totals. */
export async function loadPurchaseOrderSection(section: PurchaseOrderSection): Promise<{
  orders: PurchaseOrderListRow[];
  counts: { open: number; closed: number };
}> {
  const other: PurchaseOrderSection = section === "closed" ? "open" : "closed";
  const [orders, otherCount] = await Promise.all([
    prisma.purchaseOrder.findMany({
      where: sectionWhere(section),
      orderBy: { createdAt: "desc" },
      include: purchaseOrderListInclude,
    }),
    prisma.purchaseOrder.count({ where: sectionWhere(other) }),
  ]);
  const counts =
    section === "closed"
      ? { open: otherCount, closed: orders.length }
      : { open: orders.length, closed: otherCount };
  return { orders, counts };
}
