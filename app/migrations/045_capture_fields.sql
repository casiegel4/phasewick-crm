-- 045: Capture fields on pursuits. Additive only: every existing pursuit keeps its data and gets empty values here.
-- psc: Product Service Code (4 characters). office: sub-agency or contracting office. place_of_performance: free text.
-- pop_start / pop_end: period of performance (YYYY-MM-DD). ceiling_value: contract ceiling, beside total_value (the estimate).
-- recompete: '' (not set), 'New work' or 'Recompete'; incumbent_contract is the contract a recompete replaces.
-- rfi_date, draft_rfp_date, rfp_date: when the RFI, draft RFP and final RFP come out. award_date: expected award date.
-- competitors: JSON list of company names.
ALTER TABLE pursuits ADD COLUMN psc TEXT NOT NULL DEFAULT '';
ALTER TABLE pursuits ADD COLUMN office TEXT NOT NULL DEFAULT '';
ALTER TABLE pursuits ADD COLUMN place_of_performance TEXT NOT NULL DEFAULT '';
ALTER TABLE pursuits ADD COLUMN pop_start TEXT NOT NULL DEFAULT '';
ALTER TABLE pursuits ADD COLUMN pop_end TEXT NOT NULL DEFAULT '';
ALTER TABLE pursuits ADD COLUMN ceiling_value TEXT NOT NULL DEFAULT '';
ALTER TABLE pursuits ADD COLUMN recompete TEXT NOT NULL DEFAULT '';
ALTER TABLE pursuits ADD COLUMN incumbent_contract TEXT NOT NULL DEFAULT '';
ALTER TABLE pursuits ADD COLUMN rfi_date TEXT NOT NULL DEFAULT '';
ALTER TABLE pursuits ADD COLUMN draft_rfp_date TEXT NOT NULL DEFAULT '';
ALTER TABLE pursuits ADD COLUMN rfp_date TEXT NOT NULL DEFAULT '';
ALTER TABLE pursuits ADD COLUMN award_date TEXT NOT NULL DEFAULT '';
ALTER TABLE pursuits ADD COLUMN competitors TEXT NOT NULL DEFAULT '[]';
