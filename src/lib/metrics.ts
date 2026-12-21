import { cache } from "react";
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { computeReorder, type ReorderResult } from "@/lib/reorder";
import { isStockLine } from "@/lib/po-line";
import { SENT } from "@/lib/po-status";
import { loadBomTree } from "@/lib/bom/rollup";
import { planRun } from "@/lib/production/netting";

export interface Settings {
  usageWindowDays: number;
  reviewPeriodDays: number;
  defaultSafetyStockDays: number;
  currency: string;
  usdRateFallback: number;
  autoOrderEnabled: boolean;
  autoApproveLimit: number;
  /** Letterhead for the purchase order a supplier receives. Null until filled in. */
  companyName: string | null;
  companyAbn: string | null;
  companyAddress: string | null;
  companyPhone: string | null;
  companyEmail: string | null;
  deliverTo: string | null;
  poTerms: string | null;
  gstRate: number;
}

// cache() dedupes these within a single request/render so repeated calls across
// helpers + the page don't hit the database more than once.
export const getSettings = cache(async (): Promise<Settings> => {
  // Read (not upsert) on the hot path; only create the row if it's somehow missing.
  const s =
    (await prisma.settings.findUnique({ where: { id: 1 } })) ??
    (await prisma.settings.create({ data: { id: 1 } }));
  return {
    usageWindowDays: s.usageWindowDays,
    reviewPeriodDays: s.reviewPeriodDays,
    defaultSafetyStockDays: s.defaultSafetyStockDays,
    currency: s.currency,
    usdRateFallback: s.usdRateFallback,
    autoOrderEnabled: s.autoOrderEnabled,
    autoApproveLimit: s.autoApproveLimit,
    companyName: s.companyName,
    companyAbn: s.companyAbn,
    companyAddress: s.companyAddress,
    companyPhone: s.companyPhone,
    companyEmail: s.companyEmail,
    deliverTo: s.deliverTo,
    poTerms: s.poTerms,
    gstRate: s.gstRate,
  };
});

/**
 * Average daily usage per part = total BUILD_CONSUMPTION (absolute) over the usage
 * window ÷ window days. Returns a map of itemId -> ADU (units/day).
 */
export const getAduMap = cache(async (windowDays: number): Promise<Map<string, number>> => {
  const since = new Date(Date.now() - windowDays * 24 * 60 * 60 * 1000);
  const grouped = await prisma.inventoryTxn.groupBy({
    by: ["itemId"],
    where: { type: "BUILD_CONSUMPTION", createdAt: { gte: since } },
    _sum: { qtyDelta: true },
  });
  const map = new Map<string, number>();
  for (const g of grouped) {
    const consumed = Math.abs(g._sum.qtyDelta ?? 0);
    map.set(g.itemId, consumed / windowDays);
  }
  return map;
});

export interface PartRow {
  id: string;
  partNumber: string;
  name: string;
  category: string | null;
  value: string | null;
  manufacturer: string | null;
  mpn: string | null;
  /** Substitute manufacturer part numbers. Search matches these as well as `mpn`. */
  alternateMpns: string[];
  uom: string;
  onHand: number;
  onOrderQty: number; // remaining qty on sent POs (ordered − received)
  safetyStock: number;
  minPackQty: number;
  leadTimeDays: number | null;
  unitCost: number | null;
  supplierId: string | null;
  supplierName: string | null;
  usedInCount: number; // how many products/assemblies use this part
  adu: number;
  reorder: ReorderResult;
}

/**
 * Remaining on-order quantity per item = qtyOrdered − qtyReceived summed over
 * sent purchase orders (ORDERED / PARTIAL). Items with nothing outstanding are omitted.
 *
 * Stock lines only. A non-inventory charge has no item and must not add to
 * incoming stock, a forecast, or a reorder.
 */
const stockOnOrder = {
  lineType: "STOCK",
  itemId: { not: null },
} as const;

