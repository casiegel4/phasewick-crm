-- 020: Target percentage per pursuit (default 10%). Additive only.
-- Target dollars (= TCV * target_pct / 100, respecting valuation()'s IDIQ/$1-placeholder rule) is computed server-side, never stored.

ALTER TABLE pursuits ADD COLUMN target_pct TEXT NOT NULL DEFAULT '10';
