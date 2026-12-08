-- Agenda to-dos get an optional "Due time" (feature due_markers). Safe to repeat; only adds.
-- item_date stays the day it is due; due_time is the time of day (empty: the end of the day, shown as just "Due").
-- The code reads the column through to_jsonb, so it works before this has run.
ALTER TABLE class_agenda_items ADD COLUMN IF NOT EXISTS due_time TIME;