export const getOnOrderQtyMap = cache(async (): Promise<Map<string, number>> => {
  const grouped = await prisma.purchaseOrderLine.groupBy({
    by: ["itemId"],
    where: { ...stockOnOrder, purchaseOrder: { status: { in: SENT } } },
    _sum: { qtyOrdered: true, qtyReceived: true },
  });
  const map = new Map<string, number>();
  for (const g of grouped) {
    if (!g.itemId) continue;
    const remaining = (g._sum.qtyOrdered ?? 0) - (g._sum.qtyReceived ?? 0);
    if (remaining > 0) map.set(g.itemId, remaining);
  }
  return map;
});

/** One sent purchase order that still has some of a part coming in. */
export interface OnOrderSource {
  poId: string;
  poNumber: string;
  supplierName: string;
  /** Still to arrive on this purchase order: ordered − received. */
  qty: number;
}

type OnOrderSourceLine = {
  itemId: string | null;
  lineType?: string | null;
  qtyOrdered: number;
  qtyReceived: number;
  purchaseOrder: {
    id: string;
    poNumber: string;
    supplier: { name: string } | null;
  };
};

/**
 * Collapse sent-order lines into one entry per purchase order, per part.
 *
 * A part can sit on more than one line of the same order; those outstanding
 * quantities add up, the same way getOnOrderQtyMap sums ordered minus received.
 * Lines that are already fully received contribute nothing.
 */
export function groupOnOrderSources(lines: OnOrderSourceLine[]): Map<string, OnOrderSource[]> {
  const byItem = new Map<string, Map<string, OnOrderSource>>();
  for (const line of lines) {
    if (!isStockLine(line)) continue;
    const qty = line.qtyOrdered - line.qtyReceived;
    if (qty <= 0) continue;
    const po = line.purchaseOrder;
    let byPo = byItem.get(line.itemId);
    if (!byPo) {
      byPo = new Map();
      byItem.set(line.itemId, byPo);
    }
    const existing = byPo.get(po.id);
    if (existing) {
      existing.qty += qty;
    } else {
      byPo.set(po.id, {
        poId: po.id,
        poNumber: po.poNumber,
        supplierName: po.supplier?.name ?? "Unassigned supplier",
        qty,
      });
    }
  }

  const result = new Map<string, OnOrderSource[]>();
  for (const [itemId, byPo] of byItem) {
    result.set(
      itemId,
      [...byPo.values()].sort(
        (a, b) => a.supplierName.localeCompare(b.supplierName) || a.poNumber.localeCompare(b.poNumber),
      ),
    );
  }
  return result;
}

const onOrderSourceSelect = {
  itemId: true,
  lineType: true,
  qtyOrdered: true,
  qtyReceived: true,
  purchaseOrder: {
    select: {
      id: true,
      poNumber: true,
      supplier: { select: { name: true } },
    },
  },
} as const;

/** Sent orders only. A draft, a received order, and a cancelled order are not on order. */
function sentOrderLinesWhere(itemId?: string) {
  return {
    ...stockOnOrder,
    ...(itemId ? { itemId } : {}),
    purchaseOrder: { status: { in: SENT } },
  };
}

/**
 * Who each part is on order with.
 *
 * The same orders the On order quantity counts: sent purchase orders (ORDERED or
 * PARTIAL) with something still outstanding. A draft has not been sent, a received
 * order is fully in, and a cancelled order is not coming, so none of those appear.
 */
export const getOnOrderSources = cache(async (): Promise<Map<string, OnOrderSource[]>> => {
  const lines = await prisma.purchaseOrderLine.findMany({
    where: sentOrderLinesWhere(),
    select: onOrderSourceSelect,
  });
  return groupOnOrderSources(lines);
});

/** Open orders for one part, grouped the same way as getOnOrderSources. */
export const getOnOrderSourcesForItem = cache(async (itemId: string): Promise<OnOrderSource[]> => {
  const lines = await prisma.purchaseOrderLine.findMany({
    where: sentOrderLinesWhere(itemId),
    select: onOrderSourceSelect,
  });
  return groupOnOrderSources(lines).get(itemId) ?? [];
});

