/**
 * What a part's unit cost becomes after a purchase order changes.
 *
 * Item.unitCost is the home-currency price (Settings.currency, AUD for this
 * business). It follows the unit price on the most recent purchase order for
 * that part. Nothing here reads or writes the database — po-item-cost-sync.ts
 * does that, and only after a PO or line is created, edited, or deleted. Old
 * orders are not walked, and an item whose orders are left alone keeps the
 * cost it already has.
 *
 * Most recent: the UTC calendar day of `orderedAt` when that is set, otherwise
 * the UTC day of `createdAt`. A draft has no `orderedAt`; the day it was raised
 * is its order date, and a draft still counts. Marking an order sent moves its
 * order date to that day. Two orders that share the UTC day are ordered by
 * `createdAt`, latest first. The day is UTC because that is the calendar day
 * the app prints on Vercel, where `fmtDate` runs in UTC.
 *
 * Status is not a filter. DRAFT, ORDERED, PARTIAL, RECEIVED and CANCELLED all
 * count. Dean leaves orders in draft, and a draft is still an order placed.
 *
 * Currency: a line's `unitCost` is in the PO's currency. `fxToHome` is home
 * units per 1 unit of that currency, frozen on the order — the same figure
 * `toHomeCurrency` multiplies by. See `homeCostFromLine` for when that
 * multiplication is trustworthy and when the existing cost is left alone.
 */

import { historySupplierForPo, PO_SUPPLIER_REQUIRED, costChangeRecordsHistory } from "@/lib/price-supplier";

export interface CostLine {
  itemId: string;
  lineId: string;
  /** Unit price in the purchase order's currency, not the home currency. */
  unitCost: number;
  poId: string;
  poNumber: string;
  /** Recorded so callers pass it through. It never drops a line. */
  status: string;
  orderedAt: Date | null;
  createdAt: Date;
  currency: string;
  fxToHome: number;
  supplierId: string | null;
}

export interface CostUpdate {
  itemId: string;
  homeCost: number;
  supplierId: string;
  poNumber: string;
}

export interface ItemCostDecision {
  itemId: string;
  /**
   * "set" is a positive home-currency price from the latest line.
   * "keep" leaves Item.unitCost as it is: no line remains, the latest price
   * is not a positive number, or that line cannot be converted reliably.
   * A cost is never cleared.
   */
  action: "keep" | "set";
  homeCost: number | null;
  supplierId: string | null;
  poNumber: string | null;
  /** The latest line exists, but its stored rate cannot convert it. */
  unreliable: boolean;
}

/** UTC day, `YYYY-MM-DD`. Later in the string is a later day. */
export function orderDay(po: { orderedAt: Date | null; createdAt: Date }): string {
  const when = po.orderedAt ?? po.createdAt;
  return when.toISOString().slice(0, 10);
}

/**
 * Every stored status counts. A blank status is not a real row; anything else,
 * including a status this file does not name, still counts.
 */
export function poStatusCounts(status: string): boolean {
  return status.trim() !== "";
}

/**
 * Sort comparator: a negative result means `a` is more recent than `b`.
 *
 * Order day first, then `createdAt`, then purchase-order id, then line id.
 * The last two only stop two rows created in the same millisecond from
 * trading places. One order normally has one line per part; if it has two,
 * the greater line id wins and the choice does not move between reads.
 */
export function compareCostLines(a: CostLine, b: CostLine): number {
  const day = orderDay(b).localeCompare(orderDay(a));
  if (day !== 0) return day;
  const created = b.createdAt.getTime() - a.createdAt.getTime();
  if (created !== 0) return created;
  const po = b.poId.localeCompare(a.poId);
  if (po !== 0) return po;
  return b.lineId.localeCompare(a.lineId);
}

export function latestCostLine(lines: CostLine[]): CostLine | null {
  let best: CostLine | null = null;
  for (const line of lines) {
    if (!poStatusCounts(line.status)) continue;
    if (!best || compareCostLines(line, best) < 0) best = line;
  }
  return best;
}

export type HomeCost =
  | { ok: true; cost: number }
  | { ok: false; reason: "not-a-price" | "unreliable-fx" };

function normalizedCurrency(value: string): string {
  return value.trim().toUpperCase();
}

/**
 * The line price in the home currency, or a reason not to use it.
 *
 * Reliable:
 * - The order is already in the home currency. The figure on the line is the
 *   cost. A stray `fxToHome` must not rescale an AUD price.
 * - The order is in another currency and `fxToHome` is a finite number
 *   greater than 0 and not exactly 1. The home cost is `unitCost * fxToHome`,
 *   the same formula as `toHomeCurrency`.
 *
 * Not reliable — the caller leaves the existing cost alone and does not try
 * another order, another rate, or a made-up factor of 1:
 * - `fxToHome` is missing, not finite, or not positive.
 * - The currency is blank, or the home currency is blank.
 * - The order is in a foreign currency and `fxToHome` is exactly 1.
 *   `orderCurrencyFor` and the auto-order sweep store 1 when no rate could be
 *   fetched. That 1 is not an exchange rate. A genuine 1:1 rate would look
 *   the same in this column, and the only writer of 1 on a foreign order is
 *   that fallback, so it is not treated as a conversion.
 *
 * Zero or negative is not a price paid. `setItemCost` already refuses those,
 * and they must not wipe a known cost. The next-older order is not consulted:
 * the latest order is the one that counts, and if its price is unusable the
 * part keeps what it has.
 */
