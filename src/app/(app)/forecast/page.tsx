import Link from "next/link";
import { loadProjection, loadSchedule } from "@/lib/forecast/load";
import { CreateForecastForm } from "@/components/ForecastForms";
import { ForecastProjection } from "@/components/ForecastProjection";
import { ForecastUnavailable } from "@/components/ForecastUnavailable";
import { ListMemory } from "@/components/ListMemory";
import { PrintButton } from "@/components/PrintButton";
import { Badge, Card, EmptyState, StatTile } from "@/components/ui";
import { fmtQty } from "@/lib/format";

const TABS = [
  { key: "schedule", label: "By month" },
  { key: "projection", label: "Stock projection" },
] as const;
type Tab = (typeof TABS)[number]["key"];

function asTab(raw: string | undefined): Tab {
  return raw === "projection" ? "projection" : "schedule";
}

export default async function ForecastPage({ searchParams }: { searchParams: Promise<{ tab?: string }> }) {
  const tab = asTab((await searchParams).tab);
  if (tab === "projection") return <ProjectionTab />;
  return <ScheduleTab />;
}

async function ScheduleTab() {
  const loaded = await loadSchedule();
  if (!loaded.ok) return <ForecastUnavailable message={loaded.message} />;
  const { months, outside, choices, canEdit } = loaded.data;
  const inHorizon = months.reduce((sum, month) => sum + month.forecasts.length, 0);
  const filled = months.filter((month) => month.forecasts.length > 0).length;
  const partIds = new Set(months.flatMap((month) => month.forecasts.flatMap((forecast) => forecast.parts.map((part) => part.itemId))));

  return (
    <div className="space-y-6">
      <ListMemory listKey="forecasts" />
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold text-ink">Scheduled forecast</h1>
          <p className="text-sm text-muted">
            What each month&rsquo;s production is expected to use. Stock and purchase orders are not changed.
          </p>
        </div>
        <PrintButton label="Print" />
      </header>

      <Tabs tab="schedule" />

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
        <StatTile label="Forecasts" value={fmtQty(inHorizon)} hint="inside the next six months" />
        <StatTile label="Months filled" value={`${filled} of 6`} />
        <StatTile label="Distinct parts" value={fmtQty(partIds.size)} hint="summed across those forecasts" />
      </div>

      <div className="no-print">
        <Card title="Schedule a forecast">
          {canEdit ? (
            <CreateForecastForm months={choices} />
          ) : (
            <EmptyState title="View only" hint="Operator role or higher can schedule a forecast." />
          )}
        </Card>
      </div>

      {months.map((month) => (
        <Card
          key={`${month.year}-${month.month}`}
          title={month.label}
          actions={
            <span className="text-xs text-muted">
              {month.forecasts.length === 0
                ? "Nothing scheduled"
                : `${month.forecasts.length} forecast${month.forecasts.length === 1 ? "" : "s"}`}
            </span>
          }
        >
          {month.forecasts.length === 0 ? (
            <EmptyState title="Nothing scheduled." hint="Create a forecast and choose this month." />
          ) : (
            month.forecasts.map((forecast) => (
              <ForecastBlock key={forecast.id} forecast={forecast} />
            ))
          )}
        </Card>
      ))}

      {outside.length > 0 && (
        <Card
          title="Outside the horizon"
          actions={<span className="text-xs text-muted">Not included in the stock projection</span>}
        >
          <p className="border-b px-4 py-3 text-sm text-ink-2">
            These forecasts sit before this month or more than five months ahead. Open one to move it into the
            horizon, or delete it. They do not change stock either.
          </p>
          {outside.map((forecast) => (
            <ForecastBlock key={forecast.id} forecast={forecast} when={forecast.label} />
          ))}
        </Card>
      )}
    </div>
  );
}

