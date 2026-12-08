-- Reports › School stats › Over the years (utils/schoolTrends.js, feature school_trends).
-- Two small tables of totals, written by the nightly job `school-stats-snapshot` and read for years that
-- are over, so a page asks for a few rows instead of a year of attendance and scores. The page works
-- without them (it counts from the live tables). Safe to repeat; nothing here is read by any other page.

-- One row per school, school year and month: attendance marks that month, plus the headcount and staff on the night
-- the job last ran in the month (staff history can't be rebuilt later, so it is recorded as it is).
CREATE TABLE IF NOT EXISTS school_stats_monthly (
  organization_id INTEGER NOT NULL,
  school_year_id  INTEGER NOT NULL,
  month_start     DATE NOT NULL,
  enrolled        INTEGER,
  staff           INTEGER,
  teachers        INTEGER,
  att_present     INTEGER NOT NULL DEFAULT 0,
  att_marked      INTEGER NOT NULL DEFAULT 0,
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (organization_id, school_year_id, month_start)
);

-- One row per school, school year and class (class_id 0 = the whole school): students, attendance
-- marks and score results for the year. `frozen` is true once the year has been over for a month,
-- when nothing in it changes any more.
CREATE TABLE IF NOT EXISTS school_stats_class_year (
  organization_id INTEGER NOT NULL,
  school_year_id  INTEGER NOT NULL,
  class_id        INTEGER NOT NULL,
  students        INTEGER NOT NULL DEFAULT 0,
  att_present     INTEGER NOT NULL DEFAULT 0,
  att_marked      INTEGER NOT NULL DEFAULT 0,
  results         INTEGER NOT NULL DEFAULT 0,
  passed          INTEGER NOT NULL DEFAULT 0,
  score_sum       NUMERIC(14, 2) NOT NULL DEFAULT 0,
  frozen          BOOLEAN NOT NULL DEFAULT FALSE,
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (organization_id, school_year_id, class_id)
);
