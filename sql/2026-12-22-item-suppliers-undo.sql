-- Reverse sql/2026-12-22-item-suppliers.sql.
--
-- Drops ItemSupplier only. Item.supplierId is left as it was. Run the backfill
-- again after recreating the table if you need the historical links restored.
--
--   psql -v ON_ERROR_STOP=1 -f sql/2026-12-22-item-suppliers-undo.sql
--
-- Safe to run twice once the table is already gone. Do not run this against
-- a database you do not own.

DROP TABLE IF EXISTS "ItemSupplier";
