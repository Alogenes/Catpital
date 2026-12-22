-- AlterTable
ALTER TABLE "market_engine_configs" ADD COLUMN     "dynamics" JSONB;

-- AlterTable
ALTER TABLE "markets" ADD COLUMN     "feedDelaySec" INTEGER NOT NULL DEFAULT 0;
