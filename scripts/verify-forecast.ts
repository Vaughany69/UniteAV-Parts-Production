/**
 * Forecast horizon, BOM explosion, stock projection, the hand-written SQL, and
 * (when FORECAST_TEST_DATABASE_URL points at throwaway local Postgres) a
 * round trip that must not move stock or create a purchase order.
 *
 * Refuses any database that is not on localhost. Does not read .env — pass
 * FORECAST_TEST_DATABASE_URL explicitly so this cannot touch a hosted database.
 */
import { execFileSync } from "child_process";
import { readFileSync } from "fs";
import { resolve } from "path";
import { explodeProductQty, type LeafLookup } from "../src/lib/forecast/explode";
import {
  finishedGoodsPlan,
  groupPlannedRuns,
  labelsByItem,
  placePlannedRun,
  quantitiesInHorizon,
  type BomChild,
} from "../src/lib/forecast/from-runs";
import {
  addMonths,
  currentMonth,
  horizonMonths,
  isInHorizon,
  monthKey,
  parseMonthKey,
} from "../src/lib/forecast/horizon";
import { demandByMonth, projectStock, shortfallQty } from "../src/lib/forecast/project";
import { isMissingForecastSchema } from "../src/lib/forecast/schema-error";

function assert(cond: boolean, msg: string) {
  if (!cond) throw new Error("ASSERT FAILED: " + msg);
  console.log("  ✓ " + msg);
}

function assertLocalDatabase(raw: string) {
  let host = "";
  try {
    host = new URL(raw).hostname;
  } catch {
    throw new Error("FORECAST_TEST_DATABASE_URL is not a URL this script will use.");
  }
  const local = host === "localhost" || host === "127.0.0.1" || host === "::1";
  if (!local) throw new Error(`Refusing to run: database host "${host}" is not local.`);
  if (/neon|supabase|vercel|amazonaws|render\.com|railway|pooler/i.test(raw)) {
    throw new Error("Refusing to run against a hosted database.");
  }
}

