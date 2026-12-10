"use client";

import { useActionState, useState } from "react";
import Link from "next/link";
import {
  addForecastPart,
  addForecastProduct,
  createForecast,
  removeForecastProduct,
  updateForecastHeader,
  updateForecastLines,
  updateForecastProduct,
} from "@/lib/forecast/actions";
import type {
  ForecastLineView,
  ForecastResult,
  ForecastSourceView,
  MonthChoice,
  PartChoice,
  ProductChoice,
} from "@/lib/forecast/types";
import { btnPrimary, input } from "@/components/ui";

function Result({ state }: { state: ForecastResult | null }) {
  if (!state) return null;
  if (state.ok) return <p className="text-sm text-good">{state.message ?? "Done."}</p>;
  return <p className="text-sm text-critical">{state.error}</p>;
}

export function CreateForecastForm({ months }: { months: MonthChoice[] }) {
  const [state, formAction, pending] = useActionState(createForecast, null);
  return (
    <form action={formAction} className="space-y-3 p-4">
      <div className="flex flex-wrap items-end gap-3">
        <label className="block">
          <span className="mb-1 block text-xs font-medium text-ink-2">Month</span>
          <select className={`${input} w-52`} name="month" required defaultValue={months[0]?.value ?? ""}>
            {months.map((month) => (
              <option key={month.value} value={month.value}>
                {month.label}
              </option>
            ))}
          </select>
        </label>
        <label className="block min-w-48 flex-1">
          <span className="mb-1 block text-xs font-medium text-ink-2">Note (optional)</span>
          <input className={input} name="note" placeholder="Customer order, batch…" maxLength={500} />
        </label>
        <button className={btnPrimary} disabled={pending}>
          {pending ? "Working…" : "Create forecast"}
        </button>
      </div>
      <Result state={state} />
      <p className="text-xs text-muted">
        Creates an empty forecast. Add parts, or a product whose BOM is exploded, on the next screen. Nothing is
        taken out of stock.
      </p>
    </form>
  );
}

export function ForecastHeaderForm({
  forecastId,
  monthValue,
  note,
  months,
}: {
  forecastId: string;
  monthValue: string;
  note: string | null;
  months: MonthChoice[];
}) {
  const [state, formAction, pending] = useActionState(updateForecastHeader, null);
  return (
    <form action={formAction} className="space-y-3 p-4">
      <input type="hidden" name="forecastId" value={forecastId} />
      <div className="flex flex-wrap items-end gap-3">
        <label className="block">
          <span className="mb-1 block text-xs font-medium text-ink-2">Month</span>
          <select key={monthValue} className={`${input} w-64`} name="month" required defaultValue={monthValue}>
            {months.map((month) => (
              <option key={month.value} value={month.value}>
                {month.label}
              </option>
            ))}
          </select>
        </label>
        <label className="block min-w-48 flex-1">
          <span className="mb-1 block text-xs font-medium text-ink-2">Note</span>
          <input key={note ?? ""} className={input} name="note" defaultValue={note ?? ""} maxLength={500} />
        </label>
        <button className={btnPrimary} disabled={pending}>
          {pending ? "Working…" : "Save"}
        </button>
      </div>
      <Result state={state} />
    </form>
  );
}

