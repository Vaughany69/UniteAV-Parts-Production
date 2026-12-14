"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { fmtQty } from "@/lib/format";
import { input } from "@/components/ui";
import { shortfallQty } from "@/lib/forecast/project";
import type { ProjectionRow } from "@/lib/forecast/types";

/**
 * Shortfall by month for parts and boards. Covered rows are hidden until the
 * box is cleared. The stock projection still lists every row, covered or not.
 */
export function ComponentShortfalls({
  months,
  rows,
}: {
  months: { key: string; label: string }[];
  rows: ProjectionRow[];
}) {
  const [query, setQuery] = useState("");
  const [shortsOnly, setShortsOnly] = useState(true);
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
          <input type="checkbox" checked={shortsOnly} onChange={(event) => setShortsOnly(event.target.checked)} />
          Only parts with a shortfall
        </label>
        <p className="pb-2 text-xs text-muted">
          Showing {shown.length} of {rows.length}
        </p>
      </div>

      {shown.length === 0 ? (
        <p className="px-4 py-8 text-center text-sm text-muted">No parts match.</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-sm" aria-label="Component shortfall by month. The figure is how far the running balance is below zero.">
            <thead>
              <tr className="border-b text-left text-xs uppercase tracking-wide text-muted">
                <th className="px-4 py-2 font-medium">Part</th>
                <th className="px-4 py-2 text-right font-medium">On hand</th>
                <th
                  className="px-4 py-2 text-right font-medium"
                  title="Still to arrive on sent purchase orders (ordered or partial). Not dated, so it counts from the first month."
                >
                  Incoming
                </th>
                <th className="px-4 py-2 font-medium" title="Run number or forecast number that demands this part.">
                  From
                </th>
                {months.map((month) => (
                  <th key={month.key} className="px-3 py-2 text-right font-medium" title="Running shortfall at the end of this month.">
                    {month.label}
                  </th>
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
                  <td className="px-4 py-2 text-xs text-ink-2">{row.sources.length === 0 ? "—" : row.sources.join(", ")}</td>
                  {months.map((month, index) => {
                    const gap = shortfallQty(row.balance[index] ?? 0);
                    return (
                      <td key={month.key} className="px-3 py-2 text-right tnum">
                        {gap > 0 ? <span className="font-semibold text-critical">{fmtQty(gap)}</span> : "—"}
                      </td>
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
