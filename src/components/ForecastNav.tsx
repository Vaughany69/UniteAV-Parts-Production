import Link from "next/link";

const TABS = [
  { key: "month", label: "By month", href: "/forecast" },
  { key: "products", label: "Finished goods", href: "/forecast/products" },
  { key: "components", label: "Components", href: "/forecast/components" },
  { key: "projection", label: "Stock projection", href: "/forecast?tab=projection" },
] as const;

export type ForecastSection = (typeof TABS)[number]["key"];

/** Links between the forecast pages. The stock projection stays where it was. */
export function ForecastNav({ current }: { current: ForecastSection }) {
  return (
    <nav className="no-print flex flex-wrap gap-1 border-b" aria-label="Forecast">
      {TABS.map((item) => (
        <Link
          key={item.key}
          href={item.href}
          aria-current={current === item.key ? "page" : undefined}
          className={`-mb-px border-b-2 px-3 py-2 text-sm font-medium transition-colors ${
            current === item.key ? "border-brand text-brand" : "border-transparent text-ink-2 hover:text-ink"
          }`}
        >
          {item.label}
        </Link>
      ))}
    </nav>
  );
}
