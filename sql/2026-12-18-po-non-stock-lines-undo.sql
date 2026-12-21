-- Reverse sql/2026-12-18-po-non-stock-lines.sql.
--
-- Refuses to drop the columns while any line is NON_STOCK or has no part, so a
-- tooling charge is not discarded by rolling the schema back. Delete those lines
-- first if you really mean to undo this.
--
--   psql -v ON_ERROR_STOP=1 -f sql/2026-12-18-po-non-stock-lines-undo.sql
--
-- Safe to run twice once the columns are already gone. Do not run this against
-- a database you do not own.

BEGIN;

DO $$
DECLARE
  has_line_type boolean;
  blocked boolean;
BEGIN
  -- The second query is executed only when the column is still there. A single
  -- statement would be planned either way, and a second run — after lineType
  -- has already been dropped — would fail to parse.
  SELECT EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'PurchaseOrderLine'
      AND column_name = 'lineType'
  ) INTO has_line_type;

  IF has_line_type THEN
    EXECUTE $q$
      SELECT EXISTS (
        SELECT 1
        FROM "PurchaseOrderLine"
        WHERE "lineType" IS DISTINCT FROM 'STOCK'
           OR "itemId" IS NULL
      )
    $q$ INTO blocked;
    IF blocked THEN
      RAISE EXCEPTION 'Refusing to roll back: PurchaseOrderLine still has a non-stock line or a line with no part. Remove those lines first.';
    END IF;
  END IF;
END $$;

ALTER TABLE "PurchaseOrderLine" DROP CONSTRAINT IF EXISTS "PurchaseOrderLine_shape_check";

ALTER TABLE "PurchaseOrderLine" ALTER COLUMN "itemId" SET NOT NULL;

ALTER TABLE "PurchaseOrderLine" DROP COLUMN IF EXISTS "description";

ALTER TABLE "PurchaseOrderLine" DROP COLUMN IF EXISTS "lineType";

COMMIT;
