import { unstable_rethrow } from "next/navigation";
import { loadBomTree } from "@/lib/bom/rollup";
import { prisma } from "@/lib/prisma";
import { currentUser } from "@/lib/rbac";
import { roleAtLeast } from "@/lib/constants";
import { getOnOrderQtyMap } from "@/lib/metrics";
import {
  horizonMonths,
  isInHorizon,
  monthChoices,
  monthKey,
  monthLabel,
  sameMonth,
  type YearMonth,
} from "@/lib/forecast/horizon";
import {
  finishedGoodsPlan,
  groupPlannedRuns,
  labelsByItem,
  placePlannedRun,
  quantitiesInHorizon,
  type BoardBuild,
  type PlacedRun,
  type PlannedRunInput,
  type ProductBuild,
} from "@/lib/forecast/from-runs";
import { demandByMonth, projectStock } from "@/lib/forecast/project";
import { FORECAST_SCHEMA_MESSAGE, isMissingForecastSchema } from "@/lib/forecast/schema-error";
import type {
  ForecastLineView,
  ForecastPartTotal,
  ForecastSourceView,
  MonthChoice,
  PartChoice,
  ProductChoice,
  ProjectionRow,
} from "@/lib/forecast/types";

export type ForecastLoad<T> = { ok: true; data: T } | { ok: false; message: string };

async function guardForecast<T>(load: () => Promise<T>): Promise<ForecastLoad<T>> {
  try {
    return { ok: true, data: await load() };
  } catch (error) {
    unstable_rethrow(error);
    if (isMissingForecastSchema(error)) return { ok: false, message: FORECAST_SCHEMA_MESSAGE };
    throw error;
  }
}

export interface ScheduleForecast {
  id: string;
  number: string;
  note: string | null;
  createdBy: string | null;
  sources: { productId: string; partNumber: string; name: string; qty: number }[];
  parts: ForecastPartTotal[];
}

/** A planned production run shown on the by-month forecast. */
export interface ScheduleRun {
  id: string;
  number: string;
  kind: "SMD" | "FINISHED";
  lines: { itemId: string; partNumber: string; name: string; qty: number }[];
}

export interface ScheduleMonth {
  year: number;
  month: number;
  label: string;
  runs: ScheduleRun[];
  forecasts: ScheduleForecast[];
}

export interface ScheduleData {
  months: ScheduleMonth[];
  outside: (ScheduleForecast & { label: string })[];
  /** Dated planned runs that sit outside the six-month horizon. */
  outsideRuns: (ScheduleRun & { label: string })[];
  /** Planned runs with no plannedAt. Left out of the projection on purpose. */
  undatedRuns: ScheduleRun[];
  choices: MonthChoice[];
  canEdit: boolean;
}

export interface ForecastDetailData {
  id: string;
  number: string;
  year: number;
  month: number;
  label: string;
  inHorizon: boolean;
  note: string | null;
  createdBy: string | null;
  choices: MonthChoice[];
  sources: ForecastSourceView[];
  directLines: ForecastLineView[];
  keptLines: ForecastLineView[];
  totals: ForecastPartTotal[];
  canEdit: boolean;
  parts: PartChoice[];
  products: ProductChoice[];
}

export interface ProjectionData {
  months: { key: string; label: string }[];
  rows: ProjectionRow[];
  shortCount: number;
}

function person(user: { name: string | null; email: string } | null): string | null {
  if (!user) return null;
  return user.name || user.email;
}

function lineView(line: {
  id: string;
  itemId: string;
  qty: number;
  item: { partNumber: string; name: string };
}): ForecastLineView {
  return {
    id: line.id,
    itemId: line.itemId,
    partNumber: line.item.partNumber,
    name: line.item.name,
    qty: line.qty,
  };
}

function totalsOf(lines: ForecastLineView[]): ForecastPartTotal[] {
  const map = new Map<string, ForecastPartTotal>();
  for (const line of lines) {
    const row = map.get(line.itemId) ?? {
      itemId: line.itemId,
      partNumber: line.partNumber,
      name: line.name,
      qty: 0,
    };
    row.qty += line.qty;
    map.set(line.itemId, row);
  }
  return [...map.values()].sort((a, b) => a.partNumber.localeCompare(b.partNumber) || a.name.localeCompare(b.name));
}