export function AddProductForm({ forecastId, products }: { forecastId: string; products: ProductChoice[] }) {
  const [state, formAction, pending] = useActionState(addForecastProduct, null);
  if (products.length === 0) {
    return (
      <p className="px-4 py-4 text-sm text-muted">
        No product or SMD board has a bill of materials yet. Import a BOM, or add parts directly.
      </p>
    );
  }
  const groups = ["Products", "SMD boards"] as const;
  return (
    <form action={formAction} className="space-y-3 p-4">
      <input type="hidden" name="forecastId" value={forecastId} />
      <div className="flex flex-wrap items-end gap-3">
        <label className="block min-w-56 flex-1">
          <span className="mb-1 block text-xs font-medium text-ink-2">Product or SMD board</span>
          <select className={input} name="productItemId" required defaultValue="">
            <option value="" disabled>
              Choose…
            </option>
            {groups.map((group) => {
              const items = products.filter((product) => product.group === group);
              if (items.length === 0) return null;
              return (
                <optgroup key={group} label={group}>
                  {items.map((product) => (
                    <option key={product.id} value={product.id}>
                      {product.name} ({product.partNumber})
                    </option>
                  ))}
                </optgroup>
              );
            })}
          </select>
        </label>
        <label className="block">
          <span className="mb-1 block text-xs font-medium text-ink-2">Quantity</span>
          <input
            className={`${input} w-28 text-right`}
            name="qty"
            type="number"
            min="0"
            step="any"
            inputMode="decimal"
            defaultValue={1}
            required
          />
        </label>
        <button className={btnPrimary} disabled={pending}>
          {pending ? "Working…" : "Add from BOM"}
        </button>
      </div>
      <Result state={state} />
      <p className="text-xs text-muted">
        Walks the current bill of materials down to leaf parts and adds those quantities. Adding the same product
        again increases its quantity and rebuilds its parts. Parts you typed in are left alone.
      </p>
    </form>
  );
}

export function SourceEditor({ forecastId, source }: { forecastId: string; source: ForecastSourceView }) {
  return (
    <div className="border-b last:border-0">
      <div className="flex flex-wrap items-start justify-between gap-3 px-4 pt-4">
        <div>
          <Link href={`/products/${source.productId}`} className="font-medium text-ink hover:text-brand">
            {source.name}
          </Link>
          <div className="text-xs text-muted">{source.partNumber}</div>
        </div>
        <RemoveProductButton forecastId={forecastId} sourceId={source.id} name={source.name} />
      </div>
      <RebuildForm forecastId={forecastId} source={source} />
      {source.lines.length === 0 ? (
        <p className="px-4 pb-4 text-sm text-muted">No parts stored for this product. Rebuild to copy the BOM.</p>
      ) : (
        <LinesForm
          forecastId={forecastId}
          lines={source.lines}
          hint="Set a quantity to 0 to drop that part. Rebuild puts the current BOM quantities back. Stock is not changed."
        />
      )}
    </div>
  );
}

function RebuildForm({ forecastId, source }: { forecastId: string; source: ForecastSourceView }) {
  const [state, formAction, pending] = useActionState(updateForecastProduct, null);
  return (
    <form action={formAction} className="space-y-2 px-4 py-3">
      <input type="hidden" name="forecastId" value={forecastId} />
      <input type="hidden" name="sourceId" value={source.id} />
      <div className="flex flex-wrap items-end gap-3">
        <label className="block">
          <span className="mb-1 block text-xs font-medium text-ink-2">Quantity to build</span>
          <input
            key={source.qty}
            className={`${input} w-28 text-right`}
            name="qty"
            type="number"
            min="0"
            step="any"
            inputMode="decimal"
            defaultValue={source.qty}
            required
            aria-label={`Quantity of ${source.name}`}
          />
        </label>
        <button className={btnPrimary} disabled={pending}>
          {pending ? "Working…" : "Rebuild parts from BOM"}
        </button>
      </div>
      <p className="text-xs text-muted">
        Replaces the parts this product added. Parts entered directly on the forecast stay as they are.
      </p>
      <Result state={state} />
    </form>
  );
}

