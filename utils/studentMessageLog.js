"use strict";

// The messages log on a student's page (Messages tab): every message the school sent to this student's
// parents or to the student, newest first, with how it ended.
//
// Nothing is stored twice and no message body is stored for this log. `read` joins what the sends already
// write, in one statement per source:
//   delivery_audit_history  report card sends / posts (event `report_*`, through utils/reportHistory.js, so the two
//                           never disagree), Mail Room messages (`mailroom_send`, found by the contact) and
//                           `family_message` rows: the notices below, one row per person and channel
//   email_history           report card emails (through reportHistory)
//   notification_dispatches the weekly summary, attendance emails and event / announcement emails to a family
//   alert_events            alerts sent before `family_message` rows existed (shown once, without a channel)
// New sends write a `family_message` row with `record` (or `emailOutcome` for an email, which hears each
// address's result from sendEmailSafely's `onOutcome`) in the SAME place they send, failures and skips included.
// A row never carries a message body, a code or a provider's raw answer: the reason is one plain sentence
// (utils/sendErrors.js).

const { plainSendError, GENERIC, NOT_AVAILABLE } = require("./sendErrors");
const { maskContact } = require("./sendSummary");

const EVENT = "family_message";
const STATUSES = ["sent", "failed", "skipped", "pending"];
const CHANNELS = ["sms", "whatsapp", "email", "portal"];
const CHANNEL_LABEL = { sms: "Text message", whatsapp: "WhatsApp", email: "Email", portal: "In Managira", alert: "Alert" };
// What a message was, in plain words.
const KIND_LABEL = {
  report: "Report card", transcript: "Transcript", mailroom: "Mail Room message", bus: "Bus notice", attendance: "Attendance notice",
  grade: "Grade alert", alert: "Alert", carpool: "Carpool notice", payment: "Payment request", form: "Form", activity: "Activity reminder",
  summary: "Weekly summary", announcement: "Announcement", event: "Event notice", invite: "Portal invitation", portal: "Portal access notice", notice: "Message from the school",
};
// Seen only by people who can open the page those messages come from.
const PAYMENT_KINDS = ["payment"];

// Why an email didn't go, as one plain sentence.
const EMAIL_REASON = {
  not_configured: "Email isn't available right now. Please contact Managira support.",
  invalid_format: "The email address isn't valid.",
  opted_out: "This person turned off these emails.",
  suppressed: "This address was marked undeliverable after an earlier email bounced.",
  no_mx_records: "This address's mail server can't receive email.",
  rejected: "The address refused the email.",
  smtp: "The email couldn't be delivered.",
};

const clip = (value, max) => String(value == null ? "" : value).replace(/\s+/g, " ").trim().slice(0, max);

// What kind of alert a rule's kind is (the alert kinds are in utils/alertRules.js).
function kindOfAlert(kind) {
  const k = String(kind || "");
  if (k.startsWith("bus") || k.startsWith("rider")) return "bus";
  if (k.startsWith("carpool")) return "carpool";
  if (/^(absent|late|attendance)/.test(k)) return "attendance";
  if (/^(score|grade|needs_improvement|happy)/.test(k)) return "grade";
  if (k.startsWith("report_card")) return "report";
  return "alert";
}

