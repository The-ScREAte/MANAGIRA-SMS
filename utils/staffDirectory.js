"use strict";

// Users / Employees: one batched read of a school's staff (a constant number of statements however many
// people there are), kept for a few seconds per school, then filtered, paged and shaped here so the page and its
// data endpoint send only the rows on screen. A person's heavier details (permissions, classes with subjects) are
// sent only when their panel opens (`detailOf`).
const cacheManager = require("./cacheManager");
const { PERMISSION_OPTIONS, effectivePermissionsForRole, permissionFullLabel } = require("../middleware/permissionMiddleware");
const { buildNameSortExpression, formatDisplayName, normalizeNameDisplayFormat } = require("./organizationDisplayPreferences");

const TTL_SECONDS = 10;
const MAX_PAGE = 200;
const STATUSES = new Set(["Active", "Invite sent", "On hold", "Removed"]);
const keyOf = (orgId, format) => `staffdir:${Number(orgId)}:${normalizeNameDisplayFormat(format)}`;

const labelMap = () => PERMISSION_OPTIONS.reduce((acc, option) => { acc[option.key] = permissionFullLabel(option); return acc; }, {});
const mainPermissionKeys = () => new Set(PERMISSION_OPTIONS.filter((p) => !p.parent && !p.retired).map((p) => p.key));

function forget(orgId) {
  cacheManager.invalidatePattern("organization", `staffdir:${Number(orgId)}:`);
}

// The class order the dashboard uses.
const CLASS_ORDER_SQL = "COALESCE(dashboard_sort_order, 2147483647), class_name, class_id";

async function syncOwner(db, orgId) {
  const { rows } = await db.query(
    "SELECT organization_id, first_name, last_name, email, password FROM organizations WHERE organization_id = $1 LIMIT 1",
    [orgId]
  );
  const owner = rows[0];
  if (!owner) return "";
  const email = String(owner.email || "").trim();
  if (!email) return "";
  // One statement: change the owner's row only when something differs.
  const updated = await db.query(
    `UPDATE users SET first_name = $2::text, last_name = $3::text, email = $4::text, account_type = 'Manager', updated_at = NOW()
      WHERE user_id = (SELECT user_id FROM users WHERE organization_id = $1 AND LOWER(email) = LOWER($4::text) ORDER BY user_id LIMIT 1)
        AND (first_name IS DISTINCT FROM $2::text OR last_name IS DISTINCT FROM $3::text OR email IS DISTINCT FROM $4::text OR account_type::text IS DISTINCT FROM 'Manager')`,
    [orgId, owner.first_name, owner.last_name, email]
  );
  if (!updated.rowCount) {
    await db.query(
      `INSERT INTO users (organization_id, email, first_name, last_name, password, account_type, created_at, updated_at)
       SELECT $1::int, $2::text, $3::text, $4::text, $5::text, 'Manager', NOW(), NOW()
        WHERE NOT EXISTS (SELECT 1 FROM users WHERE organization_id = $1 AND LOWER(email) = LOWER($2::text))`,
      [orgId, owner.email, owner.first_name, owner.last_name, owner.password || null]
    );
  }
  return email.toLowerCase();
}

