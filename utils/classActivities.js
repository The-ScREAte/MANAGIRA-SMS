"use strict";

// Activities for the whole school, a class or one student. They appear on the staff calendar,
// on the parents' and students' calendars and tiles, and on their Activities pages. An
// activity can also email families a reminder the day before (sendActivityReminders).
const { createNotifications } = require("./notificationService");

// Activities for one student and reminders come from database/migrations/
// 2026-11-09_activity_students_reminders.sql; until it has run, everything works as before.
let extrasKnown = { value: null, at: 0 };
async function hasExtras(db) {
  if (extrasKnown.value === true || (extrasKnown.value === false && Date.now() - extrasKnown.at < 60000)) return extrasKnown.value;
  try {
    await db.query("SELECT student_id, remind_families, reminded_at FROM class_activities LIMIT 0");
    extrasKnown = { value: true, at: Date.now() };
  } catch (error) {
    extrasKnown = { value: false, at: Date.now() };
  }
  return extrasKnown.value;
}

// Activities made together for several classes share a batch key (database/migrations/
// 2027-02-28_activity_batch_key.sql): they show as one on the calendar and in Management, one notice
// and one reminder reach a family, and editing or deleting one changes them all. Until the column
// exists every activity stands alone, as before.
let batchKnown = { value: null, at: 0 };
async function hasBatch(db) {
  if (batchKnown.value === true || (batchKnown.value === false && Date.now() - batchKnown.at < 60000)) return batchKnown.value;
  try {
    await db.query("SELECT batch_key FROM class_activities LIMIT 0");
    batchKnown = { value: true, at: Date.now() };
  } catch (error) {
    batchKnown = { value: false, at: Date.now() };
  }
  return batchKnown.value;
}

const MAX_CLASSES = 30;
const TABLE_MISSING = "42P01";
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const TIME = /^\d{2}:\d{2}(:\d{2})?$/;

class ActivityError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

const text = (value, max) => String(value === null || value === undefined ? "" : value).trim().slice(0, max);
const dayOf = (value) => (DAY.test(String(value || "")) && !Number.isNaN(Date.parse(`${value}T12:00:00Z`)) ? String(value) : null);
const timeOf = (value) => (TIME.test(String(value || "")) ? String(value).slice(0, 5) : null);

function readActivity(body = {}) {
  const title = text(body.title, 200);
  const date = dayOf(body.date);
  if (!title) throw new ActivityError("Give the activity a title.");
  if (!date) throw new ActivityError("Pick a date.");
  const endDate = dayOf(body.endDate);
  const startTime = timeOf(body.startTime);
  const endTime = timeOf(body.endTime);
  if (endDate && endDate < date) throw new ActivityError("The end date is before the start date.");
  if (startTime && endTime && (!endDate || endDate === date) && endTime < startTime) throw new ActivityError("The end time is before the start time.");
  return {
    title,
    date,
    endDate: endDate && endDate !== date ? endDate : null,
    startTime,
    endTime: startTime ? endTime : null,
    location: text(body.location, 200) || null,
    details: text(body.details, 4000) || null,
    remind: body.remind === true || body.remind === "true",
  };
}

const present = (row) => ({
  id: Number(row.activity_id),
  classId: row.class_id === null ? null : Number(row.class_id),
  className: row.class_name || "",
  title: row.title,
  details: row.details || "",
  date: row.day,
  endDate: row.end_day || null,
  startTime: row.start_time ? String(row.start_time).slice(0, 5) : null,
  endTime: row.end_time ? String(row.end_time).slice(0, 5) : null,
  location: row.location || "",
  createdBy: row.created_by_name || "",
  studentId: row.student_id ? Number(row.student_id) : null,
  studentName: row.student_name ? String(row.student_name).trim() : "",
  remind: row.remind_families === true,
  batchKey: row.batch_key || null,
});

const SELECT = `
  SELECT a.activity_id, a.class_id, c.class_name, a.title, a.details, a.start_time, a.end_time, a.location, a.created_by_name,
         to_char(a.activity_date, 'YYYY-MM-DD') AS day, to_char(a.end_date, 'YYYY-MM-DD') AS end_day,
         (to_jsonb(a)->>'batch_key') AS batch_key
    FROM class_activities a
    LEFT JOIN classes c ON c.class_id = a.class_id AND c.organization_id = a.organization_id`;
