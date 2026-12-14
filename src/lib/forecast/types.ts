/** Shared forecast shapes. No database client — safe to import from client components. */

export type ForecastResult = { ok: true; message?: string } | { ok: false; error: string };

export interface MonthChoice {
  value: string;
  label: string;
}

export interface ForecastLineView {
  id: string;
  itemId: string;
  partNumber: string;
  name: string;
  qty: number;
}

export interface ForecastSourceView {
  id: string;
  productId: string;
  partNumber: string;
  name: string;
  qty: number;
  lines: ForecastLineView[];
}

export interface PartChoice {
  partNumber: string;
  name: string;
}

export interface ProductChoice {
  id: string;
  partNumber: string;
  name: string;
  /** Matches the catalogue language used on the production pages. */
  group: "Products" | "SMD boards";
}

export interface ForecastPartTotal {
  itemId: string;
  partNumber: string;
  name: string;
  qty: number;
}

export interface ProjectionRow {
  itemId: string;
  partNumber: string;
  name: string;
  onHand: number;
  incoming: number;
  demand: number[];
  /** Boards a planned SMD run adds in each month. Already included in `balance`. */
  built: number[];
  /** SMD run numbers that add `built` in each month. Parallel to `built`. */
  builtFrom: string[][];
  balance: number[];
  /** Run numbers and forecast numbers that demand this part. */
  sources: string[];
  /** Index into the horizon, or null when the balance never goes below zero. */
  firstShortMonth: number | null;
}
