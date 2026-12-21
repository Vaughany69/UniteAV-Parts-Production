import { redirect } from "next/navigation";
import { prisma } from "@/lib/prisma";
import { currentUser } from "@/lib/rbac";
import { roleAtLeast } from "@/lib/constants";
import { getSettings } from "@/lib/metrics";
import { createBlankPo } from "@/lib/po-actions";
import { loadPurchaseOrderSection } from "@/lib/po-list";
import { Card, input, btnPrimary } from "@/components/ui";
import { PurchaseOrderNav } from "@/components/PurchaseOrderNav";
import { PurchaseOrderTable } from "@/components/PurchaseOrderTable";

export default async function PurchaseOrdersPage() {
  const user = await currentUser();
  if (!roleAtLeast(user?.role, "MANAGER")) redirect("/");

  const [settings, suppliers, { orders, counts }] = await Promise.all([
    getSettings(),
    prisma.supplier.findMany({ orderBy: { name: "asc" }, select: { id: true, name: true } }),
    loadPurchaseOrderSection("open"),
  ]);

  // The original empty copy when there are no orders at all. Once something has
  // been received or cancelled, say where those orders went.
  const nothingAtAll = counts.open === 0 && counts.closed === 0;

  return (
    <div className="space-y-6">
      <header>
        <h1 className="text-xl font-semibold text-ink">Purchase Orders</h1>
        <p className="text-sm text-muted">Draft, order, and receive against POs. Receiving updates on-hand stock automatically.</p>
      </header>

      <PurchaseOrderNav current="open" counts={counts} />

      <Card title="New blank PO">
        <form action={createBlankPo} className="flex flex-wrap items-end gap-2 p-4">
          <label className="block">
            <span className="mb-1 block text-xs font-medium text-ink-2">Supplier</span>
            <select className={`${input} w-56`} name="supplierId" defaultValue="">
              <option value="">— Unassigned —</option>
              {suppliers.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
          </label>
          <button className={btnPrimary}>Create draft</button>
          <span className="text-xs text-muted">Or create one pre-filled from the To-Order page.</span>
        </form>
      </Card>

      <PurchaseOrderTable
        orders={orders}
        currency={settings.currency}
        emptyTitle={nothingAtAll ? "No purchase orders yet." : "No open purchase orders."}
        emptyHint={
          nothingAtAll
            ? "Create one above, or from the To-Order page."
            : "Received and cancelled orders are on the Received & Cancelled tab. A partial delivery stays here until every line is in."
        }
      />
    </div>
  );
}
