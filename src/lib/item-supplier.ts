import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { isStockLine } from "@/lib/po-line";
import { toHomeCurrency } from "@/lib/po-create";

/**
 * Multi-supplier links for a part.
 *
 * Item.supplierId remains the primary supplier used for reorder grouping.
 * ItemSupplier holds every supplier the part can be, or has been, ordered from.
 *
 * A preview deployment can point at the live database before
 * sql/2026-12-22-item-suppliers.sql has been applied. Reads then fall back to
 * the primary supplier, and placing an order still succeeds — linking waits
 * until the table exists.
 */

export const ITEM_SUPPLIER_SCHEMA_MESSAGE =
  "Multiple suppliers per part are not available in this database yet. Apply sql/2026-12-22-item-suppliers.sql, then sql/2026-12-22-item-suppliers-backfill.sql, and reload this page.";

/** Statuses that mean the order was placed. Drafts and cancelled orders do not link. */
export const LINKABLE_PO_STATUSES = ["ORDERED", "PARTIAL", "RECEIVED"] as const;

type Db = Prisma.TransactionClient | typeof prisma;

export interface ItemSupplierRow {
  id: string;
  supplierId: string;
  supplierName: string;
  isPrimary: boolean;
  lastUnitCost: number | null;
  lastOrderedAt: Date | null;
}

export interface PoForSupplierLink {
  supplierId: string | null;
  status: string;
  orderedAt: Date | null;
  createdAt: Date;
  fxToHome: number;
  lines: { itemId: string | null; lineType?: string | null; unitCost: number }[];
}

const MODELS = new Set(["ItemSupplier"]);

function mentionsItemSupplier(model: string, table: string, message: string): boolean {
  if (MODELS.has(model)) return true;
  return /ItemSupplier/.test(table) || /ItemSupplier/.test(message);
}

function looksMissing(code: string, message: string): boolean {
  return (
    code === "P2021" ||
    code === "P2022" ||
    code === "42P01" ||
    /does not exist|undefined_table|42P01/i.test(message)
  );
}

/** True when Prisma or Postgres is reporting that ItemSupplier is absent. */
export function isMissingItemSupplierSchema(error: unknown): boolean {
  const seen = new Set<unknown>();
  const queue: unknown[] = [error];
  while (queue.length > 0) {
    const current = queue.shift();
    if (!current || typeof current !== "object" || seen.has(current)) continue;
    seen.add(current);
    const record = current as Record<string, unknown>;
    const code = typeof record.code === "string" ? record.code : "";
    const message = typeof record.message === "string" ? record.message : "";
    let model = "";
    let table = "";
    if (record.meta && typeof record.meta === "object") {
      const meta = record.meta as Record<string, unknown>;
      if (typeof meta.modelName === "string") model = meta.modelName;
      if (typeof meta.table === "string") table = meta.table;
      queue.push(record.meta);
    }
    if ("cause" in record) queue.push(record.cause);
    if (mentionsItemSupplier(model, table, message) && looksMissing(code, message)) return true;
  }
  return false;
}

/** A placed order with a supplier should link that supplier onto its stock parts. */
export function shouldLinkPoSuppliers(status: string, supplierId: string | null | undefined): boolean {
  return !!supplierId && (LINKABLE_PO_STATUSES as readonly string[]).includes(status);
}

async function withSchemaFallback<T>(run: () => Promise<T>, fallback: T): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (isMissingItemSupplierSchema(error)) return fallback;
    throw error;
  }
}

/** Align ItemSupplier.isPrimary with Item.supplierId. Does not remove other links. */
export async function syncPrimaryItemSupplier(
  itemId: string,
  supplierId: string | null,
  db: Db = prisma,
): Promise<void> {
  await withSchemaFallback(async () => {
    if (supplierId) {
      await db.itemSupplier.upsert({
        where: { itemId_supplierId: { itemId, supplierId } },
        create: { itemId, supplierId, isPrimary: true },
        update: { isPrimary: true },
      });
    }
    await db.itemSupplier.updateMany({
      where: supplierId ? { itemId, supplierId: { not: supplierId } } : { itemId },
      data: { isPrimary: false },
    });
  }, undefined);
}

/** Keep the join table in step after a bulk primary-supplier change. */
export async function syncPrimaryItemSuppliers(
  itemIds: string[],
  supplierId: string | null,
  db: Db = prisma,
): Promise<void> {
  for (const itemId of itemIds) {
    await syncPrimaryItemSupplier(itemId, supplierId, db);
  }
}

/**
 * Link one supplier to one part. Idempotent. Does not change an existing primary
 * supplier. When the part has no primary, this supplier becomes the primary.
 */
