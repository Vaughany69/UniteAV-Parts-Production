import { redirect } from "next/navigation";
import { currentUser } from "@/lib/rbac";
import { roleAtLeast } from "@/lib/constants";
import { getSettings } from "@/lib/metrics";
import { loadPurchaseOrderSection } from "@/lib/po-list";
import { PurchaseOrderNav } from "@/components/PurchaseOrderNav";
import { PurchaseOrderTable } from "@/components/PurchaseOrderTable";

export default async function ReceivedPurchaseOrdersPage() {
  const user = await currentUser();
  if (!roleAtLeast(user?.role, "MANAGER")) redirect("/");

  const [settings, { orders, counts }] = await Promise.all([getSettings(), loadPurchaseOrderSection("received")]);

  return (
    <div className="space-y-6">
      <header>
        <h1 className="text-xl font-semibold text-ink">Purchase Orders</h1>
        <p className="text-sm text-muted">
          Fully received orders. A partially received order stays on the open list until every line has arrived.
        </p>
      </header>

      <PurchaseOrderNav current="received" counts={counts} />

      <PurchaseOrderTable
        orders={orders}
        currency={settings.currency}
        emptyTitle="No received purchase orders."
        emptyHint="An order moves here once every line has been received."
      />
    </div>
  );
}
