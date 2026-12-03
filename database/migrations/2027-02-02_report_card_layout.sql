-- Which layout a posted report card was made from (the class's template's name, empty = the standard
-- card), so the Send report dialog and History can say so. Safe to repeat.
ALTER TABLE posted_report_cards ADD COLUMN IF NOT EXISTS layout_title TEXT;
