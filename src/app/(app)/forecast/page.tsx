import Link from "next/link";
import { loadProjection, loadSchedule, type ScheduleForecast, type ScheduleRun } from "@/lib/forecast/load";
import { CreateForecastForm } from "@/components/ForecastForms";
import { ForecastNav } from "@/components/ForecastNav";
import { ForecastProjection } from "@/components/ForecastProjection";
import { ForecastUnavailable } from "@/components/ForecastUnavailable";
import { ListMemory } from "@/components/ListMemory";
import { PrintButton } from "@/components/PrintButton";
import { Badge, Card, EmptyState, StatTile } from "@/components/ui";
import { fmtQty } from "@/lib/format";

function asTab(raw: string | undefined): "schedule" | "projection" {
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
  const { months, outside, outsideRuns, undatedRuns, choices, canEdit } = loaded.data;
  const runCount = months.reduce((sum, month) => sum + month.runs.length, 0);
  const inHorizon = months.reduce((sum, month) => sum + month.forecasts.length, 0);
  const filled = months.filter((month) => month.runs.length > 0 || month.forecasts.length > 0).length;

  return (
    <div className="space-y-6">
      <ListMemory listKey="forecasts" />
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold text-ink">Scheduled forecast</h1>
          <p className="text-sm text-muted">
            Planned production for each month, taken from the production log, plus any forecast still entered by hand.
            Stock and purchase orders are not changed.
          </p>
        </div>
        <PrintButton label="Print" />
      </header>

      <ForecastNav current="month" />

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
        <StatTile label="Planned runs" value={fmtQty(runCount)} hint="inside the next six months" />
        <StatTile label="Forecasts" value={fmtQty(inHorizon)} hint="added on top of the runs" />
        <StatTile label="Months filled" value={`${filled} of 6`} />
      </div>

      <p className="text-sm text-ink-2">
        A finished run is the products to build that month. The stock projection demands what sits one level under
        them, and a board counts as one unit. An SMD run builds those boards: they count as incoming supply in that
        month, and the projection demands the board&rsquo;s parts. Each line is labelled with its run number or its
        forecast number. Finished-goods quantities are on{" "}
        <Link href="/forecast/products" className="font-medium text-brand hover:opacity-80">
          Finished goods
        </Link>
        , and the running shortfall for each part is on{" "}
        <Link href="/forecast/components" className="font-medium text-brand hover:opacity-80">
          Components
        </Link>
        . A planned run with no date is listed below and left out, rather than assumed to be this month.
      </p>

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
          actions={<span className="text-xs text-muted">{monthSummary(month.runs.length, month.forecasts.length)}</span>}
        >
          {month.runs.length === 0 && month.forecasts.length === 0 ? (
            <EmptyState
              title="Nothing planned."
              hint="A planned production run dated this month shows here, and so does a forecast."
            />
          ) : (
            <>
              {month.runs.map((run) => (
                <RunBlock key={run.id} run={run} />
              ))}
              {month.forecasts.map((forecast) => (
                <ForecastBlock key={forecast.id} forecast={forecast} />
              ))}
            </>
          )}
        </Card>
      ))}

      {outsideRuns.length > 0 && (
        <Card
          title="Planned runs outside the horizon"
          actions={<span className="text-xs text-muted">Not included in the stock projection</span>}
        >
          <p className="border-b px-4 py-3 text-sm text-ink-2">
            These runs are still planned, but the date is before this month or more than five months ahead. They stay
            on the production log. Change the planned date to bring one into the forecast.
          </p>
          {outsideRuns.map((run) => (
            <RunBlock key={run.id} run={run} when={run.label} />
          ))}
        </Card>
      )}

      {undatedRuns.length > 0 && (
        <Card
          title="Planned runs with no date"
          actions={<span className="text-xs text-muted">Not included in the stock projection</span>}
        >
          <p className="border-b px-4 py-3 text-sm text-ink-2">
            These runs have no planned date, so they are left out of the forecast. A missing date is not treated as
            this month. Set a date on the run to include it.
          </p>
          {undatedRuns.map((run) => (
            <RunBlock key={run.id} run={run} />
          ))}
        </Card>
      )}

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

