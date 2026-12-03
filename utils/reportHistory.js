"use strict";

// Report history (Reports › Term reports › History, /print/emailHistoryPage): what happened to a school's report
// cards and transcripts - posted, printed, sent by email, text or WhatsApp - and how each send ended.
//
// Nothing is stored twice. The page reads the tables the sends already write:
//   email_history           report emails (queued, then sent or failed: the Retry button works on these)
//   delivery_audit_history  texts, WhatsApp, emails from the Send report window, posts, prints, transcript emails
//   posted_report_cards     what is posted for families (older posts that have no audit line)
// and draws one row per batch ("18 students · Sent by text") from one SQL statement that filters, groups and
// pages on the server. A row opens a panel with every student's result (rowsFor). The school's activity log
// (utils/activityLog.js) carries one plain line per print, post or send that links back here by batch.
//
// A teacher sees only their own classes' history (utils/classScope.js listScope), like their report cards.

const REPORT_EVENTS = [
  "report_posted", "report_notify_sent", "report_whatsapp_sent", "report_sms_sent", "report_printed",
  "transcript_printed", "transcript_email_sent", "transcript_email_failed",
];
// The event names are fixed words of this file, so they sit in the SQL itself (no value to bind).
const EVENT_LIST = `ARRAY[${REPORT_EVENTS.map((name) => `'${name}'`).join(", ")}]::text[]`;
const CHANNELS = ["email", "sms", "whatsapp", "posted", "printed"];
const KINDS = ["report", "transcript"];
const STATUSES = ["sent", "failed", "progress", "posted", "printed"];
const MAX_PAGE = 200;
const MAX_DETAIL_ROWS = 500;