const partItemInclude = {
  supplier: { select: { name: true } },
  alternates: { select: { mpn: true }, orderBy: { mpn: "asc" as const } },
  _count: { select: { bomChildren: true } }, // lines where this item is the child (i.e. used by a product)
} as const;

type PartItem = Prisma.ItemGetPayload<{ include: typeof partItemInclude }>;

function toPartRow(
  it: PartItem,
  adu: number,
  onOrderQty: number,
  settings: Settings,
  committed = 0,
): PartRow {
  const reorder = computeReorder({
    onHand: it.onHand,
    adu,
    leadTimeDays: it.leadTimeDays,
    safetyStock: it.safetyStock,
    minPackQty: it.minPackQty,
    reviewPeriodDays: settings.reviewPeriodDays,
    committed,
  });
  // "On order" means the gap is already covered, not merely that something is coming.
  // It used to be set whenever any quantity was outstanding, which hid a part sitting at
  // zero behind a purchase order for ten of them — and "needs attention" skips ON_ORDER,
  // so the part vanished from every list that was supposed to be watching it.
  if (onOrderQty > 0 && it.onHand + onOrderQty >= reorder.requirement) reorder.status = "ON_ORDER";
  return {
    id: it.id,
    partNumber: it.partNumber,
    name: it.name,
    category: it.category,
    value: it.value,
    manufacturer: it.manufacturer,
    mpn: it.mpn,
    alternateMpns: it.alternates.map((alt) => alt.mpn),
    uom: it.uom,
    onHand: it.onHand,
    onOrderQty,
    safetyStock: it.safetyStock,
    minPackQty: it.minPackQty,
    leadTimeDays: it.leadTimeDays,
    unitCost: it.unitCost,
    supplierId: it.supplierId,
    supplierName: it.supplier?.name ?? null,
    usedInCount: it._count.bomChildren,
    adu,
    reorder,
  };
}

/**
 * What every planned run, taken together, needs of each part.
 *
 * Netted once over the combined lines rather than per run and summed. Each run's netting
 * assumes the whole shelf is available to it, so adding six runs' figures would have the
 * same boards and parts covering all six at once and under-report what has to be bought.
 * One pass over the lot nets them against stock in a single pool, which is what actually
 * happens when they get built.
 *
 * Only PLANNED runs. A built run has already taken its stock; its consumption is in the
 * ledger and shows up as usage, not as a future claim.
 */
export const getRunDemandMap = cache(async (): Promise<Map<string, number>> => {
  const runs = await prisma.productionRun.findMany({
    where: { status: "PLANNED" },
    select: { lines: { select: { productItemId: true, qtyPlanned: true } } },
  });
  const lines = runs.flatMap((r) => r.lines.map((l) => ({ productId: l.productItemId, qty: l.qtyPlanned })));
  if (lines.length === 0) return new Map();

  const tree = await loadBomTree();
  const plan = planRun(tree, lines);
  const demand = new Map<string, number>();
  for (const row of [...plan.parts, ...plan.boards]) demand.set(row.itemId, row.required);
  return demand;
});

/** All parts (non-product items) enriched with usage + reorder status. */
export const getPartRows = cache(async (): Promise<PartRow[]> => {
  // Items don't depend on settings — start that query before awaiting anything.
  const itemsPromise = prisma.item.findMany({
    where: { type: { in: ["PART", "ASSEMBLY"] }, active: true },
    include: partItemInclude,
    orderBy: { partNumber: "asc" },
  });
  const settings = await getSettings();
  const [aduMap, onOrderMap, demandMap, items] = await Promise.all([
    getAduMap(settings.usageWindowDays),
    getOnOrderQtyMap(),
    getRunDemandMap(),
    itemsPromise,
  ]);

  return items.map((it) =>
    toPartRow(it, aduMap.get(it.id) ?? 0, onOrderMap.get(it.id) ?? 0, settings, demandMap.get(it.id) ?? 0),
  );
});

