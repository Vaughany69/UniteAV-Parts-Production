import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";

/** How many runs the SMD and finished-build lists show. */
export const PRODUCTION_RUN_LIST_LIMIT = 40;

const productionRunListInclude = {
  lines: { include: { product: { select: { name: true } } } },
  user: { select: { name: true, email: true } },
} satisfies Prisma.ProductionRunInclude;

export type ProductionRunListRow = Prisma.ProductionRunGetPayload<{
  include: typeof productionRunListInclude;
}>;

export type ProductionRunListSortFields = {
  plannedAt: Date | null;
  createdAt: Date;
  runNumber: string;
};

/**
 * The date the production list prints: the planned run date, or the created
 * date when no planned date was set.
 */
export function productionRunListDate(run: Pick<ProductionRunListSortFields, "plannedAt" | "createdAt">): Date {
  return run.plannedAt ?? run.createdAt;
}

/**
 * Newest displayed run date first. Same-day runs keep a stable order: later
 * `createdAt`, then higher run number.
 */
export function compareProductionRunsNewestFirst(
  a: ProductionRunListSortFields,
  b: ProductionRunListSortFields,
): number {
  const date = productionRunListDate(b).getTime() - productionRunListDate(a).getTime();
  if (date !== 0) return date;
  const created = b.createdAt.getTime() - a.createdAt.getTime();
  if (created !== 0) return created;
  return b.runNumber.localeCompare(a.runNumber);
}

/**
 * SMD and finished-build lists, newest run date first.
 *
 * The list column shows `plannedAt`, falling back to `createdAt`. Ordering by
 * `createdAt` alone puts a run planned for next month above one planned for
 * this week if the later date was entered first. COALESCE matches the date
 * the table actually prints. `createdAt` and `runNumber` break ties so two
 * runs on the same day do not swap places between reads.
 */
export async function loadProductionRunsForList(
  kind: "SMD" | "FINISHED",
): Promise<ProductionRunListRow[]> {
  const ordered = await prisma.$queryRaw<Array<{ id: string }>>(Prisma.sql`
    SELECT id
    FROM "ProductionRun"
    WHERE kind = ${kind}
    ORDER BY COALESCE("plannedAt", "createdAt") DESC,
             "createdAt" DESC,
             "runNumber" DESC
    LIMIT ${PRODUCTION_RUN_LIST_LIMIT}
  `);
  const ids = ordered.map((row) => row.id);
  if (ids.length === 0) return [];

  const runs = await prisma.productionRun.findMany({
    where: { id: { in: ids } },
    include: productionRunListInclude,
  });
  const byId = new Map(runs.map((run) => [run.id, run]));
  return ids.flatMap((id) => {
    const run = byId.get(id);
    return run ? [run] : [];
  });
}