function monthSummary(runs: number, forecasts: number): string {
  if (runs === 0 && forecasts === 0) return "Nothing planned";
  const parts: string[] = [];
  if (runs > 0) parts.push(`${runs} planned run${runs === 1 ? "" : "s"}`);
  if (forecasts > 0) parts.push(`${forecasts} forecast${forecasts === 1 ? "" : "s"}`);
  return parts.join(", ");
}

function RunBlock({ run, when }: { run: ScheduleRun; when?: string }) {
  const smd = run.kind === "SMD";
  return (
    <div data-mem-id={run.id} className="border-b last:border-0">
      <div className="flex flex-wrap items-baseline justify-between gap-2 px-4 pt-4">
        <div>
          <Link href={`/production/${run.id}`} className="font-medium text-ink hover:text-brand">
            {run.number}
          </Link>
          <Badge className="ml-2">{smd ? "SMD run" : "Finished run"}</Badge>
          {when && <span className="ml-2 text-xs text-muted">{when}</span>}
        </div>
      </div>
      {run.lines.length === 0 ? (
        <p className="px-4 py-4 text-sm text-muted">No lines on this run.</p>
      ) : (
        <ul className="px-4 py-3">
          {run.lines.map((line) => (
            <li key={line.itemId} className="py-1 text-sm text-ink">
              <Link href={`/products/${line.itemId}`} className="font-medium hover:text-brand">
                <span className="tnum font-semibold">
                  {fmtQty(line.qty)} × {line.partNumber}
                </span>
              </Link>
              <span className="ml-2 text-ink-2">{line.name}</span>
              <span className="ml-2 text-xs text-muted">{run.number}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function ForecastBlock({ forecast, when }: { forecast: ScheduleForecast; when?: string }) {
  return (
    <div data-mem-id={forecast.id} className="border-b last:border-0">
      <div className="flex flex-wrap items-baseline justify-between gap-2 px-4 pt-4">
        <div>
          <Link href={`/forecast/${forecast.id}`} className="font-medium text-ink hover:text-brand">
            {forecast.number}
          </Link>
          <Badge className="ml-2">Forecast</Badge>
          {when && <span className="ml-2 text-xs text-muted">{when}</span>}
          {forecast.note && <p className="max-w-xl text-sm text-ink-2">{forecast.note}</p>}
          {forecast.createdBy && <p className="text-xs text-muted">Entered by {forecast.createdBy}</p>}
        </div>
        <span className="text-xs text-muted">
          {forecast.parts.length} part{forecast.parts.length === 1 ? "" : "s"}
        </span>
      </div>
      {forecast.sources.length > 0 && (
        <ul className="px-4 pt-2">
          {forecast.sources.map((source) => (
            <li key={source.productId} className="py-1 text-sm text-ink">
              <Link href={`/products/${source.productId}`} className="font-medium hover:text-brand">
                <span className="tnum font-semibold">
                  {fmtQty(source.qty)} × {source.partNumber}
                </span>
              </Link>
              <span className="ml-2 text-ink-2">{source.name}</span>
              <span className="ml-2 text-xs text-muted">{forecast.number}</span>
            </li>
          ))}
        </ul>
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
            Where demand from planned runs and forecasts runs past what is on hand. The bold balance is the first
            month below zero.
          </p>
        </div>
        <PrintButton label="Print" />
      </header>

      <ForecastNav current="projection" />

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
        <StatTile label="Parts and boards" value={fmtQty(rows.length)} hint="with demand in the next six months" />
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
          plus boards from planned SMD runs dated this month or earlier, minus demand from this month through that
          column. Demand is everything one level under each planned finished run, the parts under each planned SMD
          run, and any parts still on a forecast. Purchase-order incoming has no date, so that quantity counts from
          the first month. An SMD board counts from the month its run is planned. Safety stock is not included. A
          planned run with no date is left out.
        </p>
        {rows.length === 0 ? (
          <EmptyState
            title="No demand in the next six months."
            hint="A planned run with a date in that window, or a forecast with parts, shows the balance here."
          />
        ) : (
          <ForecastProjection months={months} rows={rows} />
        )}
      </Card>
    </div>
  );
}