async function build(db, orgId, nameFormat) {
  // The school's own zone: a last sign-in is shown, and filtered by day, as the school's clock reads it (utils/schoolTime.js).
  const zone = await require("./schoolTime").zoneOf(orgId, db).catch(() => null);
  const ownerEmail = await syncOwner(db, orgId);
  const labels = labelMap();
  const order = buildNameSortExpression(nameFormat, "u");

  // Everything that doesn't depend on the people, and the people, at once.
  const [people, classes, perms, subjects, removed, signIn] = await Promise.all([
    db.query(
      `SELECT u.user_id, u.first_name, u.last_name, u.email, u.account_type, u.on_hold, u.phone_number, u.created_at,
              u.org_role_title, (u.password IS NOT NULL AND u.password <> '') AS has_password,
              (u.reset_password_token IS NOT NULL AND u.reset_password_token <> '') AS has_token,
              COALESCE(NULLIF(u.profile_image_url, ''), NULLIF(u.image_url, '')) AS photo_url,
              COALESCE(ARRAY(SELECT uc.class_id FROM user_classes uc WHERE uc.user_id = u.user_id), '{}') AS class_ids,
              (SELECT MAX(l.created_at) FROM organization_activity_logs l
                WHERE l.organization_id = $1 AND l.user_id = u.user_id AND l.action_type = 'Login') AS last_login
         FROM users u
        WHERE u.organization_id = $1
        ORDER BY ${order}`,
      [orgId]
    ),
    db.query(`SELECT class_id, class_name FROM classes WHERE organization_id = $1 ORDER BY ${CLASS_ORDER_SQL}`, [orgId]),
    db.query("SELECT user_id, array_agg(permission_key) AS keys FROM user_permissions WHERE organization_id = $1 GROUP BY user_id", [orgId]),
    db.query(
      `SELECT us.user_id, s.subject_name, s.class_id
         FROM user_subjects us JOIN subjects s ON s.subject_id = us.subject_id
        WHERE s.organization_id = $1`,
      [orgId]
    ),
    require("./removedUsers").listRemovedUsers(db, orgId).catch((error) => { console.error("[staffDirectory] removed users", error.message); return []; }),
    require("./sso/connections").staffSignIn(db, orgId, { lite: true }).catch((error) => { console.error("[staffDirectory] sign-in ways", error.message); return null; }),
  ]);

  const classList = classes.rows.map((c) => ({ id: Number(c.class_id), name: c.class_name }));
  const classById = new Map(classList.map((c) => [c.id, c]));
  const classPos = new Map(classList.map((c, i) => [c.id, i]));
  const permsByUser = new Map(perms.rows.map((r) => [Number(r.user_id), r.keys]));
  const subjectsByUser = new Map();
  subjects.rows.forEach((s) => {
    const id = Number(s.user_id);
    if (!subjectsByUser.has(id)) subjectsByUser.set(id, []);
    subjectsByUser.get(id).push({ classId: Number(s.class_id), name: s.subject_name });
  });
  const schoolRoleNames = await require("./schoolRoles").namesByUser(db, orgId).catch(() => new Map());

  const classesOf = (ids, subjectRows) => ids
    .map(Number)
    .filter((id) => classById.has(id))
    .sort((a, b) => classPos.get(a) - classPos.get(b))
    .map((id) => ({ id, name: classById.get(id).name, subjects: (subjectRows || []).filter((s) => s.classId === id).map((s) => s.name) }));

  const records = people.rows.map((p) => {
    const id = Number(p.user_id);
    const owner = Boolean(ownerEmail) && String(p.email || "").trim().toLowerCase() === ownerEmail;
    const granted = permsByUser.get(id) || [];
    const permissions = owner ? PERMISSION_OPTIONS.map((o) => o.key) : effectivePermissionsForRole(p.account_type, granted).filter((k) => labels[k]);
    const lastLogin = p.last_login || null;
    // Someone who signs in with the school's provider has no password: once they've signed in, they're active.
    const status = p.on_hold ? "On hold" : p.has_token && !p.has_password && !lastLogin ? "Invite sent" : "Active";
    return finish({
      id, first: p.first_name || "", last: p.last_name || "", email: p.email || "", phone: p.phone_number || "",
      account: p.account_type || "", roleName: schoolRoleNames.get(id) || "", title: p.org_role_title || "", status, removed: false, owner,
      photo: p.photo_url || "", joined: p.created_at || null, lastLogin,
      classes: classesOf(p.class_ids || [], subjectsByUser.get(id)), permissions,
    }, signIn, zone);
  });

  if (removed.length) {
    const snapSubjectIds = removed.flatMap((u) => (u.removed_snapshot && u.removed_snapshot.subjects) || []).map(Number);
    const [snapSubjects, logins] = await Promise.all([
      snapSubjectIds.length
        ? db.query("SELECT subject_id, subject_name, class_id FROM subjects WHERE organization_id = $1 AND subject_id = ANY($2::int[])", [orgId, snapSubjectIds])
        : { rows: [] },
      db.query(
        `SELECT user_id, MAX(created_at) AS last_login FROM organization_activity_logs
          WHERE organization_id = $1 AND action_type = 'Login' AND user_id = ANY($2::int[]) GROUP BY user_id`,
        [orgId, removed.map((u) => u.user_id)]
      ).catch(() => ({ rows: [] })),
    ]);
    const loginBy = new Map(logins.rows.map((r) => [Number(r.user_id), r.last_login]));
    removed.forEach((u) => {
      const snap = u.removed_snapshot || {};
      const subjectIds = new Set((snap.subjects || []).map(Number));
      const rows = snapSubjects.rows.filter((s) => subjectIds.has(Number(s.subject_id))).map((s) => ({ classId: Number(s.class_id), name: s.subject_name }));
      records.push(finish({
        id: Number(u.user_id), first: u.first_name || "", last: u.last_name || "", email: u.email || "", phone: u.phone_number || "",
        account: u.account_type || "", roleName: "", title: u.org_role_title || "", status: "Removed", removed: true, owner: false,
        photo: u.photo_url || "", joined: u.created_at || null, lastLogin: loginBy.get(Number(u.user_id)) || null,
        removedOn: u.removed_at || null, removedBy: u.removed_by_name || "",
        classes: classesOf((snap.classes || []).map((c) => c.class_id), rows),
        permissions: effectivePermissionsForRole(u.account_type, snap.permissions || []).filter((k) => labels[k]),
      }, signIn, zone));
    });
  }
  return { records, classes: classList, provider: signIn ? signIn.provider : null, builtAt: Date.now() };
}

