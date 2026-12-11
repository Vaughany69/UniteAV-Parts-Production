/**
 * Stock projection for scheduled forecasts.
 *
 * Balance for a month is on-hand now, plus the undated incoming quantity from
 * open purchase orders, minus forecast demand from the first month through that
 * month. Incoming is not spread across months — the page shows it as its own
 * column and counts the whole figure from month one.
 *
 * This does not read or write stock. Callers pass the numbers in.
 */

/** Ignore float dust. A balance this close to zero is still covered. */
const EPS = 1e-6;

export interface ProjectionMonth {
  demand: number;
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
): PartProjection[] {
  const rows: PartProjection[] = [];
  for (const item of stock) {
    const demand = demandByItem.get(item.itemId) ?? [];
    let through = 0;
    let firstShortMonth: number | null = null;
    const months: ProjectionMonth[] = [];
    let any = false;
    for (let i = 0; i < monthCount; i++) {
      const monthDemand = demand[i] ?? 0;
      if (monthDemand > EPS) any = true;
      through += monthDemand;
      const balance = item.onHand + item.incoming - through;
      if (firstShortMonth === null && balance < -EPS) firstShortMonth = i;
      months.push({ demand: monthDemand, balance });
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

export interface MonthShortfall {
  itemId: string;
  partNumber: string;
  name: string;
  /**
   * Cumulative forecast demand through this month, minus on hand, minus incoming
   * open purchase orders. The same figure as a negative projected balance.
   */
  shortfall: number;
}

/**
 * Parts a month's own forecast demand leaves below zero, grouped by month.
 *
 * Shortfall is the projected balance after that month, as a positive quantity:
 * cumulative demand through the month, minus on hand, minus incoming. A later
 * month with no further demand does not list the part again. A covered part is
 * absent. This does not drop covered parts from `projectStock`.
 */
export function monthShortfalls(
  rows: { itemId: string; partNumber: string; name: string; balance: number[]; demand: number[] }[],
): MonthShortfall[][] {
  const monthCount = rows.reduce((count, row) => Math.max(count, row.balance.length, row.demand.length), 0);
  const groups: MonthShortfall[][] = Array.from({ length: monthCount }, () => []);
  for (const row of rows) {
    row.balance.forEach((balance, index) => {
      const demand = row.demand[index] ?? 0;
      const shortfall = -balance;
      if (demand <= EPS || shortfall <= EPS) return;
      groups[index].push({
        itemId: row.itemId,
        partNumber: row.partNumber,
        name: row.name,
        shortfall,
      });
    });
  }
  for (const group of groups) {
    group.sort((a, b) => b.shortfall - a.shortfall || a.partNumber.localeCompare(b.partNumber) || a.name.localeCompare(b.name));
  }
  return groups;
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
