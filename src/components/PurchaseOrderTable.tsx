import Link from "next/link";
import { Card, EmptyState, Badge } from "@/components/ui";
import { PoStatusBadge } from "@/components/PoStatusBadge";
import { DeletePoButton } from "@/components/DeletePoButton";
import { fmtNum, fmtMoney, fmtDate } from "@/lib/format";
import type { PurchaseOrderListRow } from "@/lib/po-list";

/**
 * Orders are placed in the supplier's currency, so a column of raw totals would be
 * adding US dollars to Australian ones. The list shows what each one costs the business.
 * Every line is included, a non-inventory charge as well as a part.
 */
function homeTotal(lines: { qtyOrdered: number; unitCost: number }[], fxToHome: number) {
  return lines.reduce((sum, line) => sum + line.qtyOrdered * line.unitCost, 0) * fxToHome;
}

/** The purchase-order table. Same columns on the open list and the Received tab. */
export function PurchaseOrderTable({
  orders,
  currency,
  emptyTitle,
  emptyHint,
}: {
  orders: PurchaseOrderListRow[];
  currency: string;
  emptyTitle: string;
  emptyHint: string;
}) {
  return (
    <Card>
      {orders.length === 0 ? (
        <EmptyState title={emptyTitle} hint={emptyHint} />
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b text-left text-xs uppercase tracking-wide text-muted">
                <th className="px-4 py-2.5 font-medium">PO</th>
                <th className="px-4 py-2.5 font-medium">Supplier</th>
                <th className="px-4 py-2.5 font-medium">Status</th>
                <th className="px-4 py-2.5 text-right font-medium">Lines</th>
                <th className="px-4 py-2.5 text-right font-medium">Total ({currency})</th>
                <th className="px-4 py-2.5 font-medium">Created</th>
                <th className="px-4 py-2.5" />
              </tr>
            </thead>
            <tbody>
              {orders.map((po) => (
                <tr key={po.id} className="border-b last:border-0 hover:bg-surface-2">
                  <td className="px-4 py-2.5">
                    <Link href={`/purchase-orders/${po.id}`} className="font-medium text-ink hover:text-brand">
                      {po.poNumber}
                    </Link>
                  </td>
                  <td className="px-4 py-2.5 text-ink-2">{po.supplier?.name ?? "—"}</td>
                  <td className="px-4 py-2.5">
                    <div className="flex items-center gap-2">
                      <PoStatusBadge status={po.status} />
                      {po.autoCreated ? <Badge>Auto</Badge> : null}
                    </div>
                  </td>
                  <td className="px-4 py-2.5 text-right tnum">{fmtNum(po.lines.length)}</td>
                  <td className="px-4 py-2.5 text-right tnum">
                    {fmtMoney(homeTotal(po.lines, po.fxToHome), currency)}
                    {po.currency !== currency ? (
                      <div className="text-xs font-normal text-muted">placed in {po.currency}</div>
                    ) : null}
                  </td>
                  <td className="px-4 py-2.5 text-xs text-muted">{fmtDate(po.createdAt)}</td>
                  {/* Never a live order — that gets cancelled, not erased. A cancelled
                      one that took a delivery is refused server-side. */}
                  <td className="px-4 py-2.5 text-right">
                    {po.status === "DRAFT" || po.status === "CANCELLED" ? (
                      <DeletePoButton poId={po.id} poNumber={po.poNumber} />
                    ) : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );
}
