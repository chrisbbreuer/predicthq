-- qb:generated
ALTER TABLE "exchange_accounts" ADD COLUMN "terms_accepted_at" TEXT DEFAULT '';
ALTER TABLE "exchange_accounts" ADD COLUMN "risk_accepted_at" TEXT DEFAULT '';
ALTER TABLE "exchange_accounts" ADD COLUMN "age_confirmed_at" TEXT DEFAULT '';
ALTER TABLE "exchange_accounts" ADD COLUMN "jurisdiction" TEXT DEFAULT '';
