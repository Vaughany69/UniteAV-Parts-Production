/**
 * Non-inventory purchase-order lines: tooling, NRE, freight.
 *
 * Pure checks always run. They do not connect to a database.
 *
 * Database checks run only when NON_STOCK_TEST_DATABASE_URL points at
 * localhost. The script does not read .env, so a hosted DATABASE_URL in the
 * environment is ignored. Point the variable at a throwaway Postgres that
 * already has the application schema and sql/2026-12-18-po-non-stock-lines.sql.
 *
 * If that database still has a pre-migration row id `legacy-pol-1`, the script
 * checks that the row survived as STOCK and can be received. A database that
 * was migrated before that row was inserted skips that check.
 *
 *   NON_STOCK_TEST_DATABASE_URL=postgresql://...@127.0.0.1:5432/unite_nonstock \
 *     npx tsx scripts/verify-non-stock-po.ts
 */
import { execFileSync } from "child_process";
import { readFileSync } from "fs";
import { resolve } from "path";
import { renderToStaticMarkup } from "react-dom/server";
import { PoDocumentSheet } from "@/components/PoDocument";
import { buildPoDocument } from "@/lib/po-document";
import { cleanChargeDescription, comparePoLines, isStockLine, nonStockCreateData, sumLineAmounts } from "@/lib/po-line";
import { toHome } from "@/lib/fx";

const TOOLING = "Soft tooling (Metalux UNI-26004)";
const FX = 1.5;

let failed = 0;
function assert(cond: boolean, msg: string) {
  if (!cond) {
    failed++;
    console.log("  FAIL  " + msg);
    return;
  }
  console.log("  PASS  " + msg);
}

function assertLocal(raw: string, label: string) {
  let host = "";
  try {
    host = new URL(raw).hostname;
  } catch {
    throw new Error(`${label} is not a URL this script will use.`);
  }
  const local = host === "localhost" || host === "127.0.0.1" || host === "::1";
  if (!local) throw new Error(`Refusing to run: ${label} host "${host}" is not local.`);
  if (/neon|supabase|vercel|amazonaws|render\.com|railway|pooler/i.test(raw)) {
    throw new Error(`Refusing to run ${label} against a hosted database.`);
  }
}