export async function linkItemSupplier(
  opts: {
    itemId: string;
    supplierId: string;
    lastUnitCost?: number | null;
    lastOrderedAt?: Date | null;
    makePrimaryIfNone?: boolean;
  },
  db: Db = prisma,
): Promise<void> {
  const { itemId, supplierId, lastUnitCost, lastOrderedAt, makePrimaryIfNone = true } = opts;
  await withSchemaFallback(async () => {
    const item = await db.item.findUnique({ where: { id: itemId }, select: { supplierId: true } });
    if (!item) return;

    const existing = await db.itemSupplier.findUnique({
      where: { itemId_supplierId: { itemId, supplierId } },
      select: { id: true, lastOrderedAt: true },
    });

    const newer =
      lastOrderedAt != null &&
      (existing?.lastOrderedAt == null || lastOrderedAt.getTime() >= existing.lastOrderedAt.getTime());

    if (existing) {
      if (newer) {
        await db.itemSupplier.update({
          where: { id: existing.id },
          data: {
            lastUnitCost: lastUnitCost ?? undefined,
            lastOrderedAt,
          },
        });
      }
    } else {
      await db.itemSupplier.create({
        data: {
          itemId,
          supplierId,
          isPrimary: item.supplierId === supplierId,
          lastUnitCost: lastUnitCost ?? null,
          lastOrderedAt: lastOrderedAt ?? null,
        },
      });
    }

    if (makePrimaryIfNone && item.supplierId == null) {
      await db.item.update({ where: { id: itemId }, data: { supplierId } });
      await db.itemSupplier.updateMany({ where: { itemId }, data: { isPrimary: false } });
      await db.itemSupplier.update({
        where: { itemId_supplierId: { itemId, supplierId } },
        data: { isPrimary: true },
      });
    } else if (item.supplierId === supplierId) {
      await db.itemSupplier.update({
        where: { itemId_supplierId: { itemId, supplierId } },
        data: { isPrimary: true },
      });
    }
  }, undefined);
}

/**
 * When a purchase order is placed, link its supplier to every stock part on it.
 * Idempotent. Leaves an existing primary supplier alone; fills a blank one.
 */
export async function linkOrderedPoSuppliers(po: PoForSupplierLink, db: Db = prisma): Promise<void> {
  if (!shouldLinkPoSuppliers(po.status, po.supplierId) || !po.supplierId) return;
  const supplierId = po.supplierId;
  const orderedAt = po.orderedAt ?? po.createdAt;
  const seen = new Set<string>();

  for (const line of po.lines) {
    if (!isStockLine(line) || seen.has(line.itemId)) continue;
    seen.add(line.itemId);
    await linkItemSupplier(
      {
        itemId: line.itemId,
        supplierId,
        lastUnitCost: toHomeCurrency(line.unitCost, po.fxToHome),
        lastOrderedAt: orderedAt,
        makePrimaryIfNone: true,
      },
      db,
    );
  }
}

/** Load a placed order and link its supplier. No-op for drafts, cancelled orders, or no supplier. */
export async function linkOrderedPoById(poId: string, db: Db = prisma): Promise<void> {
  const po = await db.purchaseOrder.findUnique({
    where: { id: poId },
    select: {
      supplierId: true,
      status: true,
      orderedAt: true,
      createdAt: true,
      fxToHome: true,
      lines: { select: { itemId: true, lineType: true, unitCost: true } },
    },
  });
  if (!po) return;
  await linkOrderedPoSuppliers(po, db);
}

export async function loadItemSuppliers(itemId: string): Promise<{
  rows: ItemSupplierRow[];
  schemaMissing: boolean;
}> {
  try {
    const rows = await prisma.itemSupplier.findMany({
      where: { itemId },
      include: { supplier: { select: { name: true } } },
      orderBy: [{ isPrimary: "desc" }, { supplier: { name: "asc" } }],
    });
    return {
      schemaMissing: false,
      rows: rows.map((row) => ({
        id: row.id,
        supplierId: row.supplierId,
        supplierName: row.supplier.name,
        isPrimary: row.isPrimary,
        lastUnitCost: row.lastUnitCost,
        lastOrderedAt: row.lastOrderedAt,
      })),
    };
  } catch (error) {
    if (isMissingItemSupplierSchema(error)) return { rows: [], schemaMissing: true };
    throw error;
  }
}

/** Distinct parts linked to each supplier. Falls back to primary-supplier counts. */
export async function countPartsBySupplier(): Promise<Map<string, number> | null> {
  try {
    const grouped = await prisma.itemSupplier.groupBy({
      by: ["supplierId"],
      _count: { itemId: true },
    });
    return new Map(grouped.map((row) => [row.supplierId, row._count.itemId]));
  } catch (error) {
    if (isMissingItemSupplierSchema(error)) return null;
    throw error;
  }
}
