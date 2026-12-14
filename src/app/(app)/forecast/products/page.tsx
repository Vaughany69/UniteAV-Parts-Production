import Link from "next/link";
import { ForecastNav } from "@/components/ForecastNav";
import { ForecastUnavailable } from "@/components/ForecastUnavailable";
import { PrintButton } from "@/components/PrintButton";
import { Card, EmptyState } from "@/components/ui";
import type { BoardBuild, MonthBuild, ProductBuild } from "@/lib/forecast/from-runs";
import { loadFinishedGoods } from "@/lib/forecast/load";
import { fmtQty } from "@/lib/format";

export default async function FinishedGoodsPage() {
  const loaded = await loadFinishedGoods();
  if (!loaded.ok) return <ForecastUnavailable message={loaded.message} />;
  const { months, products, unmatchedBoards, outsideRuns, undatedRuns } = loaded.data;

  return (
    <div className="space-y-6">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold text-ink">Finished goods</h1>
          <p className="text-sm text-muted">
            How many of each product the planned production runs build, month by month. Stock and purchase orders are
            not changed.
          </p>
        </div>
        <PrintButton label="Print" />
      </header>

      <ForecastNav current="products" />

      <p className="text-sm text-ink-2">
        Quantities are the planned finished runs in that month. An SMD run is listed under a product when its board is
        one level under that product on the bill of materials — there is no separate link between the runs. A board
        used by two products is shown under both. Hand-entered forecasts stay on{" "}
        <Link href="/forecast" className="font-medium text-brand hover:opacity-80">
          By month
        </Link>
        .
      </p>

      <Card title="Planned builds">
        {products.length === 0 ? (
          <EmptyState
            title="No finished product is planned in the next six months."
            hint="A planned finished run with a date in that window shows here."
          />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm" aria-label="Planned finished-goods quantities by month">
              <thead>
                <tr className="border-b text-left text-xs uppercase tracking-wide text-muted">
                  <th className="px-4 py-2 font-medium">Product</th>
                  {months.map((month) => (
                    <th key={month.key} className="px-3 py-2 text-right font-medium">
                      {month.label}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {products.map((product) => (
                  <ProductRows key={product.itemId} product={product} />
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      {unmatchedBoards.length > 0 && (
        <Card title="SMD boards not under a planned product">
          <p className="border-b px-4 py-3 text-sm text-ink-2">
            These planned SMD runs build a board that is not one level under a finished product in the table above.
          </p>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b text-left text-xs uppercase tracking-wide text-muted">
                  <th className="px-4 py-2 font-medium">Board</th>
                  {months.map((month) => (
                    <th key={month.key} className="px-3 py-2 text-right font-medium">
                      {month.label}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {unmatchedBoards.map((board) => (
                  <BoardRow key={board.itemId} board={board} />
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}

      {outsideRuns.length > 0 && (
        <Card title="Planned runs outside these months" actions={<span className="text-xs text-muted">Not in the table</span>}>
          <p className="border-b px-4 py-3 text-sm text-ink-2">
            These runs are still planned, but the date is before this month or more than five months ahead. Change the
            planned date to bring one into the table.
          </p>
          <ul className="px-4 py-3">
            {outsideRuns.map((run) => (
              <li key={run.id} className="py-1 text-sm text-ink">
                <Link href={`/production/${run.id}`} className="font-medium hover:text-brand">
                  {run.number}
                </Link>
                <span className="ml-2 text-xs text-muted">{run.label}</span>
                <span className="ml-2 text-ink-2">
                  {run.lines.map((line) => `${fmtQty(line.qty)} × ${line.partNumber}`).join(", ")}
                </span>
              </li>
            ))}
          </ul>
        </Card>
      )}

      {undatedRuns.length > 0 && (
        <Card title="Planned runs with no date" actions={<span className="text-xs text-muted">Not in the table</span>}>
          <p className="border-b px-4 py-3 text-sm text-ink-2">
            These runs have no planned date, so they are left out rather than assumed to be this month.
          </p>
          <ul className="px-4 py-3">
            {undatedRuns.map((run) => (
              <li key={run.id} className="py-1 text-sm">
                <Link href={`/production/${run.id}`} className="font-medium text-ink hover:text-brand">
                  {run.number}
                </Link>
              </li>
            ))}
          </ul>
        </Card>
      )}
    </div>
  );
}

function ProductRows({ product }: { product: ProductBuild }) {
  return (
    <>
      <tr className="border-b">
        <td className="px-4 py-2">
          <Link href={`/products/${product.itemId}`} className="font-medium text-ink hover:text-brand">
            {product.partNumber}
          </Link>
          <div className="max-w-xs truncate text-xs text-muted">{product.name}</div>
        </td>
        {product.months.map((cell, index) => (
          <QtyCell key={index} cell={cell} />
        ))}
      </tr>
      {product.boards.map((board) => (
        <BoardRow key={board.itemId} board={board} nested />
      ))}
    </>
  );
}

function BoardRow({ board, nested = false }: { board: BoardBuild; nested?: boolean }) {
  return (
    <tr className="border-b last:border-0">
      <td className={`px-4 py-2 ${nested ? "pl-8" : ""}`}>
        <Link href={`/products/${board.itemId}`} className="font-medium text-ink hover:text-brand">
          {board.partNumber}
        </Link>
        <div className="max-w-xs truncate text-xs text-muted">
          SMD · {board.name}
        </div>
      </td>
      {board.months.map((cell, index) => (
        <QtyCell key={index} cell={cell} />
      ))}
    </tr>
  );
}

function QtyCell({ cell }: { cell: MonthBuild }) {
  if (!(cell.qty > 0)) return <td className="px-3 py-2 text-right text-muted">—</td>;
  return (
    <td className="px-3 py-2 text-right tnum">
      <div className="font-semibold text-ink">{fmtQty(cell.qty)}</div>
      <div className="text-xs text-muted">
        {cell.runs.map((run, index) => (
          <span key={`${run.id}-${index}`}>
            {index > 0 && ", "}
            <Link href={`/production/${run.id}`} className="hover:text-brand">
              {run.number}
            </Link>
          </span>
        ))}
      </div>
    </td>
  );
}