function RemoveProductButton({
  forecastId,
  sourceId,
  name,
}: {
  forecastId: string;
  sourceId: string;
  name: string;
}) {
  const [armed, setArmed] = useState(false);
  const [state, formAction, pending] = useActionState(removeForecastProduct, null);
  if (!armed) {
    return (
      <span className="no-print">
        <button
          type="button"
          onClick={() => setArmed(true)}
          className="text-xs font-medium text-ink-2 hover:text-critical"
        >
          Remove product
        </button>
        <Result state={state} />
      </span>
    );
  }
  return (
    <form action={formAction} className="no-print flex flex-wrap items-center gap-2">
      <input type="hidden" name="forecastId" value={forecastId} />
      <input type="hidden" name="sourceId" value={sourceId} />
      <span className="text-xs text-muted">Remove {name} and its parts?</span>
      <button className="text-xs font-semibold text-critical disabled:opacity-50" disabled={pending}>
        {pending ? "Removing…" : "Yes, remove"}
      </button>
      <button type="button" onClick={() => setArmed(false)} className="text-xs text-muted hover:text-ink">
        Cancel
      </button>
      <Result state={state} />
    </form>
  );
}

export function LinesForm({
  forecastId,
  lines,
  hint,
}: {
  forecastId: string;
  lines: ForecastLineView[];
  hint: string;
}) {
  const [state, formAction, pending] = useActionState(updateForecastLines, null);
  return (
    <form action={formAction} className="space-y-3">
      <input type="hidden" name="forecastId" value={forecastId} />
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b text-left text-xs uppercase tracking-wide text-muted">
              <th className="px-4 py-2 font-medium">Part</th>
              <th className="px-4 py-2 text-right font-medium">Quantity</th>
            </tr>
          </thead>
          <tbody>
            {lines.map((line) => (
              <tr key={line.id} className="border-b last:border-0">
                <td className="px-4 py-2">
                  <Link href={`/parts/${line.itemId}`} className="font-medium text-ink hover:text-brand">
                    {line.partNumber}
                  </Link>
                  <div className="max-w-xs truncate text-xs text-muted">{line.name}</div>
                </td>
                <td className="px-4 py-2 text-right">
                  <input
                    key={`${line.id}:${line.qty}`}
                    className={`${input} ml-auto w-28 text-right`}
                    name={`qty_${line.id}`}
                    type="number"
                    min="0"
                    step="any"
                    inputMode="decimal"
                    defaultValue={line.qty}
                    aria-label={`Quantity of ${line.partNumber}`}
                    required
                  />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="flex flex-wrap items-center gap-3 px-4 pb-4">
        <button className={btnPrimary} disabled={pending}>
          {pending ? "Working…" : "Save quantities"}
        </button>
        <p className="text-xs text-muted">{hint}</p>
      </div>
      <div className="px-4 pb-4">
        <Result state={state} />
      </div>
    </form>
  );
}

export function AddPartForm({ forecastId, parts }: { forecastId: string; parts: PartChoice[] }) {
  const [state, formAction, pending] = useActionState(addForecastPart, null);
  const listId = `forecast-parts-${forecastId}`;
  if (parts.length === 0) {
    return <p className="px-4 py-4 text-sm text-muted">No active parts in the catalogue yet.</p>;
  }
  return (
    <form action={formAction} className="space-y-3 p-4">
      <input type="hidden" name="forecastId" value={forecastId} />
      <div className="flex flex-wrap items-end gap-3">
        <label className="block min-w-56 flex-1">
          <span className="mb-1 block text-xs font-medium text-ink-2">Part number</span>
          <input
            className={input}
            name="partNumber"
            list={listId}
            placeholder="CAPS-00085"
            required
            autoComplete="off"
          />
          <datalist id={listId}>
            {parts.map((part) => (
              <option key={part.partNumber} value={part.partNumber}>
                {part.name}
              </option>
            ))}
          </datalist>
        </label>
        <label className="block">
          <span className="mb-1 block text-xs font-medium text-ink-2">Quantity</span>
          <input
            className={`${input} w-28 text-right`}
            name="qty"
            type="number"
            min="0"
            step="any"
            inputMode="decimal"
            defaultValue={1}
            required
          />
        </label>
        <button className={btnPrimary} disabled={pending}>
          {pending ? "Working…" : "Add part"}
        </button>
      </div>
      <Result state={state} />
      <p className="text-xs text-muted">
        Adds this part as-is. It is not exploded. Adding it again increases the quantity already entered directly.
      </p>
    </form>
  );
}
