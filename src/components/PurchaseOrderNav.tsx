import Link from "next/link";
import { fmtNum } from "@/lib/format";
import type { PurchaseOrderSection } from "@/lib/po-list";

const TABS: { key: PurchaseOrderSection; label: string; href: string }[] = [
  { key: "open", label: "Open", href: "/purchase-orders" },
  { key: "received", label: "Received", href: "/purchase-orders/received" },
];

/** Open and Received, under Purchase Orders. */
export function PurchaseOrderNav({
  current,
  counts,
}: {
  current: PurchaseOrderSection;
  counts: { open: number; received: number };
}) {
  return (
    <nav className="no-print flex gap-1 border-b" aria-label="Purchase orders">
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