const orderSelect = {
  id: true,
  number: true,
  year: true,
  month: true,
  note: true,
  user: { select: { name: true, email: true } },
  sources: {
    select: {
      qty: true,
      productItemId: true,
      product: { select: { partNumber: true, name: true } },
    },
    orderBy: { product: { name: "asc" as const } },
  },
  lines: {
    select: { itemId: true, qty: true, item: { select: { partNumber: true, name: true } } },
  },
} as const;

const plannedRunSelect = {
  id: true,
  runNumber: true,
  kind: true,
  plannedAt: true,
  lines: {
    orderBy: { product: { name: "asc" as const } },
    select: {
      qtyPlanned: true,
      productItemId: true,
      product: { select: { partNumber: true, name: true } },
    },
  },
} as const;

type PlannedRunRow = {
  id: string;
  runNumber: string;
  kind: string;
  plannedAt: Date | null;
  lines: {
    qtyPlanned: number;
    productItemId: string;
    product: { partNumber: string; name: string };
  }[];
};

function toRunInput(run: PlannedRunRow): PlannedRunInput {
  return {
    id: run.id,
    runNumber: run.runNumber,
    kind: run.kind,
    plannedAt: run.plannedAt,
    lines: run.lines.map((line) => ({
      itemId: line.productItemId,
      partNumber: line.product.partNumber,
      name: line.product.name,
      qty: line.qtyPlanned,
    })),
  };
}

function toScheduleRun(run: PlacedRun): ScheduleRun {
  return { id: run.id, number: run.number, kind: run.kind, lines: run.lines };
}

export function loadSchedule(now = new Date()): Promise<ForecastLoad<ScheduleData>> {
  return guardForecast(async () => {
    const [user, orders, runs] = await Promise.all([
      currentUser(),
      prisma.forecastOrder.findMany({ orderBy: [{ year: "asc" }, { month: "asc" }, { number: "asc" }], select: orderSelect }),
      prisma.productionRun.findMany({
        where: { status: "PLANNED" },
        orderBy: [{ plannedAt: "asc" }, { runNumber: "asc" }],
        select: plannedRunSelect,
      }),
    ]);

    const horizon = horizonMonths(now);
    const buckets = new Map<string, ScheduleForecast[]>(horizon.map((ym) => [monthKey(ym), []]));
    const outside: ScheduleData["outside"] = [];

    for (const order of orders) {
      const view: ScheduleForecast = {
        id: order.id,
        number: order.number,
        note: order.note,
        createdBy: person(order.user),
        sources: order.sources.map((source) => ({
          productId: source.productItemId,
          partNumber: source.product.partNumber,
          name: source.product.name,
          qty: source.qty,
        })),
        parts: totalsOf(order.lines.map((line) => lineView({ ...line, id: line.itemId }))),
      };
      const key = monthKey(order);
      const bucket = buckets.get(key);
      if (bucket) bucket.push(view);
      else outside.push({ ...view, label: monthLabel(order) });
    }

    // The schedule lists the run's own products or boards. Part demand is expanded
    // for the projection, which is the only view that needs the BOM.
    const placed = runs.map((run) => placePlannedRun(toRunInput(run), () => []));
    const grouped = groupPlannedRuns(placed, now);

    return {
      months: horizon.map((ym) => ({
        year: ym.year,
        month: ym.month,
        label: monthLabel(ym),
        runs: (grouped.horizon.get(monthKey(ym)) ?? []).map(toScheduleRun),
        forecasts: buckets.get(monthKey(ym)) ?? [],
      })),
      outside,
      outsideRuns: grouped.outside.map((run) => ({
        ...toScheduleRun(run),
        label: run.month ? monthLabel(run.month) : "",
      })),
      undatedRuns: grouped.undated.map(toScheduleRun),
      choices: monthChoices(now).map(({ value, label }) => ({ value, label })),
      canEdit: roleAtLeast(user?.role, "OPERATOR"),
    };
  });
}