function pure() {
  console.log("Horizon (Sydney):");
  // 2026-12-01 00:30 in Sydney (AEDT, UTC+11) is still 2026-11-30 in UTC.
  const sydneyNewMonth = new Date("2026-11-30T13:30:00.000Z");
  const before = currentMonth(sydneyNewMonth);
  assert(before.year === 2026 && before.month === 12, `1 Dec 2026 Sydney is ${before.year}-${before.month}`);

  const stillNovember = new Date("2026-11-30T12:00:00.000Z");
  const nov = currentMonth(stillNovember);
  assert(nov.year === 2026 && nov.month === 11, `30 Nov 2026 23:00 Sydney is ${nov.year}-${nov.month}`);

  const horizon = horizonMonths(sydneyNewMonth);
  assert(horizon.length === 6, "horizon is six months");
  assert(monthKey(horizon[0]) === "2026-12", "horizon starts at the current month");
  assert(monthKey(horizon[5]) === "2027-05", "horizon ends five months ahead");
  assert(isInHorizon({ year: 2026, month: 12 }, sydneyNewMonth), "current month is in range");
  assert(isInHorizon({ year: 2027, month: 5 }, sydneyNewMonth), "fifth month ahead is in range");
  assert(!isInHorizon({ year: 2027, month: 6 }, sydneyNewMonth), "sixth month ahead is out of range");
  assert(!isInHorizon({ year: 2026, month: 11 }, sydneyNewMonth), "previous month is out of range");
  assert(monthKey(addMonths({ year: 2026, month: 11 }, 2)) === "2027-01", "November plus two is January");
  assert(parseMonthKey("2026-12")?.month === 12, "parses 2026-12");
  assert(parseMonthKey("2026-13") === null, "rejects month 13");
  assert(parseMonthKey("2026-1") === null, "rejects an unpadded month");

  console.log("Explosion:");
  const tree: LeafLookup = {
    childrenOf(id) {
      if (id === "prod") return [{ childItemId: "board", qtyPer: 1 }, { childItemId: "screw", qtyPer: 4 }];
      if (id === "board") return [{ childItemId: "res", qtyPer: 2 }, { childItemId: "cap", qtyPer: 0.5 }];
      return [];
    },
    leavesOf(id) {
      if (id === "prod") return new Map([["res", 2], ["cap", 0.5], ["screw", 4]]);
      if (id === "bare") return new Map([["bare", 1]]);
      return new Map();
    },
  };
  const lines = explodeProductQty(tree, "prod", 10);
  assert(lines !== null && lines.length === 3, "explodes a product to its leaves");
  const qty = new Map((lines ?? []).map((line) => [line.itemId, line.qty]));
  assert(qty.get("res") === 20, "resistor qty is BOM × product qty");
  assert(qty.get("cap") === 5, "fractional BOM qty is multiplied");
  assert(qty.get("screw") === 40, "a leaf that is not on a board is included");
  assert(explodeProductQty(tree, "bare", 3) === null, "an item with no BOM is refused");
  assert(explodeProductQty(tree, "prod", 0) === null, "a zero quantity explodes to nothing");

  console.log("Projection:");
  const stock = [
    { itemId: "a", partNumber: "A", name: "Alpha", onHand: 10, incoming: 5 },
    { itemId: "b", partNumber: "B", name: "Beta", onHand: 2, incoming: 0 },
    { itemId: "c", partNumber: "C", name: "Gamma", onHand: -1, incoming: 0 },
  ];
  const demand = demandByMonth(
    ["2026-12", "2027-01", "2027-02"],
    [
      { monthKey: "2026-12", itemId: "a", qty: 8 },
      { monthKey: "2027-01", itemId: "a", qty: 4 },
      { monthKey: "2027-01", itemId: "a", qty: 4 },
      { monthKey: "2027-02", itemId: "b", qty: 0.5 },
      { monthKey: "2027-02", itemId: "b", qty: 0.5 },
      { monthKey: "2027-02", itemId: "b", qty: 1 },
      { monthKey: "2026-12", itemId: "c", qty: 0 },
      { monthKey: "2026-11", itemId: "a", qty: 100 },
    ],
  );
  assert(demand.get("a")?.[0] === 8, "December demand sums that month only");
  assert(demand.get("a")?.[1] === 8, "January demand sums every forecast in the month");
  assert(demand.get("a")?.[2] === 0, "a month with no lines is zero");
  assert(demand.get("c") === undefined, "a zero quantity does not create demand");

  const rows = projectStock(stock, demand, 3);
  const alpha = rows.find((row) => row.itemId === "a");
  const beta = rows.find((row) => row.itemId === "b");
  const gamma = rows.find((row) => row.itemId === "c");
  assert(alpha?.months[0].balance === 7, "balance is on hand + incoming − demand (15 − 8)");
  assert(alpha?.months[1].balance === -1, "the next month keeps subtracting");
  assert(alpha?.firstShortMonth === 1, "first short month is the first negative balance");
  assert(beta?.months[2].balance === 0, "a balance of exactly zero is not short");
  assert(beta?.firstShortMonth === null, "zero is covered");
  assert(gamma === undefined, "a part with no positive demand is omitted");
  assert(rows[0]?.itemId === "a", "a short part sorts ahead of a covered one");

  const dust = projectStock(
    [{ itemId: "d", partNumber: "D", name: "Delta", onHand: 1, incoming: 0 }],
    new Map([["d", [0.5, 0.5]]]),
    2,
  );
  assert(dust[0]?.months[1].balance === 0, "0.5 + 0.5 leaves zero");
  assert(dust[0]?.firstShortMonth === null, "binary-clean halves do not look short");

  console.log("Planned runs:");
  const bom = new Map<string, BomChild[]>([
    ["video", [{ childItemId: "board", qtyPer: 1 }, { childItemId: "screw", qtyPer: 4 }]],
    ["board", [{ childItemId: "res", qtyPer: 2 }]],
    ["u88", [{ childItemId: "amp", qtyPer: 1 }]],
  ]);
  const childrenOf = (id: string) => bom.get(id) ?? [];
  const now = new Date("2026-12-14T00:00:00.000Z");
  const finished = placePlannedRun(
    {
      id: "run-4",
      runNumber: "RUN-0004",
      kind: "FINISHED",
      plannedAt: new Date("2026-12-01T00:00:00.000Z"),
      lines: [{ itemId: "video", partNumber: "PROD-ENCDEC", name: "VIDEO One", qty: 200 }],
    },
    childrenOf,
  );
  assert(finished.month?.year === 2026 && finished.month.month === 12, "a 1 Dec UTC planned date is December in Sydney");
  assert(finished.kind === "FINISHED", "a finished run stays a finished run");
  const finishedQty = new Map(finished.demand.map((line) => [line.itemId, line.qty]));
  assert(finishedQty.get("board") === 200, "a finished run demands the board as a whole unit");
  assert(finishedQty.get("screw") === 800, "a finished run demands loose parts one level down");
  assert(finishedQty.get("res") === undefined, "a finished run does not explode the board into its parts");
  assert(finished.supply.length === 0, "a finished run supplies nothing");

  const smd = placePlannedRun(
    {
      id: "smd-14",
      runNumber: "SMD-0014",
      kind: "SMD",
      plannedAt: new Date("2026-12-01T00:00:00.000Z"),
      lines: [{ itemId: "board", partNumber: "an3170_c_video", name: "Video board", qty: 200 }],
    },
    childrenOf,
  );
  assert(smd.supply.length === 1 && smd.supply[0]?.qty === 200 && smd.supply[0]?.itemId === "board", "an SMD run supplies its board");
  assert(smd.demand.length === 1 && smd.demand[0]?.itemId === "res" && smd.demand[0]?.qty === 400, "an SMD run demands the board's parts");
  assert(!smd.demand.some((line) => line.itemId === "board"), "an SMD run does not demand the board it builds");

  const late = placePlannedRun(
    {
      id: "smd-late",
      runNumber: "SMD-0099",
      kind: "SMD",
      plannedAt: new Date("2027-01-01T00:00:00.000Z"),
      lines: [{ itemId: "board", partNumber: "an3170_c_video", name: "Video board", qty: 50 }],
    },
    childrenOf,
  );
  const undated = placePlannedRun(
    {
      id: "undated",
      runNumber: "RUN-0099",
      kind: "FINISHED",
      plannedAt: null,
      lines: [{ itemId: "video", partNumber: "PROD-ENCDEC", name: "VIDEO One", qty: 10 }],
    },
    childrenOf,
  );
  const past = placePlannedRun(
    {
      id: "past",
      runNumber: "RUN-0002",
      kind: "OTHER",
      plannedAt: new Date("2026-11-02T00:00:00.000Z"),
      lines: [{ itemId: "video", partNumber: "PROD-ENCDEC", name: "VIDEO One", qty: 70 }],
    },
    childrenOf,
  );
  assert(past.kind === "FINISHED", "a run that is not SMD is treated as a finished run");
  assert(past.month?.month === 11, "2 Nov UTC is still November in Sydney");
  const sydneyMonth = placePlannedRun(
    {
      id: "edge",
      runNumber: "RUN-EDGE",
      kind: "FINISHED",
      plannedAt: new Date("2026-11-30T14:00:00.000Z"),
      lines: [{ itemId: "u88", partNumber: "PROD-U88", name: "U88", qty: 30 }],
    },
    childrenOf,
  );
  assert(sydneyMonth.month?.month === 12, "late on 30 Nov UTC is 1 Dec in Sydney");

  const grouped = groupPlannedRuns([finished, smd, late, undated, past], now);
  assert(grouped.horizon.get("2026-12")?.map((run) => run.number).join(",") === "RUN-0004,SMD-0014", "December keeps the dated runs, run number order");
  assert(grouped.horizon.get("2027-01")?.[0]?.number === "SMD-0099", "January keeps its own run");
  assert(grouped.undated.length === 1 && grouped.undated[0]?.number === "RUN-0099", "a run with no date is listed and not given a month");
  assert(grouped.outside.length === 1 && grouped.outside[0]?.number === "RUN-0002", "a run dated before this month sits outside the horizon");

  const horizonQty = quantitiesInHorizon([finished, smd, late, undated, past], now);
  assert(!horizonQty.demand.some((line) => line.source === "RUN-0099" || line.source === "RUN-0002"), "undated and past runs add no demand");
  assert(!horizonQty.supply.some((line) => line.source === "RUN-0099"), "an undated run adds no supply");
  const decBoardDemand = horizonQty.demand.filter((line) => line.monthKey === "2026-12" && line.itemId === "board").reduce((sum, line) => sum + line.qty, 0);
  const decBoardSupply = horizonQty.supply.filter((line) => line.monthKey === "2026-12" && line.itemId === "board").reduce((sum, line) => sum + line.qty, 0);
  assert(decBoardDemand === 200 && decBoardSupply === 200, "December's board is demanded by the finished run and supplied by the SMD run");

  const covered = projectStock(
    [{ itemId: "board", partNumber: "BOARD", name: "Board", onHand: 110, incoming: 0 }],
    demandByMonth(["2026-12", "2027-01"], [{ monthKey: "2026-12", itemId: "board", qty: 200 }]),
    2,
    demandByMonth(["2026-12", "2027-01"], [{ monthKey: "2026-12", itemId: "board", qty: 200 }]),
  );
  assert(covered[0]?.months[0].balance === 110, "an SMD run in the same month covers the board the finished run needs");
  assert(covered[0]?.firstShortMonth === null, "a covered board is not short");
  assert(covered[0]?.months[0].supply === 200, "the month records the SMD supply");

  const lateCover = projectStock(
    [{ itemId: "board", partNumber: "BOARD", name: "Board", onHand: 0, incoming: 0 }],
    demandByMonth(["2026-12", "2027-01"], [{ monthKey: "2026-12", itemId: "board", qty: 200 }]),
    2,
    demandByMonth(["2026-12", "2027-01"], [{ monthKey: "2027-01", itemId: "board", qty: 200 }]),
  );
  assert(lateCover[0]?.months[0].balance === -200, "a board is short when the SMD run is a later month");
  assert(lateCover[0]?.months[1].balance === 0, "the later SMD run clears the board");
  assert(lateCover[0]?.firstShortMonth === 0, "the first short month stays the month it first went negative");

  const withForecast = demandByMonth(
    ["2026-12"],
    [
      { monthKey: "2026-12", itemId: "screw", qty: 800 },
      { monthKey: "2026-12", itemId: "screw", qty: 10 },
    ],
  );
  assert(withForecast.get("screw")?.[0] === 810, "a forecast line adds on top of the run");
  const labels = labelsByItem([
    { itemId: "screw", source: "RUN-0004" },
    { itemId: "screw", source: "FC-0001" },
    { itemId: "screw", source: "RUN-0004" },
  ]);
  assert(labels.get("screw")?.join(",") === "FC-0001,RUN-0004", "demand is labelled with the forecast number and the run number");
  assert(shortfallQty(0) === 0 && shortfallQty(3) === 0, "a covered balance has no shortfall");
  assert(shortfallQty(-12.5) === 12.5, "a shortfall is the amount below zero");
  assert(shortfallQty(-1e-9) === 0, "float dust is not a shortfall");

  console.log("Finished goods:");
  const goodsKeys = ["2026-12", "2027-01", "2027-02"];
  const goodsBom = new Map<string, { childItemId: string }[]>([
    ["video", [{ childItemId: "board" }]],
    ["u88", [{ childItemId: "amp" }]],
  ]);
  const goodsNow = new Date("2026-12-14T00:00:00.000Z");
  const goodsRuns = [
    placePlannedRun({ id: "r4", runNumber: "RUN-0004", kind: "FINISHED", plannedAt: new Date("2026-12-01T00:00:00.000Z"), lines: [{ itemId: "video", partNumber: "PROD-ENCDEC", name: "VIDEO One", qty: 200 }] }, () => []),
    placePlannedRun({ id: "r6", runNumber: "RUN-0006", kind: "FINISHED", plannedAt: new Date("2027-01-01T00:00:00.000Z"), lines: [{ itemId: "video", partNumber: "PROD-ENCDEC", name: "VIDEO One", qty: 300 }] }, () => []),
    placePlannedRun({ id: "r7", runNumber: "RUN-0007", kind: "FINISHED", plannedAt: new Date("2027-02-01T00:00:00.000Z"), lines: [{ itemId: "video", partNumber: "PROD-ENCDEC", name: "VIDEO One", qty: 500 }] }, () => []),
    placePlannedRun({ id: "r8", runNumber: "RUN-0008", kind: "FINISHED", plannedAt: new Date("2027-01-01T00:00:00.000Z"), lines: [{ itemId: "u88", partNumber: "PROD-U88", name: "U88", qty: 30 }] }, () => []),
    placePlannedRun({ id: "r9", runNumber: "RUN-0009", kind: "FINISHED", plannedAt: new Date("2027-02-01T00:00:00.000Z"), lines: [{ itemId: "u88", partNumber: "PROD-U88", name: "U88", qty: 50 }] }, () => []),
    placePlannedRun({ id: "s14", runNumber: "SMD-0014", kind: "SMD", plannedAt: new Date("2026-12-01T00:00:00.000Z"), lines: [{ itemId: "board", partNumber: "an3170_c_video", name: "Video", qty: 200 }] }, () => []),
    placePlannedRun({ id: "s17", runNumber: "SMD-0017", kind: "SMD", plannedAt: new Date("2027-01-01T00:00:00.000Z"), lines: [{ itemId: "board", partNumber: "an3170_c_video", name: "Video", qty: 300 }] }, () => []),
    placePlannedRun({ id: "s20", runNumber: "SMD-0020", kind: "SMD", plannedAt: new Date("2027-02-01T00:00:00.000Z"), lines: [{ itemId: "board", partNumber: "an3170_c_video", name: "Video", qty: 500 }] }, () => []),
    placePlannedRun({ id: "s23", runNumber: "SMD-0023", kind: "SMD", plannedAt: new Date("2027-01-01T00:00:00.000Z"), lines: [{ itemId: "amp", partNumber: "an3141_b_amp(U88)", name: "Amp", qty: 30 }] }, () => []),
    placePlannedRun({ id: "s25", runNumber: "SMD-0025", kind: "SMD", plannedAt: new Date("2027-02-01T00:00:00.000Z"), lines: [{ itemId: "amp", partNumber: "an3141_b_amp(U88)", name: "Amp", qty: 50 }] }, () => []),
    placePlannedRun({ id: "past", runNumber: "RUN-0002", kind: "FINISHED", plannedAt: new Date("2026-11-02T00:00:00.000Z"), lines: [{ itemId: "video", partNumber: "PROD-ENCDEC", name: "VIDEO One", qty: 70 }] }, () => []),
    placePlannedRun({ id: "lone", runNumber: "SMD-0090", kind: "SMD", plannedAt: new Date("2026-12-01T00:00:00.000Z"), lines: [{ itemId: "orphan", partNumber: "an9999", name: "Orphan", qty: 4 }] }, () => []),
  ];
  const goods = finishedGoodsPlan(
    groupPlannedRuns(goodsRuns, goodsNow).horizon.size
      ? [...groupPlannedRuns(goodsRuns, goodsNow).horizon.values()].flat()
      : [],
    goodsKeys,
    (id) => goodsBom.get(id) ?? [],
  );
  const video = goods.products.find((row) => row.partNumber === "PROD-ENCDEC");
  const u88 = goods.products.find((row) => row.partNumber === "PROD-U88");
  assert(video?.months.map((cell) => cell.qty).join(",") === "200,300,500", "Video One is 200 Dec, 300 Jan, 500 Feb");
  assert(video?.months[0]?.runs[0]?.number === "RUN-0004", "December's Video One quantity is labelled RUN-0004");
  assert(video?.boards.length === 1 && video.boards[0]?.months.map((cell) => cell.qty).join(",") === "200,300,500", "the video board's SMD runs sit under Video One");
  assert(video?.boards[0]?.months[1]?.runs[0]?.number === "SMD-0017", "January's video board is labelled with its SMD run");
  assert(u88?.months.map((cell) => cell.qty).join(",") === "0,30,50", "U88 is blank in December, 30 in January, 50 in February");
  assert(u88?.boards[0]?.partNumber === "an3141_b_amp(U88)" && u88.boards[0]?.months.map((cell) => cell.qty).join(",") === "0,30,50", "the U88 amp board sits under U88");
  assert(!goods.products.some((row) => row.months.some((cell) => cell.runs.some((run) => run.number === "RUN-0002"))), "a run before this month is not a finished-goods column");
  assert(goods.unmatchedBoards.length === 1 && goods.unmatchedBoards[0]?.partNumber === "an9999", "an SMD board with no parent product is listed on its own");

  console.log("Missing-table detection:");
  assert(
    isMissingForecastSchema({
      code: "P2021",
      message: "The table `public.ForecastOrder` does not exist in the current database.",
      meta: { modelName: "ForecastOrder", table: "public.ForecastOrder" },
    }),
    "Prisma P2021 for ForecastOrder is the missing-schema case",
  );
  assert(
    !isMissingForecastSchema({
      code: "P2021",
      message: "The table `public.Item` does not exist in the current database.",
      meta: { modelName: "Item", table: "public.Item" },
    }),
    "a missing Item table is not reported as a forecast outage",
  );
  assert(
    isMissingForecastSchema({ code: "P2002", message: "Unique constraint failed", cause: { code: "42P01", message: 'relation "ForecastLine" does not exist' } }),
    "a wrapped Postgres undefined-table error is recognised",
  );

  console.log("SQL file:");
  const sqlPath = resolve("sql/2026-12-09-forecast-orders.sql");
  const sql = readFileSync(sqlPath, "utf8");
  const body = sql
    .replace(/--.*$/gm, "")
    .replace(/\bON\s+DELETE\b/gi, "")
    .replace(/\bON\s+UPDATE\b/gi, "");
  assert(!/\b(DROP|DELETE|TRUNCATE|UPDATE)\b/i.test(body), "SQL has no DROP, DELETE, TRUNCATE, or UPDATE statement");
  const alters = [...body.matchAll(/ALTER\s+TABLE\s+"([^"]+)"/gi)].map((match) => match[1]);
  assert(alters.length > 0, "SQL adds foreign keys with ALTER TABLE");
  assert(
    alters.every((name) => name === "ForecastOrder" || name === "ForecastSource" || name === "ForecastLine"),
    `ALTER TABLE only touches the new forecast tables (saw ${alters.join(", ")})`,
  );
  for (const table of ["ForecastOrder", "ForecastSource", "ForecastLine"]) {
    assert(body.includes(`CREATE TABLE IF NOT EXISTS "${table}"`), `${table} is created`);
  }
  assert(!/ALTER\s+TABLE\s+"(Item|User|PurchaseOrder|InventoryTxn|ProductionRun)"/i.test(body), "no existing table is altered");
}

