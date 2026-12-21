import type { TxnType } from "@/lib/constants";
import { applyTxn } from "@/lib/inventory";
import { isStockLine } from "@/lib/po-line";
import { statusAfterReceipts } from "@/lib/po-status";
import { prisma } from "@/lib/prisma";

export interface ReceiptRequest {
  lineId: string;
  itemId: string | null;
  lineType?: string | null;
  qty: number;
}

interface PoForReceipt {
  id: string;
  poNumber: string;
  status: string;
}

/**
 * Book receipts against a purchase order.
 *
 * A stock line writes one InventoryTxn — the stock ledger — and increments
 * Item.onHand by the same quantity. A non-inventory line, and any line with no
 * item, only advances qtyReceived. That is what lets an order with a tooling
 * or freight charge reach RECEIVED. It does not write a ledger row, and it
 * does not change on-hand, Item.unitCost, or PriceHistory.
 */
export async function bookReceipts(
  po: PoForReceipt,
  receipts: ReceiptRequest[],
  userId: string | null,
): Promise<void> {
  if (receipts.length === 0) return;
  await prisma.$transaction(
    async (tx) => {
      for (const receipt of receipts) {
        if (isStockLine(receipt)) {
          await applyTxn(tx, {
            itemId: receipt.itemId,
            qtyDelta: receipt.qty,
            type: "RECEIPT" satisfies TxnType,
            refType: "PurchaseOrder",
            refId: po.id,
            note: `Received on ${po.poNumber}`,
            userId: userId ?? undefined,
          });
        }
        await tx.purchaseOrderLine.update({
          where: { id: receipt.lineId },
          data: { qtyReceived: { increment: receipt.qty } },
        });
      }
      const lines = await tx.purchaseOrderLine.findMany({ where: { purchaseOrderId: po.id } });
      await tx.purchaseOrder.update({
        where: { id: po.id },
        data: { status: statusAfterReceipts(lines, po.status) },
      });
    },
    { timeout: 60000, maxWait: 20000 },
  );
}
