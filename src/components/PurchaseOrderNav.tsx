import Link from "next/link";
import { fmtNum } from "@/lib/format";
import type { PurchaseOrderSection } from "@/lib/po-list";
import { CLOSED_PO_LIST_HREF } from "@/lib/po-status";

const TABS: { key: PurchaseOrderSection; label: string; href: string }[] = [
  { key: "open", label: "Open", href: "/purchase-orders" },
  { key: "closed", label: "Received & Cancelled", href: CLOSED_PO_LIST_HREF },
];

/** Open orders, and the received and cancelled orders filed beside them. */
export function PurchaseOrderNav({
  current,
  counts,
}: {
  current: PurchaseOrderSection;
  counts: { open: number; closed: number };
}) {
  return (
    <nav className="no-print flex flex-wrap gap-1 border-b" aria-label="Purchase orders">
      {TABS.map((tab) => (
        <Link
          key={tab.key}
          href={tab.href}
          aria-current={current === tab.key ? "page" : undefined}
          className={`-mb-px border-b-2 px-3 py-2 text-sm font-medium transition-colors ${
            current === tab.key ? "border-brand text-brand" : "border-transparent text-ink-2 hover:text-ink"
          }`}
        >
          {tab.label}
          <span className="ml-1.5 text-xs tnum text-muted">{fmtNum(counts[tab.key])}</span>
        </Link>
      ))}
    </nav>
  );
}
