-- A school's own time zone (an IANA name such as Africa/Accra). Empty means "the usual zone of the
-- school's country" (utils/schoolTime.js; utils/countryTimeZones.js), so nothing changes for a school
-- until it chooses or scripts/fixSchoolTimeZones.js sets it. Safe to repeat; until it has run the app
-- reads the country's zone and Settings cannot save a different one.
ALTER TABLE IF EXISTS organizations
  ADD COLUMN IF NOT EXISTS time_zone TEXT;
