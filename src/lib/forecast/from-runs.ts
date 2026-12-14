/**
 * Planned production runs as forecast demand and supply. No database client.
 *
 * A finished run is placed in the Sydney month of its plannedAt and demands
 * whatever sits one level under its products. A board there is required as a
 * whole unit — the same rule as planning the run — so the parts inside that
 * board are not counted again.
 *
 * An SMD run in that month supplies its boards and demands their direct parts.
 * The board is then incoming supply, not a second shortage, and its parts are
 * demanded once, by the run that actually consumes them.
 *
 * A run with no plannedAt is not assigned a month. Treating "no date" as this
 * month would invent a build date and a shortage. Callers list those runs and
 * leave them out of the projection until a date is set.
 *
 * A dated run outside the six-month horizon is left out of the projection too,
 * the same way a forecast outside the horizon is. It stays visible as outside.
 */

import { isInHorizon, monthIndex, monthKey, currentMonth, type YearMonth } from "@/lib/forecast/horizon";

export interface BomChild {
  childItemId: string;
  qtyPer: number;
}

export interface PlannedRunLine {
  itemId: string;
  partNumber: string;
  name: string;
  qty: number;
}

export interface PlannedRunInput {
  id: string;
  runNumber: string;
  /** SMD builds boards into stock. Anything else is a finished-product run. */
  kind: string;
  plannedAt: Date | null;
  lines: PlannedRunLine[];
}

export interface PlacedRun {
  id: string;
  number: string;
  kind: "SMD" | "FINISHED";
  /** Sydney month of plannedAt. Null when the run has no date. */
  month: YearMonth | null;
  lines: PlannedRunLine[];
  /** Parts and boards this run consumes, one level down. */
  demand: { itemId: string; qty: number }[];
  /** Boards an SMD run puts into stock. Empty for a finished run. */
  supply: { itemId: string; qty: number }[];
}

export interface SourcedQty {
  monthKey: string;
  itemId: string;
  qty: number;
  /** Run number or forecast number this quantity came from. */
  source: string;
}

function runKind(kind: string): "SMD" | "FINISHED" {
  return kind === "SMD" ? "SMD" : "FINISHED";
}

/** One planned run, expanded one BOM level. Lines with no quantity are dropped. */
export function placePlannedRun(
  run: PlannedRunInput,
  childrenOf: (itemId: string) => readonly BomChild[],
): PlacedRun {
  const kind = runKind(run.kind);
  const lines: PlannedRunLine[] = [];
  const demand: { itemId: string; qty: number }[] = [];
  const supply: { itemId: string; qty: number }[] = [];

  for (const line of run.lines) {
    if (!(line.qty > 0)) continue;
    lines.push(line);
    if (kind === "SMD") supply.push({ itemId: line.itemId, qty: line.qty });
    for (const child of childrenOf(line.itemId)) {
      const qty = child.qtyPer * line.qty;
      if (qty > 0) demand.push({ itemId: child.childItemId, qty });
    }
  }

  return {
    id: run.id,
    number: run.runNumber,
    kind,
    month: run.plannedAt ? currentMonth(run.plannedAt) : null,
    lines,
    demand,
    supply,
  };
}

export interface GroupedRuns {
  /** Horizon month key → runs dated in that month, run number order. */
  horizon: Map<string, PlacedRun[]>;
  /** Dated, but before this month or more than five months ahead. */
  outside: PlacedRun[];
  /** Planned, with no plannedAt. Not in the projection. */
  undated: PlacedRun[];
}

export function groupPlannedRuns(runs: PlacedRun[], now: Date): GroupedRuns {
  const horizon = new Map<string, PlacedRun[]>();
  const outside: PlacedRun[] = [];
  const undated: PlacedRun[] = [];

  for (const run of runs) {
    if (!run.month) {
      undated.push(run);
      continue;
    }
    if (!isInHorizon(run.month, now)) {
      outside.push(run);
      continue;
    }
    const key = monthKey(run.month);
    const bucket = horizon.get(key);
    if (bucket) bucket.push(run);
    else horizon.set(key, [run]);
  }

  const byNumber = (a: PlacedRun, b: PlacedRun) => a.number.localeCompare(b.number);
  for (const bucket of horizon.values()) bucket.sort(byNumber);
  outside.sort((a, b) => {
    const am = a.month ? monthIndex(a.month) : 0;
    const bm = b.month ? monthIndex(b.month) : 0;
    return am - bm || byNumber(a, b);
  });
  undated.sort(byNumber);
  return { horizon, outside, undated };
}

/**
 * Demand and supply that fall inside the horizon. Undated runs and runs
 * outside the horizon contribute nothing here.
 */