const SELECT_EXTRAS = `
  SELECT a.activity_id, a.class_id, COALESCE(c.class_name, sc.class_name) AS class_name, a.title, a.details, a.start_time, a.end_time,
         a.location, a.created_by_name, a.student_id, a.remind_families,
         NULLIF(TRIM(CONCAT_WS(' ', st.first_name, st.last_name)), '') AS student_name,
         to_char(a.activity_date, 'YYYY-MM-DD') AS day, to_char(a.end_date, 'YYYY-MM-DD') AS end_day,
         (to_jsonb(a)->>'batch_key') AS batch_key
    FROM class_activities a
    LEFT JOIN classes c ON c.class_id = a.class_id AND c.organization_id = a.organization_id
    LEFT JOIN students st ON st.student_id = a.student_id AND st.organization_id = a.organization_id
    LEFT JOIN classes sc ON sc.class_id = st.class_id AND sc.organization_id = a.organization_id`;

// classIds null: everything in the school. Otherwise the whole-school activities, those
// classes', and activities for one student: for the students given (a family), or, with no
// students given (a teacher), for the students in those classes.
async function listActivities(db, organizationId, { classIds = null, studentIds = null, from = null, to = null } = {}) {
  try {
    if (await hasExtras(db)) {
      const { rows } = await db.query(
        `${SELECT_EXTRAS}
          WHERE a.organization_id = $1
            AND (
              $2::int[] IS NULL
              OR (a.student_id IS NULL AND (a.class_id IS NULL OR a.class_id = ANY($2::int[])))
              OR (a.student_id IS NOT NULL AND (a.student_id = ANY($5::int[]) OR ($5::int[] IS NULL AND st.class_id = ANY($2::int[]))))
            )
            AND ($3::date IS NULL OR COALESCE(a.end_date, a.activity_date) >= $3::date)
            AND ($4::date IS NULL OR a.activity_date < $4::date)
          ORDER BY a.activity_date, a.start_time NULLS FIRST, a.activity_id`,
        [organizationId, classIds, dayOf(from), dayOf(to), Array.isArray(studentIds) ? studentIds.map(Number) : null]
      );
      return rows.map(present);
    }
    const { rows } = await db.query(
      `${SELECT}
        WHERE a.organization_id = $1
          AND ($2::int[] IS NULL OR a.class_id IS NULL OR a.class_id = ANY($2::int[]))
          AND ($3::date IS NULL OR COALESCE(a.end_date, a.activity_date) >= $3::date)
          AND ($4::date IS NULL OR a.activity_date < $4::date)
        ORDER BY a.activity_date, a.start_time NULLS FIRST, a.activity_id`,
      [organizationId, classIds, dayOf(from), dayOf(to)]
    );
    return rows.map(present);
  } catch (error) {
    if (error.code === TABLE_MISSING) return [];
    throw error;
  }
}

// A class's list holds only that class's rows; an activity made with other classes needs those rows to be
// edited as one, so they are added (one query for all of them).
async function withSiblings(db, organizationId, list) {
  const keys = [...new Set(list.map((a) => a.batchKey).filter(Boolean))];
  if (!keys.length || !(await hasExtras(db))) return list;
  const have = list.map((a) => a.id);
  const { rows } = await db.query(
    `${SELECT_EXTRAS}
      WHERE a.organization_id = $1 AND (to_jsonb(a)->>'batch_key') = ANY($2::text[]) AND a.activity_id <> ALL($3::int[])
      ORDER BY a.activity_date, a.start_time NULLS FIRST, a.activity_id`,
    [organizationId, keys, have]
  );
  const order = (x, y) => x.date.localeCompare(y.date) || (x.startTime || "").localeCompare(y.startTime || "") || x.id - y.id;
  return list.concat(rows.map(present)).sort(order);
}

