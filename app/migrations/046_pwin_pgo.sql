-- 046: Pwin (probability of win) and pGo (probability we bid) per pursuit, 0 to 100. Additive only: existing pursuits
-- get '' and the app then uses a stage default for Pwin and 100% for pGo (0% when the bid decision is No-bid).
-- Weighted value (value used x Pwin x pGo) and the forecast date (expected award date, else response due date) are
-- computed server-side, never stored.
ALTER TABLE pursuits ADD COLUMN pwin TEXT NOT NULL DEFAULT '';
ALTER TABLE pursuits ADD COLUMN pgo TEXT NOT NULL DEFAULT '';
