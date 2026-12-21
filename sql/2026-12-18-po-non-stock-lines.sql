-- Non-inventory purchase order lines (tooling, NRE, freight, and other charges).
--
-- Additive. Existing rows become lineType STOCK and keep their itemId.
-- STOCK lines must name a part. NON_STOCK lines have no part and a description.
--
-- The production database has no _prisma_migrations history. Do NOT apply this
-- with `prisma migrate deploy` or `prisma db push`. After review, run this file
-- by hand against the database you own:
--
--   psql -v ON_ERROR_STOP=1 -f sql/2026-12-18-po-non-stock-lines.sql
--
-- Safe to run twice. The companion undo is sql/2026-12-18-po-non-stock-lines-undo.sql.
-- It refuses to run while any non-stock line still exists.

BEGIN;

ALTER TABLE "PurchaseOrderLine" ADD COLUMN IF NOT EXISTS "description" TEXT;

ALTER TABLE "PurchaseOrderLine" ADD COLUMN IF NOT EXISTS "lineType" TEXT NOT NULL DEFAULT 'STOCK';

-- The check is added while itemId is still NOT NULL, so every existing row
-- (STOCK, item present) already satisfies it. Null itemIds are allowed only
-- after the check is in place, and only on a NON_STOCK line.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'PurchaseOrderLine_shape_check'
  ) THEN
    ALTER TABLE "PurchaseOrderLine"
      ADD CONSTRAINT "PurchaseOrderLine_shape_check"
      CHECK (
        (
          "lineType" = 'STOCK'
          AND "itemId" IS NOT NULL
        )
        OR (
          "lineType" = 'NON_STOCK'
          AND "itemId" IS NULL
          AND "description" IS NOT NULL
          AND btrim("description") <> ''
        )
      ) NOT VALID;
  END IF;
END $$;

ALTER TABLE "PurchaseOrderLine" VALIDATE CONSTRAINT "PurchaseOrderLine_shape_check";

ALTER TABLE "PurchaseOrderLine" ALTER COLUMN "itemId" DROP NOT NULL;

COMMIT;
