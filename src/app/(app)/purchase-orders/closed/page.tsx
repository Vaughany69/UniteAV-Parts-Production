import { redirect } from "next/navigation";
import { currentUser } from "@/lib/rbac";
import { roleAtLeast } from "@/lib/constants";
import { getSettings } from "@/lib/metrics";
import { loadPurchaseOrderSection } from "@/lib/po-list";
import { PurchaseOrderNav } from "@/components/PurchaseOrderNav";
import { PurchaseOrderTable } from "@/components/PurchaseOrderTable";

export default async function ClosedPurchaseOrdersPage() {
  const user = await currentUser();
  if (!roleAtLeast(user?.role, "MANAGER")) redirect("/");

  const [settings, { orders, counts }] = await Promise.all([getSettings(), loadPurchaseOrderSection("closed")]);

  return (
    <div className="space-y-6">
      <header>
        <h1 className="text-xl font-semibold text-ink">Purchase Orders</h1>
        <p className="text-sm text-muted">
          Fully received and cancelled orders. A partially received order stays on the open list until every line has
          arrived, or the order is cancelled.
        </p>
      </header>

      <PurchaseOrderNav current="closed" counts={counts} />

      <PurchaseOrderTable
        orders={orders}
        currency={settings.currency}
        emptyTitle="No received or cancelled purchase orders."
        emptyHint="An order moves here once it is fully received or cancelled."
      />
    </div>
  );
}
