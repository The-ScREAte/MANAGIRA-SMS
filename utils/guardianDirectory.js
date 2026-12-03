"use strict";

// Management › Parents & guardians. The school's parents are never read whole: the list asks for one page at a
// time (search, filters and sort run in the database, a constant number of statements however many parents a
// school has), and a parent's full details come only when their panel opens (`detail`). Children come from
// `guardian_students` only; the older per-student `guardians` rows appear only as parents that have no profile yet
// (same child and name, or same email, counts as the same person), exactly as the page always listed them.
const cacheManager = require("./cacheManager");
const { formatDisplayName } = require("./organizationDisplayPreferences");

const TTL_SECONDS = 10;
const MAX_PAGE = 200;
const MAX_CHIPS = 6;
const STATUSES = new Set(["Active", "Setup pending", "No login"]);
const keyPrefix = (orgId) => `guardiandir:${Number(orgId)}:`;

function forget(orgId) {
  cacheManager.invalidatePattern("organization", keyPrefix(orgId));
}

const intOf = (v, fallback, min, max) => { const n = Number.parseInt(v, 10); return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback; };
const likeOf = (text) => `%${String(text).replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

// Every parent profile, plus older-style parent records that have no profile yet. `full` adds the long fields.
function parts(full) {
  const extra = full ? `, NULLIF(TRIM(COALESCE(gp.address, '')), '') AS address, NULLIF(TRIM(COALESCE(gp.hometown, '')), '') AS hometown, ga.login_email, ga.login_phone` : "";
  const legacyExtra = full ? `, MAX(NULLIF(TRIM(COALESCE(g.address, '')), '')) AS address, MAX(NULLIF(TRIM(COALESCE(g.hometown, '')), '')) AS hometown, NULL::text AS login_email, NULL::text AS login_phone` : "";
  const profiles = `
    profiles AS (
      SELECT gp.guardian_id AS id, 'profile'::text AS source, gp.guardian_id AS profile_id,
             TRIM(gp.first_name) AS first_name,
             TRIM(COALESCE(gp.last_name, '')) AS last_name,
             COALESCE(NULLIF(TRIM(COALESCE(ga.login_email, '')), ''), NULLIF(TRIM(COALESCE(gp.email, '')), '')) AS email,
             COALESCE(NULLIF(TRIM(COALESCE(ga.login_phone, '')), ''), NULLIF(TRIM(COALESCE(gp.phone, '')), '')) AS phone,
             NULLIF(TRIM(COALESCE(gp.image_url, '')), '') AS image_url,
             (ga.guardian_id IS NOT NULL) AS has_account,
             COALESCE(ga.must_reset_password, FALSE) AS must_reset,
             NULL::int[] AS student_ids${extra}
        FROM guardian_profiles gp
        LEFT JOIN guardian_accounts ga ON ga.guardian_id = gp.guardian_id AND ga.organization_id = gp.organization_id
       WHERE gp.organization_id = $1
    )`;
  const legacy = `
    legacy_only AS (
      SELECT MAX(g.guardian_id) AS id, 'legacy'::text AS source, NULL::int AS profile_id,
             MIN(TRIM(g.first_name)) AS first_name,
             MIN(TRIM(COALESCE(g.last_name, ''))) AS last_name,
             MAX(NULLIF(TRIM(COALESCE(g.email, '')), '')) AS email,
             MAX(NULLIF(TRIM(COALESCE(g.phone, '')), '')) AS phone,
             MAX(NULLIF(TRIM(COALESCE(g.image_url, '')), '')) AS image_url,
             FALSE AS has_account, FALSE AS must_reset,
             ARRAY_AGG(DISTINCT g.student_id) AS student_ids${legacyExtra}
        FROM guardians g
       WHERE g.organization_id = $1
         AND NOT EXISTS (
           SELECT 1 FROM guardian_students gs
             JOIN guardian_profiles gp ON gp.guardian_id = gs.guardian_id AND gp.organization_id = $1
            WHERE gs.student_id = g.student_id
              AND LOWER(REGEXP_REPLACE(TRIM(gp.first_name), '\\s+', ' ', 'g')) = LOWER(REGEXP_REPLACE(TRIM(g.first_name), '\\s+', ' ', 'g'))
              AND LOWER(REGEXP_REPLACE(TRIM(COALESCE(gp.last_name, '')), '\\s+', ' ', 'g')) = LOWER(REGEXP_REPLACE(TRIM(COALESCE(g.last_name, '')), '\\s+', ' ', 'g')))
         AND NOT EXISTS (
           SELECT 1 FROM guardian_profiles gp
            WHERE gp.organization_id = $1 AND NULLIF(TRIM(COALESCE(g.email, '')), '') IS NOT NULL
              AND LOWER(TRIM(gp.email)) = LOWER(TRIM(g.email)))
       GROUP BY LOWER(TRIM(g.first_name)), LOWER(TRIM(COALESCE(g.last_name, ''))), COALESCE(NULLIF(TRIM(COALESCE(g.phone, '')), ''), '__NO_PHONE__')
    )`;
  return { profiles, legacy };
}
function baseSql(full) {
  const p = parts(full);
  return `${p.profiles},${p.legacy},
    base AS (SELECT * FROM profiles UNION ALL SELECT * FROM legacy_only)`;
}

const LAST_LOGIN = `LEFT JOIN LATERAL (
        SELECT l.created_at AS last_login FROM organization_activity_logs l
         WHERE l.organization_id = $1 AND l.action_type = 'Login' AND l.user_role = 'Guardian' AND l.user_id = b.profile_id
         ORDER BY l.created_at DESC LIMIT 1) ll ON TRUE`;

// What the request asks for, cleaned: unknown words are ignored, never put in the SQL text.
function cleanParams(p) {
  const day = (v) => (/^\d{4}-\d{2}-\d{2}$/.test(String(v || "")) ? String(v) : "");
  return {
    q: String(p.q || "").trim().slice(0, 100).toLowerCase(),
    status: STATUSES.has(p.status) ? p.status : "",
    classId: /^\d{1,9}$/.test(String(p.classId || "")) ? Number(p.classId) : 0,
    kids: p.kids === "some" || p.kids === "none" ? p.kids : "",
    after: day(p.after), before: day(p.before),
    never: p.never === "1" || p.never === true,
    sort: p.sort === "recent" ? "recent" : p.sort === "name_desc" ? "name_desc" : "name",
    limit: intOf(p.limit, 20, 1, MAX_PAGE),
    offset: intOf(p.offset, 0, 0, 1e7),
  };
}

function filtersSql(c, args) {
  const where = [];
  const add = (v) => { args.push(v); return `$${args.length}`; };
  if (c.q) {
    const t = add(likeOf(c.q));
    // A phone number is typed as digits and separators only; "gdtest007" is a name.
    const digits = /^[\d\s()+.-]+$/.test(c.q) ? c.q.replace(/\D/g, "") : "";
    const parts = [
      `LOWER(b.first_name || ' ' || b.last_name) LIKE ${t} ESCAPE '\\'`,
      `LOWER(b.last_name || ' ' || b.first_name) LIKE ${t} ESCAPE '\\'`,
      `LOWER(COALESCE(b.email, '')) LIKE ${t} ESCAPE '\\'`,
      `EXISTS (SELECT 1 FROM guardian_students gs JOIN students s ON s.student_id = gs.student_id AND s.organization_id = $1
                WHERE gs.guardian_id = b.profile_id AND LOWER(s.first_name || ' ' || COALESCE(s.last_name, '')) LIKE ${t} ESCAPE '\\')`,
      `EXISTS (SELECT 1 FROM students s WHERE s.student_id = ANY(b.student_ids) AND s.organization_id = $1
                AND LOWER(s.first_name || ' ' || COALESCE(s.last_name, '')) LIKE ${t} ESCAPE '\\')`,
    ];
    if (digits.length >= 3) parts.push(`REGEXP_REPLACE(COALESCE(b.phone, ''), '\\D', '', 'g') LIKE ${add(likeOf(digits))} ESCAPE '\\'`);
    where.push(`(${parts.join(" OR ")})`);
  }
  if (c.classId) {
    const k = add(c.classId);
    where.push(`(EXISTS (SELECT 1 FROM guardian_students gs JOIN students s ON s.student_id = gs.student_id AND s.organization_id = $1
                          WHERE gs.guardian_id = b.profile_id AND s.class_id = ${k})
              OR EXISTS (SELECT 1 FROM students s WHERE s.student_id = ANY(b.student_ids) AND s.organization_id = $1 AND s.class_id = ${k}))`);
  }
  if (c.kids) {
    const has = `(EXISTS (SELECT 1 FROM guardian_students gs JOIN students s ON s.student_id = gs.student_id AND s.organization_id = $1 WHERE gs.guardian_id = b.profile_id)
               OR (b.profile_id IS NULL AND EXISTS (SELECT 1 FROM students s WHERE s.student_id = ANY(b.student_ids) AND s.organization_id = $1)))`;
    where.push(c.kids === "some" ? has : `NOT ${has}`);
  }
  if (c.status === "No login") where.push("NOT b.has_account");
  if (c.status === "Setup pending") where.push("(b.has_account AND b.must_reset AND ll.last_login IS NULL)");
  if (c.status === "Active") where.push("(b.has_account AND NOT (b.must_reset AND ll.last_login IS NULL))");
  if (c.never) where.push("ll.last_login IS NULL");
  if (c.after) where.push(`ll.last_login::date >= ${add(c.after)}::date`);
  if (c.before) where.push(`ll.last_login::date <= ${add(c.before)}::date`);
  return where;
}

const needsLogin = (c) => Boolean(c.status === "Active" || c.status === "Setup pending" || c.never || c.after || c.before || c.sort === "recent");

async function childrenFor(db, orgId, profileIds, legacyIds) {
  const [profile, legacy] = await Promise.all([
    profileIds.length ? db.query(
      `SELECT gs.guardian_id AS owner, gs.relationship, s.student_id, s.first_name, s.last_name, c.class_name, COALESCE(s.graduated, FALSE) AS archived
         FROM guardian_students gs JOIN students s ON s.student_id = gs.student_id AND s.organization_id = $2
         LEFT JOIN classes c ON c.class_id = s.class_id
        WHERE gs.guardian_id = ANY($1::int[]) ORDER BY s.first_name, s.last_name, s.student_id`, [profileIds, orgId]).then((r) => r.rows) : [],
    legacyIds.length ? db.query(
      `SELECT g.guardian_id AS owner, NULL AS relationship, s.student_id, s.first_name, s.last_name, c.class_name, COALESCE(s.graduated, FALSE) AS archived
         FROM guardians g JOIN students s ON s.student_id = g.student_id AND s.organization_id = $2
         LEFT JOIN classes c ON c.class_id = s.class_id
        WHERE g.guardian_id = ANY($1::int[]) AND g.organization_id = $2 ORDER BY s.first_name, s.last_name, s.student_id`, [legacyIds, orgId]).then((r) => r.rows) : [],
  ]);
  const by = new Map();
  const put = (kind, rows) => rows.forEach((r) => {
    const k = `${kind}:${r.owner}`;
    if (!by.has(k)) by.set(k, []);
    by.get(k).push({ id: r.student_id, name: [r.first_name, r.last_name].filter(Boolean).join(" "), className: r.class_name || "", relationship: r.relationship || "", archived: Boolean(r.archived) });
  });
  put("profile", profile); put("legacy", legacy);
  return by;
}

async function lastLoginsFor(db, orgId, profileIds) {
  if (!profileIds.length) return new Map();
  const { rows } = await db.query(
    `SELECT p.id, ll.last_login FROM UNNEST($1::int[]) AS p(id)
       CROSS JOIN LATERAL (SELECT l.created_at AS last_login FROM organization_activity_logs l
          WHERE l.organization_id = $2 AND l.action_type = 'Login' AND l.user_role = 'Guardian' AND l.user_id = p.id
          ORDER BY l.created_at DESC LIMIT 1) ll`, [profileIds, orgId]).catch(() => ({ rows: [] }));
  return new Map(rows.map((r) => [Number(r.id), r.last_login]));
}

const statusOf = (rec) => (!rec.has_account ? "No login" : rec.must_reset && !rec.last_login ? "Setup pending" : "Active");

// One page of parents: 3 statements (the page, children, last sign-ins), however large the school.
async function page(db, orgId, params) {
  const c = cleanParams(params);
  const args = [orgId];
  const where = filtersSql(c, args);
  const order = c.sort === "recent" ? "ll.last_login DESC NULLS LAST, b.first_name ASC, b.id DESC"
    : c.sort === "name_desc" ? "b.first_name DESC, b.last_name DESC, b.id ASC" : "b.first_name ASC, b.last_name ASC, b.id DESC";
  args.push(c.limit, c.offset);
  const { rows } = await db.query(
    `WITH ${baseSql(false)}
     SELECT b.id, b.source, b.profile_id, b.first_name, b.last_name, b.email, b.phone, b.image_url, b.has_account, b.must_reset,
            COUNT(*) OVER () AS total
       FROM base b ${needsLogin(c) ? LAST_LOGIN : ""}
      ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
      ORDER BY ${order}
      LIMIT $${args.length - 1} OFFSET $${args.length}`,
    args
  );
  const profileIds = rows.filter((r) => r.source === "profile").map((r) => Number(r.id));
  const legacyIds = rows.filter((r) => r.source === "legacy").map((r) => Number(r.id));
  const [kids, logins] = await Promise.all([childrenFor(db, orgId, profileIds, legacyIds), lastLoginsFor(db, orgId, profileIds)]);
  return {
    total: rows.length ? Number(rows[0].total) : 0,
    offset: c.offset, limit: c.limit,
    rows: rows.map((r) => {
      const last = r.source === "profile" ? logins.get(Number(r.id)) || null : null;
      const children = kids.get(`${r.source}:${r.id}`) || [];
      return { ...r, total: undefined, last_login: last, status: statusOf({ ...r, last_login: last }), children };
    }),
  };
}

// The pick lists and the school's parent count (no filters), kept 10 seconds per school.
async function facets(db, orgId) {
  return cacheManager.getOrFetch("organization", `${keyPrefix(orgId)}facets`, async () => {
    const [counts, classes] = await Promise.all([
      db.query(`WITH ${baseSql(false)} SELECT COUNT(*)::int AS pool FROM base`, [orgId]),
      db.query(
        `SELECT c.class_id, c.class_name FROM classes c
          WHERE c.organization_id = $1 AND EXISTS (
            SELECT 1 FROM students s WHERE s.class_id = c.class_id AND s.organization_id = $1
              AND (EXISTS (SELECT 1 FROM guardian_students gs WHERE gs.student_id = s.student_id)
                   OR EXISTS (SELECT 1 FROM guardians g WHERE g.student_id = s.student_id AND g.organization_id = $1)))
          ORDER BY COALESCE(c.dashboard_sort_order, 2147483647), c.class_name, c.class_id`, [orgId]).catch(() => ({ rows: [] })),
    ]);
    return { pool: counts.rows[0].pool, classes: classes.rows.map((r) => ({ id: Number(r.class_id), name: r.class_name })) };
  }, { ttl: TTL_SECONDS });
}

// A page of the list for the request, kept 10 seconds per school and question (forget() after any parent change).
function list(db, orgId, params) {
  const c = cleanParams(params);
  return cacheManager.getOrFetch("organization", `${keyPrefix(orgId)}page:${JSON.stringify(c)}`, () => page(db, orgId, c), { ttl: TTL_SECONDS });
}

const fmtWhen = (v) => (v ? new Date(v).toLocaleString("en-US", { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" }) : "Never");

// What one row of the list shows: nothing else leaves the server.
function rowOf(rec, view) {
  const imageUrl = view.imageUrl || ((v) => v);
  const photo = rec.image_url && rec.image_url !== "profilePlaceholder.png" ? imageUrl(rec.image_url) : "";
  return {
    key: `${rec.source}:${rec.id}`,
    id: Number(rec.id),
    source: rec.source,
    name: formatDisplayName({ first_name: rec.first_name, last_name: rec.last_name }, view.nameFormat),
    first: rec.first_name || "", last: rec.last_name || "",
    email: rec.email || "", phone: rec.phone || "",
    photo,
    status: rec.status,
    when: fmtWhen(rec.last_login),
    count: rec.children.length,
    children: rec.children.slice(0, MAX_CHIPS),
  };
}

async function detail(db, orgId, source, id, view) {
  const pid = Number.parseInt(id, 10);
  if (!Number.isInteger(pid) || pid <= 0) return null;
  let rec;
  if (source === "profile") {
    const { rows } = await db.query(
      `WITH ${parts(true).profiles} SELECT * FROM profiles WHERE id = $2`, [orgId, pid]);
    rec = rows[0];
  } else {
    const { rows } = await db.query(`WITH ${baseSql(true)} SELECT * FROM base WHERE source = 'legacy' AND id = $2`, [orgId, pid]);
    rec = rows[0];
  }
  if (!rec) return null;
  const [kids, logins] = await Promise.all([
    childrenFor(db, orgId, source === "profile" ? [pid] : [], source === "legacy" ? [pid] : []),
    lastLoginsFor(db, orgId, source === "profile" ? [pid] : []),
  ]);
  rec.last_login = logins.get(pid) || null;
  rec.children = kids.get(`${source}:${pid}`) || [];
  rec.status = statusOf(rec);
  return {
    ...rowOf(rec, view),
    children: rec.children,
    address: rec.address || "", hometown: rec.hometown || "",
    loginEmail: rec.login_email || "", loginPhone: rec.login_phone || "",
  };
}

module.exports = { list, page, facets, detail, rowOf, forget, cleanParams, MAX_PAGE, MAX_CHIPS };