// ── Writing ───────────────────────────────────────────────────────────────────────────────────────
// One row for one person on one channel. Never throws and never waits for anything that matters: a
// failure to log must not change a send.
//   channel   sms | whatsapp | email | portal (a bell notice)
//   status    sent | failed | skipped; `reason` is for the last two (failed reasons are made plain)
//   recipient the address or number (kept for masking), recipientName a first name, recipientKind guardian | student,
//   guardianId the parent's profile id (the page shows their full name)
async function record(db, o = {}) {
  try {
    const studentId = Number(o.studentId);
    const organizationId = Number(o.organizationId);
    if (!db || !studentId || !organizationId) return null;
    const channel = CHANNELS.includes(o.channel) ? o.channel : "email";
    const status = STATUSES.includes(o.status) ? o.status : "sent";
    const reason = status === "failed" ? readableReason(o.reason, channel) : status === "skipped" ? clip(o.reason, 160) : "";
    const { recordDeliveryAuditRow } = require("./messageDeliveryLog");
    return await recordDeliveryAuditRow(db, {
      organizationId,
      eventDomain: channel,
      eventName: EVENT,
      studentId,
      actorUserId: o.actorUserId || null,
      actorName: o.actorName || null,
      recipient: o.recipient ? String(o.recipient).trim() : "",
      status,
      batchId: o.batchId || null,
      metadata: {
        kind: KIND_LABEL[o.kind] ? o.kind : "notice",
        title: clip(o.title, 140),
        to: clip(o.recipientName, 80),
        who: o.recipientKind === "student" ? "student" : "guardian",
        ...(o.guardianId ? { gid: Number(o.guardianId) } : {}),
        ...(reason ? { reason } : {}),
        ...(o.ref ? { ref: clip(o.ref, 80) } : {}),
      },
    });
  } catch (error) {
    console.warn("[Messages log] could not record:", error && error.message);
    return null;
  }
}

// The listener for sendEmailSafely's `onOutcome`: records how each address ended. `base` is `record`'s
// options without channel, status, reason and recipient.
function emailOutcome(db, base) {
  return (address, result = {}) => record(db, {
    ...base,
    channel: "email",
    recipient: address,
    status: result.status,
    reason: result.status === "sent" ? "" : (EMAIL_REASON[result.code] || EMAIL_REASON.smtp),
  });
}

// The same for a message about several students (a parent's invitation covers each child they are linked to).
function emailOutcomeMany(db, studentIds, base) {
  const each = [...new Set((studentIds || []).map(Number).filter(Boolean))].map((studentId) => emailOutcome(db, { ...base, studentId }));
  return (address, result) => Promise.all(each.map((listener) => listener(address, result)));
}

// ── Reading ───────────────────────────────────────────────────────────────────────────────────────

const digits = (value) => String(value || "").replace(/\D/g, "");
const epochSql = (expr) => `to_char(extract(epoch from (${expr})::timestamptz), 'FM9999999999.000000')`;

