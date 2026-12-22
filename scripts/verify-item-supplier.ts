/**
 * Check the multi-supplier linking rules that do not need a database.
 *
 *   npx tsx scripts/verify-item-supplier.ts
 */
import { LINKABLE_PO_STATUSES, shouldLinkPoSuppliers } from "@/lib/item-supplier";
import { toHomeCurrency } from "@/lib/po-create";

let pass = 0;
let fail = 0;
function check(label: string, actual: unknown, expected: unknown) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (ok) pass++;
  else fail++;
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${label}${ok ? "" : `  got ${JSON.stringify(actual)}, wanted ${JSON.stringify(expected)}`}`);
}

console.log("\nWhich purchase orders link their supplier onto parts");
check("linkable statuses", [...LINKABLE_PO_STATUSES], ["ORDERED", "PARTIAL", "RECEIVED"]);
for (const status of ["DRAFT", "CANCELLED"]) {
  check(`${status} with a supplier does not link`, shouldLinkPoSuppliers(status, "sup-1"), false);
}
for (const status of ["ORDERED", "PARTIAL", "RECEIVED"]) {
  check(`${status} with a supplier links`, shouldLinkPoSuppliers(status, "sup-1"), true);
}
check("ORDERED with no supplier does not link", shouldLinkPoSuppliers("ORDERED", null), false);
check("ORDERED with a blank supplier does not link", shouldLinkPoSuppliers("ORDERED", ""), false);

console.log("\nLast unit cost is stored in the home currency");
check("AUD order keeps the line price", toHomeCurrency(1.25, 1), 1.25);
check("USD order converts at the frozen rate", toHomeCurrency(2, 1.5), 3);

console.log(`\n${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
