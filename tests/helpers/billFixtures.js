// Shared set-up for the bill option and installment tests: the local test database (:55432), the
// running local copy (BASE, default http://127.0.0.1:4344, PAYGIRA_FAKE_STRIPE=1), school 63's manager
// and its own students, parents, sessions. `cleanup` removes everything made and restores the settings.
const crypto = require("crypto");

const ORG = 63;
const STAFF = 240; // a manager of school 63
const BASE = process.env.BASE || "http://127.0.0.1:4344";
const url = process.env.DB_CONNECTION_STRING || "";

async function open(label = "Bills") {
  const ctx = { ORG, STAFF, BASE, label, skip: /127\.0\.0\.1:55432|localhost:55432/.test(url) ? false : "needs the local test database (:55432)", made: { students: [], guardians: [], bills: [], sessions: [], requests: [] } };
  if (ctx.skip) return ctx;
  try { const h = await fetch(BASE + "/health"); if (!h.ok) ctx.skip = `no app at ${BASE}`; } catch (_) { ctx.skip = `no app at ${BASE}`; }
  if (ctx.skip) return ctx;
  require("../../utils/shards/features").isOn = () => true; // the features this process calls are on (the running app has its own)
  ctx.db = require("../../config/db");
  const db = ctx.db;
  ctx.tag = () => `Z${label[0]}${Date.now().toString(36)}${Math.floor(Math.random() * 1000)}`;
  const today = new Date().toISOString().slice(0, 10);
  ctx.today = today;
  ctx.plusDays = (n) => { const d = new Date(`${today}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
  const e = (await db.query("SELECT e.enrollment_id, e.school_year_id, e.term_id FROM enrollments e JOIN terms t ON t.term_id = e.term_id WHERE e.organization_id = $1 AND t.current LIMIT 1", [ORG])).rows[0];
  ctx.term = e;
  ctx.pspBefore = (await db.query("SELECT data FROM finance_psp_settings WHERE organization_id = $1", [ORG])).rows[0] || null;

  ctx.session = async (patch) => {
    const sid = crypto.randomBytes(16).toString("hex");
    const sess = { cookie: { originalMaxAge: 86400000, expires: new Date(Date.now() + 86400000).toISOString(), httpOnly: true, path: "/" }, lastActivity: Date.now(), ...patch };
    await db.query("INSERT INTO user_sessions (sid, sess, expire) VALUES ($1, $2, NOW() + INTERVAL '1 day')", [sid, JSON.stringify(sess)]);
    ctx.made.sessions.push(sid);
    const sig = crypto.createHmac("sha256", "throwaway-load-test-secret").update(sid).digest("base64").replace(/=+$/, "");
    return "connect.sid=" + encodeURIComponent(`s:${sid}.${sig}`);
  };
  ctx.staffCookie = async (id = STAFF) => {
    const u = (await db.query("SELECT user_id, first_name, last_name, email, account_type::text AS account_type FROM users WHERE user_id=$1", [id])).rows[0];
    return ctx.session({ userId: id, user: u, userRole: u.account_type, accountType: u.account_type, firstName: u.first_name, lastName: u.last_name, userEmail: u.email, organizationId: ORG });
  };
  ctx.guardianCookie = async (id) => {
    const g = (await db.query("SELECT first_name, last_name FROM guardian_profiles WHERE guardian_id=$1", [id])).rows[0];
    return ctx.session({ guardianId: id, userRole: "Guardian", accountType: "Guardian", firstName: g.first_name, lastName: g.last_name, organizationId: ORG });
  };
  ctx.call = (path, cookie, opts = {}) => fetch(BASE + path, {
    redirect: "manual", ...opts,
    headers: { cookie, "user-agent": "Mozilla/5.0 local-test", origin: BASE, referer: BASE + "/", "sec-fetch-site": "same-origin", accept: "text/html,application/json", ...(opts.headers || {}) },
  });
  ctx.jpost = (path, cookie, body) => ctx.call(path, cookie, { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json", accept: "application/json", "x-requested-with": "XMLHttpRequest" } });
  ctx.jget = (path, cookie) => ctx.call(path, cookie, { headers: { accept: "application/json", "x-requested-with": "XMLHttpRequest" } });
  ctx.bills = "/account/settings/finance/bills-api";

  ctx.student = async (first, { enroll = true } = {}) => {
    const id = (await db.query("INSERT INTO students (organization_id, first_name, last_name) VALUES ($1, $2, 'Opt') RETURNING student_id", [ORG, first])).rows[0].student_id;
    ctx.made.students.push(id);
    if (enroll && ctx.term) await db.query("INSERT INTO enrolled_students (enrollment_id, student_id) VALUES ($1, $2)", [ctx.term.enrollment_id, id]);
    return id;
  };
  ctx.parent = async (first, studentIds) => {
    const email = `${ctx.tag().toLowerCase()}@example.invalid`;
    const id = (await db.query("INSERT INTO guardian_profiles (organization_id, first_name, last_name, email) VALUES ($1, $2, 'Opt', $3) RETURNING guardian_id", [ORG, first, email])).rows[0].guardian_id;
    ctx.made.guardians.push(id);
    await db.query("INSERT INTO guardian_accounts (organization_id, guardian_id, login_email) VALUES ($1, $2, $3)", [ORG, id, email]);
    for (const s of studentIds) await db.query("INSERT INTO guardian_students (guardian_id, student_id) VALUES ($1, $2)", [id, s]);
    return id;
  };
  // A bill made through the New bill panel's own route, as the manager.
  ctx.create = async (cookie, body) => {
    const r = await ctx.jpost(`${ctx.bills}/create`, cookie, { title: `Fees ${ctx.tag()}`, amount: "100", due_date: ctx.plusDays(20), how: "once", applies_to: "students", accepts_card: true, accepts_cash: true, notify_email: false, status: "active", ...body });
    const out = await r.json().catch(() => ({}));
    if (out.id) ctx.made.bills.push(out.id);
    if (out.ids) ctx.made.bills.push(...out.ids);
    return { status: r.status, ...out };
  };
  ctx.rows = async (billId) => (await db.query("SELECT assignment_id, student_id, amount::float8 AS amount, amount_paid::float8 AS paid, late_fee_applied::float8 AS late, status, original_amount::float8 AS original, discount_amount::float8 AS discount FROM finance_bill_assignments WHERE bill_id = $1 ORDER BY student_id", [billId])).rows;
  ctx.bill = async (billId) => (await db.query("SELECT *, amount::float8 AS amount_n, plan_fee::float8 AS plan_fee_n, late_fee_amount::float8 AS late_n FROM finance_bills WHERE bill_id = $1", [billId])).rows[0];
  ctx.psp = async (patch) => db.query(
    `INSERT INTO finance_psp_settings (organization_id, data, updated_at) VALUES ($1, $2::jsonb, NOW())
     ON CONFLICT (organization_id) DO UPDATE SET data = finance_psp_settings.data || $2::jsonb`, [ORG, JSON.stringify(patch)]).then(() => require("../../controllers/financeController")._internal.invalidateFinanceCache(ORG));
  ctx.cleanup = async () => {
    try {
      const ids = ctx.made.students;
      const bills = (await db.query("SELECT DISTINCT bill_id FROM finance_bill_assignments WHERE student_id = ANY($1::int[])", [ids])).rows.map((r) => r.bill_id).concat(ctx.made.bills);
      await db.query("DELETE FROM finance_refunds WHERE student_id = ANY($1::int[])", [ids]).catch(() => {});
      await db.query("DELETE FROM finance_installment_requests WHERE organization_id = $1 AND student_ids && $2::int[]", [ORG, ids]).catch(() => {});
      await db.query("DELETE FROM finance_autopay_charges WHERE student_id = ANY($1::int[])", [ids]).catch(() => {});
      await db.query("DELETE FROM finance_pending_stripe_payments WHERE student_id = ANY($1::int[])", [ids]).catch(() => {});
      await db.query("DELETE FROM notifications WHERE organization_id = $1 AND recipient_type = 'guardian' AND recipient_id = ANY($2::int[])", [ORG, ctx.made.guardians]).catch(() => {});
      await db.query("DELETE FROM notifications WHERE organization_id = $1 AND type = 'installment_request' AND created_at > NOW() - INTERVAL '1 day' AND body LIKE '%Opt%'", [ORG]).catch(() => {});
      await db.query("DELETE FROM finance_payments WHERE student_id = ANY($1::int[])", [ids]);
      await db.query("DELETE FROM finance_assignment_payer WHERE assignment_id IN (SELECT assignment_id FROM finance_bill_assignments WHERE student_id = ANY($1::int[]))", [ids]).catch(() => {});
      await db.query("DELETE FROM finance_bill_assignments WHERE student_id = ANY($1::int[])", [ids]);
      await db.query("DELETE FROM finance_bill_collectors WHERE bill_id = ANY($1::int[])", [bills]).catch(() => {});
      await db.query("DELETE FROM finance_bills WHERE bill_id = ANY($1::int[])", [bills]);
      await db.query("DELETE FROM finance_student_credits WHERE student_id = ANY($1::int[])", [ids]);
      await db.query("DELETE FROM finance_payer_shares WHERE student_id = ANY($1::int[])", [ids]).catch(() => {});
      await db.query("DELETE FROM finance_discount_rules WHERE organization_id = $1 AND kind = 'custom' AND student_ids && $2::int[]", [ORG, ids]).catch(() => {});
      await db.query("DELETE FROM finance_bill_kinds WHERE organization_id = $1 AND name LIKE 'Zk%'", [ORG]).catch(() => {});
      await db.query("DELETE FROM enrolled_students WHERE student_id = ANY($1::int[])", [ids]);
      await db.query("DELETE FROM guardian_students WHERE guardian_id = ANY($1::int[])", [ctx.made.guardians]);
      await db.query("DELETE FROM guardian_accounts WHERE guardian_id = ANY($1::int[])", [ctx.made.guardians]);
      await db.query("DELETE FROM guardian_profiles WHERE guardian_id = ANY($1::int[])", [ctx.made.guardians]);
      await db.query("DELETE FROM students WHERE student_id = ANY($1::int[])", [ids]);
      if (ctx.pspBefore) await db.query("UPDATE finance_psp_settings SET data = $2::jsonb WHERE organization_id = $1", [ORG, JSON.stringify(ctx.pspBefore.data)]);
      else await db.query("DELETE FROM finance_psp_settings WHERE organization_id = $1", [ORG]);
      await db.query("DELETE FROM user_sessions WHERE sid = ANY($1)", [ctx.made.sessions]);
      try { require("../../controllers/financeController")._internal.invalidateFinanceCache(ORG); } catch (_) { /* cache only */ }
    } finally {
      await db.end().catch(() => {});
    }
  };
  return ctx;
}

module.exports = { open, ORG, STAFF, BASE };
