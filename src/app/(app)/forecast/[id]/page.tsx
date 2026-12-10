import Link from "next/link";
import { notFound } from "next/navigation";
import { loadForecast } from "@/lib/forecast/load";
import { monthKey } from "@/lib/forecast/horizon";
import {
  AddPartForm,
  AddProductForm,
  ForecastHeaderForm,
  LinesForm,
  SourceEditor,
} from "@/components/ForecastForms";
import { DeleteForecastButton } from "@/components/DeleteForecastButton";
import { ForecastUnavailable } from "@/components/ForecastUnavailable";
import { BackLink } from "@/components/ListMemory";
import { PrintButton } from "@/components/PrintButton";
import { Badge, Card, EmptyState } from "@/components/ui";
import { fmtQty } from "@/lib/format";
import type { ForecastLineView } from "@/lib/forecast/types";

const NOTICES: Record<string, string> = {
  header: "Forecast updated.",
  product: "Product added. Its current bill of materials was copied in as parts. Parts entered directly were left as they are.",
  rebuilt: "Parts rebuilt from the current bill of materials. Parts entered directly were left as they are.",
  removed: "Product removed, and the parts that came from it.",
  part: "Part added.",
  saved: "Quantities saved.",
};

export default async function ForecastDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ notice?: string }>;
}) {
  const { id } = await params;
  const { notice } = await searchParams;
  const loaded = await loadForecast(id);
  if (!loaded.ok) return <ForecastUnavailable message={loaded.message} />;
  if (!loaded.data) notFound();
  const forecast = loaded.data;
  const noticeText = notice ? NOTICES[notice] : undefined;

  return (
    <div className="space-y-6">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <BackLink href="/forecast" className="text-xs text-muted hover:text-brand">
            ← Forecast
          </BackLink>
          <h1 className="mt-1 text-xl font-semibold text-ink">{forecast.number}</h1>
          <div className="mt-1 flex flex-wrap items-center gap-2 text-sm text-ink-2">
            <Badge className="text-brand">{forecast.label}</Badge>
            {!forecast.inHorizon && <Badge className="text-serious">Outside the horizon</Badge>}
            {forecast.createdBy && <span className="text-xs text-muted">Entered by {forecast.createdBy}</span>}
          </div>
        </div>
        <PrintButton label="Print" />
      </header>

      {noticeText && (
        <p className="rounded-lg border px-4 py-3 text-sm text-good" role="status">
          {noticeText} Stock was not changed.
        </p>
      )}
      <p className="text-sm text-muted">
        A plan of what {forecast.label} needs. Saving it does not change on-hand stock and does not create a purchase
        order.
      </p>
      {!forecast.inHorizon && (
        <p className="rounded-lg border border-serious/40 bg-surface-2 px-4 py-3 text-sm text-ink-2">
          This month is outside the six-month horizon, so these parts are not in the stock projection. Move it onto
          a month in range to include them.
        </p>
      )}

      <Card title="Forecast">
        {forecast.canEdit ? (
          <ForecastHeaderForm
            forecastId={forecast.id}
            monthValue={monthKey(forecast)}
            note={forecast.note}
            months={forecast.choices}
          />
        ) : (
          <div className="space-y-1 p-4 text-sm">
            <p className="text-ink">{forecast.label}</p>
            <p className="text-ink-2">{forecast.note || "No note."}</p>
          </div>
        )}
      </Card>

      <Card
        title="From a product or board"
        actions={<span className="text-xs text-muted">Exploded to leaf parts</span>}
      >
        {forecast.sources.length === 0 ? (
          <EmptyState title="No product on this forecast." hint="Add one to copy its bill of materials into part lines." />
        ) : forecast.canEdit ? (
          forecast.sources.map((source) => <SourceEditor key={source.id} forecastId={forecast.id} source={source} />)
        ) : (
          forecast.sources.map((source) => (
            <div key={source.id} className="border-b last:border-0">
              <div className="px-4 pt-4">
                <Link href={`/products/${source.productId}`} className="font-medium text-ink hover:text-brand">
                  {source.name}
                </Link>
                <span className="ml-2 text-sm text-ink-2">× {fmtQty(source.qty)}</span>
                <div className="text-xs text-muted">{source.partNumber}</div>
              </div>
              <ReadOnlyLines lines={source.lines} />
            </div>
          ))
        )}
        {forecast.canEdit && (
          <div className="no-print border-t">
            <AddProductForm forecastId={forecast.id} products={forecast.products} />
          </div>
        )}
      </Card>

      <Card title="Parts entered directly">
        {forecast.directLines.length === 0 ? (
          <EmptyState title="No parts entered directly." hint="Use this for a quantity the BOM does not already cover." />
        ) : forecast.canEdit ? (
          <LinesForm
            forecastId={forecast.id}
            lines={forecast.directLines}
            hint="Set a quantity to 0 to remove the part. Stock is not changed."
          />
        ) : (
          <ReadOnlyLines lines={forecast.directLines} />
        )}
        {forecast.canEdit && (
          <div className="no-print border-t">
            <AddPartForm forecastId={forecast.id} parts={forecast.parts} />
          </div>
        )}
      </Card>

      {forecast.keptLines.length > 0 && (
        <Card title="Parts kept after a product was removed">
          <p className="px-4 pt-4 text-sm text-ink-2">
            These quantities were copied from a product that is no longer on the forecast. They still count. A
            quantity of 0 drops the line.
          </p>
          {forecast.canEdit ? (
            <LinesForm
              forecastId={forecast.id}
              lines={forecast.keptLines}
              hint="Set a quantity to 0 to drop the line. Stock is not changed."
            />
          ) : (
            <ReadOnlyLines lines={forecast.keptLines} />
          )}
        </Card>
      )}

      <Card
        title={`Parts this forecast needs — ${forecast.totals.length}`}
        actions={<span className="text-xs text-muted">What the stock projection counts</span>}
      >
        {forecast.totals.length === 0 ? (
          <EmptyState title="No parts yet." />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b text-left text-xs uppercase tracking-wide text-muted">
                  <th className="px-4 py-2 font-medium">Part</th>
                  <th className="px-4 py-2 text-right font-medium">Quantity</th>
                </tr>
              </thead>
              <tbody>
                {forecast.totals.map((part) => (
                  <tr key={part.itemId} className="border-b last:border-0 hover:bg-surface-2">
                    <td className="px-4 py-2">
                      <Link href={`/parts/${part.itemId}`} className="font-medium text-ink hover:text-brand">
                        {part.partNumber}
                      </Link>
                      <div className="max-w-xs truncate text-xs text-muted">{part.name}</div>
                    </td>
                    <td className="px-4 py-2 text-right tnum font-medium">{fmtQty(part.qty)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      {forecast.canEdit && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border px-4 py-3">
          <span className="text-xs text-muted">Deleting removes this forecast and its lines. Stock is not changed.</span>
          <DeleteForecastButton forecastId={forecast.id} number={forecast.number} />
        </div>
      )}
    </div>
  );
}

function ReadOnlyLines({ lines }: { lines: ForecastLineView[] }) {
  if (lines.length === 0) return <p className="px-4 py-4 text-sm text-muted">No parts.</p>;
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <thead>
          <tr className="border-b text-left text-xs uppercase tracking-wide text-muted">
            <th className="px-4 py-2 font-medium">Part</th>
            <th className="px-4 py-2 text-right font-medium">Quantity</th>
          </tr>
        </thead>
        <tbody>
          {lines.map((line) => (
            <tr key={line.id} className="border-b last:border-0">
              <td className="px-4 py-2">
                <Link href={`/parts/${line.itemId}`} className="font-medium text-ink hover:text-brand">
                  {line.partNumber}
                </Link>
                <div className="max-w-xs truncate text-xs text-muted">{line.name}</div>
              </td>
              <td className="px-4 py-2 text-right tnum font-medium">{fmtQty(line.qty)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
