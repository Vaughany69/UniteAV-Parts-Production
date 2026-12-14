"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { fmtQty } from "@/lib/format";
import { input } from "@/components/ui";
import type { ProjectionRow } from "@/lib/forecast/types";

/**
 * Filterable stock projection. The numbers are computed on the server; this only
 * hides rows. Printing uses whatever filter is on screen, and starts unfiltered.
 */
export function ForecastProjection({
  months,
  rows,
}: {
  months: { key: string; label: string }[];
  rows: ProjectionRow[];
}) {
  const [query, setQuery] = useState("");
  const [shortsOnly, setShortsOnly] = useState(false);
  const q = query.trim().toLowerCase();

  const shown = useMemo(
    () =>
      rows.filter((row) => {
        if (shortsOnly && row.firstShortMonth === null) return false;
        if (!q) return true;
        return row.partNumber.toLowerCase().includes(q) || row.name.toLowerCase().includes(q);
      }),
    [rows, q, shortsOnly],
  );

  return (
    <div className="space-y-3">
      <div className="no-print flex flex-wrap items-end gap-3 px-4 pt-4">
        <label className="block min-w-48 flex-1">
          <span className="mb-1 block text-xs font-medium text-ink-2">Find a part</span>
          <input
            className={input}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Part number or name"
            type="search"
          />
        </label>
        <label className="flex items-center gap-2 pb-2 text-sm text-ink-2">
          <input
            type="checkbox"
            checked={shortsOnly}
            onChange={(event) => setShortsOnly(event.target.checked)}
          />
          Only parts that go short
        </label>
        <p className="pb-2 text-xs text-muted">
          Showing {shown.length} of {rows.length}
        </p>
      </div>

      {shown.length === 0 ? (
        <p className="px-4 py-8 text-center text-sm text-muted">No parts match.</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-sm" aria-label="Forecast demand and projected balance. Bold is the first month below zero.">
            <thead>
              <tr className="border-b text-left text-xs uppercase tracking-wide text-muted">
                <th className="px-4 py-2 font-medium" rowSpan={2}>
                  Part
                </th>
                <th className="px-4 py-2 text-right font-medium" rowSpan={2}>
                  On hand
                </th>
                <th
                  className="px-4 py-2 text-right font-medium"
                  rowSpan={2}
                  title="Still to arrive on sent purchase orders (ordered or partial). Not dated."
                >
                  Incoming
                </th>
                <th className="px-4 py-2 font-medium" rowSpan={2} title="Run number or forecast number that demands this part.">
                  From
                </th>
                <th className="px-4 py-2 font-medium" rowSpan={2}>
                  First short
                </th>
                {months.map((month) => (
                  <th key={month.key} className="px-4 py-2 text-center font-medium" colSpan={2}>
                    {month.label}
                  </th>
                ))}
              </tr>
              <tr className="border-b text-right text-xs uppercase tracking-wide text-muted">
                {months.map((month) => (
                  <MonthHeads key={month.key} />
                ))}
              </tr>
            </thead>
            <tbody>
              {shown.map((row) => (
                <tr key={row.itemId} className="border-b last:border-0 hover:bg-surface-2">
                  <td className="px-4 py-2">
                    <Link href={`/parts/${row.itemId}`} className="font-medium text-ink hover:text-brand">
                      {row.partNumber}
                    </Link>
                    <div className="max-w-xs truncate text-xs text-muted">{row.name}</div>
                  </td>
                  <td className={`px-4 py-2 text-right tnum ${row.onHand < 0 ? "text-critical" : ""}`}>
                    {fmtQty(row.onHand)}
                  </td>
                  <td className="px-4 py-2 text-right tnum">
                    {row.incoming > 0 ? <span className="font-medium text-brand">{fmtQty(row.incoming)}</span> : "—"}
                  </td>
                  <td className="px-4 py-2 text-xs text-ink-2">
                    {row.sources.length === 0 ? "—" : row.sources.join(", ")}
                  </td>
                  <td className="px-4 py-2 text-xs">
                    {row.firstShortMonth === null ? (
                      <span className="font-medium text-good">Covered</span>
                    ) : (
                      <span className="font-medium text-critical">{months[row.firstShortMonth]?.label}</span>
                    )}
                  </td>
                  {months.map((month, index) => {
                    const demand = row.demand[index] ?? 0;
                    const built = row.built[index] ?? 0;
                    const balance = row.balance[index] ?? 0;
                    const first = row.firstShortMonth === index;
                    const negative = row.firstShortMonth !== null && index >= row.firstShortMonth;
                    const from = row.builtFrom[index] ?? [];
                    return (
                      <BalanceCells
                        key={month.key}
                        demand={demand}
                        built={built}
                        builtFrom={from}
                        balance={balance}
                        first={first}
                        negative={negative}
                      />
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

function MonthHeads() {
  return (
    <>
      <th className="px-3 py-1 font-medium" title="Demand this month from planned runs and forecasts.">
        Demand
      </th>
      <th
        className="px-3 py-1 font-medium"
        title="On hand, plus purchase orders, plus SMD boards planned this month or earlier, minus demand from the current month through this one."
      >
        Balance
      </th>
    </>
  );
}

function BalanceCells({
  demand,
  built,
  builtFrom,
  balance,
  first,
  negative,
}: {
  demand: number;
  built: number;
  builtFrom: string[];
  balance: number;
  first: boolean;
  negative: boolean;
}) {
  const builtTitle = builtFrom.length > 0 ? `Built by ${builtFrom.join(", ")}` : "Planned SMD run";
  return (
    <>
      <td className="px-3 py-2 text-right tnum">
        {demand > 0 ? fmtQty(demand) : "—"}
        {built > 0 && (
          <div className="text-xs font-medium text-brand" title={builtTitle}>
            +{fmtQty(built)} built
          </div>
        )}
      </td>
      <td
        className={`px-3 py-2 text-right tnum ${negative ? "text-critical" : ""} ${first ? "font-semibold" : ""}`}
        title={first ? "First month below zero" : undefined}
      >
        {fmtQty(balance)}
      </td>
    </>
  );
}
