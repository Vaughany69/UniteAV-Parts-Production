"use client";

import { useActionState } from "react";
import { addItemSupplier, makePrimaryItemSupplier, removeItemSupplier } from "@/lib/item-supplier-actions";
import type { ActionResult } from "@/lib/actions";
import { btnPrimary, input } from "@/components/ui";
import { fmtCost, fmtDate } from "@/lib/format";

export interface PartSupplierRow {
  id: string;
  supplierId: string;
  supplierName: string;
  isPrimary: boolean;
  lastUnitCost: number | null;
  lastOrderedAt: Date | string | null;
}

/**
 * Every supplier linked to one part. The primary is also the Planning supplier
 * used for reorder grouping. Extra suppliers stay listed after a purchase order
 * is placed with them.
 */
export function PartSuppliers({
  itemId,
  rows,
  suppliers,
  currency,
  canEdit,
  schemaMissing,
}: {
  itemId: string;
  rows: PartSupplierRow[];
  suppliers: { id: string; name: string }[];
  currency: string;
  canEdit: boolean;
  schemaMissing: boolean;
}) {
  const linked = new Set(rows.map((row) => row.supplierId));
  const available = suppliers.filter((s) => !linked.has(s.id));

  if (schemaMissing) {
    return (
      <p className="px-4 py-3 text-sm text-muted">
        Multiple suppliers per part are not in this database yet. The primary supplier in Planning is unchanged.
      </p>
    );
  }

  return (
    <div>
      {rows.length === 0 ? (
        <p className="px-4 py-3 text-sm text-muted">No suppliers linked yet.</p>
      ) : (
        <ul className="divide-y">
          {rows.map((row) => (
            <li key={row.id} className="flex flex-wrap items-start justify-between gap-3 px-4 py-3 text-sm">
              <div>
                <div className="font-medium text-ink">
                  {row.supplierName}
                  {row.isPrimary && <span className="ml-2 text-xs font-normal text-muted">Primary</span>}
                </div>
                <div className="mt-0.5 text-xs text-muted">
                  {row.lastOrderedAt
                    ? `Last ordered ${fmtDate(row.lastOrderedAt)}${
                        row.lastUnitCost != null ? ` · ${fmtCost(row.lastUnitCost, currency)}` : ""
                      }`
                    : "Not ordered yet"}
                </div>
              </div>
              {canEdit && (
                <div className="no-print flex flex-wrap items-center gap-2">
                  {!row.isPrimary && <MakePrimary itemId={itemId} supplierId={row.supplierId} />}
                  {!row.isPrimary && <RemoveSupplier itemId={itemId} supplierId={row.supplierId} name={row.supplierName} />}
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
      {canEdit && available.length > 0 && <AddSupplier itemId={itemId} suppliers={available} />}
    </div>
  );
}

function AddSupplier({ itemId, suppliers }: { itemId: string; suppliers: { id: string; name: string }[] }) {
  const [state, action, pending] = useActionState<ActionResult | null, FormData>(addItemSupplier, null);
  return (
    <form action={action} autoComplete="off" className="no-print space-y-2 border-t px-4 py-3">
      <input type="hidden" name="itemId" value={itemId} />
      <label className="block">
        <span className="mb-1 block text-xs font-medium text-ink-2">Add supplier</span>
        <select className={input} name="supplierId" defaultValue="" required>
          <option value="">— Choose a supplier —</option>
          {suppliers.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name}
            </option>
          ))}
        </select>
      </label>
      <button className={btnPrimary} disabled={pending}>
        {pending ? "Working…" : "Add supplier"}
      </button>
      {state && state.ok === false && <p className="text-sm text-critical">{state.error}</p>}
      {state && state.ok === true && <p className="text-sm text-good">{state.message ?? "Done."}</p>}
    </form>
  );
}

function MakePrimary({ itemId, supplierId }: { itemId: string; supplierId: string }) {
  const [state, action, pending] = useActionState<ActionResult | null, FormData>(makePrimaryItemSupplier, null);
  return (
    <form action={action}>
      <input type="hidden" name="itemId" value={itemId} />
      <input type="hidden" name="supplierId" value={supplierId} />
      <button className="text-xs text-muted hover:text-brand" disabled={pending}>
        {pending ? "Working…" : "Make primary"}
      </button>
      {state && state.ok === false && <p className="text-xs text-critical">{state.error}</p>}
    </form>
  );
}

function RemoveSupplier({ itemId, supplierId, name }: { itemId: string; supplierId: string; name: string }) {
  const [state, action, pending] = useActionState<ActionResult | null, FormData>(removeItemSupplier, null);
  return (
    <form
      action={action}
      onSubmit={(e) => {
        if (!confirm(`Remove ${name} from this part?`)) e.preventDefault();
      }}
    >
      <input type="hidden" name="itemId" value={itemId} />
      <input type="hidden" name="supplierId" value={supplierId} />
      <button className="text-xs text-muted hover:text-critical" disabled={pending}>
        {pending ? "Working…" : "Remove"}
      </button>
      {state && state.ok === false && <p className="text-xs text-critical">{state.error}</p>}
    </form>
  );
}
