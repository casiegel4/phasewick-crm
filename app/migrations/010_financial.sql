-- 010: Financial values on pursuits, entered by hand on the Financial tab or the pursuit form. Additive only. Total contract
-- value and our work-share value are kept apart (plain number text, empty when unknown); contract_type marks IDIQ, GWAC and
-- unfunded efforts, which always count as a $1 placeholder. The valuation rule is valuation() in app/src/pipeline.ts.

ALTER TABLE pursuits ADD COLUMN total_value TEXT NOT NULL DEFAULT '';
ALTER TABLE pursuits ADD COLUMN share_value TEXT NOT NULL DEFAULT '';
ALTER TABLE pursuits ADD COLUMN contract_type TEXT NOT NULL DEFAULT '';