async function findActivity(db, organizationId, id) {
  const extras = await hasExtras(db);
  const { rows } = await db.query(
    `SELECT a.activity_id, a.class_id, (to_jsonb(a)->>'batch_key') AS batch_key${extras ? ", a.student_id, st.class_id AS student_class_id" : ""}
       FROM class_activities a
       ${extras ? "LEFT JOIN students st ON st.student_id = a.student_id AND st.organization_id = a.organization_id" : ""}
      WHERE a.organization_id = $1 AND a.activity_id = $2`,
    [organizationId, id]
  );
  return rows[0] || null;
}

// Connected Google and Outlook calendars get the change within seconds; the 10-minute sweep
// catches anything else.
function pushCalendars(db, organizationId) {
  try { require("../controllers/workspaceController").scheduleOrgSync(db, Number(organizationId)); } catch (_error) { /* the sweep has it */ }
}

async function saveActivity(db, organizationId, actor, id, classId, activity, studentId = null) {
  const saved = await saveActivityRow(db, organizationId, actor, id, classId, activity, studentId);
  pushCalendars(db, organizationId);
  return saved;
}

async function saveActivityRow(db, organizationId, actor, id, classId, activity, studentId = null) {
  if (await hasExtras(db)) {
    // A new date means a new reminder for the new day.
    if (id) {
      const { rows } = await db.query(
        `UPDATE class_activities
            SET class_id = $3, title = $4, details = $5, end_date = $7, start_time = $8, end_time = $9, location = $10,
                student_id = $11, remind_families = $12,
                reminded_at = CASE WHEN activity_date IS DISTINCT FROM $6::date THEN NULL ELSE reminded_at END,
                activity_date = $6, updated_at = NOW()
          WHERE organization_id = $1 AND activity_id = $2
          RETURNING activity_id`,
        [organizationId, id, classId, activity.title, activity.details, activity.date, activity.endDate, activity.startTime, activity.endTime, activity.location, studentId, activity.remind]
      );
      if (!rows[0]) throw new ActivityError("That activity no longer exists.", 404);
      return Number(rows[0].activity_id);
    }
    const { rows } = await db.query(
      `INSERT INTO class_activities (organization_id, class_id, title, details, activity_date, end_date, start_time, end_time, location, created_by, created_by_name, student_id, remind_families)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
       RETURNING activity_id`,
      [organizationId, classId, activity.title, activity.details, activity.date, activity.endDate, activity.startTime, activity.endTime, activity.location, actor.userId, actor.name, studentId, activity.remind]
    );
    tellFamilies(db, organizationId, classId, activity, studentId).catch((error) => console.error("[Activities]", error.message));
    return Number(rows[0].activity_id);
  }
  if (studentId) throw new ActivityError("Activities for one student aren't ready yet. Try again shortly.", 503);
  if (id) {
    const { rows } = await db.query(
      `UPDATE class_activities
          SET class_id = $3, title = $4, details = $5, activity_date = $6, end_date = $7, start_time = $8, end_time = $9, location = $10, updated_at = NOW()
        WHERE organization_id = $1 AND activity_id = $2
        RETURNING activity_id`,
      [organizationId, id, classId, activity.title, activity.details, activity.date, activity.endDate, activity.startTime, activity.endTime, activity.location]
    );
    if (!rows[0]) throw new ActivityError("That activity no longer exists.", 404);
    return Number(rows[0].activity_id);
  }
  const { rows } = await db.query(
    `INSERT INTO class_activities (organization_id, class_id, title, details, activity_date, end_date, start_time, end_time, location, created_by, created_by_name)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
     RETURNING activity_id`,
    [organizationId, classId, activity.title, activity.details, activity.date, activity.endDate, activity.startTime, activity.endTime, activity.location, actor.userId, actor.name]
  );
  tellFamilies(db, organizationId, classId, activity).catch((error) => console.error("[Activities]", error.message));
  return Number(rows[0].activity_id);
}


