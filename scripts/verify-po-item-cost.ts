/**
 * The part-cost rule, without a database.
 *
 * Placing, editing, or deleting a purchase order sets Item.unitCost from the
 * unit price on the most recent remaining order for that part. These checks
 * run the decision itself: which order wins, and what the home-currency price
 * is. They do not connect to Postgres.
 *
 *   npm run verify:po-item-cost
 */
import {
  decideItemCost,
  homeCostFromLine,
  latestPoSupplierError,
  orderDay,
  planCostUpdates,
  poStatusCounts,
  unreliableCostNote,
  type CostLine,
} from "@/lib/po-item-cost";

let pass = 0;
let fail = 0;

function check(label: string, actual: unknown, expected: unknown) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (ok) pass++;
  else fail++;
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${label}${ok ? "" : `  got ${JSON.stringify(actual)}, wanted ${JSON.stringify(expected)}`}`);
}

const HOME = "AUD";
const SUPPLIER = "sup-digikey";

function line(over: Partial<CostLine> & Pick<CostLine, "lineId" | "poId" | "unitCost">): CostLine {
  return {
    itemId: "item-1",
    poNumber: over.poId,
    status: "DRAFT",
    orderedAt: null,
    createdAt: new Date("2026-06-01T00:00:00Z"),
    currency: "AUD",
    fxToHome: 1,
    supplierId: SUPPLIER,
    ...over,
  };
}

function costs(current: number | null): Map<string, number | null> {
  return new Map([["item-1", current]]);
}

function planned(lines: CostLine[], current: number | null) {
  const result = planCostUpdates(["item-1"], lines, costs(current), HOME);
  if (!result.ok) throw new Error(`expected a plan, got ${result.error}`);
  return result;
}

console.log("\nCreate — a new draft, in any status, sets the part cost");
{
  const created = line({
    lineId: "new",
    poId: "po-new",
    poNumber: "PO-0100",
    status: "DRAFT",
    unitCost: 14,
    createdAt: new Date("2026-06-11T01:00:00Z"),
  });
  const plan = planned([created], 10);
  check("a draft line is enough", plan.updates, [
    { itemId: "item-1", homeCost: 14, supplierId: SUPPLIER, poNumber: "PO-0100" },
  ]);
  check("ordered and cancelled count the same", poStatusCounts("ORDERED") && poStatusCounts("CANCELLED") && poStatusCounts("DRAFT"), true);

  const cancelled = line({
    lineId: "c",
    poId: "po-c",
    status: "CANCELLED",
    unitCost: 21,
    orderedAt: new Date("2026-07-01T00:00:00Z"),
    createdAt: new Date("2026-05-01T00:00:00Z"),
  });
  const olderOrdered = line({
    lineId: "o",
    poId: "po-o",
    status: "ORDERED",
    unitCost: 4,
    orderedAt: new Date("2026-06-01T00:00:00Z"),
    createdAt: new Date("2026-06-15T00:00:00Z"),
  });
  check(
    "a later cancelled order beats an earlier ordered one",
    decideItemCost("item-1", [olderOrdered, cancelled], HOME).homeCost,
    21,
  );
}

console.log("\nEdit — the latest order wins, not the line that was just typed");
{
  const older = line({
    lineId: "old",
    poId: "po-old",
    poNumber: "PO-0001",
    unitCost: 5,
    orderedAt: new Date("2026-06-01T00:00:00Z"),
    createdAt: new Date("2026-05-01T00:00:00Z"),
  });
  const latest = line({
    lineId: "new",
    poId: "po-new",
    poNumber: "PO-0002",
    unitCost: 9,
    orderedAt: new Date("2026-06-20T00:00:00Z"),
    createdAt: new Date("2026-06-10T00:00:00Z"),
  });
  check("before the edit the latest price is kept", planned([older, latest], 9).updates, []);

  const editedOlder = { ...older, unitCost: 100 };
  check("editing an older order does not move the part cost", planned([editedOlder, latest], 9).updates, []);

  const editedLatest = { ...latest, unitCost: 12 };
  check("editing the latest order does", planned([older, editedLatest], 9).updates, [
    { itemId: "item-1", homeCost: 12, supplierId: SUPPLIER, poNumber: "PO-0002" },
  ]);
}

console.log("\nDelete — recompute from what remains, and never clear the cost");
{
  const older = line({
    lineId: "old",
    poId: "po-old",
    poNumber: "PO-0001",
    unitCost: 7,
    status: "DRAFT",
    createdAt: new Date("2026-05-01T00:00:00Z"),
  });
  const latest = line({
    lineId: "new",
    poId: "po-new",
    poNumber: "PO-0002",
    unitCost: 12,
    status: "DRAFT",
    createdAt: new Date("2026-06-01T00:00:00Z"),
  });
  const afterLine = planned([older], 12);
  check("deleting the latest line falls back to the one before it", afterLine.updates, [
    { itemId: "item-1", homeCost: 7, supplierId: SUPPLIER, poNumber: "PO-0001" },
  ]);

  const afterOrder = planned(
    [older, latest].filter((row) => row.poId !== "po-new"),
    12,
  );
  check("deleting that order does the same", afterOrder.updates, afterLine.updates);

  const none = planned([], 12);
  check("the last line leaves the cost alone", none.updates, []);
  check("and does not describe a conversion problem", none.unreliablePoNumbers, []);
  check("a zero price is not a price paid, so the cost stays", planned([{ ...latest, unitCost: 0 }], 12).updates, []);
}

console.log("\nA tie on the order date uses the latest created");
{
  // Same UTC day. A's sent timestamp is later in the day; B was created later.
  const a = line({
    lineId: "a",
    poId: "po-a",
    poNumber: "PO-A",
    unitCost: 5,
    orderedAt: new Date("2026-06-01T18:00:00Z"),
    createdAt: new Date("2026-05-01T09:00:00Z"),
  });
  const b = line({
    lineId: "b",
    poId: "po-b",
    poNumber: "PO-B",
    unitCost: 9,
    status: "DRAFT",
    orderedAt: new Date("2026-06-01T08:00:00Z"),
    createdAt: new Date("2026-05-20T09:00:00Z"),
  });
  check("both fall on 2026-06-01", orderDay(a) === orderDay(b) && orderDay(a) === "2026-06-01", true);
  check("the one created later wins", decideItemCost("item-1", [a, b], HOME).homeCost, 9);

  const earlierDay = line({
    lineId: "early",
    poId: "po-early",
    unitCost: 30,
    orderedAt: null,
    createdAt: new Date("2026-06-02T00:00:00Z"),
  });
  const laterDay = line({
    lineId: "later",
    poId: "po-later",
    poNumber: "PO-LATER",
    unitCost: 3,
    orderedAt: new Date("2026-06-10T00:00:00Z"),
    createdAt: new Date("2026-05-01T00:00:00Z"),
  });
  check("a later order date beats a later created date", decideItemCost("item-1", [earlierDay, laterDay], HOME).poNumber, "PO-LATER");
  check(
    "a draft's order date is the day it was raised",
    orderDay({ orderedAt: null, createdAt: new Date("2026-06-02T00:00:00Z") }),
    "2026-06-02",
  );
  check(
    "a sent order's order date is the day it was sent",
    orderDay({ orderedAt: new Date("2026-06-10T15:00:00Z"), createdAt: new Date("2026-05-01T00:00:00Z") }),
    "2026-06-10",
  );
}

console.log("\nCurrency — home is AUD, using the rate stored on the order");
{
  const fx = 1.54321;
  check("USD 10 at 1.54321 is 15.4321 AUD", homeCostFromLine({ unitCost: 10, currency: "USD", fxToHome: fx }, HOME), {
    ok: true,
    cost: 15.4321,
  });
  const usd = line({
    lineId: "usd",
    poId: "po-usd",
    poNumber: "PO-USD",
    unitCost: 10,
    currency: "USD",
    fxToHome: fx,
  });
  check("that price is what the part is set to", planned([usd], 20).updates[0]?.homeCost, 15.4321);

  check(
    "an AUD line is already the cost, even if a stray rate is stored",
    homeCostFromLine({ unitCost: 10, currency: "AUD", fxToHome: fx }, HOME),
    { ok: true, cost: 10 },
  );
  check("aud and AUD are the same currency", homeCostFromLine({ unitCost: 10, currency: "aud", fxToHome: fx }, "AUD"), {
    ok: true,
    cost: 10,
  });

  const seeded = 26.35 / fx;
  const roundTrip = line({ lineId: "rt", poId: "po-rt", unitCost: seeded, currency: "USD", fxToHome: fx });
  check(
    "seeding a foreign line from the part cost does not change it",
    planned([roundTrip], 26.35).updates,
    [],
  );

  const fallback = line({
    lineId: "fb",
    poId: "po-fb",
    poNumber: "PO-FB",
    unitCost: 10,
    currency: "USD",
    fxToHome: 1,
  });
  const fallbackPlan = planned([fallback], 20);
  check("a foreign order stored at rate 1 is not converted", fallbackPlan.updates, []);
  check("and the order is named", fallbackPlan.unreliablePoNumbers, ["PO-FB"]);
  check(
    "the note says the cost was left alone",
    unreliableCostNote(fallbackPlan.unreliablePoNumbers, HOME),
    "PO-FB is priced in a currency that could not be converted to AUD from the rate stored on the order, so the part cost was left unchanged.",
  );
  check("a rate of 0 is not a rate", homeCostFromLine({ unitCost: 10, currency: "USD", fxToHome: 0 }, HOME).ok, false);
  check("a negative rate is not a rate", homeCostFromLine({ unitCost: 10, currency: "USD", fxToHome: -2 }, HOME).ok, false);
  check("a blank currency is not converted", homeCostFromLine({ unitCost: 10, currency: "  ", fxToHome: fx }, HOME).ok, false);
  check(
    "an unusable latest line does not fall through to an older one",
    decideItemCost(
      "item-1",
      [usd, { ...fallback, createdAt: new Date("2026-06-02T00:00:00Z") }],
      HOME,
    ).action,
    "keep",
  );
}

console.log("\nA price change still has to name a supplier");
{
  const priced = line({
    lineId: "p",
    poId: "po-p",
    poNumber: "PO-0008",
    unitCost: 14,
    supplierId: null,
  });
  const refused = planCostUpdates(["item-1"], [priced], costs(10), HOME);
  check("missing supplier refuses the update", refused.ok, false);
  if (!refused.ok) check("and names the order", refused.error, latestPoSupplierError("PO-0008"));

  const unchanged = planCostUpdates(["item-1"], [priced], costs(14), HOME);
  check("the same price needs no supplier", unchanged.ok && unchanged.updates.length === 0, true);
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail > 0 ? 1 : 0);