/** One part enriched like getPartRows — without loading the whole table. */
export async function getPartRow(id: string): Promise<PartRow | null> {
  const settings = await getSettings();
  const since = new Date(Date.now() - settings.usageWindowDays * 864e5);
  const [item, usage, onOrder] = await Promise.all([
    prisma.item.findUnique({ where: { id }, include: partItemInclude }),
    prisma.inventoryTxn.aggregate({
      _sum: { qtyDelta: true },
      where: { itemId: id, type: "BUILD_CONSUMPTION", createdAt: { gte: since } },
    }),
    prisma.purchaseOrderLine.aggregate({
      _sum: { qtyOrdered: true, qtyReceived: true },
      where: { itemId: id, lineType: "STOCK", purchaseOrder: { status: { in: SENT } } },
    }),
  ]);
  if (!item) return null;
  const adu = Math.abs(usage._sum.qtyDelta ?? 0) / settings.usageWindowDays;
  const onOrderQty = Math.max(0, (onOrder._sum.qtyOrdered ?? 0) - (onOrder._sum.qtyReceived ?? 0));
  // Same committed-run demand the list uses, so a part's own page agrees with it.
  const committed = (await getRunDemandMap()).get(id) ?? 0;
  return toPartRow(item, adu, onOrderQty, settings, committed);
}

export interface DashboardKpis {
  productCount: number;
  partCount: number;
  reorderCount: number;
  outCount: number;
  lowCount: number;
  inventoryValue: number;
  buildsLast30: number;
}

export async function getDashboardData() {
  // Read the clock here rather than in the page: a component body must stay pure, and
  // the forecast columns need a "now" to project from.
  const now = new Date();
  const parts = await getPartRows();
  const [productCount, buildsAgg] = await Promise.all([
    prisma.item.count({ where: { type: "PRODUCT", active: true } }),
    prisma.productionLog.aggregate({
      _sum: { qtyBuilt: true },
      where: { date: { gte: new Date(Date.now() - 30 * 864e5) } },
    }),
  ]);

  const kpis: DashboardKpis = {
    productCount,
    partCount: parts.length,
    reorderCount: parts.filter((p) => p.reorder.status === "REORDER" || p.reorder.status === "OUT").length,
    outCount: parts.filter((p) => p.reorder.status === "OUT").length,
    lowCount: parts.filter((p) => p.reorder.status === "LOW").length,
    inventoryValue: parts.reduce((sum, p) => sum + (p.unitCost ?? 0) * p.onHand, 0),
    buildsLast30: buildsAgg._sum.qtyBuilt ?? 0,
  };

  return { parts, kpis, now };
}

/** Item ids that already sit on an open (draft/ordered/partial) purchase order. */
export async function getOnOrderItemIds(): Promise<Set<string>> {
  const lines = await prisma.purchaseOrderLine.findMany({
    where: { ...stockOnOrder, purchaseOrder: { status: { in: ["DRAFT", "ORDERED", "PARTIAL"] } } },
    select: { itemId: true },
  });
  return new Set(lines.flatMap((l) => (l.itemId ? [l.itemId] : [])));
}

/** Parts needing reorder, grouped by supplier, for the To-Order page.
 *  Parts already on an open PO are excluded (so they aren't re-ordered). */
export async function getToOrderBySupplier() {
  const [parts, onOrder] = await Promise.all([getPartRows(), getOnOrderItemIds()]);
  const needing = parts.filter(
    (p) =>
      (p.reorder.status === "REORDER" || p.reorder.status === "OUT") &&
      p.reorder.suggestedOrderQty > 0 &&
      !onOrder.has(p.id),
  );

  const groups = new Map<string, { supplierId: string | null; supplierName: string; parts: PartRow[]; total: number }>();
  for (const p of needing) {
    const key = p.supplierId ?? "__none__";
    const name = p.supplierName ?? "Unassigned supplier";
    const g = groups.get(key) ?? { supplierId: p.supplierId, supplierName: name, parts: [], total: 0 };
    g.parts.push(p);
    g.total += (p.unitCost ?? 0) * p.reorder.suggestedOrderQty;
    groups.set(key, g);
  }
  return [...groups.values()].sort((a, b) => a.supplierName.localeCompare(b.supplierName));
}