// One activity for several classes (or the whole school) is made in one transaction: a row for each
// class, all or nothing. classIds [] means the whole school (one row for everyone). Every class must
// be this school's and still in use; the caller has already checked the person's own scope.
async function saveActivityBatch(db, organizationId, actor, classIds, activity, studentId = null) {
  const ids = [...new Set((classIds || []).map(Number))];
  if (ids.length > MAX_CLASSES) throw new ActivityError(`Pick at most ${MAX_CLASSES} classes. To reach everyone, choose Whole school.`);
  if (!(await hasExtras(db))) {
    if (ids.length > 1) throw new ActivityError("Activities for several classes aren't ready yet. Try again shortly.", 503);
    return { ids: [await saveActivity(db, organizationId, actor, null, ids[0] || null, activity, studentId)], batchKey: null };
  }
  const batched = ids.length > 1 && (await hasBatch(db));
  const batchKey = batched ? require("crypto").randomUUID() : null;
  const client = await db.connect();
  let made;
  try {
    await client.query("BEGIN");
    if (ids.length) {
      const known = await client.query(
        "SELECT class_id FROM classes WHERE organization_id = $1 AND class_id = ANY($2::int[]) AND obsolete_at IS NULL",
        [organizationId, ids]
      );
      if (known.rows.length !== ids.length) throw new ActivityError("One of those classes isn't part of this school.");
    }
    const columns = `organization_id, class_id, title, details, activity_date, end_date, start_time, end_time, location, created_by, created_by_name, student_id, remind_families${batched ? ", batch_key" : ""}`;
    const inserted = await client.query(
      `INSERT INTO class_activities (${columns})
       SELECT $1::int, c, $2::text, $3::text, $4::date, $5::date, $6::time, $7::time, $8::text, $9::int, $10::text, $11::int, $12::boolean${batched ? ", $14::text" : ""}
         FROM unnest($13::int[]) AS c
       RETURNING activity_id`,
      [organizationId, activity.title, activity.details, activity.date, activity.endDate, activity.startTime, activity.endTime, activity.location,
        actor.userId, actor.name, studentId, activity.remind, ids.length ? ids : [null], ...(batched ? [batchKey] : [])]
    );
    made = inserted.rows.map((row) => Number(row.activity_id));
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    client.release();
  }
  pushCalendars(db, organizationId);
  // One notice for each family, even with children in several of the classes.
  tellFamilies(db, organizationId, ids.length ? ids : null, activity, studentId).catch((error) => console.error("[Activities]", error.message));
  return { ids: made, batchKey };
}

// The rows that belong together with this one (itself alone when it was made on its own).
async function groupOf(db, organizationId, id) {
  const { rows } = await db.query(
    `SELECT a.activity_id, a.class_id, (to_jsonb(a)->>'batch_key') AS batch_key
       FROM class_activities a
      WHERE a.organization_id = $1
        AND (a.activity_id = $2 OR ((to_jsonb(a)->>'batch_key') IS NOT NULL
             AND (to_jsonb(a)->>'batch_key') = (SELECT to_jsonb(b)->>'batch_key' FROM class_activities b WHERE b.organization_id = $1 AND b.activity_id = $2)))
      ORDER BY a.activity_id`,
    [organizationId, id]
  );
  return rows.map((row) => ({ id: Number(row.activity_id), classId: row.class_id === null ? null : Number(row.class_id), batchKey: row.batch_key || null }));
}

