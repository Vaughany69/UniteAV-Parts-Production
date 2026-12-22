/**
 * Multi-supplier linking against a throwaway local database.
 *
 * Refuses any DATABASE_URL that is not localhost, so this cannot touch a hosted
 * database. Creates its own suppliers, parts, and orders, then deletes them.
 *
 *   npx tsx scripts/verify-item-supplier-db.ts
 */
import { execFileSync } from "child_process";
import { resolve } from "path";
import { prisma } from "@/lib/prisma";
import { linkOrderedPoById, linkOrderedPoSuppliers } from "@/lib/item-supplier";

function assert(cond: boolean, msg: string) {
  if (!cond) throw new Error("ASSERT FAILED: " + msg);
  console.log("  ✓ " + msg);
}

function assertLocalDatabase() {
  const raw = process.env.DATABASE_URL ?? "";
  if (!raw) throw new Error("DATABASE_URL is not set. Point it at a throwaway local database.");
  let host = "";
  try {
    host = new URL(raw).hostname;
  } catch {
    throw new Error("DATABASE_URL is not a URL this script will use.");
  }
  const local = host === "localhost" || host === "127.0.0.1" || host === "::1";
  if (!local) throw new Error(`Refusing to run: database host "${host}" is not local.`);
}

function psqlEnv() {
  const parsed = new URL(process.env.DATABASE_URL!);
  return {
    ...process.env,
    PGHOST: parsed.hostname,
    PGPORT: parsed.port || "5432",
    PGUSER: decodeURIComponent(parsed.username),
    PGPASSWORD: decodeURIComponent(parsed.password),
    PGDATABASE: parsed.pathname.replace(/^\//, ""),
  };
}

function applySql(file: string) {
  execFileSync("psql", ["-v", "ON_ERROR_STOP=1", "-f", resolve(file)], {
    env: psqlEnv(),
    stdio: ["ignore", "pipe", "pipe"],
  });
}

async function main() {
  assertLocalDatabase();
  const stamp = Date.now();
  const supplierA = await prisma.supplier.create({ data: { name: `__TEST_SUP_A_${stamp}` } });
  const supplierB = await prisma.supplier.create({ data: { name: `__TEST_SUP_B_${stamp}` } });
  const assigned = await prisma.item.create({
    data: { partNumber: `__TEST_ASSIGNED_${stamp}`, name: "assigned", type: "PART", supplierId: supplierA.id },
  });
  const blank = await prisma.item.create({
    data: { partNumber: `__TEST_BLANK_${stamp}`, name: "blank", type: "PART" },
  });
  const multi = await prisma.item.create({
    data: { partNumber: `__TEST_MULTI_${stamp}`, name: "multi", type: "PART", supplierId: supplierA.id },
  });

  const createdPoIds: string[] = [];
  try {
    console.log("\nDraft orders do not link");
    const draft = await prisma.purchaseOrder.create({
      data: {
        poNumber: `PO-TEST-D-${stamp}`,
        supplierId: supplierB.id,
        status: "DRAFT",
        lines: { create: [{ itemId: assigned.id, qtyOrdered: 1, unitCost: 2 }] },
      },
    });
    createdPoIds.push(draft.id);
    await linkOrderedPoById(draft.id);
    const draftLinks = await prisma.itemSupplier.count({ where: { itemId: assigned.id, supplierId: supplierB.id } });
    assert(draftLinks === 0, "a draft purchase order does not link its supplier");

    console.log("\nPlacing an order links every stock part");
    const ordered = await prisma.purchaseOrder.create({
      data: {
        poNumber: `PO-TEST-O-${stamp}`,
        supplierId: supplierB.id,
        status: "ORDERED",
        orderedAt: new Date("2026-12-01T00:00:00Z"),
        fxToHome: 1.5,
        lines: {
          create: [
            { itemId: assigned.id, qtyOrdered: 2, unitCost: 4 },
            { itemId: blank.id, qtyOrdered: 1, unitCost: 3 },
            { itemId: multi.id, qtyOrdered: 1, unitCost: 5 },
            { lineType: "NON_STOCK", description: "Freight", qtyOrdered: 1, unitCost: 20 },
          ],
        },
      },
      include: { lines: true },
    });
    createdPoIds.push(ordered.id);
    await linkOrderedPoSuppliers({
      supplierId: ordered.supplierId,
      status: ordered.status,
      orderedAt: ordered.orderedAt,
      createdAt: ordered.createdAt,
      fxToHome: ordered.fxToHome,
      lines: ordered.lines,
    });

    const assignedAfter = await prisma.item.findUniqueOrThrow({ where: { id: assigned.id } });
    const blankAfter = await prisma.item.findUniqueOrThrow({ where: { id: blank.id } });
    const assignedLinkB = await prisma.itemSupplier.findUnique({
      where: { itemId_supplierId: { itemId: assigned.id, supplierId: supplierB.id } },
    });
    const blankLinkB = await prisma.itemSupplier.findUnique({
      where: { itemId_supplierId: { itemId: blank.id, supplierId: supplierB.id } },
    });
    assert(assignedAfter.supplierId === supplierA.id, "an existing primary supplier is left in place");
    assert(!!assignedLinkB && assignedLinkB.isPrimary === false, "the order supplier is added beside the primary");
    assert(assignedLinkB?.lastUnitCost === 6, "last unit cost is stored in the home currency");
    assert(blankAfter.supplierId === supplierB.id, "a part with no primary takes the order supplier");
    assert(!!blankLinkB && blankLinkB.isPrimary === true, "the filled primary is marked on the link");

    console.log("\nLinking twice does not duplicate");
    await linkOrderedPoById(ordered.id);
    const assignedCount = await prisma.itemSupplier.count({ where: { itemId: assigned.id } });
    assert(assignedCount === 1, "a second link of the same order leaves one row");

    console.log("\nCancelled orders are ignored by the backfill");
    const cancelled = await prisma.purchaseOrder.create({
      data: {
        poNumber: `PO-TEST-C-${stamp}`,
        supplierId: supplierA.id,
        status: "CANCELLED",
        orderedAt: new Date("2026-11-01T00:00:00Z"),
        lines: { create: [{ itemId: multi.id, qtyOrdered: 1, unitCost: 9 }] },
      },
    });
    createdPoIds.push(cancelled.id);
    const historical = await prisma.purchaseOrder.create({
      data: {
        poNumber: `PO-TEST-H-${stamp}`,
        supplierId: supplierB.id,
        status: "RECEIVED",
        orderedAt: new Date("2026-10-01T00:00:00Z"),
        lines: { create: [{ itemId: multi.id, qtyOrdered: 1, unitCost: 7 }] },
      },
    });
    createdPoIds.push(historical.id);

    applySql("sql/2026-12-22-item-suppliers.sql");
    applySql("sql/2026-12-22-item-suppliers.sql");
    applySql("sql/2026-12-22-item-suppliers-backfill.sql");
    applySql("sql/2026-12-22-item-suppliers-backfill.sql");

    const multiLinks = await prisma.itemSupplier.findMany({
      where: { itemId: multi.id },
      orderBy: { supplierId: "asc" },
    });
    const multiSuppliers = new Set(multiLinks.map((row) => row.supplierId));
    assert(multiSuppliers.has(supplierA.id), "backfill keeps the primary supplier");
    assert(multiSuppliers.has(supplierB.id), "backfill adds a historical ordered supplier");
    assert(multiLinks.filter((row) => row.supplierId === supplierA.id).length === 1, "backfill is idempotent for the primary");
    assert(
      multiLinks.find((row) => row.supplierId === supplierA.id)?.isPrimary === true,
      "the primary flag follows Item.supplierId",
    );
    const cancelledOnly = await prisma.itemSupplier.count({
      where: { itemId: multi.id, supplierId: supplierA.id, lastUnitCost: 9 },
    });
    assert(cancelledOnly === 0, "a cancelled order does not write last cost from that order");

    const rls = await prisma.$queryRaw<{ relrowsecurity: boolean }[]>`
      SELECT relrowsecurity FROM pg_class WHERE relname = 'ItemSupplier'
    `;
    assert(rls[0]?.relrowsecurity === true, "Row-Level Security is enabled on ItemSupplier");
  } finally {
    await prisma.purchaseOrder.deleteMany({ where: { id: { in: createdPoIds } } });
    await prisma.item.deleteMany({ where: { id: { in: [assigned.id, blank.id, multi.id] } } });
    await prisma.supplier.deleteMany({ where: { id: { in: [supplierA.id, supplierB.id] } } });
    await prisma.$disconnect();
  }
}

main().catch(async (e) => {
  console.error(e);
  await prisma.$disconnect();
  process.exit(1);
});
