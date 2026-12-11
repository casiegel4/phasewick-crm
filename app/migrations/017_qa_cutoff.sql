-- 017: Optional Q&A cutoff date on pursuits (calendar + form). Additive; existing rows keep ''.

ALTER TABLE pursuits ADD COLUMN qa_cutoff TEXT NOT NULL DEFAULT '';
