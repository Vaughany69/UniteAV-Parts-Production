"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { deleteForecast } from "@/lib/forecast/actions";

/** Two-step delete. A forecast holds no stock, so confirming is enough. */
export function DeleteForecastButton({
  forecastId,
  number,
  redirectTo = "/forecast",
}: {
  forecastId: string;
  number: string;
  redirectTo?: string;
}) {
  const router = useRouter();
  const [armed, setArmed] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();

  if (!armed) {
    return (
      <span className="no-print inline-flex items-center gap-2">
        <button
          type="button"
          onClick={() => {
            setError(null);
            setArmed(true);
          }}
          className="text-xs font-medium text-ink-2 hover:text-critical"
        >
          Delete forecast
        </button>
        {error && <span className="text-xs text-critical">{error}</span>}
      </span>
    );
  }

  return (
    <span className="no-print inline-flex flex-wrap items-center gap-2">
      <span className="text-xs text-muted">Delete {number}? Stock is not changed.</span>
      <button
        type="button"
        disabled={pending}
        onClick={() =>
          start(async () => {
            const res = await deleteForecast(forecastId);
            if (res.ok) router.replace(redirectTo);
            else {
              setError(res.error);
              setArmed(false);
            }
          })
        }
        className="text-xs font-semibold text-critical hover:opacity-80 disabled:opacity-50"
      >
        {pending ? "Deleting…" : "Yes, delete"}
      </button>
      <button type="button" onClick={() => setArmed(false)} className="text-xs text-muted hover:text-ink">
        Cancel
      </button>
      {error && <span className="text-xs text-critical">{error}</span>}
    </span>
  );
}