function pure() {
  console.log("Line shape:");
  assert(isStockLine({ lineType: "STOCK", itemId: "part-1" }), "a STOCK line with a part counts as stock");
  assert(isStockLine({ itemId: "part-1" }), "a line written before lineType existed still counts as stock");
  assert(!isStockLine({ lineType: "NON_STOCK", itemId: null }), "a NON_STOCK line is not stock");
  assert(!isStockLine({ lineType: "NON_STOCK", itemId: "part-1" }), "a charge does not count even if an item id leaked onto it");
  assert(!isStockLine({ lineType: "STOCK", itemId: null }), "a STOCK line with no part is not sent to the ledger");

  const bad = nonStockCreateData({ description: "   ", qty: 1, unitCost: 1350 });
  assert(!bad.ok, "a blank charge description is rejected");
  const qty = nonStockCreateData({ description: TOOLING, qty: 0, unitCost: 1350 });
  assert(!qty.ok, "a zero quantity charge is rejected");
  const created = nonStockCreateData({ description: `  ${TOOLING}  `, qty: 1, unitCost: 1350 });
  assert(created.ok && created.data?.description === TOOLING, "the charge description is trimmed");
  assert(created.ok && created.data?.itemId === null && created.data.lineType === "NON_STOCK", "the charge row has no item");
  const renamed = cleanChargeDescription("  freight  ");
  assert(renamed.ok && renamed.description === "freight", "editing a charge keeps a trimmed description");

  console.log("\nTotals and the supplier copy:");
  const lines = [
    { lineType: "STOCK", itemId: "a", description: null, item: { partNumber: "NS-C" }, qtyOrdered: 170, unitCost: 5 },
    { lineType: "NON_STOCK", itemId: null, description: TOOLING, item: null, qtyOrdered: 1, unitCost: 1350 },
    { lineType: "STOCK", itemId: "b", description: null, item: { partNumber: "NS-A" }, qtyOrdered: 150, unitCost: 30 },
    { lineType: "STOCK", itemId: "c", description: null, item: { partNumber: "NS-B" }, qtyOrdered: 100, unitCost: 20 },
  ].sort(comparePoLines);
  assert(lines.map((line) => line.item?.partNumber ?? line.description).join("|") === ["NS-A", "NS-B", "NS-C", TOOLING].join("|"), "stock lines sort by part number and the charge follows");
  const order = sumLineAmounts(lines);
  assert(order === 8700, `order total is 8700 (got ${order})`);
  assert(toHome(order, FX) === 13050, `home equivalent at 1.5 is 13050 (got ${toHome(order, FX)})`);
  const doc = buildPoDocument(
    {
      poNumber: "PO-TOOL",
      currency: "USD",
      createdAt: new Date("2026-12-18T00:00:00Z"),
      orderedAt: null,
      expectedAt: null,
      notes: null,
      supplier: { name: "Metalux", contact: null, address: null, email: null, chargesGst: false },
      lines: lines.map((line) => ({
        lineType: line.lineType,
        description: line.description,
        item: line.item ? { partNumber: line.item.partNumber, name: line.item.partNumber, mpn: null } : null,
        qtyOrdered: line.qtyOrdered,
        unitCost: line.unitCost,
      })),
    },
    {
      currency: "AUD",
      gstRate: 0.1,
      companyName: "Unite AV Pty Ltd",
      companyAbn: "00 000 000 000",
      companyAddress: "12 Example St",
      companyPhone: null,
      companyEmail: null,
      deliverTo: null,
      poTerms: null,
    },
  );
  assert(doc.subtotal === 8700 && doc.gst === null && doc.total === 8700, "the supplier copy totals 8700 with no GST");
  assert(doc.lines[3]?.description === TOOLING && doc.lines[3]?.amount === 1350, "the tooling line is on the document");
  const sheet = renderToStaticMarkup(PoDocumentSheet({ doc }));
  assert(sheet.includes(TOOLING) && sheet.includes("8,700.00") && sheet.includes("1,350.00"), "the printed markup contains the tooling line and both amounts");

  console.log("\nMigration SQL:");
  const forward = readFileSync(resolve("sql/2026-12-18-po-non-stock-lines.sql"), "utf8");
  const undo = readFileSync(resolve("sql/2026-12-18-po-non-stock-lines-undo.sql"), "utf8");
  const forwardBody = forward.replace(/--.*$/gm, "");
  assert(!/DROP\s+(TABLE|COLUMN)|DELETE\s+FROM|TRUNCATE|UPDATE\s+"/.test(forwardBody), "the forward migration does not drop, delete, or update rows");
  assert(forward.includes("ADD COLUMN IF NOT EXISTS \"description\""), "description is added");
  assert(forward.includes("ADD COLUMN IF NOT EXISTS \"lineType\" TEXT NOT NULL DEFAULT 'STOCK'"), "lineType defaults to STOCK");
  assert(forward.includes('ALTER COLUMN "itemId" DROP NOT NULL'), "itemId becomes optional");
  assert(forward.includes("PurchaseOrderLine_shape_check"), "the shape check is created");
  assert(forward.includes("lineType\" = 'NON_STOCK'") && forward.includes("btrim(\"description\")"), "NON_STOCK requires a description and no part");
  assert(undo.includes("RAISE EXCEPTION"), "the undo refuses while a charge still exists");
  assert(undo.includes('ALTER COLUMN "itemId" SET NOT NULL'), "the undo restores itemId NOT NULL");
  assert(undo.includes("DROP COLUMN IF EXISTS \"lineType\""), "the undo drops lineType");
}

function psqlEnv(url: string) {
  const parsed = new URL(url);
  return {
    ...process.env,
    PGHOST: parsed.hostname,
    PGPORT: parsed.port || "5432",
    PGUSER: decodeURIComponent(parsed.username),
    PGPASSWORD: decodeURIComponent(parsed.password),
    PGDATABASE: parsed.pathname.replace(/^\//, ""),
  };
}

function psql(url: string, sql: string): string {
  return execFileSync("psql", ["-v", "ON_ERROR_STOP=1", "-tA", "-c", sql], {
    env: psqlEnv(url),
    encoding: "utf8",
  }).trim();
}

function psqlFile(url: string, file: string) {
  execFileSync("psql", ["-v", "ON_ERROR_STOP=1", "-f", resolve(file)], {
    env: psqlEnv(url),
    stdio: ["ignore", "pipe", "pipe"],
  });
}

async function database(url: string) {
  assertLocal(url, "NON_STOCK_TEST_DATABASE_URL");
  process.env.DATABASE_URL = url;
  process.env.DIRECT_URL = url;
  delete process.env.RESEND_API_KEY;

  console.log("\nRe-applying the migration (must be a no-op):");
  psqlFile(url, "sql/2026-12-18-po-non-stock-lines.sql");
  const columns = psql(
    url,
    `SELECT column_name || ':' || is_nullable || ':' || COALESCE(column_default, '')
     FROM information_schema.columns
     WHERE table_name = 'PurchaseOrderLine'
       AND column_name IN ('itemId', 'description', 'lineType')
     ORDER BY column_name`,
  );
  assert(columns.includes("description:YES:"), `description is nullable (got ${columns})`);
  assert(columns.includes("itemId:YES:"), `itemId is nullable (got ${columns})`);
  assert(/lineType:NO:'STOCK'/.test(columns), `lineType defaults to STOCK (got ${columns})`);
  const check = psql(url, `SELECT pg_get_constraintdef(oid) FROM pg_constraint WHERE conname = 'PurchaseOrderLine_shape_check'`);
  assert(check.includes("NON_STOCK") && check.includes("STOCK"), "the shape check is installed");

  const { PrismaClient } = await import("@prisma/client");
  const prisma = new PrismaClient({ datasources: { db: { url } } });
  const { bookReceipts } = await import("../src/lib/po-receive");
  const { getOnOrderQtyMap, getPartRow } = await import("../src/lib/metrics");
  const { loadProjection } = await import("../src/lib/forecast/load");
  const { syncItemCostsFromLatestPo } = await import("../src/lib/po-item-cost-sync");
  const { currentMonth } = await import("../src/lib/forecast/horizon");

  const stamp = Date.now().toString(36);
  const createdItemIds: string[] = [];
  const createdPoIds: string[] = [];
  let supplierId: string | null = null;
  let forecastId: string | null = null;

  try {
    console.log("\nA row inserted before the migration:");
    const legacy = await prisma.purchaseOrderLine.findUnique({ where: { id: "legacy-pol-1" }, include: { item: true } });
    if (!legacy || !legacy.item) {
      console.log("  SKIP  no pre-migration row legacy-pol-1 in this database");
    } else {
      assert(legacy.lineType === "STOCK", `legacy lineType is STOCK (got ${legacy.lineType})`);
      assert(legacy.itemId === legacy.item.id && legacy.description == null, "legacy line kept its part and has no description");
      const before = legacy.item.onHand;
      await bookReceipts(
        { id: legacy.purchaseOrderId, poNumber: "PO-LEGACY-STOCK", status: "ORDERED" },
        [{ lineId: legacy.id, itemId: legacy.itemId, lineType: legacy.lineType, qty: legacy.qtyOrdered }],
        null,
      );
      const after = await prisma.item.findUniqueOrThrow({ where: { id: legacy.item.id } });
      const txns = await prisma.inventoryTxn.count({ where: { refType: "PurchaseOrder", refId: legacy.purchaseOrderId } });
      const po = await prisma.purchaseOrder.findUniqueOrThrow({ where: { id: legacy.purchaseOrderId } });
      assert(after.onHand === before + legacy.qtyOrdered, `legacy receipt moved on-hand (${before} -> ${after.onHand})`);
      assert(txns === 1 && po.status === "RECEIVED", "legacy receipt wrote one ledger row and completed the order");
      createdItemIds.push(legacy.item.id);
      createdPoIds.push(legacy.purchaseOrderId);
    }

    console.log("\nDraft with 3 stock lines and 1 tooling charge:");
    const supplier = await prisma.supplier.create({
      data: { name: `Metalux ${stamp}`, currency: "USD", chargesGst: false },
    });
    supplierId = supplier.id;
    const parts: { id: string; partNumber: string }[] = [];
    for (const [partNumber, name] of [
      [`NS-A-${stamp}`, "Part A"],
      [`NS-B-${stamp}`, "Part B"],
      [`NS-C-${stamp}`, "Part C"],
    ] as const) {
      parts.push(
        await prisma.item.create({
          data: { partNumber, name, type: "PART", onHand: 0, unitCost: null },
        }),
      );
    }
    createdItemIds.push(...parts.map((part) => part.id));
    const [partA, partB, partC] = parts;
    if (!partA || !partB || !partC) throw new Error("parts were not created");

    const po = await prisma.purchaseOrder.create({
      data: {
        poNumber: `PO-NS-${stamp}`,
        supplierId: supplier.id,
        status: "DRAFT",
        currency: "USD",
        fxToHome: FX,
        lines: {
          create: [
            { itemId: partA.id, qtyOrdered: 150, unitCost: 30 },
            { itemId: partB.id, qtyOrdered: 100, unitCost: 20 },
            { itemId: partC.id, qtyOrdered: 170, unitCost: 5 },
          ],
        },
      },
      include: { lines: true, supplier: true },
    });
    createdPoIds.push(po.id);
    assert(po.lines.length === 3 && po.lines.every((line) => line.lineType === "STOCK" && line.itemId), "omitting lineType stores STOCK");

    const draftCharge = nonStockCreateData({ description: "tooling draft", qty: 2, unitCost: 100 });
    if (!draftCharge.ok) throw new Error(draftCharge.error);
    const charge = await prisma.purchaseOrderLine.create({
      data: { purchaseOrderId: po.id, ...draftCharge.data },
    });
    const edited = cleanChargeDescription(`  ${TOOLING}  `);
    if (!edited.ok) throw new Error(edited.error);
    await prisma.purchaseOrderLine.update({
      where: { id: charge.id },
      data: { description: edited.description, qtyOrdered: 1, unitCost: 1350 },
    });

    const stored = await prisma.purchaseOrderLine.findMany({
      where: { purchaseOrderId: po.id },
      include: { item: { select: { partNumber: true, name: true, mpn: true } } },
    });
    const sorted = [...stored].sort(comparePoLines);
    const orderTotal = sumLineAmounts(sorted);
    const home = toHome(orderTotal, po.fxToHome);
    assert(orderTotal === 8700, `stored order total is 8700 USD (got ${orderTotal})`);
    assert(home === 13050, `stored home equivalent is 13050 AUD (got ${home})`);
    const stockSum = sumLineAmounts(sorted.filter((line) => isStockLine(line)));
    assert(stockSum === 7350, `stock lines sum to 7350 (got ${stockSum})`);

    const doc = buildPoDocument(
      { ...po, lines: sorted },
      {
        currency: "AUD",
        gstRate: 0.1,
        companyName: "Unite AV Pty Ltd",
        companyAbn: "00",
        companyAddress: "12 Example St",
        companyPhone: null,
        companyEmail: null,
        deliverTo: null,
        poTerms: "30 days.",
      },
    );
    const sheet = renderToStaticMarkup(PoDocumentSheet({ doc }));
    assert(doc.total === 8700 && doc.gst === null, "PDF totals are 8700 USD with no GST");
    assert(sheet.includes(TOOLING) && sheet.includes("1,350.00") && sheet.includes("8,700.00"), "PDF markup renders the tooling line");

    console.log("\nPart cost follows stock lines only:");
    const firstSync = await syncItemCostsFromLatestPo(parts.map((part) => part.id), null);
    assert(firstSync.ok, "syncing the three parts succeeded");
    const costs = await prisma.item.findMany({
      where: { id: { in: parts.map((part) => part.id) } },
      select: { partNumber: true, unitCost: true },
      orderBy: { partNumber: "asc" },
    });
    assert(
      costs.map((part) => part.unitCost).join(",") === "45,30,7.5",
      `home costs are 45, 30, 7.5 (got ${costs.map((part) => part.unitCost).join(",")})`,
    );
    const historyAfterStock = await prisma.priceHistory.count({ where: { itemId: { in: parts.map((part) => part.id) } } });
    assert(historyAfterStock === 3, `three price-history rows (got ${historyAfterStock})`);

    await prisma.purchaseOrderLine.update({ where: { id: charge.id }, data: { unitCost: 999 } });
    const chargeSync = await syncItemCostsFromLatestPo(parts.map((part) => part.id), null);
    const historyAfterCharge = await prisma.priceHistory.count({ where: { itemId: { in: parts.map((part) => part.id) } } });
    const costsAfterCharge = await prisma.item.findMany({
      where: { id: { in: parts.map((part) => part.id) } },
      select: { unitCost: true },
      orderBy: { partNumber: "asc" },
    });
    assert(chargeSync.ok && historyAfterCharge === 3, "editing the charge price did not write price history");
    assert(costsAfterCharge.map((part) => part.unitCost).join(",") === "45,30,7.5", "editing the charge price did not change part costs");
    await prisma.purchaseOrderLine.update({ where: { id: charge.id }, data: { unitCost: 1350 } });

    console.log("\nRejected shapes:");
    const rejected: string[] = [];
    const attempts: { label: string; data: { purchaseOrderId: string; itemId?: string | null; description?: string | null; lineType: string; qtyOrdered: number; unitCost: number } }[] = [
      { label: "STOCK without a part", data: { purchaseOrderId: po.id, itemId: null, lineType: "STOCK", qtyOrdered: 1, unitCost: 1 } },
      { label: "NON_STOCK with a part", data: { purchaseOrderId: po.id, itemId: partA.id, description: "nope", lineType: "NON_STOCK", qtyOrdered: 1, unitCost: 1 } },
      { label: "NON_STOCK without a description", data: { purchaseOrderId: po.id, itemId: null, description: null, lineType: "NON_STOCK", qtyOrdered: 1, unitCost: 1 } },
      { label: "NON_STOCK with a blank description", data: { purchaseOrderId: po.id, itemId: null, description: "   ", lineType: "NON_STOCK", qtyOrdered: 1, unitCost: 1 } },
    ];
    for (const attempt of attempts) {
      try {
        await prisma.purchaseOrderLine.create({ data: attempt.data });
        rejected.push(attempt.label);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (!/PurchaseOrderLine_shape_check|check constraint/i.test(message)) rejected.push(`${attempt.label} (${message})`);
      }
    }
    assert(rejected.length === 0, rejected.length === 0 ? "the check constraint rejected every invalid line" : `unexpected inserts: ${rejected.join("; ")}`);

    console.log("\nIncoming stock ignores the charge:");
    await prisma.purchaseOrder.update({ where: { id: po.id }, data: { status: "ORDERED", orderedAt: new Date() } });
    const onOrder = await getOnOrderQtyMap();
    assert(onOrder.get(partA.id) === 150, `part A on order is 150 (got ${onOrder.get(partA.id)})`);
    assert(onOrder.get(partB.id) === 100 && onOrder.get(partC.id) === 170, "parts B and C are on order for their quantities");
    assert(!onOrder.has(""), "a charge is not keyed as incoming stock");
    const partRow = await getPartRow(partA.id);
    assert(partRow?.onOrderQty === 150 && partRow.reorder.status === "ON_ORDER", `reorder sees the part on order (got ${partRow?.reorder.status}, qty ${partRow?.onOrderQty})`);

    const month = currentMonth(new Date());
    const forecast = await prisma.forecastOrder.create({
      data: { number: `FC-NS-${stamp}`, year: month.year, month: month.month },
    });
    forecastId = forecast.id;
    await prisma.forecastLine.create({ data: { forecastId: forecast.id, itemId: partA.id, qty: 10 } });
    const projection = await loadProjection(new Date());
    assert(projection.ok, projection.ok ? "forecast projection loaded" : `forecast projection failed: ${projection.message}`);
    if (projection.ok) {
      const row = projection.data.rows.find((entry) => entry.itemId === partA.id);
      assert(row?.incoming === 150, `forecast incoming for part A is 150 (got ${row?.incoming})`);
      assert(!projection.data.rows.some((entry) => entry.name === TOOLING || entry.partNumber === TOOLING), "the charge is not a forecast row");
    }

    console.log("\nReceiving:");
    const historyBeforeReceive = await prisma.priceHistory.count({ where: { itemId: { in: parts.map((part) => part.id) } } });
    await bookReceipts(
      po,
      [{ lineId: charge.id, itemId: null, lineType: "NON_STOCK", qty: 1 }],
      null,
    );
    const afterCharge = await prisma.purchaseOrder.findUniqueOrThrow({
      where: { id: po.id },
      include: { lines: true },
    });
    const chargeLine = afterCharge.lines.find((line) => line.id === charge.id);
    const hands = await prisma.item.findMany({
      where: { id: { in: parts.map((part) => part.id) } },
      select: { onHand: true },
    });
    const txnsAfterCharge = await prisma.inventoryTxn.count({ where: { refType: "PurchaseOrder", refId: po.id } });
    assert(afterCharge.status === "PARTIAL", `receiving only the charge leaves the order PARTIAL (got ${afterCharge.status})`);
    assert(chargeLine?.qtyReceived === 1, "the charge records qtyReceived");
    assert(hands.every((part) => part.onHand === 0) && txnsAfterCharge === 0, "the charge did not move on-hand or write a ledger row");

    await bookReceipts(
      po,
      afterCharge.lines
        .filter((line) => isStockLine(line))
        .map((line) => ({ lineId: line.id, itemId: line.itemId, lineType: line.lineType, qty: line.qtyOrdered - line.qtyReceived })),
      null,
    );
    const done = await prisma.purchaseOrder.findUniqueOrThrow({ where: { id: po.id } });
    const receivedParts = await prisma.item.findMany({
      where: { id: { in: parts.map((part) => part.id) } },
      select: { partNumber: true, onHand: true, unitCost: true },
      orderBy: { partNumber: "asc" },
    });
    const txns = await prisma.inventoryTxn.findMany({
      where: { refType: "PurchaseOrder", refId: po.id },
      select: { itemId: true, qtyDelta: true },
      orderBy: { itemId: "asc" },
    });
    const historyAfterReceive = await prisma.priceHistory.count({ where: { itemId: { in: parts.map((part) => part.id) } } });
    assert(done.status === "RECEIVED", `the order is RECEIVED once every line, including the charge, is in (got ${done.status})`);
    assert(receivedParts.map((part) => part.onHand).join(",") === "150,100,170", `on-hand is the stock quantities (got ${receivedParts.map((part) => part.onHand).join(",")})`);
    assert(txns.length === 3 && txns.every((txn) => parts.some((part) => part.id === txn.itemId)), "the ledger has one row per stock line and none for the charge");
    assert(historyAfterReceive === historyBeforeReceive, "receiving did not write price history for the charge or the parts");
    assert(receivedParts.map((part) => part.unitCost).join(",") === "45,30,7.5", "part costs are unchanged by receiving the charge");
  } finally {
    if (forecastId) await prisma.forecastOrder.delete({ where: { id: forecastId } }).catch(() => undefined);
    for (const id of createdPoIds) {
      await prisma.inventoryTxn.deleteMany({ where: { refType: "PurchaseOrder", refId: id } });
      await prisma.purchaseOrder.delete({ where: { id } }).catch(() => undefined);
    }
    if (createdItemIds.length > 0) {
      await prisma.item.deleteMany({ where: { id: { in: createdItemIds } } });
    }
    if (supplierId) await prisma.supplier.delete({ where: { id: supplierId } }).catch(() => undefined);
    await prisma.$disconnect();
  }
}

async function main() {
  pure();
  const url = process.env.NON_STOCK_TEST_DATABASE_URL;
  if (!url) {
    console.log("\nSkipping database checks (NON_STOCK_TEST_DATABASE_URL unset).");
  } else {
    await database(url);
  }
  if (failed > 0) {
    console.error(`\n${failed} check(s) failed.`);
    process.exit(1);
  }
  console.log("\nNon-stock purchase-order checks passed.");
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
