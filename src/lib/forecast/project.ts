/**
 * Stock projection for scheduled forecasts and planned production runs.
 *
 * Balance for a month is on-hand now, plus the undated incoming quantity from
 * open purchase orders, plus dated supply from the first month through that
 * month (boards a planned SMD run builds), minus demand from the first month
 * through that month. Purchase-order incoming is not spread across months —
 * the page shows it as its own column and counts the whole figure from month
 * one. SMD supply counts from the month the run is planned.
 *
 * This does not read or write stock. Callers pass the numbers in.
 */

/** Ignore float dust. A balance this close to zero is still covered. */
const EPS = 1e-6;

/** How far below zero a balance is. Zero when the balance is covered. */
export function shortfallQty(balance: number): number {
  return balance < -EPS ? -balance : 0;
}

export interface ProjectionMonth {
  demand: number;
  /** Dated supply arriving this month, from planned SMD runs. */
  supply: number;
  balance: number;
}

export interface PartProjection {
  itemId: string;
  partNumber: string;
  name: string;
  onHand: number;
  incoming: number;
  months: ProjectionMonth[];
  /** First month whose balance is below zero, or null when it never is. */
  firstShortMonth: number | null;
}

export interface ProjectionStock {
  itemId: string;
  partNumber: string;
  name: string;
  onHand: number;
  incoming: number;
}

export function projectStock(
  stock: ProjectionStock[],
  demandByItem: Map<string, number[]>,
  monthCount: number,
  supplyByItem?: Map<string, number[]>,
): PartProjection[] {
  const rows: PartProjection[] = [];
  for (const item of stock) {
    const demand = demandByItem.get(item.itemId) ?? [];
    const supply = supplyByItem?.get(item.itemId) ?? [];
    let throughDemand = 0;
    let throughSupply = 0;
    let firstShortMonth: number | null = null;
    const months: ProjectionMonth[] = [];
    let any = false;
    for (let i = 0; i < monthCount; i++) {
      const monthDemand = demand[i] ?? 0;
      const monthSupply = supply[i] ?? 0;
      if (monthDemand > EPS) any = true;
      throughDemand += monthDemand;
      throughSupply += monthSupply;
      const balance = item.onHand + item.incoming + throughSupply - throughDemand;
      if (firstShortMonth === null && balance < -EPS) firstShortMonth = i;
      months.push({ demand: monthDemand, supply: monthSupply, balance });
    }
    if (!any) continue;
    rows.push({ ...item, months, firstShortMonth });
  }

  rows.sort((a, b) => {
    const as = a.firstShortMonth ?? Number.POSITIVE_INFINITY;
    const bs = b.firstShortMonth ?? Number.POSITIVE_INFINITY;
    if (as !== bs) return as - bs;
    return a.partNumber.localeCompare(b.partNumber) || a.name.localeCompare(b.name);
  });
  return rows;
}

/** Sum line quantities into a per-item array aligned with `monthKeys`. Months not listed are ignored. */
export function demandByMonth(
  monthKeys: string[],
  lines: { monthKey: string; itemId: string; qty: number }[],
): Map<string, number[]> {
  const index = new Map(monthKeys.map((key, i) => [key, i]));
  const byItem = new Map<string, number[]>();
  for (const line of lines) {
    const at = index.get(line.monthKey);
    if (at === undefined || line.qty === 0) continue;
    let row = byItem.get(line.itemId);
    if (!row) {
      row = Array(monthKeys.length).fill(0);
      byItem.set(line.itemId, row);
    }
    row[at] += line.qty;
  }
  return byItem;
}
