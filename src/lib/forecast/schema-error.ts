/**
 * The forecast pages are the only code that reads ForecastOrder / ForecastSource /
 * ForecastLine. A preview deployment can point at the live database before
 * sql/2026-12-09-forecast-orders.sql has been applied. That must show a notice,
 * not take the rest of the app down.
 */

export const FORECAST_SCHEMA_MESSAGE =
  "Scheduled forecasts are not available in this database yet. Apply sql/2026-12-09-forecast-orders.sql, then reload this page. Stock, purchase orders, and production runs do not use these tables, so the rest of the app keeps working.";

const MODELS = new Set(["ForecastOrder", "ForecastLine", "ForecastSource"]);

function mentionsForecast(model: string, table: string, message: string): boolean {
  if (MODELS.has(model)) return true;
  return /Forecast(Order|Line|Source)/.test(table) || /Forecast(Order|Line|Source)/.test(message);
}

function looksMissing(code: string, message: string): boolean {
  return (
    code === "P2021" ||
    code === "P2022" ||
    code === "42P01" ||
    /does not exist|undefined_table|42P01/i.test(message)
  );
}

/** True when Prisma or Postgres is reporting that a forecast table or column is absent. */
export function isMissingForecastSchema(error: unknown): boolean {
  const seen = new Set<unknown>();
  const queue: unknown[] = [error];
  while (queue.length > 0) {
    const current = queue.shift();
    if (!current || typeof current !== "object" || seen.has(current)) continue;
    seen.add(current);
    const record = current as Record<string, unknown>;
    const code = typeof record.code === "string" ? record.code : "";
    const message = typeof record.message === "string" ? record.message : "";
    let model = "";
    let table = "";
    if (record.meta && typeof record.meta === "object") {
      const meta = record.meta as Record<string, unknown>;
      if (typeof meta.modelName === "string") model = meta.modelName;
      if (typeof meta.table === "string") table = meta.table;
      queue.push(record.meta);
    }
    if ("cause" in record) queue.push(record.cause);
    if (mentionsForecast(model, table, message) && looksMissing(code, message)) return true;
  }
  return false;
}
