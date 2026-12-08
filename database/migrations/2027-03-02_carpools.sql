-- School carpools (feature transport_carpools, utils/carpools.js). Parents organise a carpool for their
-- own children; the school switches it on, sees every carpool and can suspend one. Addresses never
-- leave the family: a carpool keeps a meeting point (exact only for its members) and a neighbourhood
-- label (what other families see). Safe to repeat; until it has run, the app shows nothing of carpools
-- and every bus page keeps working as before. Every table carries organization_id.

-- The school's rules. mode: off (default), families (families organise, the school can see and
-- suspend) or approval (the school approves each carpool before it starts).
CREATE TABLE IF NOT EXISTS carpool_settings (
  organization_id INTEGER PRIMARY KEY REFERENCES organizations(organization_id) ON DELETE CASCADE,
  mode TEXT NOT NULL DEFAULT 'off' CHECK (mode IN ('off', 'families', 'approval')),
  approved_drivers_only BOOLEAN NOT NULL DEFAULT FALSE,
  allow_location BOOLEAN NOT NULL DEFAULT FALSE,
  finder_scope TEXT NOT NULL DEFAULT 'school' CHECK (finder_scope IN ('school', 'class')),
  consent_text TEXT,
  consent_version INTEGER NOT NULL DEFAULT 1,
  updated_by INTEGER,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS carpools (
  carpool_id SERIAL PRIMARY KEY,
  organization_id INTEGER NOT NULL REFERENCES organizations(organization_id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  owner_guardian_id INTEGER REFERENCES guardian_profiles(guardian_id) ON DELETE SET NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('pending', 'active', 'paused', 'suspended', 'ended')),
  suspended_reason TEXT,
  suspended_by INTEGER,
  suspended_at TIMESTAMPTZ,
  seats SMALLINT NOT NULL DEFAULT 4,
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_carpools_org_status ON carpools (organization_id, status);

-- Meeting points. label is the exact place (members only), area_label the neighbourhood other
-- families see. There is no address column.
CREATE TABLE IF NOT EXISTS carpool_points (
  point_id SERIAL PRIMARY KEY,
  carpool_id INTEGER NOT NULL REFERENCES carpools(carpool_id) ON DELETE CASCADE,
  organization_id INTEGER NOT NULL REFERENCES organizations(organization_id) ON DELETE CASCADE,
  label TEXT NOT NULL,
  area_label TEXT NOT NULL DEFAULT '',
  lat NUMERIC(9, 6),
  lng NUMERIC(9, 6),
  position INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_carpool_points_carpool ON carpool_points (carpool_id);

-- Parents in a carpool (only parents linked to a child through guardian_students).
CREATE TABLE IF NOT EXISTS carpool_members (
  member_id SERIAL PRIMARY KEY,
  carpool_id INTEGER NOT NULL REFERENCES carpools(carpool_id) ON DELETE CASCADE,
  organization_id INTEGER NOT NULL REFERENCES organizations(organization_id) ON DELETE CASCADE,
  guardian_id INTEGER NOT NULL REFERENCES guardian_profiles(guardian_id) ON DELETE CASCADE,
  role TEXT NOT NULL DEFAULT 'rider' CHECK (role IN ('owner', 'driver', 'rider')),
  state TEXT NOT NULL DEFAULT 'requested' CHECK (state IN ('requested', 'active', 'left', 'declined', 'removed', 'suspended')),
  share_phone BOOLEAN NOT NULL DEFAULT FALSE,
  vehicle_note TEXT,
  seats SMALLINT,
  note TEXT,
  consent_version INTEGER,
  consent_at TIMESTAMPTZ,
  decided_by INTEGER,
  decided_at TIMESTAMPTZ,
  requested_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  left_at TIMESTAMPTZ,
  UNIQUE (carpool_id, guardian_id)
);
CREATE INDEX IF NOT EXISTS idx_carpool_members_guardian ON carpool_members (organization_id, guardian_id, state);

-- A child in a carpool. bus_choice = 'carpool' means the family chose the carpool instead of the
-- child's bus for this carpool's rides.
CREATE TABLE IF NOT EXISTS carpool_member_children (
  id SERIAL PRIMARY KEY,
  carpool_id INTEGER NOT NULL REFERENCES carpools(carpool_id) ON DELETE CASCADE,
  organization_id INTEGER NOT NULL REFERENCES organizations(organization_id) ON DELETE CASCADE,
  member_id INTEGER NOT NULL REFERENCES carpool_members(member_id) ON DELETE CASCADE,
  student_id INTEGER NOT NULL REFERENCES students(student_id) ON DELETE CASCADE,
  point_id INTEGER REFERENCES carpool_points(point_id) ON DELETE SET NULL,
  needs_booster BOOLEAN NOT NULL DEFAULT FALSE,
  bus_choice TEXT,
  state TEXT NOT NULL DEFAULT 'active' CHECK (state IN ('requested', 'active', 'removed')),
  UNIQUE (carpool_id, student_id)
);
CREATE INDEX IF NOT EXISTS idx_carpool_children_student ON carpool_member_children (organization_id, student_id, state);

-- The weekly pattern: who drives which day and direction (am = to school, pm = home).
CREATE TABLE IF NOT EXISTS carpool_plan (
  id SERIAL PRIMARY KEY,
  carpool_id INTEGER NOT NULL REFERENCES carpools(carpool_id) ON DELETE CASCADE,
  organization_id INTEGER NOT NULL REFERENCES organizations(organization_id) ON DELETE CASCADE,
  weekday SMALLINT NOT NULL CHECK (weekday BETWEEN 1 AND 7),
  direction TEXT NOT NULL CHECK (direction IN ('am', 'pm')),
  driver_member_id INTEGER REFERENCES carpool_members(member_id) ON DELETE SET NULL,
  time_label TEXT,
  UNIQUE (carpool_id, weekday, direction)
);

-- Only the days that differ from the plan. open = nobody is driving, asked = a substitute was asked
-- and has not answered, covered = a substitute accepted, cancelled = no ride that day, extra = a
-- one-off ride the plan doesn't have.
CREATE TABLE IF NOT EXISTS carpool_days (
  id SERIAL PRIMARY KEY,
  carpool_id INTEGER NOT NULL REFERENCES carpools(carpool_id) ON DELETE CASCADE,
  organization_id INTEGER NOT NULL REFERENCES organizations(organization_id) ON DELETE CASCADE,
  ride_date DATE NOT NULL,
  direction TEXT NOT NULL CHECK (direction IN ('am', 'pm')),
  status TEXT NOT NULL CHECK (status IN ('open', 'asked', 'covered', 'cancelled', 'extra')),
  driver_member_id INTEGER REFERENCES carpool_members(member_id) ON DELETE SET NULL,
  asked_member_id INTEGER REFERENCES carpool_members(member_id) ON DELETE SET NULL,
  time_label TEXT,
  reason TEXT,
  set_by_guardian_id INTEGER,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (carpool_id, ride_date, direction)
);
CREATE INDEX IF NOT EXISTS idx_carpool_days_date ON carpool_days (organization_id, ride_date);

-- What the driver tapped for one ride. No position is ever stored here or anywhere.
CREATE TABLE IF NOT EXISTS carpool_runs (
  run_id SERIAL PRIMARY KEY,
  carpool_id INTEGER NOT NULL REFERENCES carpools(carpool_id) ON DELETE CASCADE,
  organization_id INTEGER NOT NULL REFERENCES organizations(organization_id) ON DELETE CASCADE,
  ride_date DATE NOT NULL,
  direction TEXT NOT NULL CHECK (direction IN ('am', 'pm')),
  driver_member_id INTEGER REFERENCES carpool_members(member_id) ON DELETE SET NULL,
  status TEXT NOT NULL DEFAULT 'planned' CHECK (status IN ('planned', 'on_my_way', 'arrived', 'done')),
  share_location BOOLEAN NOT NULL DEFAULT FALSE,
  started_at TIMESTAMPTZ,
  arrived_at TIMESTAMPTZ,
  done_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (carpool_id, ride_date, direction)
);
CREATE INDEX IF NOT EXISTS idx_carpool_runs_date ON carpool_runs (organization_id, ride_date);

-- The audit trail (ids and short codes only, never names or addresses) and the keys that stop a
-- reminder being sent twice.
CREATE TABLE IF NOT EXISTS carpool_events (
  id BIGSERIAL PRIMARY KEY,
  organization_id INTEGER NOT NULL REFERENCES organizations(organization_id) ON DELETE CASCADE,
  carpool_id INTEGER,
  actor_type TEXT NOT NULL DEFAULT 'system',
  actor_id INTEGER,
  kind TEXT NOT NULL,
  detail TEXT,
  dedupe_key TEXT,
  at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_carpool_events_carpool ON carpool_events (organization_id, carpool_id, at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS idx_carpool_events_dedupe ON carpool_events (organization_id, dedupe_key) WHERE dedupe_key IS NOT NULL;

-- Who accepted which version of the school's carpool text.
CREATE TABLE IF NOT EXISTS carpool_consents (
  organization_id INTEGER NOT NULL REFERENCES organizations(organization_id) ON DELETE CASCADE,
  guardian_id INTEGER NOT NULL REFERENCES guardian_profiles(guardian_id) ON DELETE CASCADE,
  version INTEGER NOT NULL,
  accepted_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (organization_id, guardian_id)
);

-- A school's own "Approved driver" mark on a parent (Managira runs no background checks).
CREATE TABLE IF NOT EXISTS carpool_approved_drivers (
  organization_id INTEGER NOT NULL REFERENCES organizations(organization_id) ON DELETE CASCADE,
  guardian_id INTEGER NOT NULL REFERENCES guardian_profiles(guardian_id) ON DELETE CASCADE,
  marked_by INTEGER,
  marked_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (organization_id, guardian_id)
);

-- One answer per child, day and direction: how the child goes (bus, carpool, parent, walking).
-- transport_not_riding has no direction and stays as it is for the bus.
CREATE TABLE IF NOT EXISTS transport_ride_answers (
  organization_id INTEGER NOT NULL REFERENCES organizations(organization_id) ON DELETE CASCADE,
  student_id INTEGER NOT NULL REFERENCES students(student_id) ON DELETE CASCADE,
  ride_date DATE NOT NULL,
  direction TEXT NOT NULL CHECK (direction IN ('am', 'pm')),
  mode TEXT NOT NULL CHECK (mode IN ('bus', 'carpool', 'parent', 'walking')),
  set_by TEXT NOT NULL DEFAULT 'parent',
  set_by_name TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (organization_id, student_id, ride_date, direction)
);
CREATE INDEX IF NOT EXISTS idx_ride_answers_date ON transport_ride_answers (organization_id, ride_date);

-- Everyone already saved on the staff form who holds Transportation gets Carpools too, as
-- Transportation's other follow-ups came to them (staff never saved get it as a default, and managers
-- and the school's own account always can't be refused). Only drivers are left out. Once a school has
-- any Carpools row this does nothing for it, so running it again never gives back a permission a
-- manager took away.
INSERT INTO user_permissions (user_id, organization_id, permission_key)
SELECT DISTINCT u.user_id, u.organization_id, 'transport_carpools'
  FROM users u
  JOIN user_permissions t ON t.user_id = u.user_id AND t.organization_id = u.organization_id AND t.permission_key = 'manage_transportation'
 WHERE u.account_type::text <> 'Driver'
   AND EXISTS (SELECT 1 FROM user_permissions s
                WHERE s.user_id = u.user_id AND s.organization_id = u.organization_id AND s.permission_key = 'permissions_saved')
   AND NOT EXISTS (SELECT 1 FROM user_permissions x
                    WHERE x.organization_id = u.organization_id AND x.permission_key = 'transport_carpools')
ON CONFLICT DO NOTHING;
