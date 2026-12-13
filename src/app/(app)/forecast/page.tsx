import Link from "next/link";
import { loadProjection, loadSchedule, type ScheduleForecast } from "@/lib/forecast/load";
import { monthShortfalls } from "@/lib/forecast/project";
import { CreateForecastForm } from "@/components/ForecastForms";
import { ForecastProjection } from "@/components/ForecastProjection";
import { ForecastUnavailable } from "@/components/ForecastUnavailable";
import { ListMemory } from "@/components/ListMemory";
import { PrintButton } from "@/components/PrintButton";
import { Card, EmptyState, StatTile } from "@/components/ui";
import { fmtQty } from "@/lib/format";

const TABS = [
  { key: "short", label: "Short parts", href: "/forecast" },
  { key: "month", label: "By month", href: "/forecast?tab=month" },
  { key: "projection", label: "Stock projection", href: "/forecast?tab=projection" },
] as const;
type Tab = (typeof TABS)[number]["key"];

function asTab(raw: string | undefined): Tab {
  if (raw === "month" || raw === "projection") return raw;
  return "short";
}

export default async function ForecastPage({ searchParams }: { searchParams: Promise<{ tab?: string }> }) {
  const tab = asTab((await searchParams).tab);
  if (tab === "projection") return <ProjectionTab />;
  if (tab === "month") return <ScheduleTab />;
  return <ShortTab />;
}

async function ShortTab() {
  const loaded = await loadProjection();
  if (!loaded.ok) return <ForecastUnavailable message={loaded.message} />;
  const { months, rows } = loaded.data;
  const groups = monthShortfalls(rows.map((row) => ({ ...row, balance: row.balance, demand: row.demand })));
  const shortMonths = months.flatMap((month, index) => {
    const parts = groups[index] ?? [];
    return parts.length > 0 ? [{ ...month, parts }] : [];
  });
  const distinct = new Set(shortMonths.flatMap((month) => month.parts.map((part) => part.itemId)));

  return (
    <div className="space-y-6">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold text-ink">Scheduled forecast</h1>
          <p className="text-sm text-muted">
            Parts whose forecast demand runs past on-hand stock and open purchase orders. Covered parts are not listed.
          </p>
        </div>
        <PrintButton label="Print" />
      </header>

      <Tabs tab="short" />

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
        <StatTile label="Parts short" value={fmtQty(distinct.size)} tone={distinct.size > 0 ? "bad" : "good"} />
        <StatTile label="Months affected" value={fmtQty(shortMonths.length)} />
        <StatTile label="Every part" value="Projection" href="/forecast?tab=projection" hint="covered and short" />
      </div>

      <p className="text-sm text-ink-2">
        A part is listed in a month when that month&rsquo;s forecast leaves the running balance below zero. Shortfall
        is demand from this month through that one, minus what is on hand, minus what sent purchase orders still have
        coming. The same balance as the{" "}
        <Link href="/forecast?tab=projection" className="font-medium text-brand hover:opacity-80">
          stock projection
        </Link>
        .{" "}
        <Link href="/forecast?tab=month" className="font-medium text-brand hover:opacity-80">
          By month
        </Link>{" "}
        lists how many of each product to build.
      </p>

      {shortMonths.length === 0 ? (
        <Card title="Nothing short">
          <EmptyState
            title="No part is short in the next six months."
            hint="Covered parts stay off this page. The stock projection still lists every part on a forecast."
          />
        </Card>
      ) : (
        shortMonths.map((month) => (
          <Card
            key={month.key}
            title={month.label}
            actions={
              <span className="text-xs text-muted">
                {month.parts.length} short
              </span>
            }
          >
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b text-left text-xs uppercase tracking-wide text-muted">
                    <th className="px-4 py-2 font-medium">Part</th>
                    <th className="px-4 py-2 font-medium">Description</th>
                    <th className="px-4 py-2 text-right font-medium">Short</th>
                  </tr>
                </thead>
                <tbody>
                  {month.parts.map((part) => (
                    <tr key={part.itemId} className="border-b last:border-0 hover:bg-surface-2">
                      <td className="px-4 py-2">
                        <Link href={`/parts/${part.itemId}`} className="font-medium text-ink hover:text-brand">
                          {part.partNumber}
                        </Link>
                      </td>
                      <td className="px-4 py-2 text-ink-2">{part.name}</td>
                      <td className="px-4 py-2 text-right tnum font-semibold text-critical">{fmtQty(part.shortfall)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Card>
        ))
      )}
    </div>
  );
}

async function ScheduleTab() {
  const loaded = await loadSchedule();
  if (!loaded.ok) return <ForecastUnavailable message={loaded.message} />;
  const { months, outside, choices, canEdit } = loaded.data;
  const inHorizon = months.reduce((sum, month) => sum + month.forecasts.length, 0);
  const filled = months.filter((month) => month.forecasts.length > 0).length;

  return (
    <div className="space-y-6">
      <ListMemory listKey="forecasts" />
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold text-ink">Scheduled forecast</h1>
          <p className="text-sm text-muted">
            How many of each product to build. Part quantities stay on the stock projection.
          </p>
        </div>
        <PrintButton label="Print" />
      </header>

      <Tabs tab="month" />

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
        <StatTile label="Forecasts" value={fmtQty(inHorizon)} hint="inside the next six months" />
        <StatTile label="Months filled" value={`${filled} of 6`} />
        <StatTile
          label="Products"
          value={fmtQty(new Set(months.flatMap((month) => month.forecasts.flatMap((forecast) => forecast.sources.map((source) => source.productId)))).size)}
        />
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

function ForecastBlock({ forecast, when }: { forecast: ScheduleForecast; when?: string }) {
  return (
    <div data-mem-id={forecast.id} className="border-b px-4 py-4 last:border-0">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <div>
          <Link href={`/forecast/${forecast.id}`} className="font-medium text-ink hover:text-brand">
            {forecast.number}
          </Link>
          {when && <span className="ml-2 text-xs text-muted">{when}</span>}
          {forecast.note && <p className="max-w-xl text-sm text-ink-2">{forecast.note}</p>}
          {forecast.createdBy && <p className="text-xs text-muted">Entered by {forecast.createdBy}</p>}
        </div>
      </div>
      {forecast.sources.length === 0 ? (
        <p className="pt-2 text-sm text-muted">No product on this forecast.</p>
      ) : (
        <ul className="mt-2 space-y-1">
          {forecast.sources.map((source) => (
            <li key={source.productId} className="text-sm text-ink">
              <span className="tnum font-semibold">{fmtQty(source.qty)} × {source.partNumber}</span>
              <span className="ml-2 text-ink-2">{source.name}</span>
            </li>
          ))}
        </ul>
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
          Every part on a forecast is listed here, covered or short. Balance is on hand, plus what sent purchase
          orders still have coming (ordered or partial — not a draft), minus forecast demand from this month through
          that column. Incoming has no date, so the whole quantity counts from the first month. Safety stock and
          parts already committed to a planned production run are not included.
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
          href={item.href}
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
