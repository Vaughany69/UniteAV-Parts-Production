/**
 * SMD and finished-build lists must follow the date printed in the Planned
 * column, newest first. createdAt is only a tie-breaker.
 *
 *   npx tsx scripts/verify-run-order.ts
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  compareProductionRunsNewestFirst,
  productionRunListDate,
} from "@/lib/production/run-list";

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

function run(
  runNumber: string,
  plannedAt: string | null,
  createdAt: string,
): { runNumber: string; plannedAt: Date | null; createdAt: Date } {
  return {
    runNumber,
    plannedAt: plannedAt ? new Date(plannedAt) : null,
    createdAt: new Date(createdAt),
  };
}

console.log("\nProduction run list order");

check(
  "the list date is the planned date when one is set",
  productionRunListDate(run("SMD-0001", "2026-12-20T00:00:00.000Z", "2026-12-01T00:00:00.000Z")).toISOString(),
  "2026-12-20T00:00:00.000Z",
);
check(
  "the list date falls back to createdAt when there is no planned date",
  productionRunListDate(run("SMD-0002", null, "2026-12-18T00:00:00.000Z")).toISOString(),
  "2026-12-18T00:00:00.000Z",
);

const scrambled = [
  run("SMD-0010", "2026-12-10T00:00:00.000Z", "2026-12-21T09:00:00.000Z"),
  run("SMD-0012", "2026-12-22T00:00:00.000Z", "2026-12-05T09:00:00.000Z"),
  run("SMD-0011", "2026-12-15T00:00:00.000Z", "2026-12-20T09:00:00.000Z"),
];
check(
  "newest planned date sits at the top even when it was created first",
  [...scrambled].sort(compareProductionRunsNewestFirst).map((r) => r.runNumber),
  ["SMD-0012", "SMD-0011", "SMD-0010"],
);

const sameDay = [
  run("SMD-0020", "2026-12-22T00:00:00.000Z", "2026-12-20T08:00:00.000Z"),
  run("SMD-0022", "2026-12-22T00:00:00.000Z", "2026-12-21T08:00:00.000Z"),
  run("SMD-0021", "2026-12-22T00:00:00.000Z", "2026-12-21T08:00:00.000Z"),
];
check(
  "same-day runs break the tie by createdAt, then run number, both descending",
  [...sameDay].sort(compareProductionRunsNewestFirst).map((r) => r.runNumber),
  ["SMD-0022", "SMD-0021", "SMD-0020"],
);

const mixedNull = [
  run("SMD-0030", "2026-12-10T00:00:00.000Z", "2026-12-01T00:00:00.000Z"),
  run("SMD-0031", null, "2026-12-18T00:00:00.000Z"),
];
check(
  "an undated run sorts by the created date the list prints",
  [...mixedNull].sort(compareProductionRunsNewestFirst).map((r) => r.runNumber),
  ["SMD-0031", "SMD-0030"],
);

const page = readFileSync(join(process.cwd(), "src/app/(app)/production/page.tsx"), "utf8");
const loader = readFileSync(join(process.cwd(), "src/lib/production/run-list.ts"), "utf8");
check("the production list loads runs through the dated list query", page.includes("loadProductionRunsForList(runKind)"), true);
check("the production list no longer orders runs by createdAt alone", page.includes('orderBy: [{ createdAt: "desc" }]'), false);
check("the production list renders runs in query order", /\{runs\.map\(\(r\) => \{/.test(page), true);
check("the production list does not re-sort runs in the page", /runs\.sort\(/.test(page) || /\[\.\.\.runs\]\.sort/.test(page), false);
check(
  "the list query orders by the displayed run date, newest first",
  loader.includes('ORDER BY COALESCE("plannedAt", "createdAt") DESC'),
  true,
);
check("the list query breaks ties with createdAt descending", loader.includes('"createdAt" DESC'), true);
check("the list query breaks remaining ties with run number descending", loader.includes('"runNumber" DESC'), true);

const history = readFileSync(join(process.cwd(), "src/app/(app)/production/page.tsx"), "utf8");
check(
  "build history stays newest date first",
  history.includes('orderBy: [{ date: "desc" }, { createdAt: "desc" }]'),
  true,
);

console.log(`\n${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
