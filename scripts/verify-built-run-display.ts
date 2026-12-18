/**
 * A built run must be described by its stock ledger, not by re-planning it
 * against whatever is on the shelf today.
 *
 * RUN-0005 took 150 of each of three boards. After that, those boards had
 * 0, 20 and 110 left. planRun() reports those leftovers as "from stock" and
 * invents a shortage. The built-run view has to say 150 consumed, and keep
 * today's on-hand in a separate figure.
 *
 *   npx tsx scripts/verify-built-run-display.ts
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { builtConsumptionRows, summarizeBuiltRunLedger, sumLedger } from "@/lib/production/built-run";

let pass = 0;
let fail = 0;
function check(label: string, actual: unknown, expected: unknown) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (ok) pass++;
  else fail++;
  console.log(
    `  ${ok ? "PASS" : "FAIL"}  ${label}${ok ? "" : `  got ${JSON.stringify(actual)}, wanted ${JSON.stringify(expected)}`}`,
  );
}

console.log("\nBuilt-run ledger");

const ledger = summarizeBuiltRunLedger([
  { itemId: "board-a", qtyDelta: -150, type: "BUILD_CONSUMPTION" },
  { itemId: "board-b", qtyDelta: -150, type: "BUILD_CONSUMPTION" },
  { itemId: "board-c", qtyDelta: -150, type: "BUILD_CONSUMPTION" },
  { itemId: "board-out", qtyDelta: 150, type: "BUILD_OUTPUT" },
  { itemId: "board-out", qtyDelta: 20, type: "BUILD_OUTPUT" },
  { itemId: "cap", qtyDelta: -100, type: "BUILD_CONSUMPTION" },
  { itemId: "cap", qtyDelta: -50, type: "BUILD_CONSUMPTION" },
  { itemId: "noise", qtyDelta: -5, type: "ADJUSTMENT" },
  { itemId: "odd", qtyDelta: 4, type: "BUILD_CONSUMPTION" },
]);

check("consumption is the absolute delta, summed per item", ledger.consumedByItem.get("cap"), 150);
check("a positive consumption row still counts as taken", ledger.consumedByItem.get("odd"), 4);
check("adjustments are not consumption or output", ledger.consumedByItem.has("noise"), false);
check("adjustments are not output", ledger.outputByItem.has("noise"), false);
check("output deltas sum, and are not counted as consumed", ledger.outputByItem.get("board-out"), 170);
check("an output item is not also consumed", ledger.consumedByItem.has("board-out"), false);
check("produced total is the sum of BUILD_OUTPUT", sumLedger(ledger.outputByItem), 170);

// The shelf after RUN-0005: 0, 20 and 110 left. The run had taken 150 of each.
const consumed = new Map([
  ["board-a", 150],
  ["board-b", 150],
  ["board-c", 150],
]);
const planned = [
  { itemId: "board-c", partNumber: "SMD-C", name: "Board C", required: 150, onHand: 110 },
  { itemId: "board-a", partNumber: "SMD-A", name: "Board A", required: 150, onHand: 0 },
  { itemId: "board-b", partNumber: "SMD-B", name: "Board B", required: 150, onHand: 20 },
];
const boards = builtConsumptionRows(planned, [], consumed, "boards");
check(
  "consumed stays 150 even when today's on-hand is the leftover",
  boards.map((row) => row.consumed),
  [150, 150, 150],
);
check(
  "today's on-hand is kept apart from what was consumed",
  boards.map((row) => row.onHand),
  [0, 20, 110],
);
check(
  "rows are ordered by part number, not by how empty the shelf is",
  boards.map((row) => row.partNumber),
  ["SMD-A", "SMD-B", "SMD-C"],
);
check(
  "needed quantity is unchanged",
  boards.map((row) => row.required),
  [150, 150, 150],
);

const withExtras = builtConsumptionRows(
  [{ itemId: "res", partNumber: "RESS-1", name: "Resistor", required: 10, onHand: 4 }],
  [
    { id: "old-board", partNumber: "SMD-OLD", name: "Retired board", type: "ASSEMBLY", onHand: 3 },
    { id: "old-part", partNumber: "CAPS-9", name: "Retired cap", type: "PART", onHand: 1 },
    { id: "res", partNumber: "RESS-1", name: "Resistor", type: "PART", onHand: 4 },
  ],
  new Map([
    ["res", 10],
    ["old-board", 6],
    ["old-part", 2],
  ]),
  "parts",
);
check(
  "parts table keeps the requirement and appends a consumed part the BOM dropped",
  withExtras.map((row) => [row.partNumber, row.consumed, row.required]),
  [
    ["CAPS-9", 2, null],
    ["RESS-1", 10, 10],
  ],
);
check(
  "a dropped board does not land in the parts table",
  withExtras.some((row) => row.partNumber === "SMD-OLD"),
  false,
);

const boardsWithRetired = builtConsumptionRows(
  [],
  [{ id: "old-board", partNumber: "SMD-OLD", name: "Retired board", type: "ASSEMBLY", onHand: 3 }],
  new Map([["old-board", 6]]),
  "boards",
);
check(
  "a consumed board the BOM dropped still shows, with no current requirement",
  boardsWithRetired.map((row) => [row.partNumber, row.consumed, row.required, row.onHand]),
  [["SMD-OLD", 6, null, 3]],
);

check(
  "a requirement with no ledger row shows zero consumed",
  builtConsumptionRows(
    [{ itemId: "new", partNumber: "NEW-1", name: "Added later", required: 8, onHand: 8 }],
    [],
    new Map(),
    "parts",
  ).map((row) => row.consumed),
  [0],
);

console.log("\nRun detail page");
const page = readFileSync(join(process.cwd(), "src/app/(app)/production/[id]/page.tsx"), "utf8");
check("planned runs still say from stock", page.includes("From stock"), true);
check("planned runs still have a short column", />\s*Short\s*</.test(page), true);
check("planned finished runs still have the boards-short tile", page.includes('label="Boards short"'), true);
check("planned runs still have the parts-short tile", page.includes('label="Parts short"'), true);
check("built runs load the production-run ledger", page.includes('refType: "ProductionRun"'), true);
check("built runs label the ledger quantity consumed", />\s*Consumed\s*</.test(page), true);
check("live on-hand is labeled stock now", />\s*Stock now\s*</.test(page), true);
check("built finished runs summarize boards consumed", page.includes('label="Boards consumed"'), true);
check("built runs summarize parts consumed", page.includes('label="Parts consumed"'), true);
check("built SMD runs show ledger output", page.includes('label="Boards produced"'), true);
check("the short-parts card is not shown for a built run", page.includes("!isBuilt && plan.shortParts.length > 0"), true);

console.log(`\n${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