export function quantitiesInHorizon(runs: PlacedRun[], now: Date): { demand: SourcedQty[]; supply: SourcedQty[] } {
  const { horizon } = groupPlannedRuns(runs, now);
  const demand: SourcedQty[] = [];
  const supply: SourcedQty[] = [];
  for (const [key, bucket] of horizon) {
    for (const run of bucket) {
      for (const line of run.demand) {
        demand.push({ monthKey: key, itemId: line.itemId, qty: line.qty, source: run.number });
      }
      for (const line of run.supply) {
        supply.push({ monthKey: key, itemId: line.itemId, qty: line.qty, source: run.number });
      }
    }
  }
  return { demand, supply };
}

export interface MonthBuild {
  qty: number;
  runs: { id: string; number: string; qty: number }[];
}

/** One SMD board, shown under the finished product that fits it. */
export interface BoardBuild {
  itemId: string;
  partNumber: string;
  name: string;
  months: MonthBuild[];
}

/**
 * One finished product across the horizon.
 * `boards` are planned SMD runs of assemblies one level under this product.
 * There is no stored parent between an SMD run and a finished run; the BOM is the link.
 * A board used by two products is listed under both.
 */
export interface ProductBuild {
  itemId: string;
  partNumber: string;
  name: string;
  months: MonthBuild[];
  boards: BoardBuild[];
}

function emptyMonths(count: number): MonthBuild[] {
  return Array.from({ length: count }, () => ({ qty: 0, runs: [] }));
}

function addBuild(cell: MonthBuild, run: PlacedRun, qty: number) {
  cell.qty += qty;
  cell.runs.push({ id: run.id, number: run.number, qty });
}

/**
 * Planned finished-product quantities, one column per horizon month.
 * SMD runs of a board are nested under each product that has that board one level down.
 * Runs passed in should already be the horizon set; a run whose month is not in
 * `monthKeys` is ignored.
 */
export function finishedGoodsPlan(
  runs: PlacedRun[],
  monthKeys: string[],
  childrenOf: (itemId: string) => readonly { childItemId: string }[],
): { products: ProductBuild[]; unmatchedBoards: BoardBuild[] } {
  const indexOf = new Map(monthKeys.map((key, index) => [key, index]));
  const products = new Map<string, ProductBuild>();

  for (const run of runs) {
    if (run.kind !== "FINISHED" || !run.month) continue;
    const at = indexOf.get(monthKey(run.month));
    if (at === undefined) continue;
    for (const line of run.lines) {
      let row = products.get(line.itemId);
      if (!row) {
        row = {
          itemId: line.itemId,
          partNumber: line.partNumber,
          name: line.name,
          months: emptyMonths(monthKeys.length),
          boards: [],
        };
        products.set(line.itemId, row);
      }
      addBuild(row.months[at], run, line.qty);
    }
  }

  const boards = new Map<string, BoardBuild>();
  for (const run of runs) {
    if (run.kind !== "SMD" || !run.month) continue;
    const at = indexOf.get(monthKey(run.month));
    if (at === undefined) continue;
    for (const line of run.lines) {
      let row = boards.get(line.itemId);
      if (!row) {
        row = {
          itemId: line.itemId,
          partNumber: line.partNumber,
          name: line.name,
          months: emptyMonths(monthKeys.length),
        };
        boards.set(line.itemId, row);
      }
      addBuild(row.months[at], run, line.qty);
    }
  }

  const productList = [...products.values()].sort(
    (a, b) => a.partNumber.localeCompare(b.partNumber) || a.name.localeCompare(b.name),
  );
  const unmatched: BoardBuild[] = [];
  for (const board of [...boards.values()].sort(
    (a, b) => a.partNumber.localeCompare(b.partNumber) || a.name.localeCompare(b.name),
  )) {
    const parents = productList.filter((product) =>
      childrenOf(product.itemId).some((child) => child.childItemId === board.itemId),
    );
    if (parents.length === 0) {
      unmatched.push(board);
      continue;
    }
    for (const parent of parents) parent.boards.push(board);
  }
  for (const product of productList) {
    product.boards.sort((a, b) => a.partNumber.localeCompare(b.partNumber) || a.name.localeCompare(b.name));
  }
  return { products: productList, unmatchedBoards: unmatched };
}

/** Unique source labels per item, sorted. A forecast number and a run number both fit. */
export function labelsByItem(lines: { itemId: string; source: string }[]): Map<string, string[]> {
  const map = new Map<string, Set<string>>();
  for (const line of lines) {
    if (!line.source) continue;
    let set = map.get(line.itemId);
    if (!set) {
      set = new Set();
      map.set(line.itemId, set);
    }
    set.add(line.source);
  }
  const out = new Map<string, string[]>();
  for (const [itemId, set] of map) {
    out.set(itemId, [...set].sort((a, b) => a.localeCompare(b)));
  }
  return out;
}