function finish(rec, signIn, zone) {
  rec.zone = zone || null;
  rec.signKey = signIn ? signIn.wayFor({ user_id: rec.id, email: rec.email }, { isOwner: rec.owner }) : "password";
  const lastSso = signIn ? signIn.lastSsoFor(rec.email) : null;
  rec.lastSso = lastSso;
  rec.lastLoginSso = Boolean(lastSso && (!rec.lastLogin || new Date(lastSso).getTime() >= new Date(rec.lastLogin).getTime() - 5000));
  rec.lastDay = rec.lastLogin ? (zone ? require("./localDate").dateKeyIn(zone, new Date(rec.lastLogin)) : new Date(rec.lastLogin).toISOString().slice(0, 10)) : "";
  rec.search = `${rec.first} ${rec.last} ${rec.last} ${rec.first} ${rec.email}`.toLowerCase();
  return rec;
}

// The school's staff, kept 10 seconds per school (and name order). Callers only read it.
function load(db, orgId, nameFormat) {
  return cacheManager.getOrFetch("organization", keyOf(orgId, nameFormat), () => build(db, orgId, nameFormat), { ttl: TTL_SECONDS, copy: false });
}

// `zone`: the school's time zone, so a time is the school's clock (never the server's).
const withZone = (zone) => (zone ? { timeZone: zone } : {});
const fmtWhen = (v, zone) => (v ? new Date(v).toLocaleString("en-US", { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit", ...withZone(zone) }) : "Never");
const fmtDay = (v, zone) => (v ? new Date(v).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", ...withZone(zone) }) : "");

function wayOf(rec, provider) {
  if (!provider) return null;
  const name = provider.name || "";
  if (rec.signKey === "sso") return { short: name, long: `${name} (single sign-on${provider.protocol ? `, ${provider.protocol}` : ""})`, pill: "ws-pill--brand" };
  if (rec.signKey === "both") return { short: `${name} or password`, long: `${name} or their Managira password (main manager)`, pill: "ws-pill--green" };
  return { short: "Managira password", long: "Managira password", pill: "" };
}

// What one row of the list shows: nothing else leaves the server.
function rowOf(rec, view) {
  const way = wayOf(rec, view.provider);
  const subjectNames = new Set();
  rec.classes.forEach((c) => c.subjects.forEach((n) => subjectNames.add(n)));
  return {
    id: rec.id,
    name: formatDisplayName({ first_name: rec.first, last_name: rec.last }, view.nameFormat),
    email: rec.email,
    account: rec.account,
    roleName: rec.roleName,
    status: rec.status,
    removed: rec.removed,
    owner: rec.owner,
    locked: !view.canChangeManagers && (rec.account === "Manager" || rec.owner || String(rec.id) === String(view.viewerId)),
    photo: rec.photo ? view.imageUrl(rec.photo) : "",
    when: fmtWhen(rec.lastLogin, rec.zone),
    withSso: Boolean(rec.lastLogin && rec.lastLoginSso),
    classCount: rec.classes.length,
    subjectCount: subjectNames.size,
    way: way ? { short: way.short, long: way.long, pill: way.pill } : null,
  };
}

// Everything the person's panel shows. Loaded when the panel opens.
function detailOf(rec, view) {
  const way = wayOf(rec, view.provider);
  const main = mainPermissionKeys();
  const labels = labelMap();
  return {
    ...rowOf(rec, view),
    first: rec.first, last: rec.last, phone: rec.phone, title: rec.title,
    role: rec.roleName || rec.account,
    joined: fmtDay(rec.joined, rec.zone),
    removedOn: fmtDay(rec.removedOn, rec.zone), removedBy: rec.removedBy || "",
    lastLogin: fmtWhen(rec.lastLogin, rec.zone) + (rec.lastLogin && rec.lastLoginSso ? ` · with ${(view.provider && view.provider.name) || "single sign-on"}` : ""),
    lastSso: rec.lastSso && !rec.lastLoginSso ? fmtWhen(rec.lastSso, rec.zone) : "",
    signIn: way ? way.long : "Managira password",
    classDetails: rec.classes.map((c) => ({ name: c.name, subjects: c.subjects })),
    perms: rec.permissions.filter((k) => main.has(k)).map((k) => labels[k] || k),
  };
}

const intOf = (v, fallback, min, max) => { const n = Number.parseInt(v, 10); return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback; };

// Filter, then page. `p` is the request's query. A lead driver's list shows drivers only (utils/staffChangeGuard.js).
function query(data, p, view) {
  const q = String(p.q || "").trim().toLowerCase().slice(0, 100);
  const status = STATUSES.has(p.status) ? p.status : "";
  const role = String(p.role || "").slice(0, 100);
  const way = ["sso", "password", "used"].includes(p.signIn) ? p.signIn : "";
  const classId = /^\d+$/.test(String(p.classId || "")) ? Number(p.classId) : 0;
  const permission = String(p.permission || "").slice(0, 120);
  const after = /^\d{4}-\d{2}-\d{2}$/.test(String(p.after || "")) ? p.after : "";
  const before = /^\d{4}-\d{2}-\d{2}$/.test(String(p.before || "")) ? p.before : "";
  const never = p.never === "1" || p.never === true;
  const labels = permission ? labelMap() : null;
  const visible = view.driverOnly ? data.records.filter((r) => r.account === "Driver") : data.records;
  const pool = visible.filter((r) => (status === "Removed" ? r.removed : !r.removed));
  const matches = pool.filter((r) => {
    if (status && status !== "Removed" && r.status !== status) return false;
    if (q && r.search.indexOf(q) === -1) return false;
    if (role && (r.roleName || r.account) !== role) return false;
    if (way && (way === "used" ? !r.lastSso : r.signKey !== way && r.signKey !== "both")) return false;
    if (classId && !r.classes.some((c) => c.id === classId)) return false;
    if (permission && !r.permissions.some((k) => k === permission || labels[k] === permission)) return false;
    if (never && r.lastDay) return false;
    if (after && !(r.lastDay && r.lastDay >= after)) return false;
    if (before && !(r.lastDay && r.lastDay <= before)) return false;
    return true;
  });
  const limit = intOf(p.limit, 20, 1, MAX_PAGE);
  const offset = intOf(p.offset, 0, 0, 1e7);
  return {
    total: matches.length,
    pool: pool.length,
    offset,
    limit,
    rows: matches.slice(offset, offset + limit).map((r) => rowOf(r, view)),
  };
}

// The pick lists the filter row offers (roles and classes), from the same read.
function facets(data, view) {
  const visible = view.driverOnly ? data.records.filter((r) => r.account === "Driver") : data.records;
  const roles = Array.from(new Set(visible.map((r) => r.roleName || r.account).filter(Boolean))).sort();
  const used = new Set();
  visible.forEach((r) => r.classes.forEach((c) => used.add(c.id)));
  return { roles, classes: data.classes.filter((c) => used.has(c.id)).map((c) => ({ id: c.id, name: c.name })) };
}

module.exports = { load, forget, query, rowOf, detailOf, facets, MAX_PAGE };