// Change an activity made for several classes: the shared details go to every row, classes taken out
// lose their row, classes added get one (all in one transaction). `rows` is groupOf's answer.
async function saveActivityGroup(db, organizationId, actor, rows, classIds, activity) {
  const wanted = [...new Set((classIds || []).map(Number))];
  if (wanted.length > MAX_CLASSES) throw new ActivityError(`Pick at most ${MAX_CLASSES} classes. To reach everyone, choose Whole school.`);
  const have = new Map(rows.map((row) => [row.classId, row]));
  const batched = await hasBatch(db);
  let batchKey = (rows.find((row) => row.batchKey) || {}).batchKey || null;
  if (!batchKey && batched && wanted.length > 1) batchKey = require("crypto").randomUUID();
  const targets = wanted.length ? wanted : [null];
  const keep = targets.filter((cid) => have.has(cid));
  const add = targets.filter((cid) => !have.has(cid));
  const drop = rows.filter((row) => !targets.includes(row.classId)).map((row) => row.id);
  const client = await db.connect();
  try {
    await client.query("BEGIN");
    if (wanted.length) {
      const known = await client.query("SELECT class_id FROM classes WHERE organization_id = $1 AND class_id = ANY($2::int[]) AND obsolete_at IS NULL", [organizationId, wanted]);
      if (known.rows.length !== wanted.length) throw new ActivityError("One of those classes isn't part of this school.");
    }
    const keepIds = keep.map((cid) => have.get(cid).id);
    if (keepIds.length) {
      const params = [organizationId, keepIds, activity.title, activity.details, activity.date, activity.endDate, activity.startTime, activity.endTime, activity.location, activity.remind];
      if (batched) params.push(batchKey);
      await client.query(
        `UPDATE class_activities
            SET title = $3::text, details = $4::text, end_date = $6::date, start_time = $7::time, end_time = $8::time, location = $9::text, remind_families = $10::boolean,
                reminded_at = CASE WHEN activity_date IS DISTINCT FROM $5::date THEN NULL ELSE reminded_at END,
                activity_date = $5::date, updated_at = NOW()${batched ? ", batch_key = $11::text" : ""}
          WHERE organization_id = $1 AND activity_id = ANY($2::int[])`,
        params
      );
    }
    if (drop.length) await client.query("DELETE FROM class_activities WHERE organization_id = $1 AND activity_id = ANY($2::int[])", [organizationId, drop]);
    if (add.length) {
      await client.query(
        `INSERT INTO class_activities (organization_id, class_id, title, details, activity_date, end_date, start_time, end_time, location, created_by, created_by_name, remind_families${batched ? ", batch_key" : ""})
         SELECT $1::int, c, $2::text, $3::text, $4::date, $5::date, $6::time, $7::time, $8::text, $9::int, $10::text, $11::boolean${batched ? ", $13::text" : ""} FROM unnest($12::int[]) AS c`,
        [organizationId, activity.title, activity.details, activity.date, activity.endDate, activity.startTime, activity.endTime, activity.location, actor.userId, actor.name, activity.remind, add, ...(batched ? [batchKey] : [])]
      );
    }
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    client.release();
  }
  pushCalendars(db, organizationId);
  // Only the classes that were added hear about it as new.
  if (add.length) tellFamilies(db, organizationId, add.includes(null) ? null : add, activity).catch((error) => console.error("[Activities]", error.message));
  return keep.length ? have.get(keep[0]).id : null;
}

// Delete one activity, or (wholeGroup) every row made with it.
async function deleteActivityGroup(db, organizationId, ids) {
  await db.query("DELETE FROM class_activities WHERE organization_id = $1 AND activity_id = ANY($2::int[])", [organizationId, ids.map(Number)]);
  pushCalendars(db, organizationId);
}

// Rows made together become one item (the calendar, the dashboard and Management list each activity
// once, naming its classes). The first row's id stands for the group; `ids` has them all.
function groupBatches(list) {
  const byKey = new Map();
  const out = [];
  for (const a of list) {
    const one = a.classId ? [{ id: a.classId, name: a.className }] : [];
    if (!a.batchKey) { out.push({ ...a, classes: one, classIds: one.map((c) => c.id), ids: [a.id] }); continue; }
    let g = byKey.get(a.batchKey);
    if (!g) { g = { ...a, classes: [], classIds: [], ids: [] }; byKey.set(a.batchKey, g); out.push(g); }
    g.ids.push(a.id);
    if (a.classId) { g.classes.push({ id: a.classId, name: a.className }); g.classIds.push(a.classId); }
  }
  out.forEach((g) => {
    if (g.classes.length > 1) g.className = g.classes.length > 3 ? `${g.classes.slice(0, 3).map((c) => c.name).join(", ")} +${g.classes.length - 3}` : g.classes.map((c) => c.name).join(", ");
  });
  return out;
}

async function deleteActivity(db, organizationId, id) {
  await db.query("DELETE FROM class_activities WHERE organization_id = $1 AND activity_id = $2", [organizationId, id]);
  pushCalendars(db, organizationId);
}