function ForecastBlock({
  forecast,
  when,
}: {
  forecast: {
    id: string;
    number: string;
    note: string | null;
    createdBy: string | null;
    sources: { name: string; qty: number }[];
    parts: { itemId: string; partNumber: string; name: string; qty: number }[];
  };
  when?: string;
}) {
  return (
    <div data-mem-id={forecast.id} className="border-b last:border-0">
      <div className="flex flex-wrap items-baseline justify-between gap-2 px-4 pt-4">
        <div>
          <Link href={`/forecast/${forecast.id}`} className="font-medium text-ink hover:text-brand">
            {forecast.number}
          </Link>
          {when && <span className="ml-2 text-xs text-muted">{when}</span>}
          {forecast.note && <p className="max-w-xl text-sm text-ink-2">{forecast.note}</p>}
          {forecast.createdBy && <p className="text-xs text-muted">Entered by {forecast.createdBy}</p>}
        </div>
        <span className="text-xs text-muted">
          {forecast.parts.length} part{forecast.parts.length === 1 ? "" : "s"}
        </span>
      </div>
      {forecast.sources.length > 0 && (
        <p className="px-4 pt-2 text-xs text-ink-2">
          From{" "}
          {forecast.sources.map((source, index) => (
            <span key={`${source.name}-${index}`}>
              {index > 0 && ", "}
              <span className="font-medium text-ink">
                {source.name} × {fmtQty(source.qty)}
              </span>
            </span>
          ))}
        </p>
      )}
      {forecast.parts.length === 0 ? (
        <p className="px-4 py-4 text-sm text-muted">No parts on this forecast yet.</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b text-left text-xs uppercase tracking-wide text-muted">
                <th className="px-4 py-2 font-medium">Part</th>
                <th className="px-4 py-2 text-right font-medium">Quantity</th>
              </tr>
            </thead>
            <tbody>
              {forecast.parts.map((part) => (
                <tr key={part.itemId} className="border-b last:border-0 hover:bg-surface-2">
                  <td className="px-4 py-2">
                    <Link href={`/parts/${part.itemId}`} className="font-medium text-ink hover:text-brand">
                      <Badge>{part.partNumber}</Badge>
                    </Link>
                    <span className="ml-2 text-ink-2">{part.name}</span>
                  </td>
                  <td className="px-4 py-2 text-right tnum font-medium">{fmtQty(part.qty)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

async function ProjectionTab() {
  const loaded = await loadProjection();
  if (!loaded.ok) return <ForecastUnavailable message={loaded.message} />;
  const { months, rows, shortCount } = loaded.data;
  const earliest = rows.find((row) => row.firstShortMonth !== null);

  return (
    <div className="space-y-6">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold text-ink">Scheduled forecast</h1>
          <p className="text-sm text-muted">
            Where forecast demand runs past what is on hand. The bold balance is the first month below zero.
          </p>
        </div>
        <PrintButton label="Print" />
      </header>

      <Tabs tab="projection" />

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
        <StatTile label="Parts in the forecast" value={fmtQty(rows.length)} />
        <StatTile
          label="Go short"
          value={fmtQty(shortCount)}
          tone={shortCount > 0 ? "bad" : "good"}
          hint={shortCount === 0 ? "balance stays at zero or above" : "inside the six months"}
        />
        <StatTile
          label="Earliest short"
          value={earliest ? months[earliest.firstShortMonth ?? 0]?.label : "None"}
          tone={earliest ? "bad" : "good"}
        />
      </div>

      <Card title="Projected balance">
        <p className="border-b px-4 py-3 text-sm text-ink-2">
          Balance is on hand, plus what sent purchase orders still have coming (ordered or partial — not a draft),
          minus forecast demand from this month through that column. Incoming has no date, so the whole quantity
          counts from the first month. Safety stock and parts already committed to a planned production run are not
          included.
        </p>
        {rows.length === 0 ? (
          <EmptyState
            title="No forecast demand in the next six months."
            hint="Schedule a forecast and add parts, or explode a product, and the balance shows up here."
          />
        ) : (
          <ForecastProjection months={months} rows={rows} />
        )}
      </Card>
    </div>
  );
}

function Tabs({ tab }: { tab: Tab }) {
  return (
    <nav className="no-print flex gap-1 border-b">
      {TABS.map((item) => (
        <Link
          key={item.key}
          href={item.key === "schedule" ? "/forecast" : "/forecast?tab=projection"}
          aria-current={tab === item.key ? "page" : undefined}
          className={`-mb-px border-b-2 px-3 py-2 text-sm font-medium transition-colors ${
            tab === item.key ? "border-brand text-brand" : "border-transparent text-ink-2 hover:text-ink"
          }`}
        >
          {item.label}
        </Link>
      ))}
    </nav>
  );
}