export function loadForecast(id: string, now = new Date()): Promise<ForecastLoad<ForecastDetailData | null>> {
  return guardForecast(async () => {
    const [user, order, parts, products] = await Promise.all([
      currentUser(),
      prisma.forecastOrder.findUnique({
        where: { id },
        select: {
          id: true,
          number: true,
          year: true,
          month: true,
          note: true,
          user: { select: { name: true, email: true } },
          sources: {
            select: {
              id: true,
              qty: true,
              productItemId: true,
              product: { select: { partNumber: true, name: true } },
            },
            orderBy: { product: { name: "asc" } },
          },
          lines: {
            select: {
              id: true,
              itemId: true,
              qty: true,
              sourceId: true,
              item: { select: { partNumber: true, name: true } },
            },
          },
        },
      }),
      prisma.item.findMany({
        where: { type: "PART", active: true },
        select: { partNumber: true, name: true },
        orderBy: { partNumber: "asc" },
      }),
      prisma.item.findMany({
        where: { type: { in: ["PRODUCT", "ASSEMBLY"] }, active: true, bomParents: { some: {} } },
        select: { id: true, partNumber: true, name: true, type: true },
        orderBy: { name: "asc" },
      }),
    ]);
    if (!order) return null;

    const ym: YearMonth = { year: order.year, month: order.month };
    const sourceIds = new Set(order.sources.map((source) => source.id));
    const bySource = new Map<string, ForecastLineView[]>();
    const directLines: ForecastLineView[] = [];
    const keptLines: ForecastLineView[] = [];
    const allLines: ForecastLineView[] = [];

    for (const line of order.lines) {
      const view = lineView(line);
      allLines.push(view);
      if (!line.sourceId) directLines.push(view);
      else if (!sourceIds.has(line.sourceId)) keptLines.push(view);
      else {
        const list = bySource.get(line.sourceId) ?? [];
        list.push(view);
        bySource.set(line.sourceId, list);
      }
    }
    const byPart = (a: ForecastLineView, b: ForecastLineView) =>
      a.partNumber.localeCompare(b.partNumber) || a.name.localeCompare(b.name);
    directLines.sort(byPart);
    keptLines.sort(byPart);

    const sources: ForecastSourceView[] = order.sources.map((source) => ({
      id: source.id,
      productId: source.productItemId,
      partNumber: source.product.partNumber,
      name: source.product.name,
      qty: source.qty,
      lines: (bySource.get(source.id) ?? []).sort(byPart),
    }));

    const catalogue: ProductChoice[] = products
      .map((product) => ({
        id: product.id,
        partNumber: product.partNumber,
        name: product.name,
        group: product.type === "ASSEMBLY" ? ("SMD boards" as const) : ("Products" as const),
      }))
      .sort((a, b) => a.group.localeCompare(b.group) || a.name.localeCompare(b.name));

    return {
      id: order.id,
      number: order.number,
      year: order.year,
      month: order.month,
      label: monthLabel(ym),
      inHorizon: isInHorizon(ym, now),
      note: order.note,
      createdBy: person(order.user),
      choices: monthChoices(now, ym).map(({ value, label }) => ({ value, label })),
      sources,
      directLines,
      keptLines,
      totals: totalsOf(allLines),
      canEdit: roleAtLeast(user?.role, "OPERATOR"),
      parts,
      products: catalogue,
    };
  });
}

