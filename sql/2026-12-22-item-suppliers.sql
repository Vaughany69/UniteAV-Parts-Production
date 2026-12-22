-- Multi-supplier links for inventory parts.
--
-- Additive. Creates ItemSupplier and leaves Item.supplierId as the primary
-- supplier. No existing table or column is altered.
--
-- The production database has no _prisma_migrations history. Do NOT apply this
-- with `prisma migrate deploy` or `prisma db push`. After review, run this file
-- by hand against the database you own, then run the backfill:
--
--   psql -v ON_ERROR_STOP=1 -f sql/2026-12-22-item-suppliers.sql
--   psql -v ON_ERROR_STOP=1 -f sql/2026-12-22-item-suppliers-backfill.sql
--
-- Safe to run twice. Names match Prisma's defaults for ItemSupplier.
-- Row-Level Security is enabled so Supabase security advisors stay clean,
-- matching the other public tables.

CREATE TABLE IF NOT EXISTS "ItemSupplier" (
    "id" TEXT NOT NULL,
    "itemId" TEXT NOT NULL,
    "supplierId" TEXT NOT NULL,
    "isPrimary" BOOLEAN NOT NULL DEFAULT false,
    "lastUnitCost" DOUBLE PRECISION,
    "lastOrderedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ItemSupplier_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "ItemSupplier_itemId_supplierId_key"
    ON "ItemSupplier"("itemId", "supplierId");

CREATE INDEX IF NOT EXISTS "ItemSupplier_supplierId_idx" ON "ItemSupplier"("supplierId");

CREATE INDEX IF NOT EXISTS "ItemSupplier_itemId_idx" ON "ItemSupplier"("itemId");

DO $$ BEGIN
    ALTER TABLE "ItemSupplier"
        ADD CONSTRAINT "ItemSupplier_itemId_fkey"
        FOREIGN KEY ("itemId") REFERENCES "Item"("id")
        ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION
    WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
    ALTER TABLE "ItemSupplier"
        ADD CONSTRAINT "ItemSupplier_supplierId_fkey"
        FOREIGN KEY ("supplierId") REFERENCES "Supplier"("id")
        ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION
    WHEN duplicate_object THEN NULL;
END $$;

ALTER TABLE "ItemSupplier" ENABLE ROW LEVEL SECURITY;
