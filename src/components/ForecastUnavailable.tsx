import { Card } from "@/components/ui";

/** Shown when the forecast tables have not been created in this database yet. */
export function ForecastUnavailable({ message }: { message: string }) {
  return (
    <div className="space-y-6">
      <header>
        <h1 className="text-xl font-semibold text-ink">Scheduled forecast</h1>
        <p className="text-sm text-muted">Monthly production plans. They do not change stock.</p>
      </header>
      <Card title="Forecasts are not in this database yet">
        <div className="space-y-2 p-4 text-sm text-ink-2">
          <p>{message}</p>
        </div>
      </Card>
    </div>
  );
}
