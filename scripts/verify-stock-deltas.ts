/**
 * The on-hand update has to apply the net of every movement for an item. A single
 * SQL VALUES row per id drops the rest, which is how an SMD board could be consumed
 * and produced in one run and still miss one of those stock changes.
 *
 *   npx tsx scripts/verify-stock-deltas.ts
 */
import { netOnHandDeltas } from "@/lib/production/stock-deltas";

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

console.log("\nNet on-hand deltas");
check(
  "a board consumed and produced in the same run keeps both",
  netOnHandDeltas([
    { itemId: "board", qty: -2 },
    { itemId: "resistor", qty: -10 },
    { itemId: "board", qty: 5 },
  ]),
  [
    { itemId: "board", qty: 3 },
    { itemId: "resistor", qty: -10 },
  ],
);
check(
  "duplicate requirements of one part sum",
  netOnHandDeltas([
    { itemId: "cap", qty: -4 },
    { itemId: "cap", qty: -6 },
  ]),
  [{ itemId: "cap", qty: -10 }],
);
check(
  "a net of zero is left out of the balance update",
  netOnHandDeltas([
    { itemId: "board", qty: -4 },
    { itemId: "board", qty: 4 },
  ]),
  [],
);
check(
  "a single movement is unchanged",
  netOnHandDeltas([{ itemId: "board", qty: 8 }]),
  [{ itemId: "board", qty: 8 }],
);
check("nothing to move stays empty", netOnHandDeltas([]), []);

console.log(`\n${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