const posInt = (value) => {
  const raw = String(Array.isArray(value) ? value[0] : value ?? "").trim();
  if (!/^\d+$/.test(raw)) return null;
  const n = Number(raw);
  return Number.isSafeInteger(n) && n > 0 && n < 2147483647 ? n : null;
};
const clean = (value, max = 120) => String(Array.isArray(value) ? value[0] : value ?? "").trim().slice(0, max);
const day = (value) => {
  const v = clean(value, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : "";
};

// What the request asked for, as plain checked values.
function filtersFrom(query = {}) {
  const status = clean(query.status, 20).toLowerCase();
  const channel = clean(query.channel, 20).toLowerCase();
  const kind = clean(query.kind, 20).toLowerCase();
  return {
    classId: posInt(query.classId ?? query.class_id),
    termId: posInt(query.termId ?? query.term_id),
    studentId: posInt(query.studentId ?? query.student_id),
    status: STATUSES.includes(status) ? status : "",
    channel: CHANNELS.includes(channel) ? channel : "",
    kind: KINDS.includes(kind) ? kind : "",
    from: day(query.from ?? query.date_from),
    to: day(query.to ?? query.date_to),
    batch: clean(query.batch ?? query.batch_id, 120),
    q: clean(query.q, 80).toLowerCase(),
  };
}

// The three sources as one list of events, already narrowed to this school, the teacher's classes and the
// filters that can be applied before grouping. `p` collects the statement's values.
function eventsSql(p, organizationId, filters, allowedClasses, { extra = false } = {}) {
  const add = (value) => { p.push(value); return `$${p.length}`; };
  const org = add(organizationId);
  const common = (alias, cols) => {
    let w = "";
    if (allowedClasses) w += ` AND ${alias}.${cols.cls} = ANY(${add(allowedClasses)}::int[])`;
    if (filters.classId) w += ` AND ${alias}.${cols.cls} = ${add(filters.classId)}`;
    if (filters.termId) w += ` AND ${alias}.${cols.term} = ${add(filters.termId)}`;
    if (filters.studentId) w += ` AND ${alias}.${cols.student} = ${add(filters.studentId)}`;
    if (filters.from) w += ` AND ${alias}.${cols.at} >= ${add(filters.from)}::date`;
    if (filters.to) w += ` AND ${alias}.${cols.at} < (${add(filters.to)}::date + INTERVAL '1 day')`;
    return w;
  };

  const eh = filters.kind === "transcript" ? "" : `
    SELECT 'eh'::text AS src, eh.id::bigint AS id, NULLIF(eh.batch_id, '') AS batch, 'report'::text AS kind, 'email'::text AS channel,
           CASE LOWER(eh.status) WHEN 'sent' THEN 'sent' WHEN 'failed' THEN 'failed' ELSE 'progress' END AS status,
           eh.class_id, eh.term_id, eh.student_id, eh.student_name, eh.user_id AS actor_id, NULL::text AS actor_name,
           eh.created_at AS at, COALESCE(eh.recipient_emails, ARRAY[]::text[]) AS recipients,
           CASE WHEN LOWER(eh.status) = 'failed' THEN eh.error_message END AS note, false AS has_pdf, false AS protected${extra ? `,
           'report_notify_sent'::text AS event_name, NULL::text AS layout, NULL::text AS phone, (eh.batch_id LIKE 'resend\\_%') AS resent` : ""}
      FROM email_history eh
     WHERE eh.organization_id = ${org}${common("eh", { cls: "class_id", term: "term_id", student: "student_id", at: "created_at" })}${filters.batch ? ` AND eh.batch_id = ${add(filters.batch)}` : ""}`;

  const dah = `
    SELECT 'dah'::text AS src, d.id::bigint AS id, NULLIF(d.batch_id, '') AS batch,
           CASE WHEN d.event_domain = 'transcript' OR d.event_name LIKE 'transcript%' THEN 'transcript' ELSE 'report' END AS kind,
           CASE WHEN d.event_name = 'report_posted' THEN 'posted'
                WHEN d.event_name IN ('report_printed', 'transcript_printed') THEN 'printed'
                WHEN d.event_domain IN ('sms', 'whatsapp', 'email') THEN d.event_domain
                WHEN d.event_name LIKE '%whatsapp%' THEN 'whatsapp'
                WHEN d.event_name LIKE '%sms%' THEN 'sms' ELSE 'email' END AS channel,
           CASE WHEN d.event_name = 'report_posted' THEN 'posted'
                WHEN d.event_name IN ('report_printed', 'transcript_printed') THEN 'printed'
                WHEN LOWER(COALESCE(d.status, '')) = 'failed' THEN 'failed'
                WHEN LOWER(COALESCE(d.status, '')) IN ('pending', 'sending', 'queued') THEN 'progress' ELSE 'sent' END AS status,
           d.class_id, d.term_id, d.student_id, d.student_name, d.actor_user_id AS actor_id, NULLIF(TRIM(d.actor_name), '') AS actor_name,
           d.created_at AS at, COALESCE(d.recipient_emails, ARRAY[]::text[]) AS recipients,
           CASE WHEN LOWER(COALESCE(d.status, '')) = 'failed' THEN COALESCE(NULLIF(d.metadata->>'failureReason', ''), NULLIF(d.notes, '')) END AS note,
           d.pdf_url IS NOT NULL AS has_pdf, COALESCE((d.metadata->>'protected') = 'true', false) AS protected${extra ? `,
           d.event_name::text AS event_name, LEFT(NULLIF(d.metadata->>'layout', ''), 80) AS layout,
           NULLIF(d.metadata->>'recipientPhone', '') AS phone,
           (COALESCE(d.metadata->>'source', '') = 'historyResend' OR COALESCE(d.batch_id, '') LIKE 'resend\\_%') AS resent` : ""}
      FROM delivery_audit_history d
     WHERE d.organization_id = ${org} AND d.event_name = ANY(${EVENT_LIST})${common("d", { cls: "class_id", term: "term_id", student: "student_id", at: "created_at" })}${filters.batch ? ` AND d.batch_id = ${add(filters.batch)}` : ""}`;

  // A post made before audit lines existed (or whose audit line was pruned) still shows, once.
  const prc = filters.kind === "transcript" || filters.batch ? "" : `
    SELECT 'prc'::text, prc.posted_report_card_id::bigint, NULL::text, 'report'::text, 'posted'::text, 'posted'::text,
           prc.class_id, prc.term_id, prc.student_id,
           COALESCE(NULLIF(TRIM(CONCAT(s.first_name, ' ', s.last_name)), ''), 'Student ' || prc.student_id),
           prc.posted_by, NULL::text, prc.posted_at, ARRAY[]::text[], NULL::text, prc.pdf_url IS NOT NULL, false${extra ? ", 'report_posted'::text, NULL::text, NULL::text, false" : ""}
      FROM posted_report_cards prc
      LEFT JOIN students s ON s.student_id = prc.student_id AND s.organization_id = prc.organization_id
     WHERE prc.organization_id = ${org}${common("prc", { cls: "class_id", term: "term_id", student: "student_id", at: "posted_at" })}
       AND NOT EXISTS (
         SELECT 1 FROM delivery_audit_history d
          WHERE d.organization_id = prc.organization_id AND d.event_name = 'report_posted' AND d.student_id = prc.student_id
            AND d.created_at BETWEEN prc.posted_at - INTERVAL '10 seconds' AND prc.posted_at + INTERVAL '10 seconds')`;

  return [eh, dah, prc].filter(Boolean).join("\n    UNION ALL\n");
}

// One row per batch (or per single event): counts by result, the latest time, one actor.
function groupsSql(p, organizationId, filters, allowedClasses) {
  // The events first: the school is always the statement's first value ($1).
  const events = eventsSql(p, organizationId, filters, allowedClasses);
  let w = "";
  if (filters.kind) { p.push(filters.kind); w += ` AND kind = $${p.length}`; }
  if (filters.channel) { p.push(filters.channel); w += ` AND channel = $${p.length}`; }
  if (filters.q) {
    p.push(`%${filters.q.replace(/[\\%_]/g, "\\$&")}%`);
    const like = `$${p.length}`;
    p.push(filters.q);
    const exact = `$${p.length}`;
    w += ` AND (LOWER(COALESCE(student_name, '')) LIKE ${like} OR LOWER(COALESCE(batch, '')) LIKE ${like}
              OR LOWER(array_to_string(recipients, ',')) LIKE ${like} OR student_id::text = ${exact})`;
  }
  return `
  ev AS (${events}),
  g AS (
    SELECT CASE WHEN batch IS NOT NULL THEN 'b|' || kind || '|' || channel || '|' || batch ELSE 'r|' || src || '|' || id END AS key,
           MIN(src) AS src, MIN(id) AS id, kind, channel,
           COUNT(*)::int AS n, COUNT(DISTINCT student_id)::int AS students,
           COUNT(*) FILTER (WHERE status IN ('sent', 'posted', 'printed'))::int AS ok_n,
           COUNT(*) FILTER (WHERE status = 'failed')::int AS failed_n,
           COUNT(*) FILTER (WHERE status = 'progress')::int AS progress_n,
           MAX(status) FILTER (WHERE status IN ('sent', 'posted', 'printed')) AS ok_status,
           MIN(at) AS first_at, MAX(at) AS at,
           (ARRAY_AGG(actor_id ORDER BY at DESC))[1] AS actor_id, (ARRAY_AGG(actor_name ORDER BY at DESC))[1] AS actor_name,
           CASE WHEN COUNT(DISTINCT class_id) = 1 THEN MIN(class_id) END AS class_id,
           CASE WHEN COUNT(DISTINCT term_id) = 1 THEN MIN(term_id) END AS term_id,
           MIN(student_id) AS student_id, MIN(student_name) AS student_name,
           COALESCE(SUM(CARDINALITY(recipients)), 0)::int AS recipients_n,
           BOOL_OR(has_pdf) AS has_pdf, BOOL_OR(protected) AS protected
      FROM ev WHERE TRUE${w}
     GROUP BY 1, kind, channel
  )`;
}

const STATUS_OF_GROUP = `CASE WHEN failed_n > 0 THEN 'failed' WHEN progress_n > 0 THEN 'progress' ELSE COALESCE(ok_status, 'sent') END`;

function statusWhere(status) {
  if (!status) return "";
  if (status === "failed") return " WHERE failed_n > 0";
  if (status === "progress") return " WHERE progress_n > 0";
  if (status === "sent") return " WHERE channel IN ('email', 'sms', 'whatsapp') AND ok_n > 0";
  return ` WHERE channel = '${status === "posted" ? "posted" : "printed"}'`;
}

// One page of rows, the whole filtered list's numbers and the total (for the pager).
async function list(db, organizationId, filters, { page = 1, size = 20, allowedClasses = null } = {}) {
  if (allowedClasses && !allowedClasses.length) return { rows: [], total: 0, summary: { sent: 0, failed: 0, progress: 0 } };
  const limit = Math.max(1, Math.min(MAX_PAGE, Number(size) || 20));
  const offset = (Math.max(1, Number(page) || 1) - 1) * limit;

  const pRows = [];
  const withRows = groupsSql(pRows, organizationId, filters, allowedClasses);
  pRows.push(limit, offset);
  const rowsSql = `WITH ${withRows}
    SELECT x.*, COUNT(*) OVER ()::int AS total,
           COALESCE(x.actor_name, NULLIF(TRIM(CONCAT(u.first_name, ' ', u.last_name)), ''), u.email) AS by_name,
           c.class_name, t.term_name
      FROM (SELECT g.*, ${STATUS_OF_GROUP} AS status FROM g${statusWhere(filters.status)}
             ORDER BY at DESC, key LIMIT $${pRows.length - 1} OFFSET $${pRows.length}) x
      LEFT JOIN users u ON u.user_id = x.actor_id AND u.organization_id = $1
      LEFT JOIN classes c ON c.class_id = x.class_id AND c.organization_id = $1
      LEFT JOIN terms t ON t.term_id = x.term_id AND t.organization_id = $1
     ORDER BY x.at DESC, x.key`;
  // `total` must count every matching row, not the page: counted in its own statement.
  const pSum = [];
  const withSum = groupsSql(pSum, organizationId, filters, allowedClasses);
  const sumSql = `WITH ${withSum}
    SELECT COALESCE(SUM(CASE WHEN channel IN ('email', 'sms', 'whatsapp') THEN ok_n ELSE 0 END), 0)::int AS sent,
           COALESCE(SUM(failed_n), 0)::int AS failed, COALESCE(SUM(progress_n), 0)::int AS progress,
           (SELECT COUNT(*)::int FROM g${statusWhere(filters.status)}) AS total
      FROM g`;

  const [rowsResult, sumResult] = await Promise.all([db.query(rowsSql, pRows), db.query(sumSql, pSum)]);
  const s = sumResult.rows[0] || {};
  return {
    rows: rowsResult.rows.map(shape),
    total: Number(s.total) || 0,
    summary: { sent: Number(s.sent) || 0, failed: Number(s.failed) || 0, progress: Number(s.progress) || 0 },
  };
}

function shape(row) {
  return {
    key: row.key,
    kind: row.kind,
    channel: row.channel,
    status: row.status,
    students: row.students,
    count: row.n,
    failed: row.failed_n,
    progress: row.progress_n,
    sentOk: row.ok_n,
    recipients: row.recipients_n,
    at: row.at,
    firstAt: row.first_at,
    by: row.by_name || "",
    classId: row.class_id,
    className: row.class_name || "",
    termId: row.term_id,
    termName: row.term_name || "",
    studentId: row.student_id,
    studentName: row.n === 1 || row.students === 1 ? row.student_name || "" : "",
    batch: row.key.startsWith("b|") ? row.key.split("|").slice(3).join("|") : "",
    hasPdf: row.n === 1 && row.has_pdf && row.src !== "eh" ? { src: row.src, id: Number(row.id) } : null,
    protected: Boolean(row.protected),
  };
}

// The students inside one row, with each recipient's result. `key` is a row's key from list().
async function rowsFor(db, organizationId, key, { allowedClasses = null } = {}) {
  const parts = String(key || "").split("|");
  const filters = filtersFrom({});
  let where;
  if (parts[0] === "b" && parts.length >= 4) {
    filters.batch = parts.slice(3).join("|").slice(0, 120);
    where = { kind: parts[1], channel: parts[2], batch: filters.batch };
  } else if (parts[0] === "r" && ["eh", "dah", "prc"].includes(parts[1]) && posInt(parts[2])) {
    where = { src: parts[1], id: posInt(parts[2]) };
  } else {
    return [];
  }
  if (allowedClasses && !allowedClasses.length) return [];
  const p = [];
  const events = eventsSql(p, organizationId, filters, allowedClasses);
  let w;
  if (where.batch) {
    p.push(where.kind, where.channel);
    w = `kind = $${p.length - 1} AND channel = $${p.length} AND batch IS NOT NULL`;
  } else {
    p.push(where.src, where.id);
    w = `src = $${p.length - 1} AND id = $${p.length}`;
  }
  p.push(MAX_DETAIL_ROWS);
  const result = await db.query(
    `WITH ev AS (${events})
     SELECT ev.*, c.class_name, t.term_name FROM ev
       LEFT JOIN classes c ON c.class_id = ev.class_id AND c.organization_id = $1
       LEFT JOIN terms t ON t.term_id = ev.term_id AND t.organization_id = $1
      WHERE ${w}
      ORDER BY (ev.status = 'failed') DESC, LOWER(ev.student_name), ev.at DESC LIMIT $${p.length}`,
    p
  );
  return result.rows.map((r) => ({
    src: r.src,
    id: Number(r.id),
    studentId: r.student_id,
    studentName: r.student_name || (r.student_id ? `Student ${r.student_id}` : ""),
    status: r.status,
    channel: r.channel,
    kind: r.kind,
    recipients: r.recipients || [],
    note: r.status === "failed" ? friendlyFailure(r.note) : "",
    at: r.at,
    classId: r.class_id,
    termId: r.term_id,
    className: r.class_name || "",
    termName: r.term_name || "",
    hasPdf: Boolean(r.has_pdf) && r.src !== "eh",
    protected: Boolean(r.protected),
    // Retry: a failed queued email goes back in the queue (/print/retryEmail). Resend: a text, WhatsApp or email
    // from the Send report window goes again after the person's password (/account/messaging/resend).
    retry: r.src === "eh" && r.status === "failed",
    resend: r.src === "dah" && r.kind === "report" && ["sms", "whatsapp", "email"].includes(r.channel)
      && r.recipients && r.recipients.length === 1 && Boolean(r.student_id && r.class_id && r.term_id),
  }));
}

// A failure reason as plain words (the provider's own text is long and technical).
function friendlyFailure(note) {
  const text = String(note || "").replace(/\s+/g, " ").trim();
  if (!text) return "It could not be delivered.";
  return text.length > 160 ? `${text.slice(0, 157)}...` : text;
}

// The classes and terms the filters offer.
async function choices(db, organizationId, allowedClasses) {
  const [classes, terms] = await Promise.all([
    db.query("SELECT class_id, class_name FROM classes WHERE organization_id = $1 AND obsolete_at IS NULL ORDER BY class_name", [organizationId]),
    db.query(`SELECT t.term_id, t.term_name, sy.year_label FROM terms t JOIN school_years sy ON sy.id = t.school_year_id
               WHERE t.organization_id = $1 ORDER BY t.start_date DESC NULLS LAST LIMIT 40`, [organizationId]),
  ]);
  return {
    classes: classes.rows.filter((c) => !allowedClasses || allowedClasses.includes(Number(c.class_id))),
    terms: terms.rows.map((t) => ({ term_id: t.term_id, term_name: t.year_label ? `${t.term_name} (${t.year_label})` : t.term_name })),
  };
}

// A stored PDF of one row, only if it is this school's (and, for a teacher, their class's).
async function pdfOf(db, organizationId, src, id, { allowedClasses = null } = {}) {
  const n = posInt(id);
  if (!n) return null;
  const table = src === "prc"
    ? "SELECT pdf_url, class_id FROM posted_report_cards WHERE organization_id = $1 AND posted_report_card_id = $2"
    : src === "dah" ? "SELECT pdf_url, class_id FROM delivery_audit_history WHERE organization_id = $1 AND id = $2" : null;
  if (!table) return null;
  const row = (await db.query(table, [organizationId, n])).rows[0];
  if (!row || !row.pdf_url) return null;
  if (allowedClasses && !allowedClasses.includes(Number(row.class_id))) return null;
  return row.pdf_url;
}

module.exports = { eventsSql, filtersFrom, list, rowsFor, choices, pdfOf, friendlyFailure, REPORT_EVENTS, MAX_PAGE };
