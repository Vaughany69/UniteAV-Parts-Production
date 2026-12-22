-- Populate ItemSupplier from existing primary suppliers and historical orders.
--
-- Run AFTER sql/2026-12-22-item-suppliers.sql. Idempotent: a second run updates
-- last cost / last ordered date when a newer order exists, and does not insert
-- a second row for the same part and supplier.
--
-- Sources:
--   1. Every Item.supplierId that is set (marked isPrimary).
--   2. Every stock line on a purchase order that is not DRAFT and not CANCELLED,
--      whose order names a supplier.
--
-- Item.supplierId is not rewritten. A part that already has a primary supplier
-- keeps it. lastUnitCost is stored in the home currency (line unitCost × fxToHome).
--
--   psql -v ON_ERROR_STOP=1 -f sql/2026-12-22-item-suppliers-backfill.sql
--
-- Do not run this against a database you do not own.

BEGIN;

-- 1. Current primary supplier on each part.
INSERT INTO "ItemSupplier" (
    "id",
    "itemId",
    "supplierId",
    "isPrimary",
    "lastUnitCost",
    "lastOrderedAt",
    "createdAt",
    "updatedAt"
)
SELECT
    replace(gen_random_uuid()::text, '-', ''),
    i."id",
    i."supplierId",
    true,
    NULL,
    NULL,
    CURRENT_TIMESTAMP,
    CURRENT_TIMESTAMP
FROM "Item" i
WHERE i."supplierId" IS NOT NULL
ON CONFLICT ("itemId", "supplierId") DO UPDATE
SET
    "isPrimary" = true,
    "updatedAt" = CURRENT_TIMESTAMP;

-- 2. Historical placed orders (ordered, partial, or received). Latest line wins
--    for last cost and last ordered date.
WITH latest AS (
    SELECT DISTINCT ON (l."itemId", po."supplierId")
        l."itemId" AS "itemId",
        po."supplierId" AS "supplierId",
        (l."unitCost" * po."fxToHome") AS "lastUnitCost",
        COALESCE(po."orderedAt", po."createdAt") AS "lastOrderedAt"
    FROM "PurchaseOrderLine" l
    INNER JOIN "PurchaseOrder" po ON po."id" = l."purchaseOrderId"
    WHERE po."status" NOT IN ('DRAFT', 'CANCELLED')
      AND po."supplierId" IS NOT NULL
      AND l."itemId" IS NOT NULL
      AND COALESCE(l."lineType", 'STOCK') = 'STOCK'
    ORDER BY
        l."itemId",
        po."supplierId",
        COALESCE(po."orderedAt", po."createdAt") DESC,
        po."poNumber" DESC
)
INSERT INTO "ItemSupplier" (
    "id",
    "itemId",
    "supplierId",
    "isPrimary",
    "lastUnitCost",
    "lastOrderedAt",
    "createdAt",
    "updatedAt"
)
SELECT
    replace(gen_random_uuid()::text, '-', ''),
    latest."itemId",
    latest."supplierId",
    false,
    latest."lastUnitCost",
    latest."lastOrderedAt",
    CURRENT_TIMESTAMP,
    CURRENT_TIMESTAMP
FROM latest
ON CONFLICT ("itemId", "supplierId") DO UPDATE
SET
    "lastUnitCost" = CASE
        WHEN "ItemSupplier"."lastOrderedAt" IS NULL
          OR EXCLUDED."lastOrderedAt" >= "ItemSupplier"."lastOrderedAt"
        THEN EXCLUDED."lastUnitCost"
        ELSE "ItemSupplier"."lastUnitCost"
    END,
    "lastOrderedAt" = CASE
        WHEN "ItemSupplier"."lastOrderedAt" IS NULL
          OR EXCLUDED."lastOrderedAt" >= "ItemSupplier"."lastOrderedAt"
        THEN EXCLUDED."lastOrderedAt"
        ELSE "ItemSupplier"."lastOrderedAt"
    END,
    "updatedAt" = CURRENT_TIMESTAMP;

-- Keep isPrimary aligned with Item.supplierId after both sources have landed.
UPDATE "ItemSupplier" s
SET
    "isPrimary" = (i."supplierId" IS NOT NULL AND s."supplierId" = i."supplierId"),
    "updatedAt" = CURRENT_TIMESTAMP
FROM "Item" i
WHERE i."id" = s."itemId"
  AND s."isPrimary" IS DISTINCT FROM (i."supplierId" IS NOT NULL AND s."supplierId" = i."supplierId");

COMMIT;