async function database() {
  const url = process.env.FORECAST_TEST_DATABASE_URL;
  if (!url) {
    console.log("\nSkipping database checks (FORECAST_TEST_DATABASE_URL unset).");
    return;
  }
  assertLocalDatabase(url);
  process.env.DATABASE_URL = url;
  process.env.DIRECT_URL = url;
  const { PrismaClient } = await import("@prisma/client");
  const prisma = new PrismaClient({ datasources: { db: { url } } });
  const parsed = new URL(url);
  const psqlEnv = {
    ...process.env,
    PGHOST: parsed.hostname,
    PGPORT: parsed.port || "5432",
    PGUSER: decodeURIComponent(parsed.username),
    PGPASSWORD: decodeURIComponent(parsed.password),
    PGDATABASE: parsed.pathname.replace(/^\//, ""),
  };
  const applySql = () => {
    execFileSync("psql", ["-v", "ON_ERROR_STOP=1", "-f", resolve("sql/2026-12-09-forecast-orders.sql")], {
      env: psqlEnv,
      stdio: ["ignore", "pipe", "pipe"],
    });
  };
  try {
    console.log("\nDatabase round trip (local only):");
    const marker = `FC-TEST-${Date.now()}`;
    const beforeParts = await prisma.item.count();
    const beforePos = await prisma.purchaseOrder.count();
    const beforeTxns = await prisma.inventoryTxn.count();

    const user = await prisma.user.create({
      data: { email: `${marker}@example.test`, name: "Forecast verify", role: "OPERATOR" },
      select: { id: true },
    });
    const product = await prisma.item.create({
      data: { partNumber: `${marker}-PROD`, name: "Forecast product", type: "PRODUCT", onHand: 7 },
      select: { id: true },
    });
    const part = await prisma.item.create({
      data: { partNumber: `${marker}-PART`, name: "Forecast part", type: "PART", onHand: 40 },
      select: { id: true, onHand: true },
    });
    const other = await prisma.item.create({
      data: { partNumber: `${marker}-OTHER`, name: "Untouched part", type: "PART", onHand: 3 },
      select: { id: true },
    });
    await prisma.bomLine.create({ data: { parentItemId: product.id, childItemId: part.id, qtyPer: 2 } });

    const order = await prisma.forecastOrder.create({
      data: {
        number: marker,
        year: 2026,
        month: 12,
        note: "verify",
        userId: user.id,
        sources: { create: { productItemId: product.id, qty: 4 } },
      },
      select: { id: true },
    });
    const source = await prisma.forecastSource.findFirstOrThrow({ where: { forecastId: order.id } });
    await prisma.forecastLine.create({
      data: { forecastId: order.id, itemId: part.id, qty: 8, sourceId: source.id },
    });
    await prisma.forecastLine.create({
      data: { forecastId: order.id, itemId: part.id, qty: 1, sourceId: null },
    });

    const partAfter = await prisma.item.findUniqueOrThrow({ where: { id: part.id }, select: { onHand: true } });
    assert(partAfter.onHand === 40, `creating a forecast left on-hand at 40 (got ${partAfter.onHand})`);
    assert((await prisma.purchaseOrder.count()) === beforePos, "no purchase order was created");
    assert((await prisma.inventoryTxn.count()) === beforeTxns, "no inventory transaction was written");

    // Deleting the part cascades the forecast lines and must not touch the other part.
    await prisma.item.delete({ where: { id: part.id } });
    assert((await prisma.forecastLine.count({ where: { forecastId: order.id } })) === 0, "deleting a part removes its forecast lines");
    const otherAfter = await prisma.item.findUniqueOrThrow({ where: { id: other.id }, select: { onHand: true } });
    assert(otherAfter.onHand === 3, "deleting one part did not change another part's stock");

    // Drop only the forecast tables, then prove an ordinary item delete still works
    // and that a forecast read fails in the way the pages catch.
    await prisma.$executeRawUnsafe('DROP TABLE IF EXISTS "ForecastLine" CASCADE');
    await prisma.$executeRawUnsafe('DROP TABLE IF EXISTS "ForecastSource" CASCADE');
    await prisma.$executeRawUnsafe('DROP TABLE IF EXISTS "ForecastOrder" CASCADE');
    await prisma.item.delete({ where: { id: other.id } });
    assert((await prisma.item.findUnique({ where: { id: other.id } })) === null, "item delete works while forecast tables are absent");

    let missing = false;
    try {
      await prisma.forecastOrder.findMany();
    } catch (error) {
      missing = isMissingForecastSchema(error);
    }
    assert(missing, "a query against the dropped forecast table is recognised");

    // Apply the hand-written SQL on top of the existing Item and User tables.
    applySql();
    const again = await prisma.forecastOrder.create({
      data: { number: `${marker}-2`, year: 2027, month: 1, userId: user.id },
      select: { id: true },
    });
    const restoredPart = await prisma.item.create({
      data: { partNumber: `${marker}-PART2`, name: "Forecast part 2", type: "PART", onHand: 9 },
      select: { id: true },
    });
    await prisma.forecastLine.create({ data: { forecastId: again.id, itemId: restoredPart.id, qty: 2 } });
    applySql(); // second apply is a no-op
    const hand = await prisma.forecastLine.findMany({ where: { forecastId: again.id } });
    assert(hand.length === 1 && hand[0]?.qty === 2, "the hand-written SQL matches the Prisma client");
    const still = await prisma.item.findUniqueOrThrow({ where: { id: restoredPart.id }, select: { onHand: true } });
    assert(still.onHand === 9, "lines written through the hand-written tables did not move stock");

    await prisma.item.delete({ where: { id: restoredPart.id } });
    assert(
      (await prisma.forecastLine.count({ where: { forecastId: again.id } })) === 0,
      "the hand-written foreign key removes a part's forecast lines",
    );

    await prisma.forecastOrder.delete({ where: { id: again.id } });
    assert((await prisma.forecastOrder.findUnique({ where: { id: again.id } })) === null, "the forecast itself can be deleted");
    await prisma.item.delete({ where: { id: product.id } });
    await prisma.user.delete({ where: { id: user.id } });
    assert((await prisma.item.count()) === beforeParts, "test items were removed");
  } finally {
    await prisma.$disconnect();
  }
}

async function main() {
  pure();
  await database();
  console.log("\nForecast checks passed.");
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