// A bell for each family concerned (one student's, a class's or the whole school's).
// The reminder email, when asked for, goes the day before (sendActivityReminders).
// classId: null (the whole school), one class or a list of classes: a family with children in several of
// them still gets one notice (DISTINCT guardian).
async function tellFamilies(db, organizationId, classId, activity, studentId = null) {
  const classIds = Array.isArray(classId) ? classId.map(Number) : (classId ? [Number(classId)] : null);
  const { rows } = await db.query(
    `SELECT DISTINCT x.guardian_id FROM (
       SELECT gs.guardian_id, gs.student_id FROM guardian_students gs
     ) x
     JOIN students s ON s.student_id = x.student_id AND s.organization_id = $1
     WHERE x.guardian_id IS NOT NULL AND COALESCE(s.graduated, FALSE) = FALSE
       AND ($3::int IS NOT NULL AND s.student_id = $3 OR $3::int IS NULL AND ($2::int[] IS NULL OR s.class_id = ANY($2::int[])))`,
    [organizationId, classIds, studentId]
  );
  await createNotifications(db, rows.map((row) => ({
    orgId: organizationId,
    recipientType: "guardian",
    recipientId: row.guardian_id,
    type: "class_activity",
    title: `New activity: ${activity.title}`,
    body: new Date(`${activity.date}T12:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" }),
    link: `/guardian/calendar?date=${activity.date}`,
  })));
}

const joinNames = (names) => (names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}` : names[0] || "");

// The day before: one reminder email per family for each activity that asked for it, from
// reminders@managira.com. Each activity is claimed first, so it's sent once even when several
// servers run the job. Run daily (jobs/scheduler.js).
async function sendActivityReminders(db, { today = new Date() } = {}) {
  if (!(await hasExtras(db))) return { activities: 0, emails: 0 };
  // "The day before" is each school's own tomorrow (utils/schoolTime.js): at the job's hour a school in
  // Ghana and one in New Zealand are on different dates. Ask for the two possible dates, then keep the
  // activities whose own school's tomorrow it is.
  const utcDay = today.toISOString().slice(0, 10);
  const candidates = (await db.query(
    `SELECT a.activity_id, a.organization_id, to_char(a.activity_date, 'YYYY-MM-DD') AS day FROM class_activities a
      WHERE a.remind_families AND a.reminded_at IS NULL AND a.activity_date BETWEEN $1::date + 1 AND $1::date + 2`,
    [utcDay]
  ).catch((error) => { if (error.code === TABLE_MISSING) return { rows: [] }; throw error; })).rows;
  const schoolTime = require("./schoolTime");
  try { await schoolTime.load([...new Set(candidates.map((row) => Number(row.organization_id)))], db); } catch (_e) { /* the server's day */ }
  const due = candidates.filter((row) => {
    let own;
    try { own = schoolTime.addDays(schoolTime.todayKey(Number(row.organization_id), today), 1); } catch (_e) { own = schoolTime.addDays(utcDay, 1); }
    return row.day === own;
  });
  const { sendEmailInBackground, renderCleanEmail, escapeHtml } = require("./emailHelper");
  const { activeStudentSql } = require("./activeStudents");
  const base = String(process.env.BASE_URL_PRODUCTION || process.env.BASE_URL || "https://managira.com").replace(/\/$/, "");
  let activitiesSent = 0;
  let emails = 0;
  for (const { activity_id: activityId } of due) {
    const claimed = await db.query(
      `UPDATE class_activities SET reminded_at = NOW() WHERE activity_id = $1 AND reminded_at IS NULL
       RETURNING activity_id, organization_id, class_id, student_id, title, details, location,
                 to_char(activity_date, 'YYYY-MM-DD') AS day, start_time, end_time, (to_jsonb(class_activities)->>'batch_key') AS batch_key`,
      [activityId]
    );
    const a = claimed.rows[0];
    if (!a) continue;
    activitiesSent += 1;
    // Made together for several classes: one email for a family, whichever of those classes their children are in.
    let classIds = a.class_id === null ? null : [Number(a.class_id)];
    if (a.batch_key && classIds) {
      const siblings = await db.query(
        `UPDATE class_activities SET reminded_at = NOW()
          WHERE organization_id = $1 AND activity_id <> $2 AND reminded_at IS NULL AND (to_jsonb(class_activities)->>'batch_key') = $3
          RETURNING class_id`,
        [a.organization_id, a.activity_id, a.batch_key]
      );
      classIds = classIds.concat(siblings.rows.filter((row) => row.class_id !== null).map((row) => Number(row.class_id)));
    }
    const [school, families] = await Promise.all([
      db.query("SELECT organization_name FROM organizations WHERE organization_id = $1", [a.organization_id]),
      db.query(
        `SELECT MIN(TRIM(x.email)) AS email, MIN(x.first_name) AS first_name, ARRAY_AGG(DISTINCT s.first_name) FILTER (WHERE s.first_name IS NOT NULL) AS children
           FROM (
             SELECT gp.email, gp.first_name, gs.student_id FROM guardian_students gs
               JOIN guardian_profiles gp ON gp.guardian_id = gs.guardian_id AND gp.organization_id = $1
             UNION ALL
             SELECT g.email, g.first_name, g.student_id FROM guardians g WHERE g.organization_id = $1
           ) x
           JOIN students s ON s.student_id = x.student_id AND s.organization_id = $1
          WHERE COALESCE(TRIM(x.email), '') <> '' AND ${activeStudentSql("s")}
            AND ($3::int IS NOT NULL AND s.student_id = $3 OR $3::int IS NULL AND ($2::int[] IS NULL OR s.class_id = ANY($2::int[])))
          GROUP BY LOWER(TRIM(x.email))
          ORDER BY LOWER(TRIM(x.email))`,
        [a.organization_id, classIds, a.student_id]
      ),
    ]);
    const schoolName = (school.rows[0] && school.rows[0].organization_name) || "";
    const day = new Date(`${a.day}T12:00:00Z`).toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric", timeZone: "UTC" });
    const clock = (t) => (t ? new Date(`2000-01-01T${String(t).slice(0, 5)}:00Z`).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", timeZone: "UTC" }) : "");
    const time = a.start_time ? `${clock(a.start_time)}${a.end_time ? ` – ${clock(a.end_time)}` : ""}` : "All day";
    const title = String(a.title || "").replace(/\s+/g, " ").trim() || "School activity";
    const subject = title.length > 60 ? `Tomorrow at school, ${title.slice(0, 59).replace(/\s+\S*$/, "")}…` : `Tomorrow at school, ${title}`;
    // What the school typed is escaped; each line of the details is a paragraph.
    const detailLines = a.details ? String(a.details).split(/\n+/).map((line) => line.trim()).filter(Boolean).map(escapeHtml) : [];
    families.rows.forEach((family) => {
      emails += 1;
      sendEmailInBackground({
        sender: "reminders",
        to: family.email,
        subject,
        category: "activity_reminders",
        onBehalfOf: a.organization_id,
        html: renderCleanEmail({
          title: `Tomorrow: ${title}`,
          greeting: family.first_name ? `Hi ${escapeHtml(family.first_name)},` : "Hello,",
          paragraphs: [
            (family.children || []).length
              ? `A reminder for ${escapeHtml(joinNames(family.children))}: <strong>${escapeHtml(title)}</strong> is tomorrow.`
              : `A reminder: <strong>${escapeHtml(title)}</strong> is tomorrow.`,
            ...detailLines,
          ],
          details: [
            { label: "When", value: escapeHtml(`${day}, ${time}`) },
            ...(a.location ? [{ label: "Where", value: escapeHtml(a.location) }] : []),
          ],
          cta: { text: "View in calendar", url: `${base}/guardian/calendar?date=${a.day}` },
          schoolName,
          organizationId: a.organization_id,
        }),
      }, "Activity reminder");
    });
  }
  return { activities: activitiesSent, emails };
}

module.exports = { ActivityError, MAX_CLASSES, readActivity, listActivities, withSiblings, findActivity, saveActivity, saveActivityBatch, saveActivityGroup, groupOf, deleteActivityGroup, groupBatches, deleteActivity, sendActivityReminders, hasExtras, hasBatch, tellFamilies };
