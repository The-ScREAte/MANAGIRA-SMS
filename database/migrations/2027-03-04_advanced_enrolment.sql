-- Advanced enrolment (feature advanced_enrolment). Safe to repeat.
--
-- What a family asks for on the online application (how the child gets to school, a student portal
-- login), kept with the application until staff approve it, and which of those questions a school
-- turned on in Admission settings (default: none, so nothing changes for a school until it chooses).
ALTER TABLE IF EXISTS pending_students ADD COLUMN IF NOT EXISTS advanced_requests JSONB;
ALTER TABLE IF EXISTS organizations ADD COLUMN IF NOT EXISTS admission_asks JSONB;
