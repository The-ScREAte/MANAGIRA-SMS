-- Report Builder: a saved report can be shared with "Can edit", so those people save changes to the same
-- report (the owner alone still shares, schedules and deletes it). Safe to repeat.
ALTER TABLE custom_report_shares ADD COLUMN IF NOT EXISTS can_edit BOOLEAN NOT NULL DEFAULT FALSE;