export function loadProjection(now = new Date()): Promise<ForecastLoad<ProjectionData>> {
  return guardForecast(async () => {
    const months = horizonMonths(now);
    const [orders, runs, tree, onOrder] = await Promise.all([
      prisma.forecastOrder.findMany({
        where: { OR: months.map((ym) => ({ year: ym.year, month: ym.month })) },
        select: {
          number: true,
          year: true,
          month: true,
          lines: { select: { itemId: true, qty: true } },
        },
      }),
      prisma.productionRun.findMany({
        where: { status: "PLANNED" },
        orderBy: [{ plannedAt: "asc" }, { runNumber: "asc" }],
        select: plannedRunSelect,
      }),
      loadBomTree(),
      getOnOrderQtyMap(),
    ]);

    const keys = months.map((ym) => monthKey(ym));
    const flat: { monthKey: string; itemId: string; qty: number; source: string }[] = [];
    for (const order of orders) {
      if (!months.some((ym) => sameMonth(ym, order))) continue;
      const key = monthKey(order);
      for (const line of order.lines) {
        if (line.qty === 0) continue;
        flat.push({ monthKey: key, itemId: line.itemId, qty: line.qty, source: order.number });
      }
    }

    const placed = runs.map((run) => placePlannedRun(toRunInput(run), (id) => tree.childrenOf(id)));
    const fromRuns = quantitiesInHorizon(placed, now);
    flat.push(...fromRuns.demand);

    const demandSources = labelsByItem(flat);
    const builtFrom = new Map<string, string[][]>();
    for (const line of fromRuns.supply) {
      const at = keys.indexOf(line.monthKey);
      if (at < 0) continue;
      let row = builtFrom.get(line.itemId);
      if (!row) {
        row = keys.map(() => []);
        builtFrom.set(line.itemId, row);
      }
      const names = row[at];
      if (names && !names.includes(line.source)) names.push(line.source);
    }

    const stock = new Map<string, { itemId: string; partNumber: string; name: string; onHand: number; incoming: number }>();
    for (const line of flat) {
      if (stock.has(line.itemId)) continue;
      const item = tree.item(line.itemId);
      stock.set(line.itemId, {
        itemId: line.itemId,
        partNumber: item?.partNumber ?? line.itemId,
        name: item?.name ?? "",
        onHand: item?.onHand ?? 0,
        incoming: onOrder.get(line.itemId) ?? 0,
      });
    }

    const projected = projectStock(
      [...stock.values()],
      demandByMonth(keys, flat),
      months.length,
      demandByMonth(keys, fromRuns.supply),
    );
    const rows: ProjectionRow[] = projected.map((row) => ({
      itemId: row.itemId,
      partNumber: row.partNumber,
      name: row.name,
      onHand: row.onHand,
      incoming: row.incoming,
      demand: row.months.map((month) => month.demand),
      built: row.months.map((month) => month.supply),
      builtFrom: builtFrom.get(row.itemId) ?? keys.map(() => []),
      balance: row.months.map((month) => month.balance),
      sources: demandSources.get(row.itemId) ?? [],
      firstShortMonth: row.firstShortMonth,
    }));

    return {
      months: months.map((ym) => ({ key: monthKey(ym), label: monthLabel(ym, "short") })),
      rows,
      shortCount: rows.filter((row) => row.firstShortMonth !== null).length,
    };
  });
}

export interface FinishedGoodsData {
  months: { key: string; label: string }[];
  products: ProductBuild[];
  unmatchedBoards: BoardBuild[];
  outsideRuns: (ScheduleRun & { label: string })[];
  undatedRuns: ScheduleRun[];
}

/** Planned finished-product quantities by month, with SMD boards nested by BOM. */
export function loadFinishedGoods(now = new Date()): Promise<ForecastLoad<FinishedGoodsData>> {
  return guardForecast(async () => {
    const [runs, tree] = await Promise.all([
      prisma.productionRun.findMany({
        where: { status: "PLANNED" },
        orderBy: [{ plannedAt: "asc" }, { runNumber: "asc" }],
        select: plannedRunSelect,
      }),
      loadBomTree(),
    ]);
    const placed = runs.map((run) => placePlannedRun(toRunInput(run), () => []));
    const grouped = groupPlannedRuns(placed, now);
    const horizon = horizonMonths(now);
    const keys = horizon.map((ym) => monthKey(ym));
    const plan = finishedGoodsPlan([...grouped.horizon.values()].flat(), keys, (id) => tree.childrenOf(id));
    return {
      months: horizon.map((ym) => ({ key: monthKey(ym), label: monthLabel(ym, "short") })),
      products: plan.products,
      unmatchedBoards: plan.unmatchedBoards,
      outsideRuns: grouped.outside.map((run) => ({
        ...toScheduleRun(run),
        label: run.month ? monthLabel(run.month) : "",
      })),
      undatedRuns: grouped.undated.map(toScheduleRun),
    };
  });
}
