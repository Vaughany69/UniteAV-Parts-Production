import Link from "next/link";
import { ComponentShortfalls } from "@/components/ComponentShortfalls";
import { ForecastNav } from "@/components/ForecastNav";
import { ForecastUnavailable } from "@/components/ForecastUnavailable";
import { PrintButton } from "@/components/PrintButton";
import { Card, EmptyState, StatTile } from "@/components/ui";
import { loadProjection } from "@/lib/forecast/load";
import { fmtQty } from "@/lib/format";

export default async function ComponentForecastPage() {
  const loaded = await loadProjection();
  if (!loaded.ok) return <ForecastUnavailable message={loaded.message} />;
  const { months, rows, shortCount } = loaded.data;
  const earliest = rows.find((row) => row.firstShortMonth !== null);

  return (
    <div className="space-y-6">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold text-ink">Component forecast</h1>
          <p className="text-sm text-muted">
            How far each part and board falls short, month by month. Covered parts stay off this page until you ask
            for them.
          </p>
        </div>
        <PrintButton label="Print" />
      </header>

      <ForecastNav current="components" />

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
        <StatTile label="Short" value={fmtQty(shortCount)} tone={shortCount > 0 ? "bad" : "good"} hint="inside the six months" />
        <StatTile
          label="Earliest short"
          value={earliest ? months[earliest.firstShortMonth ?? 0]?.label : "None"}
          tone={earliest ? "bad" : "good"}
        />
        <StatTile label="Every part" value="Projection" href="/forecast?tab=projection" hint="covered and short" />
      </div>

      <p className="text-sm text-ink-2">
        The shortfall in a month is on-hand stock, plus what sent purchase orders still have coming (ordered or
        partial — not a draft), plus boards from planned SMD runs dated that month or earlier, minus demand from this
        month through that column. The figure stays on later months until the gap is covered. Demand and the full
        balance, including parts that never go short, stay on the{" "}
        <Link href="/forecast?tab=projection" className="font-medium text-brand hover:opacity-80">
          stock projection
        </Link>
        .
      </p>

      <Card title="Shortfall by month">
        {rows.length === 0 ? (
          <EmptyState
            title="No demand in the next six months."
            hint="A planned run with a date in that window, or a forecast with parts, shows a shortfall here."
          />
        ) : (
          <ComponentShortfalls months={months} rows={rows} />
        )}
      </Card>
    </div>
  );
}