export function homeCostFromLine(
  line: Pick<CostLine, "unitCost" | "currency" | "fxToHome">,
  homeCurrency: string,
): HomeCost {
  if (!Number.isFinite(line.unitCost) || line.unitCost <= 0) return { ok: false, reason: "not-a-price" };

  const currency = normalizedCurrency(line.currency);
  const home = normalizedCurrency(homeCurrency);
  if (currency === "" || home === "") return { ok: false, reason: "unreliable-fx" };
  if (currency === home) return { ok: true, cost: line.unitCost };

  const fx = line.fxToHome;
  if (typeof fx !== "number" || !Number.isFinite(fx) || fx <= 0 || fx === 1) {
    return { ok: false, reason: "unreliable-fx" };
  }
  return { ok: true, cost: line.unitCost * fx };
}

/** True when a line priced at 1 unit of `currency` could be converted. */
export function conversionIsReliable(currency: string, fxToHome: number, homeCurrency: string): boolean {
  return homeCostFromLine({ unitCost: 1, currency, fxToHome }, homeCurrency).ok;
}

/**
 * Float noise from converting a price out to the order currency and back.
 * A real price difference is far larger than this. Used so placing an order
 * seeded from the part's own cost does not open a price-history row.
 */
export function sameUnitCost(current: number | null | undefined, next: number): boolean {
  if (current == null || !Number.isFinite(current) || !Number.isFinite(next)) return false;
  if (current === next) return true;
  const scale = Math.max(Math.abs(current), Math.abs(next), 1);
  return Math.abs(current - next) <= scale * 1e-9;
}

export function decideItemCost(itemId: string, lines: CostLine[], homeCurrency: string): ItemCostDecision {
  const latest = latestCostLine(lines.filter((line) => line.itemId === itemId));
  if (!latest) {
    return { itemId, action: "keep", homeCost: null, supplierId: null, poNumber: null, unreliable: false };
  }
  const home = homeCostFromLine(latest, homeCurrency);
  if (!home.ok) {
    return {
      itemId,
      action: "keep",
      homeCost: null,
      supplierId: latest.supplierId,
      poNumber: latest.poNumber,
      unreliable: home.reason === "unreliable-fx",
    };
  }
  return {
    itemId,
    action: "set",
    homeCost: home.cost,
    supplierId: latest.supplierId,
    poNumber: latest.poNumber,
    unreliable: false,
  };
}

export function latestPoSupplierError(poNumber: string): string {
  return `${poNumber} is the latest purchase order for this part and has no supplier. Assign a supplier before that price can update the part. Price history records which supplier a price came from.`;
}

export function planCostUpdates(
  itemIds: string[],
  lines: CostLine[],
  currentCosts: ReadonlyMap<string, number | null>,
  homeCurrency: string,
): { ok: true; updates: CostUpdate[]; unreliablePoNumbers: string[] } | { ok: false; error: string } {
  const updates: CostUpdate[] = [];
  const unreliable: string[] = [];
  for (const itemId of itemIds) {
    if (!currentCosts.has(itemId)) continue;
    const decision = decideItemCost(itemId, lines, homeCurrency);
    if (decision.unreliable && decision.poNumber && !unreliable.includes(decision.poNumber)) {
      unreliable.push(decision.poNumber);
    }
    if (decision.action !== "set" || decision.homeCost == null) continue;
    const previous = currentCosts.get(itemId) ?? null;
    if (sameUnitCost(previous, decision.homeCost)) continue;
    if (!costChangeRecordsHistory(previous, decision.homeCost)) continue;
    const resolved = historySupplierForPo(decision.supplierId);
    if (!resolved.ok || !decision.poNumber) {
      return { ok: false, error: decision.poNumber ? latestPoSupplierError(decision.poNumber) : PO_SUPPLIER_REQUIRED };
    }
    updates.push({
      itemId,
      homeCost: decision.homeCost,
      supplierId: resolved.supplierId,
      poNumber: decision.poNumber,
    });
  }
  return { ok: true, updates, unreliablePoNumbers: unreliable };
}

/** Sentence for the purchase-order page when a latest line was saved but not converted. */
export function unreliableCostNote(poNumbers: string[], homeCurrency: string): string | null {
  if (poNumbers.length === 0) return null;
  const home = homeCurrency.trim() || "the home currency";
  const list = poNumbers.join(", ");
  const verb = poNumbers.length === 1 ? "is" : "are";
  return `${list} ${verb} priced in a currency that could not be converted to ${home} from the rate stored on the order, so the part cost was left unchanged.`;
}
