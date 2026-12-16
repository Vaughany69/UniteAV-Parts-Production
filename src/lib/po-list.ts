import { prisma } from "@/lib/prisma";
import { FILED_AS_RECEIVED } from "@/lib/po-status";
import type { Prisma } from "@prisma/client";

/**
 * Rows for the purchase-order lists.
 *
 * Fully received orders are the Received tab. Everything else — draft, ordered,
 * partial and cancelled — stays on the open list, in the same order as before.
 */
const purchaseOrderListInclude = {
  supplier: { select: { name: true } },
  lines: { select: { qtyOrdered: true, unitCost: true } },
} satisfies Prisma.PurchaseOrderInclude;

export type PurchaseOrderListRow = Prisma.PurchaseOrderGetPayload<{
  include: typeof purchaseOrderListInclude;
}>;

export type PurchaseOrderSection = "open" | "received";

function sectionWhere(section: PurchaseOrderSection): Prisma.PurchaseOrderWhereInput {
  return section === "received" ? { status: FILED_AS_RECEIVED } : { status: { not: FILED_AS_RECEIVED } };
}

/** One list, plus a count of the other, so the tabs can show both totals. */
export async function loadPurchaseOrderSection(section: PurchaseOrderSection): Promise<{
  orders: PurchaseOrderListRow[];
  counts: { open: number; received: number };
}> {
  const other: PurchaseOrderSection = section === "received" ? "open" : "received";
  const [orders, otherCount] = await Promise.all([
    prisma.purchaseOrder.findMany({
      where: sectionWhere(section),
      orderBy: { createdAt: "desc" },
      include: purchaseOrderListInclude,
    }),
    prisma.purchaseOrder.count({ where: sectionWhere(other) }),
  ]);
  const counts =
    section === "received"
      ? { open: otherCount, received: orders.length }
      : { open: orders.length, received: otherCount };
  return { orders, counts };
}