// A failure reason a person can read: a sentence we wrote stays; a provider's or a machine's words (a mail
// server's codes, a host, an address, JSON) become one plain sentence.
const TECHNICAL = /[<{}\[\]@\\]|\b[2-5]\d\d\b|\b\d\.\d\.\d\b|smtp|\bhost\b|socket|timeout|timed out|exception|undefined|\bnull\b|\bstack\b|\berror:|\bat \S+ \(/i;
function readableReason(raw, channel) {
  const generic = channel === "email" ? "The email couldn't be delivered." : "This message couldn't be sent.";
  const text = String(raw || "").trim();
  if (!text || /^not delivered$/i.test(text) || /^unknown error$/i.test(text)) return generic;
  const plain = plainSendError(text);
  if (plain === GENERIC) return generic;
  if (plain !== NOT_AVAILABLE && (TECHNICAL.test(plain) || !/[.!]$/.test(plain))) return generic;
  return plain;
}

// The student's own contacts, once: who a number or an address belongs to.
async function contactsOf(db, organizationId, studentId) {
  const { rows } = await db.query(
    `SELECT 'guardian' AS who, gp.guardian_id AS gid, NULLIF(TRIM(CONCAT(gp.first_name, ' ', gp.last_name)), '') AS name,
            LOWER(TRIM(gp.email)) AS email, regexp_replace(COALESCE(gp.phone, ''), '\\D', '', 'g') AS phone
       FROM guardian_students gs JOIN guardian_profiles gp ON gp.guardian_id = gs.guardian_id AND gp.organization_id = $1
      WHERE gs.student_id = $2
     UNION ALL
     SELECT 'guardian', NULL, NULLIF(TRIM(CONCAT(g.first_name, ' ', g.last_name)), ''), LOWER(TRIM(g.email)), regexp_replace(COALESCE(g.phone, ''), '\\D', '', 'g')
       FROM guardians g WHERE g.organization_id = $1 AND g.student_id = $2
     UNION ALL
     SELECT 'guardian', NULL, NULLIF(TRIM(scm.contact_name), ''), CASE WHEN scm.contact_type = 'email' THEN LOWER(TRIM(scm.value)) END,
            CASE WHEN scm.contact_type = 'phone' THEN regexp_replace(COALESCE(scm.value, ''), '\\D', '', 'g') END
       FROM student_contact_methods scm WHERE scm.organization_id = $1 AND scm.student_id = $2
     UNION ALL
     SELECT 'student', NULL, NULLIF(TRIM(CONCAT(s.first_name, ' ', s.last_name)), ''), LOWER(TRIM(sa.login_email)), ''
       FROM student_accounts sa JOIN students s ON s.student_id = sa.student_id AND s.organization_id = $1
      WHERE sa.organization_id = $1 AND sa.student_id = $2`,
    [organizationId, studentId]
  ).catch(() => ({ rows: [] }));
  const byGid = new Map();
  const byEmail = new Map();
  const byPhone = new Map();
  rows.forEach((r) => {
    if (r.gid && r.name) byGid.set(Number(r.gid), r.name);
    if (r.email) byEmail.set(r.email, r);
    if (r.phone && r.phone.length >= 6) byPhone.set(r.phone, r);
  });
  return {
    rows,
    emails: [...new Set(rows.map((r) => r.email).filter(Boolean))],
    phones: [...new Set(rows.map((r) => r.phone).filter((v) => v && v.length >= 6))],
    guardianEmails: [...new Set(rows.filter((r) => r.who === "guardian").map((r) => r.email).filter(Boolean))],
    nameOf({ gid, email, phone, stored, who }) {
      if (gid && byGid.has(Number(gid))) return byGid.get(Number(gid));
      const e = email ? byEmail.get(String(email).toLowerCase()) : null;
      if (e && e.name) return e.name;
      const p = phone ? byPhone.get(digits(phone)) : null;
      if (p && p.name) return p.name;
      if (stored) return stored;
      return who === "student" ? "The student" : "";
    },
  };
}

// One entry per source row, in the shape the page draws.
function entry(src, id, key, at, o) {
  return { type: "sent", src, id: String(id), key, at, ...o };
}

// `ctx`: { organizationId, studentId, fullContacts, canReports, canPayments, mailroom: { reach, onlyUserId } | null,
//          from, until, before, limit, show: all | sent | failed, channel, fmt: { full, day, time } (school time) }
// Returns { items, hasMore }: the newest `limit` entries older than `before`, merged across the sources.
async function read(db, ctx) {
  const { organizationId, studentId } = ctx;
  const limit = Math.min(30, Math.max(1, Number(ctx.limit) || 5));
  const take = limit + 1;
  const failedOnly = ctx.show === "failed";
  const channel = CHANNELS.includes(ctx.channel) ? ctx.channel : "";
  const contacts = await contactsOf(db, organizationId, studentId);

  const queries = [];

  // 1. Report cards (the Report history's own statement, narrowed to this student).
  if (ctx.canReports) {
    const reportHistory = require("./reportHistory");
    const p = [];
    const events = reportHistory.eventsSql(p, organizationId, { ...reportHistory.filtersFrom({}), studentId }, null, { extra: true });
    p.push(ctx.from || null, ctx.until || null, ctx.before || null, failedOnly, channel === "portal" ? "posted" : channel);
    const n = p.length;
    queries.push(db.query(
      `WITH ev AS (${events})
       SELECT ev.src, ev.id, ev.kind, ev.channel, ev.status, ev.recipients, ev.note, ev.layout, ev.phone, ev.resent, ev.protected,
              ev.actor_id, ev.actor_name, ev.at, ${epochSql("ev.at")} AS at_key
         FROM ev
        WHERE ev.channel <> 'printed'
          AND ($${n - 4}::timestamptz IS NULL OR ev.at::timestamptz >= $${n - 4}) AND ($${n - 3}::timestamptz IS NULL OR ev.at::timestamptz < $${n - 3})
          AND ($${n - 2}::numeric IS NULL OR extract(epoch from ev.at::timestamptz) < $${n - 2}::numeric)
          AND (NOT $${n - 1}::boolean OR ev.status = 'failed')
          AND ($${n}::text = '' OR ev.channel = $${n}::text)
        ORDER BY ev.at DESC, ev.id DESC
        LIMIT ${take}`,
      p
    ).then((res) => res.rows.map((r) => {
      const list = (r.recipients || []).filter(Boolean);
      const posted = r.channel === "posted";
      const pending = r.status === "progress";
      return entry(`rep:${r.src}`, r.id, r.at_key, r.at, {
        channel: posted ? "portal" : r.channel,
        kind: r.kind === "transcript" ? "transcript" : "report",
        title: posted ? "Posted to the family's portal" : (r.layout || ""),
        status: r.status === "failed" ? "failed" : pending ? "pending" : "sent",
        reason: r.status === "failed" ? readableReason(r.note, r.channel) : "",
        to: posted ? [] : list.map((c) => ({ raw: c })),
        actorId: r.actor_id, by: r.actor_name || "", resent: Boolean(r.resent), protectedLink: Boolean(r.protected),
      });
    })).catch(() => []));
  }

  // 2. Mail Room messages: found by the family's own numbers and addresses.
  if (ctx.mailroom && ctx.mailroom.reach && (contacts.emails.length || contacts.phones.length)) {
    const at = "COALESCE(h.updated_at, h.created_at)";
    queries.push(db.query(
      `SELECT h.id, h.event_domain, h.status, h.actor_name, h.metadata, h.recipient_emails, ${at} AS at, ${epochSql(at)} AS at_key
         FROM delivery_audit_history h
        WHERE h.organization_id = $1 AND h.event_name = 'mailroom_send'
          AND ($2::int IS NULL OR h.actor_user_id = $2)
          AND ($5::timestamptz IS NULL OR ${at}::timestamptz >= $5) AND ($6::timestamptz IS NULL OR ${at}::timestamptz < $6)
          AND ($7::numeric IS NULL OR extract(epoch from ${at}::timestamptz) < $7::numeric)
          AND (NOT $8::boolean OR h.status = 'failed')
          AND ($9::text = '' OR h.event_domain = $9::text)
          AND EXISTS (SELECT 1 FROM unnest(h.recipient_emails) AS rcpt
                       WHERE LOWER(TRIM(rcpt)) = ANY($3::text[]) OR regexp_replace(rcpt, '\\D', '', 'g') = ANY($4::text[]))
        ORDER BY ${at} DESC, h.id DESC
        LIMIT ${take}`,
      [organizationId, ctx.mailroom.onlyUserId || null, contacts.emails, contacts.phones, ctx.from || null, ctx.until || null, ctx.before || null, failedOnly, channel]
    ).then((res) => res.rows.map((r) => {
      const m = r.metadata || {};
      const failed = r.status === "failed";
      return entry("mail", r.id, r.at_key, r.at, {
        channel: CHANNELS.includes(r.event_domain) ? r.event_domain : "email",
        kind: "mailroom",
        title: clip(m.emailSubject, 140),
        status: failed ? "failed" : r.status === "pending" ? "pending" : "sent",
        reason: failed ? readableReason(m.error, r.event_domain) : "",
        note: !failed && m.note ? clip(m.note, 160) : "",
        to: (r.recipient_emails || []).filter(Boolean).slice(0, 1).map((c) => ({ raw: c, stored: m.guardianName })),
        by: r.actor_name || "",
        message: clip(m.message, 600),
      });
    })).catch(() => []));
  }

  // 3. Notices written by the sends themselves (alerts, bus, payment requests, forms ...).
  {
    const at = "d.created_at";
    queries.push(db.query(
      `SELECT d.id, d.event_domain, d.status, d.actor_user_id, d.actor_name, d.metadata, d.recipient_emails, ${at}::timestamptz AS at, ${epochSql(at)} AS at_key
         FROM delivery_audit_history d
        WHERE d.organization_id = $1 AND d.student_id = $2 AND d.event_name = '${EVENT}'
          AND ($3::timestamptz IS NULL OR ${at}::timestamptz >= $3) AND ($4::timestamptz IS NULL OR ${at}::timestamptz < $4)
          AND ($5::numeric IS NULL OR extract(epoch from ${at}::timestamptz) < $5::numeric)
          AND (NOT $6::boolean OR d.status = 'failed')
          AND ($7::text = '' OR d.event_domain = $7::text)
          AND ($8::boolean OR COALESCE(d.metadata->>'kind', '') <> ALL($9::text[]))
        ORDER BY ${at} DESC, d.id DESC
        LIMIT ${take}`,
      [organizationId, studentId, ctx.from || null, ctx.until || null, ctx.before || null, failedOnly, channel, Boolean(ctx.canPayments), PAYMENT_KINDS]
    ).then((res) => res.rows.map((r) => {
      const m = r.metadata || {};
      return entry("msg", r.id, r.at_key, r.at, {
        channel: CHANNELS.includes(r.event_domain) ? r.event_domain : "email",
        kind: KIND_LABEL[m.kind] ? m.kind : "notice",
        title: clip(m.title, 140),
        status: STATUSES.includes(r.status) ? r.status : "sent",
        reason: m.reason || "",
        to: [{ raw: (r.recipient_emails || [])[0] || "", stored: m.to, gid: m.gid, who: m.who }],
        actorId: r.actor_user_id, by: r.actor_name || "",
      });
    })).catch(() => []));
  }

  // 4. Emails the school's schedules send to a family (weekly summary, attendance, events and announcements).
  if (contacts.guardianEmails.length || contacts.emails.length) {
    const at = "(n.created_at AT TIME ZONE current_setting('TimeZone'))";
    const sentAt = "(COALESCE(n.sent_at, n.created_at) AT TIME ZONE current_setting('TimeZone'))";
    if (!channel || channel === "email") {
      queries.push(db.query(
        `SELECT n.dispatch_id, n.event_type, n.recipient_email, n.recipient_kind, n.subject, n.status, n.error_message,
                ${sentAt} AS at, ${epochSql(sentAt)} AS at_key
           FROM notification_dispatches n
          WHERE n.organization_id = $1 AND LOWER(n.recipient_email) = ANY($2::text[])
            AND n.recipient_kind IN ('guardian', 'student')
            AND (n.event_type IN ('weekly_parent_digest', 'weekly_briefing_parent', 'weekly_briefing_student', 'parent_absence_threshold') OR n.event_type LIKE 'broadcast\\_%')
            AND (COALESCE(n.payload->>'studentId', '') IN ('', $3::text))
            AND ($4::timestamptz IS NULL OR ${sentAt} >= $4) AND ($5::timestamptz IS NULL OR ${sentAt} < $5)
            AND ($6::numeric IS NULL OR extract(epoch from ${sentAt}) < $6::numeric)
            AND (NOT $7::boolean OR n.status = 'failed')
          ORDER BY ${sentAt} DESC, n.dispatch_id DESC
          LIMIT ${take}`,
        [organizationId, contacts.emails, String(studentId), ctx.from || null, ctx.until || null, ctx.before || null, failedOnly]
      ).then((res) => res.rows.map((r) => {
        const type = String(r.event_type || "");
        const kind = type.startsWith("weekly") ? "summary" : type === "parent_absence_threshold" ? "attendance" : type === "broadcast_event" ? "event" : "announcement";
        const status = r.status === "sent" ? "sent" : r.status === "failed" ? "failed" : "pending";
        return entry("disp", r.dispatch_id, r.at_key, r.at, {
          channel: "email", kind, title: clip(r.subject, 140), status,
          reason: status === "failed" ? readableReason(r.error_message, "email") : "",
          to: [{ raw: r.recipient_email, who: r.recipient_kind === "student" ? "student" : "guardian" }], by: "",
        });
      })).catch(() => []));
    }
  }

  // 5. Alerts sent before they were logged per channel: one row each, without a channel.
  if (!channel && !failedOnly) {
    const at = "e.created_at";
    queries.push(db.query(
      `SELECT e.id, e.kind, e.title, e.recipient_type, e.recipient_id, e.recipient_email, ${at} AS at, ${epochSql(at)} AS at_key
         FROM alert_events e
        WHERE e.organization_id = $1 AND e.student_id = $2 AND e.recipient_type IN ('guardian', 'student')
          AND ($3::timestamptz IS NULL OR ${at} >= $3) AND ($4::timestamptz IS NULL OR ${at} < $4)
          AND ($5::numeric IS NULL OR extract(epoch from ${at}) < $5::numeric)
          AND NOT EXISTS (SELECT 1 FROM delivery_audit_history d
                           WHERE d.organization_id = $1 AND d.student_id = $2 AND d.event_name = '${EVENT}' AND d.metadata->>'ref' = 'alert:' || e.id::text)
        ORDER BY ${at} DESC, e.id DESC
        LIMIT ${take}`,
      [organizationId, studentId, ctx.from || null, ctx.until || null, ctx.before || null]
    ).then((res) => res.rows.map((r) => entry("alert", r.id, r.at_key, r.at, {
      channel: "alert", kind: kindOfAlert(r.kind), title: clip(r.title, 140), status: "sent", reason: "",
      to: [{ raw: r.recipient_email || "", gid: r.recipient_type === "guardian" ? r.recipient_id : null, who: r.recipient_type === "student" ? "student" : "guardian" }], by: "",
    }))).catch(() => []));
  }

  const lists = await Promise.all(queries);
  let merged = lists.flat().filter((e) => !(failedOnly && e.status !== "failed"));
  merged.sort((a, b) => Number(b.key) - Number(a.key) || String(b.src).localeCompare(String(a.src)) || Number(b.id) - Number(a.id));
  const hasMore = merged.length > limit;
  merged = merged.slice(0, limit);

  // Who sent a queued report email (its row has the person's id, not their name): one read for the page.
  const missing = [...new Set(merged.filter((e) => !e.by && e.actorId).map((e) => Number(e.actorId)))];
  if (missing.length) {
    const { rows } = await db.query(
      `SELECT user_id, COALESCE(NULLIF(TRIM(CONCAT(first_name, ' ', last_name)), ''), email) AS name FROM users WHERE organization_id = $1 AND user_id = ANY($2::int[])`,
      [organizationId, missing]
    ).catch(() => ({ rows: [] }));
    const names = new Map(rows.map((r) => [Number(r.user_id), r.name]));
    merged.forEach((e) => { if (!e.by && e.actorId) e.by = names.get(Number(e.actorId)) || ""; });
  }

  // Times are the school's own (utils/schoolTime.js): the controller passes the writers.
  const fmt = ctx.fmt || { full: (v) => new Date(v).toISOString(), day: (v) => String(v).slice(0, 10), time: () => "" };
  const items = merged.map((e) => {
    const who = (e.to || []).map((t) => {
      const raw = String(t.raw || "").trim();
      const name = contacts.nameOf({ gid: t.gid, email: raw.includes("@") ? raw : "", phone: raw.includes("@") ? "" : raw, stored: t.stored, who: t.who });
      return { name, contact: raw ? (ctx.fullContacts ? raw : maskContact(raw)) : "" };
    });
    const { actorId, ...rest } = e;
    return {
      ...rest,
      to: who,
      channelLabel: CHANNEL_LABEL[e.channel] || "Message",
      kindLabel: KIND_LABEL[e.kind] || "Message from the school",
      whenLabel: fmt.full(e.at),
      dayLabel: fmt.day(e.at),
      timeLabel: fmt.time(e.at),
    };
  });
  return { items, hasMore };
}

module.exports = { record, emailOutcome, emailOutcomeMany, read, readableReason, kindOfAlert, EMAIL_REASON, KIND_LABEL, CHANNEL_LABEL, EVENT };
