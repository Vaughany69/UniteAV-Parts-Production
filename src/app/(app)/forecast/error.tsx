"use client";

import { useEffect } from "react";
import Link from "next/link";
import { btnGhost, btnPrimary, Card } from "@/components/ui";

/**
 * Backstop for the forecast routes. A missing table is normally caught in the
 * page and shown as a notice; this keeps a later throw inside the app shell.
 */
export default function ForecastError({
  error,
  unstable_retry,
}: {
  error: Error & { digest?: string };
  unstable_retry: () => void;
}) {
  useEffect(() => {
    console.error(error);
  }, [error]);

  const missing = /Forecast(Order|Line|Source)|does not exist|P2021/i.test(error.message);

  return (
    <div className="space-y-6">
      <header>
        <h1 className="text-xl font-semibold text-ink">Scheduled forecast</h1>
        <p className="text-sm text-muted">Monthly production plans. They do not change stock.</p>
      </header>
      <Card title={missing ? "Forecasts are not in this database yet" : "This page hit an error"}>
        <div className="space-y-3 p-4">
          <p className="text-sm text-ink-2">
            {missing
              ? "The forecast tables are not in this database yet. Stock, purchase orders, and production runs do not use them, so the rest of the app keeps working."
              : "The forecast page failed to load. Stock, purchase orders, and production runs were not changed."}
          </p>
          <div className="flex flex-wrap gap-2">
            <button type="button" onClick={() => unstable_retry()} className={btnPrimary}>
              Try again
            </button>
            <Link href="/" className={btnGhost}>
              Overview
            </Link>
          </div>
        </div>
      </Card>
    </div>
  );
}
