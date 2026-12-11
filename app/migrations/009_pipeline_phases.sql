-- 009: Phase entry dates and a SharePoint folder link on pursuits. Additive only: new columns with constant defaults, then a
-- backfill that fills only those columns. Pending Award needs no schema change (pursuits.stage has no CHECK); the stage order
-- is STAGES in app/src/pipeline.ts. An existing pursuit is taken to have entered its current stage on its created date, or,
-- when that is empty, on the date of updated_at, then created_at.

ALTER TABLE pursuits ADD COLUMN stage_entered TEXT NOT NULL DEFAULT '';
ALTER TABLE pursuits ADD COLUMN stages TEXT NOT NULL DEFAULT '[]';
ALTER TABLE pursuits ADD COLUMN sharepoint TEXT NOT NULL DEFAULT '';

UPDATE pursuits SET stage_entered = COALESCE(NULLIF(created, ''), NULLIF(substr(updated_at, 1, 10), ''), substr(created_at, 1, 10));
UPDATE pursuits SET stages = json_array(json_object('stage', stage, 'd', stage_entered));
