import Link from "next/link";
import { notFound } from "next/navigation";
import { prisma } from "@/lib/prisma";
import { getSettings, getOnOrderQtyMap } from "@/lib/metrics";
import { loadBomTree } from "@/lib/bom/rollup";
import { planRun } from "@/lib/production/netting";
import { builtConsumptionRows, summarizeBuiltRunLedger, sumLedger } from "@/lib/production/built-run";
import { currentUser } from "@/lib/rbac";
import { roleAtLeast } from "@/lib/constants";
import { orderRunShortfall } from "@/lib/production/run-actions";
import { RunActions } from "@/components/RunActions";
import { Card, EmptyState, Badge, StatTile, btnGhost } from "@/components/ui";
import { BackLink } from "@/components/ListMemory";
import { PrintButton } from "@/components/PrintButton";
import { fmtNum, fmtMoney, fmtDate } from "@/lib/format";

export default async function RunDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;

  const [run, tree, settings, onOrder, user] = await Promise.all([
    prisma.productionRun.findUnique({
      where: { id },
      include: {
        lines: { include: { product: { select: { id: true, name: true, partNumber: true } } }, orderBy: { id: "asc" } },
        user: { select: { name: true, email: true } },
      },
    }),
    loadBomTree(),
    getSettings(),
    getOnOrderQtyMap(),
    currentUser(),
  ]);
  if (!run) notFound();

  const canPlan = roleAtLeast(user?.role, "OPERATOR");
  const canManage = roleAtLeast(user?.role, "MANAGER");
  const isSmdRun = run.kind === "SMD";
  const isPlanned = run.status === "PLANNED";
  const isBuilt = run.status === "BUILT";

  // A planned run is netted against stock on hand today. A built run has already
  // moved that stock, so the same netting reports whatever is left — not what the
  // run took. Built runs read their own ledger for consumed and produced quantities.
  const plan = planRun(
    tree,
    run.lines.map((l) => ({ productId: l.productItemId, qty: isBuilt ? l.qtyBuilt : l.qtyPlanned })),
  );

  const ledger = isBuilt
    ? summarizeBuiltRunLedger(
        await prisma.inventoryTxn.findMany({
          where: { refType: "ProductionRun", refId: run.id },
          select: { itemId: true, qtyDelta: true, type: true },
        }),
      )
    : null;
  const knownIds = new Set([...plan.boards, ...plan.parts].map((row) => row.itemId));
  const extraIds = ledger ? [...ledger.consumedByItem.keys()].filter((id) => !knownIds.has(id)) : [];
  const [partMeta, extraItems] = await Promise.all([
    isBuilt
      ? Promise.resolve([])
      : prisma.item.findMany({
          where: { id: { in: plan.shortParts.map((p) => p.itemId) } },
          select: { id: true, unitCost: true, supplier: { select: { name: true } } },
        }),
    extraIds.length > 0
      ? prisma.item.findMany({
          where: { id: { in: extraIds } },
          select: { id: true, partNumber: true, name: true, type: true, onHand: true },
        })
      : Promise.resolve([]),
  ]);
  const meta = new Map(partMeta.map((p) => [p.id, p]));
  const shortCost = plan.shortParts.reduce((s, p) => s + p.short * (meta.get(p.itemId)?.unitCost ?? 0), 0);
  const unpriced = plan.shortParts.filter((p) => meta.get(p.itemId)?.unitCost == null).length;

  const builtBoards = ledger ? builtConsumptionRows(plan.boards, extraItems, ledger.consumedByItem, "boards") : [];
  const builtParts = ledger ? builtConsumptionRows(plan.parts, extraItems, ledger.consumedByItem, "parts") : [];
  const boardsConsumedQty = builtBoards.reduce((sum, row) => sum + row.consumed, 0);
  const boardsConsumedCount = builtBoards.filter((row) => row.consumed > 0).length;
  const partsConsumedQty = builtParts.reduce((sum, row) => sum + row.consumed, 0);
  const partsConsumedCount = builtParts.filter((row) => row.consumed > 0).length;
  const producedQty = ledger ? sumLedger(ledger.outputByItem) : 0;

  const plannedUnits = run.lines.reduce((s, l) => s + l.qtyPlanned, 0);
  const builtUnits = run.lines.reduce((s, l) => s + l.qtyBuilt, 0);
    
  return (
    <div className="space-y-6">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <BackLink href="/production" className="text-xs text-muted hover:text-brand">
            ← Production
          </BackLink>
          <h1 className="mt-1 text-xl font-semibold text-ink">{run.runNumber}</h1>
          <div className="mt-1 flex flex-wrap items-center gap-2">
            <Badge className="text-brand">{isSmdRun ? "SMD build" : "Finished build"}</Badge>
            <Badge className={isBuilt ? "text-good" : run.status === "CANCELLED" ? "text-muted" : "text-brand"}>
              {run.status.charAt(0) + run.status.slice(1).toLowerCase()}
            </Badge>
            {run.plannedAt && <span className="text-xs text-muted">planned {fmtDate(run.plannedAt)}</span>}
            {run.builtAt && <span className="text-xs text-muted">built {fmtDate(run.builtAt)}</span>}
            {run.note && <span className="text-xs text-ink-2">{run.note}</span>}
          </div>
        </div>
        <PrintButton label="Print pick list" />
      </header>

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {isBuilt && isSmdRun ? (
          <StatTile
            label="Boards produced"
            value={fmtNum(producedQty)}
            tone="good"
            hint={
              producedQty === 0
                ? "no board output on the ledger"
                : producedQty === builtUnits
                  ? "posted to board stock"
                  : `${fmtNum(builtUnits)} recorded on the run`
            }
            title="Quantity this run added to board stock (BUILD_OUTPUT)."
          />
        ) : (
          <StatTile
            label={isSmdRun ? "Boards to populate" : isBuilt ? "Units built" : "Units planned"}
            value={fmtNum(isBuilt ? builtUnits : plannedUnits)}
            hint={isSmdRun ? "go into board stock" : undefined}
          />
        )}
        {isSmdRun ? (
          isBuilt ? (
            <StatTile
              label="Sub-assemblies consumed"
              value={fmtNum(boardsConsumedCount)}
              hint={
                boardsConsumedCount === 0
                  ? "none — populated direct from parts"
                  : `${fmtNum(boardsConsumedQty)} taken from stock`
              }
              title="Assembled boards this run took from stock (BUILD_CONSUMPTION)."
            />
          ) : (
            <StatTile
              label="Sub-assemblies"
              value={fmtNum(plan.boards.length)}
              hint={plan.boards.length === 0 ? "none — populated direct from parts" : undefined}
            />
          )
        ) : isBuilt ? (
          <StatTile
            label="Boards consumed"
            value={fmtNum(boardsConsumedQty)}
            hint={
              boardsConsumedCount === 0
                ? "none on this run"
                : `${fmtNum(boardsConsumedCount)} board type${boardsConsumedCount === 1 ? "" : "s"}`
            }
            title="Assembled boards this run took from stock (BUILD_CONSUMPTION)."
          />
        ) : (
          <StatTile
            label="Boards short"
            value={fmtNum(plan.boards.reduce((s, b) => s + b.short, 0))}
            tone={plan.shortBoards.length === 0 ? "good" : "bad"}
            hint={
              plan.shortBoards.length === 0
                ? `all ${fmtNum(plan.boards.reduce((s, b) => s + b.required, 0))} off the shelf`
                : "build these with an SMD run"
            }
            title="A finished build fits boards it takes from stock. Short boards are built by an SMD run, not bought as parts."
          />
        )}
        <StatTile
          label="Distinct parts"
          value={fmtNum(isBuilt ? partsConsumedCount : plan.parts.length)}
          hint={isBuilt ? "consumed on this run" : undefined}
        />
        {isBuilt ? (
          <StatTile
            label="Parts consumed"
            value={fmtNum(partsConsumedQty)}
            hint={
              partsConsumedCount === 0
                ? "none on this run"
                : `${fmtNum(partsConsumedCount)} part type${partsConsumedCount === 1 ? "" : "s"}`
            }
            title="Component quantity this run took from stock (BUILD_CONSUMPTION)."
          />
        ) : (
          <StatTile
            label="Parts short"
            value={fmtNum(plan.shortParts.length)}
            tone={plan.shortParts.length === 0 ? "good" : "bad"}
            hint={plan.shortParts.length > 0 ? `${fmtMoney(shortCost, settings.currency)} to buy` : "stock covers the run"}
          />
        )}
      </div>

      <Card title={isSmdRun ? "SMD boards in this run" : "Products in this run"}>
        {run.lines.length === 0 ? (
          <EmptyState title={isSmdRun ? "No boards on this run." : "No products on this run."} />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b text-left text-xs uppercase tracking-wide text-muted">
                  <th className="px-4 py-2 font-medium">{isSmdRun ? "SMD board" : "Product"}</th>
                  <th className="px-4 py-2 text-right font-medium">{isBuilt ? "Planned" : "Quantity"}</th>
                  {isBuilt ? (
                    <th className="px-4 py-2 text-right font-medium">Built</th>
                  ) : (
                    <th
                      className="px-4 py-2 text-right font-medium"
                      title="How many current stock covers, after the lines above it have taken their share."
                    >
                      Stock covers
                    </th>
                  )}
                  {ledger && isSmdRun && (
                    <th
                      className="px-4 py-2 text-right font-medium"
                      title="Boards this run posted into stock (BUILD_OUTPUT)."
                    >
                      Produced
                    </th>
                  )}
                </tr>
              </thead>
              <tbody>
                {run.lines.map((l, i) => {
                  const covered = plan.lines[i]?.buildableNow ?? 0;
                  return (
                    <tr key={l.id} className="border-b last:border-0 hover:bg-surface-2">
                      <td className="px-4 py-2">
                        <Link href={`/products/${l.product.id}`} className="font-medium text-ink hover:text-brand">
                          {l.product.name}
                        </Link>
                      </td>
                      <td className="px-4 py-2 text-right tnum">{fmtNum(l.qtyPlanned)}</td>
                      <td className="px-4 py-2 text-right tnum">
                        {isBuilt ? (
                          <span className="font-medium">{fmtNum(l.qtyBuilt)}</span>
                        ) : covered >= l.qtyPlanned ? (
                          <span className="font-medium text-good">all {fmtNum(l.qtyPlanned)}</span>
                        ) : (
                          <span className={covered === 0 ? "font-medium text-critical" : "font-medium text-serious"}>
                            {fmtNum(covered)} of {fmtNum(l.qtyPlanned)}
                          </span>
                        )}
                      </td>
                      {ledger && isSmdRun && (
                        <td className="px-4 py-2 text-right tnum font-medium">
                          {fmtNum(ledger.outputByItem.get(l.product.id) ?? 0)}
                        </td>
                      )}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      {!isBuilt && plan.shortParts.length > 0 && (
        <Card
          title={`Short — ${fmtNum(plan.shortParts.length)} part${plan.shortParts.length === 1 ? "" : "s"} to order`}
          actions={
            canManage &&
            isPlanned && (
              <form action={orderRunShortfall} className="no-print">
                <input type="hidden" name="runId" value={run.id} />
                <button className={`${btnGhost} py-1`}>Create draft POs</button>
              </form>
            )
          }
        >
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b text-left text-xs uppercase tracking-wide text-muted">
                  <th className="px-4 py-2 font-medium">Part</th>
                  <th className="px-4 py-2 font-medium">Supplier</th>
                  <th className="px-4 py-2 text-right font-medium">Needed</th>
                  <th className="px-4 py-2 text-right font-medium">On hand</th>
                  <th className="px-4 py-2 text-right font-medium">On order</th>
                  <th className="px-4 py-2 text-right font-medium">Short</th>
                  <th className="px-4 py-2 text-right font-medium">Est. cost</th>
                </tr>
              </thead>
              <tbody>
                {plan.shortParts.map((p) => {
                  const m = meta.get(p.itemId);
                  const inbound = onOrder.get(p.itemId) ?? 0;
                  return (
                    <tr key={p.itemId} className="border-b last:border-0 hover:bg-surface-2">
                      <td className="px-4 py-2">
                        <Link href={`/parts/${p.itemId}`} className="font-medium text-ink hover:text-brand">
                          {p.partNumber}
                        </Link>
                        <div className="max-w-xs truncate text-xs text-muted">{p.name}</div>
                      </td>
                      <td className="px-4 py-2 text-xs">
                        {m?.supplier?.name ?? <span className="text-serious">unassigned</span>}
                      </td>
                      <td className="px-4 py-2 text-right tnum">{fmtNum(p.required)}</td>
                      <td className={`px-4 py-2 text-right tnum ${p.onHand < 0 ? "text-critical" : ""}`}>
                        {fmtNum(p.onHand)}
                      </td>
                      <td className="px-4 py-2 text-right tnum">
                        {inbound > 0 ? <span className="text-brand">{fmtNum(inbound)}</span> : "—"}
                      </td>
                      <td className="px-4 py-2 text-right tnum font-semibold text-critical">{fmtNum(p.short)}</td>
                      <td className="px-4 py-2 text-right tnum">
                        {m?.unitCost == null ? "—" : fmtMoney(p.short * m.unitCost, settings.currency)}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          {unpriced > 0 && (
            <p className="border-t px-4 py-2 text-xs text-muted">
              {fmtNum(unpriced)} short part{unpriced === 1 ? " has" : "s have"} no unit cost, so the estimate is low.
            </p>
          )}
        </Card>
      )}

      {(ledger ? builtBoards.length : plan.boards.length) > 0 && (
        <Card
          title={`SMD Boards — ${fmtNum(ledger ? builtBoards.length : plan.boards.length)}`}
          actions={
            <span className="text-xs text-muted">
              {ledger
                ? "quantity this run consumed, from its stock ledger"
                : isSmdRun
                  ? "sub-assemblies this run fits, taken from stock"
                  : "fitted from board stock — their own parts were consumed when they were built"}
            </span>
          }
        >
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b text-left text-xs uppercase tracking-wide text-muted">
                  <th className="px-4 py-2 font-medium">SMD board</th>
                  <th className="px-4 py-2 text-right font-medium">Needed</th>
                  {ledger ? (
                    <>
                      <th
                        className="px-4 py-2 text-right font-medium"
                        title="Quantity this run took out of stock (BUILD_CONSUMPTION)."
                      >
                        Consumed
                      </th>
                      <th
                        className="px-4 py-2 text-right font-medium"
                        title="On hand today, after this run and everything since."
                      >
                        Stock now
                      </th>
                    </>
                  ) : (
                    <>
                      <th className="px-4 py-2 text-right font-medium" title="Assembled boards taken off the shelf.">
                        From stock
                      </th>
                      <th
                        className="px-4 py-2 text-right font-medium"
                        title="Short boards are built by an SMD run — this run never buys their components."
                      >
                        Short
                      </th>
                    </>
                  )}
                </tr>
              </thead>
              <tbody>
                {ledger
                  ? builtBoards.map((b) => (
                      <tr key={b.itemId} className="border-b last:border-0 hover:bg-surface-2">
                        <td className="px-4 py-2">
                          <Link href={`/products/${b.itemId}`} className="font-medium text-ink hover:text-brand">
                            {b.name}
                          </Link>
                          <div className="text-xs text-muted">{b.partNumber}</div>
                        </td>
                        <td className="px-4 py-2 text-right tnum">{fmtNum(b.required)}</td>
                        <td className="px-4 py-2 text-right tnum font-medium">{fmtNum(b.consumed)}</td>
                        <td className={`px-4 py-2 text-right tnum ${b.onHand < 0 ? "text-critical" : ""}`}>
                          {fmtNum(b.onHand)}
                        </td>
                      </tr>
                    ))
                  : plan.boards.map((b) => (
                      <tr key={b.itemId} className="border-b last:border-0 hover:bg-surface-2">
                        <td className="px-4 py-2">
                          <Link href={`/products/${b.itemId}`} className="font-medium text-ink hover:text-brand">
                            {b.name}
                          </Link>
                          <div className="text-xs text-muted">{b.partNumber}</div>
                        </td>
                        <td className="px-4 py-2 text-right tnum">{fmtNum(b.required)}</td>
                        <td className="px-4 py-2 text-right tnum">
                          {b.fromStock > 0 ? <span className="font-medium text-good">{fmtNum(b.fromStock)}</span> : "—"}
                        </td>
                        <td className="px-4 py-2 text-right tnum">
                          {b.short > 0 ? (
                            <span className="font-semibold text-critical">{fmtNum(b.short)}</span>
                          ) : (
                            <span className="text-good">covered</span>
                          )}
                        </td>
                      </tr>
                    ))}
              </tbody>
            </table>
          </div>
          {!ledger && plan.shortBoards.length > 0 && !isSmdRun && (
            <p className="border-t px-4 py-2 text-xs text-serious">
              Plan an SMD run for the short boards. Building this run anyway takes their stock below zero; it will not
              buy their components, because those were already consumed building the boards you do have.
            </p>
          )}
        </Card>
      )}

      <Card title={`Parts required — ${fmtNum(ledger ? builtParts.length : plan.parts.length)}`}>
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b text-left text-xs uppercase tracking-wide text-muted">
                <th className="px-4 py-2 font-medium">Part</th>
                <th className="px-4 py-2 font-medium">Description</th>
                <th className="px-4 py-2 text-right font-medium">Needed</th>
                {ledger ? (
                  <>
                    <th
                      className="px-4 py-2 text-right font-medium"
                      title="Quantity this run took out of stock (BUILD_CONSUMPTION)."
                    >
                      Consumed
                    </th>
                    <th className="px-4 py-2 text-right font-medium" title="On hand today, after this run and everything since.">
                      Stock now
                    </th>
                  </>
                ) : (
                  <>
                    <th className="px-4 py-2 text-right font-medium">On hand</th>
                    <th className="px-4 py-2 text-right font-medium">Short</th>
                  </>
                )}
              </tr>
            </thead>
            <tbody>
              {ledger
                ? builtParts.map((p) => (
                    <tr key={p.itemId} className="border-b last:border-0 hover:bg-surface-2">
                      <td className="px-4 py-2">
                        <Link href={`/parts/${p.itemId}`} className="text-ink hover:text-brand">
                          {p.partNumber}
                        </Link>
                      </td>
                      <td className="max-w-sm truncate px-4 py-2 text-ink-2">{p.name}</td>
                      <td className="px-4 py-2 text-right tnum font-medium">{fmtNum(p.required)}</td>
                      <td className="px-4 py-2 text-right tnum font-medium">{fmtNum(p.consumed)}</td>
                      <td className={`px-4 py-2 text-right tnum ${p.onHand < 0 ? "text-critical" : ""}`}>
                        {fmtNum(p.onHand)}
                      </td>
                    </tr>
                  ))
                : plan.parts.map((p) => (
                    <tr key={p.itemId} className="border-b last:border-0 hover:bg-surface-2">
                      <td className="px-4 py-2">
                        <Link href={`/parts/${p.itemId}`} className="text-ink hover:text-brand">
                          {p.partNumber}
                        </Link>
                      </td>
                      <td className="max-w-sm truncate px-4 py-2 text-ink-2">{p.name}</td>
                      <td className="px-4 py-2 text-right tnum font-medium">{fmtNum(p.required)}</td>
                      <td className={`px-4 py-2 text-right tnum ${p.onHand < 0 ? "text-critical" : ""}`}>
                        {fmtNum(p.onHand)}
                      </td>
                      <td className="px-4 py-2 text-right tnum">
                        {p.short > 0 ? <span className="font-semibold text-critical">{fmtNum(p.short)}</span> : "—"}
                      </td>
                    </tr>
                  ))}
            </tbody>
          </table>
        </div>
      </Card>

      {canPlan && (
        <RunActions
          runId={run.id}
          runNumber={run.runNumber}
          status={run.status}
          isSmdRun={isSmdRun}
          canManage={canManage}
          fullyCovered={isBuilt || plan.fullyCovered}
          shortCount={isBuilt ? 0 : plan.shortParts.length + plan.shortBoards.length}
          lines={run.lines.map((l) => ({ id: l.id, name: l.product.name, qtyPlanned: l.qtyPlanned }))}
        />
      )}
    </div>
  );
}
