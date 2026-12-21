/**
 * Write Item.unitCost from the latest purchase-order line.
 *
 * Call this only when a purchase order or one of its lines has just been
 * created, had its price, order date, or currency changed, or been deleted.
 * Loading a page must not call it: that would reprice every part that already
 * has an order, and that backfill is deliberately not done here.
 *
 * There is no purchase-order import. The creators are the reorder draft, the
 * blank order's "add line" action, the auto-order sweep, and a production
 * run's shortfall. The editors are line prices, supplier/currency, mark
 * ordered, return to draft, remove line, and delete order. Each of those
 * calls into this file.
 */

import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { SUPPLIER_GONE } from "@/lib/price-supplier";
import { writeItemCost } from "@/lib/pricing";
import { isStockLine } from "@/lib/po-line";
import {
  planCostUpdates,
  unreliableCostNote,
  type CostLine,
  type CostUpdate,
} from "@/lib/po-item-cost";

const lineSelect = {
  id: true,
  itemId: true,
  lineType: true,
  unitCost: true,
  purchaseOrder: {
    select: {
      id: true,
      poNumber: true,
      status: true,
      orderedAt: true,
      createdAt: true,
      currency: true,
      fxToHome: true,
      supplierId: true,
    },
  },
} as const;

type LineRow = {
  id: string;
  itemId: string | null;
  lineType: string;
  unitCost: number;
  purchaseOrder: {
    id: string;
    poNumber: string;
    status: string;
    orderedAt: Date | null;
    createdAt: Date;
    currency: string;
    fxToHome: number;
    supplierId: string | null;
  };
};

function toCostLine(row: LineRow & { itemId: string }): CostLine {
  const po = row.purchaseOrder;
  return {
    itemId: row.itemId,
    lineId: row.id,
    unitCost: row.unitCost,
    poId: po.id,
    poNumber: po.poNumber,
    status: po.status,
    orderedAt: po.orderedAt,
    createdAt: po.createdAt,
    currency: po.currency,
    fxToHome: po.fxToHome,
    supplierId: po.supplierId,
  };
}

function uniqueIds(ids: string[]): string[] {
  return [...new Set(ids.map((id) => id.trim()).filter((id) => id !== ""))];
}

/**
 * Home currency the part cost is stored in.
 *
 * The settings row is the source. AUD is the column default used when that
 * row has not been created yet — it is not an exchange rate.
 */
export async function homeCurrency(): Promise<string> {
  const row = await prisma.settings.findUnique({ where: { id: 1 }, select: { currency: true } });
  const currency = row?.currency?.trim();
  return currency ? currency : "AUD";
}

export interface CostPreview {
  ok: true;
  updates: CostUpdate[];
  note: string | null;
}

export type CostSyncResult = CostPreview | { ok: false; error: string };

/**
 * Decide the cost updates for `itemIds` as the lines will stand after `adjust`.
 *
 * `adjust` sees the lines stored now and returns the lines that should count.
 * Delete drops rows. A price edit replaces `unitCost`. A new line is appended.
 * An order-date change replaces `orderedAt`. Nothing is written.
 */
export async function previewItemCostSync(
  itemIds: string[],
  adjust: (lines: CostLine[]) => CostLine[] = (lines) => lines,
): Promise<CostSyncResult> {
  const ids = uniqueIds(itemIds);
  if (ids.length === 0) return { ok: true, updates: [], note: null };

  const home = await homeCurrency();
  const [rows, items] = await Promise.all([
    prisma.purchaseOrderLine.findMany({
      where: { itemId: { in: ids }, lineType: "STOCK" },
      select: lineSelect,
    }),
    prisma.item.findMany({ where: { id: { in: ids } }, select: { id: true, unitCost: true } }),
  ]);
  const current = new Map(items.map((item) => [item.id, item.unitCost]));
  const planned = planCostUpdates(
    ids.filter((id) => current.has(id)),
    adjust(rows.flatMap((row) => (isStockLine(row) ? [toCostLine(row)] : []))),
    current,
    home,
  );
  if (!planned.ok) return planned;

  for (const supplierId of [...new Set(planned.updates.map((update) => update.supplierId))]) {
    const supplier = await prisma.supplier.findUnique({ where: { id: supplierId }, select: { id: true } });
    if (!supplier) return { ok: false, error: SUPPLIER_GONE };
  }

  return { ok: true, updates: planned.updates, note: unreliableCostNote(planned.unreliablePoNumbers, home) };
}

const writeOptions = { timeout: 60000, maxWait: 20000 } as const;

export async function commitCostUpdates(updates: CostUpdate[], userId?: string | null): Promise<void> {
  if (updates.length === 0) return;
  await prisma.$transaction(async (tx) => {
    for (const update of updates) {
      await writeItemCost(tx, update.itemId, update.homeCost, update.poNumber, userId ?? null, update.supplierId);
    }
  }, writeOptions);
}

/**
 * Run `run` and the cost writes in one transaction, so a deleted order cannot
 * commit while the part cost that should have followed it does not.
 */
export async function withItemCostUpdates(
  updates: CostUpdate[],
  userId: string | null | undefined,
  run: (tx: Prisma.TransactionClient) => Promise<void>,
): Promise<void> {
  await prisma.$transaction(async (tx) => {
    await run(tx);
    for (const update of updates) {
      await writeItemCost(tx, update.itemId, update.homeCost, update.poNumber, userId ?? null, update.supplierId);
    }
  }, writeOptions);
}

/** Recompute from the lines as they stand now. Used after a create, once the rows exist. */
export async function syncItemCostsFromLatestPo(
  itemIds: string[],
  userId?: string | null,
): Promise<{ ok: true; note: string | null } | { ok: false; error: string }> {
  const preview = await previewItemCostSync(itemIds);
  if (!preview.ok) return preview;
  await commitCostUpdates(preview.updates, userId);
  return { ok: true, note: preview.note };
}
