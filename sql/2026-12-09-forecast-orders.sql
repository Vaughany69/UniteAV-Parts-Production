-- Scheduled forecast production orders.
--
-- Additive only: new tables, indexes, and foreign keys. No existing table is
-- altered or dropped. Forecasts never write Item.onHand, InventoryTxn, or
-- PurchaseOrder — those tables are not mentioned below except as the target of
-- a foreign key from a new table.
--
-- The production database has no _prisma_migrations history. Do NOT apply this
-- with `prisma migrate deploy` or `prisma db push`. After review, run this file
-- by hand against the Sydney database, then deploy the app that reads these
-- tables. Until then the Forecast pages show a notice and the rest of the app
-- keeps working, because no existing page queries these tables.
--
-- Safe to run twice: existing tables, indexes, and constraints are left as they are.
-- Names match Prisma's defaults for ForecastOrder, ForecastSource, and ForecastLine.

CREATE TABLE IF NOT EXISTS "ForecastOrder" (
    "id" TEXT NOT NULL,
    "number" TEXT NOT NULL,
    "year" INTEGER NOT NULL,
    "month" INTEGER NOT NULL,
    "note" TEXT,
    "userId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ForecastOrder_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "ForecastOrder_month_check" CHECK ("month" >= 1 AND "month" <= 12)
);

CREATE TABLE IF NOT EXISTS "ForecastSource" (
    "id" TEXT NOT NULL,
    "forecastId" TEXT NOT NULL,
    "productItemId" TEXT NOT NULL,
    "qty" DOUBLE PRECISION NOT NULL,

    CONSTRAINT "ForecastSource_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "ForecastLine" (
    "id" TEXT NOT NULL,
    "forecastId" TEXT NOT NULL,
    "itemId" TEXT NOT NULL,
    "qty" DOUBLE PRECISION NOT NULL,
    "sourceId" TEXT,

    CONSTRAINT "ForecastLine_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "ForecastOrder_number_key" ON "ForecastOrder"("number");

CREATE INDEX IF NOT EXISTS "ForecastOrder_year_month_idx" ON "ForecastOrder"("year", "month");

CREATE UNIQUE INDEX IF NOT EXISTS "ForecastSource_forecastId_productItemId_key"
    ON "ForecastSource"("forecastId", "productItemId");

CREATE INDEX IF NOT EXISTS "ForecastSource_productItemId_idx" ON "ForecastSource"("productItemId");

CREATE INDEX IF NOT EXISTS "ForecastLine_forecastId_idx" ON "ForecastLine"("forecastId");

CREATE INDEX IF NOT EXISTS "ForecastLine_itemId_idx" ON "ForecastLine"("itemId");

CREATE INDEX IF NOT EXISTS "ForecastLine_sourceId_idx" ON "ForecastLine"("sourceId");

-- One directly-entered line per part on a forecast. Exploded lines (sourceId set)
-- may repeat a part when two products both need it.
CREATE UNIQUE INDEX IF NOT EXISTS "ForecastLine_manual_item_key"
    ON "ForecastLine"("forecastId", "itemId")
    WHERE "sourceId" IS NULL;

DO $$ BEGIN
    ALTER TABLE "ForecastOrder"
        ADD CONSTRAINT "ForecastOrder_userId_fkey"
        FOREIGN KEY ("userId") REFERENCES "User"("id")
        ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION
    WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
    ALTER TABLE "ForecastSource"
        ADD CONSTRAINT "ForecastSource_forecastId_fkey"
        FOREIGN KEY ("forecastId") REFERENCES "ForecastOrder"("id")
        ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION
    WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
    ALTER TABLE "ForecastSource"
        ADD CONSTRAINT "ForecastSource_productItemId_fkey"
        FOREIGN KEY ("productItemId") REFERENCES "Item"("id")
        ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION
    WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
    ALTER TABLE "ForecastLine"
        ADD CONSTRAINT "ForecastLine_forecastId_fkey"
        FOREIGN KEY ("forecastId") REFERENCES "ForecastOrder"("id")
        ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION
    WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
    ALTER TABLE "ForecastLine"
        ADD CONSTRAINT "ForecastLine_itemId_fkey"
        FOREIGN KEY ("itemId") REFERENCES "Item"("id")
        ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION
    WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
    ALTER TABLE "ForecastLine"
        ADD CONSTRAINT "ForecastLine_sourceId_fkey"
        FOREIGN KEY ("sourceId") REFERENCES "ForecastSource"("id")
        ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION
    WHEN duplicate_object THEN NULL;
END $$;
