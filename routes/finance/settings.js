"use strict";

// Finance › Settings (feature finance_simple): this page's own actions, mounted under /account/settings by
// routes/financeRoute.js. One save route, one section at a time, answering { success, message }.
// Each section calls the same handler the older pages used and turns its flash message into JSON:
//   methods, office, invoice, autopay, shared, agreements -> POST /finance/psp/general (pspSavePost)
//   fee    -> updatePlatformFeeBearerPost (Billing & Plan's card)   [needs Billing]
//   payout -> updatePayoutPreferencePost (Where parent payments go) [needs Billing]
module.exports = ({ router, isAuthenticated, paygiraPage, PERMISSIONS }) => {
  const db = require("../../config/db");
  const text = (value, max) => String(value == null ? "" : value).trim().slice(0, max);
  const onOff = (value) => (String(value) === "off" ? "off" : "on");

  router.post("/finance/settings/save.json", isAuthenticated, paygiraPage(PERMISSIONS.PAYGIRA_SETTINGS), async (req, res) => {
    const { run } = require("../../utils/paygira/pages/payments");
    const perm = require("../../middleware/permissionMiddleware");
    const organizationId = Number(req.session.organizationId);
    const body = req.body || {};
    const section = String(body.section || "");
    const features = {
      autopay: () => require("../../utils/paygira/autopay").isOn(organizationId),
      shared: () => require("../../utils/paygira/payerShares").isOn(organizationId),
      agreements: () => require("../../utils/paygira/agreements").isOn(organizationId),
    };
    const answer = (out) => res.status(out && out.success ? 200 : 400).json(out || { success: false, message: "That didn’t save." });
    const saveGeneral = (fields) => {
      req.body = fields;
      req.params = { ...(req.params || {}), provider: "general" };
      return run(require("../../controllers/financeController").pspSavePost, req);
    };

    try {
      if (section === "methods") {
        const list = Array.isArray(body.online_methods) ? body.online_methods.map(String) : [];
        return answer(await saveGeneral({ online_methods_shown: "1", online_methods: list }));
      }
      if (section === "office") {
        const fields = {
          bank_name: text(body.bank_name, 120), bank_account_name: text(body.bank_account_name, 120),
          bank_account_number: text(body.bank_account_number, 60), bank_branch: text(body.bank_branch, 120),
        };
        if (body.momo_provider !== undefined) Object.assign(fields, { momo_provider: text(body.momo_provider, 60), momo_number: text(body.momo_number, 40), momo_name: text(body.momo_name, 120) });
        if ((fields.bank_name && !fields.bank_account_number) || (!fields.bank_name && fields.bank_account_number)) {
          return res.status(400).json({ success: false, message: "Add both the bank name and the account number, or leave both empty." });
        }
        return answer(await saveGeneral(fields));
      }
      if (section === "invoice") return answer(await saveGeneral({ invoice_footer: text(body.invoice_footer, 300) }));
      if (section === "autopay") {
        if (!features.autopay()) return res.status(400).json({ success: false, message: "Automatic payments aren’t available yet." });
        // Who must pay automatically while it is required, and for which kinds of bill (utils/paygira/autopay.js).
        const rules = {
          scope: String(body.autopay_scope || "all") === "chosen" ? "chosen" : "all",
          kinds: Array.isArray(body.autopay_kinds) ? body.autopay_kinds.map(String) : [],
          families: String(body.autopay_families || "").split(",").map((x) => Number(x)).filter((n) => Number.isInteger(n) && n > 0),
        };
        if (String(body.autopay) === "required" && rules.scope === "chosen" && !rules.families.length) {
          return res.status(400).json({ success: false, message: "Choose at least one family, or choose every family." });
        }
        return answer(await saveGeneral({ autopay: String(body.autopay || "off"), autopay_rules: rules }));
      }
      if (section === "refunds") {
        if (!(await require("../../utils/paygira/refunds").active(db, organizationId))) return res.status(400).json({ success: false, message: "Refunds aren’t available yet." });
        return answer(await saveGeneral({ refund_notify: onOff(body.value) }));
      }
      if (section === "shared") {
        if (!features.shared()) return res.status(400).json({ success: false, message: "Shared bills aren’t available yet." });
        return answer(await saveGeneral({ shared_bills: onOff(body.value) }));
      }
      if (section === "installments") {
        if (!require("../../utils/paygira/installmentPlans").isOn(organizationId)) return res.status(400).json({ success: false, message: "Installment requests aren’t available yet." });
        const most = Math.max(2, Math.min(12, Math.floor(Number(body.max_parts)) || 6));
        return answer(await saveGeneral({ installment_requests: onOff(body.value) === "on" ? "on" : "off", installment_max_parts: most }));
      }
      if (section === "agreements") {
        if (!features.agreements()) return res.status(400).json({ success: false, message: "Yearly agreements aren’t available yet." });
        return answer(await saveGeneral({ agreements: onOff(body.value) }));
      }
      if (section === "fee" || section === "payout") {
        const allowed = await perm.userHasPermission(db, perm.sessionActor(req), PERMISSIONS.MANAGE_BILLING).catch(() => false);
        if (!allowed) return res.status(403).json({ success: false, message: "Only people with Billing & Plan access can change this." });
        const account = require("../../controllers/accountController");
        if (section === "fee") {
          req.body = { platform_fee_bearer: body.platform_fee_bearer === "school" ? "school" : "parent" };
          const out = await run((rq, rs) => account.updatePlatformFeeBearerPost(rq, rs, db), req);
          return answer(out.message ? { ...out, message: out.success ? "Saved." : out.message } : out);
        }
        req.body = { preference: String(body.preference || "") };
        const out = await run(account.updatePayoutPreferencePost, req);
        return answer(out.success ? { success: true, message: "Saved." } : out);
      }
      return res.status(400).json({ success: false, message: "Unknown setting." });
    } catch (error) {
      console.error("[Finance] settings save", error && error.message);
      return res.status(500).json({ success: false, message: "That didn’t save. Try again." });
    }
  });

  // Discounts (feature finance_discounts): the rules a school keeps in Finance › Settings. Whoever may
  // save PayGira Settings; the school comes from the session, never from the request.
  const discounts = () => require("../../utils/paygira/discounts");
  const discountsReady = async (res, organizationId) => {
    if (!discounts().isOn(organizationId) || !(await discounts().ready(db))) { res.status(404).json({ success: false, message: "Discounts aren’t available yet." }); return false; }
    return true;
  };
  router.post("/finance/discounts/save.json", isAuthenticated, paygiraPage(PERMISSIONS.PAYGIRA_SETTINGS), async (req, res) => {
    const organizationId = Number(req.session.organizationId);
    try {
      if (!(await discountsReady(res, organizationId))) return;
      const me = Number(req.session.userId || (req.session.user && req.session.user.user_id)) || null;
      await discounts().saveRule(db, organizationId, req.body || {}, me);
      return res.json({ success: true, message: "Saved." });
    } catch (error) {
      if (error && error.name === "DiscountError") return res.status(error.status || 400).json({ success: false, message: error.message });
      return fail(res, error, "discount save");
    }
  });
  router.get("/finance/discounts/students.json", isAuthenticated, paygiraPage(PERMISSIONS.PAYGIRA_SETTINGS), async (req, res) => {
    const organizationId = Number(req.session.organizationId);
    try {
      if (!(await discountsReady(res, organizationId))) return;
      const q = String(req.query.q || "").trim().slice(0, 60);
      if (q.length < 2) return res.json({ success: true, students: [] });
      const like = `%${q.replace(/[\\%_]/g, "\\$&")}%`;
      const { activeStudentSql } = require("../../utils/activeStudents");
      const { rows } = await db.query(
        `SELECT s.student_id, s.first_name, s.last_name, c.class_name
           FROM students s LEFT JOIN classes c ON c.class_id = s.class_id
          WHERE s.organization_id = $1 AND ${activeStudentSql("s")}
            AND (s.first_name || ' ' || s.last_name) ILIKE $2
          ORDER BY s.last_name, s.first_name LIMIT 20`,
        [organizationId, like]
      );
      return res.set("Cache-Control", "no-store").json({ success: true, students: rows.map((r) => ({ id: r.student_id, name: [r.first_name, r.last_name].filter(Boolean).join(" "), cls: r.class_name || "" })) });
    } catch (error) { return fail(res, error, "discount students"); }
  });

  // Automatic payments, "required for chosen families": find a parent by name or email (the school comes from the session).
  router.get("/finance/autopay/families.json", isAuthenticated, paygiraPage(PERMISSIONS.PAYGIRA_SETTINGS), async (req, res) => {
    const organizationId = Number(req.session.organizationId);
    try {
      const q = String(req.query.q || "").trim().slice(0, 60);
      if (q.length < 2) return res.json({ success: true, families: [] });
      const like = `%${q.replace(/[\\%_]/g, "\\$&")}%`;
      const { rows } = await db.query(
        `SELECT gp.guardian_id, gp.first_name, gp.last_name,
                (SELECT string_agg(s.first_name, ', ' ORDER BY s.first_name) FROM guardian_students gs JOIN students s ON s.student_id = gs.student_id AND s.organization_id = $1 WHERE gs.guardian_id = gp.guardian_id) AS children
           FROM guardian_profiles gp
          WHERE gp.organization_id = $1 AND EXISTS (SELECT 1 FROM guardian_students g2 WHERE g2.guardian_id = gp.guardian_id)
            AND ((gp.first_name || ' ' || gp.last_name) ILIKE $2 OR COALESCE(gp.email, '') ILIKE $2)
          ORDER BY gp.first_name, gp.last_name LIMIT 20`,
        [organizationId, like]
      );
      return res.set("Cache-Control", "no-store").json({ success: true, families: rows.map((r) => ({ id: r.guardian_id, name: [r.first_name, r.last_name].filter(Boolean).join(" "), children: r.children || "" })) });
    } catch (error) {
      console.error("[Finance] autopay families", error && error.message);
      return res.status(500).json({ success: false, message: "That didn’t load. Try again." });
    }
  });

  // ── The school's Stripe account in a pop-up, and the cards used for payouts (Finance › Settings and
  // Payments › Payouts), without leaving PayGira. Stripe and the cards need Billing & Plan; the cards also
  // open to whoever pays staff and vendors (PayGira Payouts). Connecting or managing Stripe asks for the
  // person's own password once per sign-in (the same check as Billing & Plan, `passwordVerified`).
  const perm = () => require("../../middleware/permissionMiddleware");
  const has = (req, key) => perm().userHasPermission(db, perm().sessionActor(req), key).catch(() => false);
  const billingOnly = async (req, res, next) => ((await has(req, PERMISSIONS.MANAGE_BILLING)) ? next()
    : res.status(403).json({ success: false, message: "Only people with Billing & Plan access can do this." }));
  const cardPeople = async (req, res, next) => ((await has(req, PERMISSIONS.MANAGE_BILLING)) || (await has(req, PERMISSIONS.PAYGIRA_PAYOUTS)) ? next()
    : res.status(403).json({ success: false, message: "Only people with Billing & Plan or Payouts access can change cards." }));
  const account = () => require("../../utils/paygira/stripeAccount");
  const fail = (res, error, what) => {
    if (error && error.status) return res.status(error.status).json({ success: false, message: error.message });
    console.error(`[Finance] ${what}:`, error && error.message);
    const raw = String((error && error.message) || "");
    return res.status(500).json({ success: false, message: /stripe/i.test(raw) && error.type ? raw : "That didn’t work. Try again." });
  };

  router.post("/finance/stripe/session.json", isAuthenticated, billingOnly, async (req, res) => {
    if (!req.session.passwordVerified) return res.status(401).json({ success: false, needsPassword: true, message: "Confirm your password to continue." });
    try {
      const out = await account().session(Number(req.session.organizationId), req.body && req.body.kind === "manage" ? "manage" : "setup");
      res.set("Cache-Control", "no-store").json({ success: true, ...out });
    } catch (error) { fail(res, error, "stripe session"); }
  });
  router.get("/finance/stripe/summary.json", isAuthenticated, paygiraPage(PERMISSIONS.PAYGIRA_SETTINGS), async (req, res) => {
    try { res.set("Cache-Control", "no-store").json({ success: true, ...(await account().summary(Number(req.session.organizationId))) }); }
    catch (error) { res.json({ success: false }); }
  });
  router.get("/finance/stripe/check.json", isAuthenticated, billingOnly, async (req, res) => {
    try { res.set("Cache-Control", "no-store").json({ success: true, ...(await account().check(Number(req.session.organizationId))) }); }
    catch (error) { fail(res, error, "stripe check"); }
  });
  router.post("/finance/stripe/test-payment.json", isAuthenticated, billingOnly, async (req, res) => {
    const { checkRateLimit } = require("../../utils/rateLimiter");
    if (!checkRateLimit(`stripe-test:${req.session.organizationId}`, { max: 5, windowMs: 60 * 60 * 1000 }).allowed) {
      return res.status(429).json({ success: false, message: "That's enough test payments for now. Try again later." });
    }
    try { res.json({ success: true, ...(await account().testPayment(Number(req.session.organizationId))) }); }
    catch (error) { fail(res, error, "stripe test payment"); }
  });

  router.get("/finance/cards.json", isAuthenticated, paygiraPage(PERMISSIONS.PAYGIRA_PAYOUTS, PERMISSIONS.PAYGIRA_SETTINGS), async (req, res) => {
    const orgId = Number(req.session.organizationId);
    try {
      const cards = await require("../../utils/orgChargeCards").getOrgChargeCards(db, orgId);
      const used = (await db.query(
        "SELECT card_id, count(*)::int AS n FROM org_payouts WHERE organization_id = $1 AND status IN ('active','paused') GROUP BY card_id", [orgId]
      ).catch(() => ({ rows: [] }))).rows.reduce((m, r) => { m[r.card_id] = r.n; return m; }, {});
      const profile = (await db.query("SELECT billing_provider FROM organizations WHERE organization_id = $1", [orgId])).rows[0] || {};
      const stripeKey = await require("../../utils/stripeConfig").getActiveStripePublicKey(db).catch(() => "");
      const manage = (await has(req, PERMISSIONS.MANAGE_BILLING)) || (await has(req, PERMISSIONS.PAYGIRA_PAYOUTS));
      res.set("Cache-Control", "no-store").json({
        success: true,
        cards: cards.map((c) => ({
          id: c.id, code: c.authorization_code, brand: String(c.card_type || "card"), last4: String(c.last4 || ""),
          exp: c.exp_month && c.exp_year ? `${String(c.exp_month).padStart(2, "0")}/${String(c.exp_year).slice(-2)}` : "",
          primary: Boolean(c.is_primary), payouts: used[c.id] || 0, stripe: c.provider === "stripe",
        })),
        can: { manage, add: Boolean(manage && stripeKey && String(profile.billing_provider || "stripe") === "stripe") },
        stripeKey: manage ? stripeKey : "",
      });
    } catch (error) { fail(res, error, "cards"); }
  });
  const accountRun = (name) => async (req, res) => {
    const { run } = require("../../utils/paygira/pages/payments");
    const ctl = require("../../controllers/accountController");
    req.forPayouts = true; // cards added here pay staff and vendors (a hub school may add them; its plan is the hub's)
    const out = await run((rq, rs) => ctl[name](rq, rs, db), req);
    res.status(out && out.success ? 200 : 400).json(out || { success: false, message: "That didn’t work." });
  };
  router.post("/finance/cards/setup.json", isAuthenticated, cardPeople, accountRun("createStripeCardSetupIntentPost"));
  router.post("/finance/cards/complete.json", isAuthenticated, cardPeople, accountRun("completeStripeCardSetupPost"));
  router.post("/finance/cards/default.json", isAuthenticated, cardPeople, accountRun("setPrimaryCardPost"));
  // What a card is for (Finance › Settings › Cards): Plan (the card the school's plan is charged to,
  // `is_primary`; one card), Payouts (it may pay staff and vendors) and Backup (tried when the plan's
  // or a payout's card is declined). Each switch saves on its own.
  const cardRow = async (orgId, code) => (await db.query(
    `SELECT id, is_primary, last4,
            COALESCE((to_jsonb(stored_cards)->>'use_for_payouts')::boolean, true) AS payouts,
            COALESCE((to_jsonb(stored_cards)->>'is_backup')::boolean, true) AS backup
       FROM stored_cards WHERE organization_id = $1 AND authorization_code = $2 AND is_active = true`,
    [orgId, code]
  )).rows[0];
  const payoutsOn = async (orgId, cardId) => (await db.query(
    "SELECT count(*)::int AS n FROM org_payouts WHERE organization_id = $1 AND card_id = $2 AND status IN ('active','paused')", [orgId, cardId]
  ).catch(() => ({ rows: [{ n: 0 }] }))).rows[0].n;
  const usesReady = async () => (await db.query(
    "SELECT count(*)::int AS n FROM information_schema.columns WHERE table_name = 'stored_cards' AND column_name IN ('use_for_payouts','is_backup')"
  )).rows[0].n === 2;
  router.post("/finance/cards/use.json", isAuthenticated, cardPeople, async (req, res) => {
    const orgId = Number(req.session.organizationId);
    const body = req.body || {};
    const use = String(body.use || ""), on = body.on === true || body.on === "true";
    try {
      const card = await cardRow(orgId, String(body.authorizationCode || ""));
      if (!card) return res.status(404).json({ success: false, message: "That card wasn’t found." });
      if (use === "plan") {
        if (!on) return res.status(400).json({ success: false, message: "One card always pays the plan. Switch Plan on for another card instead." });
        const { run } = require("../../utils/paygira/pages/payments");
        req.body = { authorizationCode: String(body.authorizationCode) };
        const out = await run((rq, rs) => require("../../controllers/accountController").setPrimaryCardPost(rq, rs, db), req);
        return res.status(out && out.success ? 200 : 400).json(out && out.success ? { success: true, message: "This card now pays the plan." } : out);
      }
      if (use !== "payouts" && use !== "backup") return res.status(400).json({ success: false, message: "Unknown switch." });
      if (!(await usesReady())) return res.status(503).json({ success: false, message: "This switch needs an update Managira hasn't finished yet. Try again later." });
      if (use === "payouts" && !on) {
        const n = await payoutsOn(orgId, card.id);
        if (n) return res.status(400).json({ success: false, message: `${n} payout${n === 1 ? " uses" : "s use"} this card. Choose another card for ${n === 1 ? "it" : "them"} first.` });
      }
      await db.query(`UPDATE stored_cards SET ${use === "payouts" ? "use_for_payouts" : "is_backup"} = $3, updated_at = NOW() WHERE organization_id = $1 AND id = $2`, [orgId, card.id, on]);
      return res.json({ success: true, message: "Saved." });
    } catch (error) { return fail(res, error, "card use"); }
  });
  // The cards chosen for each job (the same order and rules as Settings › Cards): the first card with
  // Payouts on pays staff and vendors, the primary card pays the plan, the first other card with Backup on
  // is tried when one is declined.
  async function rolesOf(orgId) {
    const cards = await require("../../utils/orgChargeCards").getOrgChargeCards(db, orgId);
    const plan = cards.find((c) => c.is_primary) || null;
    const pay = cards.find((c) => c.use_for_payouts) || null;
    const backup = cards.find((c) => c.is_backup && c !== plan && c !== pay) || null;
    return { cards, plan, pay, backup };
  }
  // POST { role: payouts | plan | backup, authorizationCode ('' = no backup) }: one card per job.
  router.post("/finance/cards/role.json", isAuthenticated, cardPeople, async (req, res) => {
    const orgId = Number(req.session.organizationId);
    const body = req.body || {};
    const role = String(body.role || ""), code = String(body.authorizationCode || "");
    const balance = require("../../utils/paygira/stripeBalance");
    const forget = () => { try { require("../../controllers/financeController")._internal.invalidateFinanceCache(orgId); } catch (_) {} };
    try {
      // The school's Stripe balance does this job: the cards stop doing it.
      if (code === "stripe") {
        if (!balance.JOBS.includes(role)) return res.status(400).json({ success: false, message: "Unknown choice." });
        if (!(await balance.accountOf(orgId))) return res.status(400).json({ success: false, message: "Connect Stripe first." });
        await balance.setJob(orgId, role, true);
        if (role === "payouts" && (await usesReady())) await db.query("UPDATE stored_cards SET use_for_payouts = false WHERE organization_id = $1", [orgId]);
        if (role === "backup" && (await usesReady())) await db.query("UPDATE stored_cards SET is_backup = false WHERE organization_id = $1", [orgId]);
        forget();
        return res.json({ success: true, message: "Saved. Your Stripe balance does this now." });
      }
      // A card (or no backup) does this job: the Stripe balance stops doing it.
      if (balance.JOBS.includes(role)) { await balance.setJob(orgId, role, false); forget(); }
      const card = code ? await cardRow(orgId, code) : null;
      if (code && !card) return res.status(404).json({ success: false, message: "That card wasn’t found." });
      if (role === "plan") {
        if (!card) return res.status(400).json({ success: false, message: "Choose a card for the plan." });
        const { run } = require("../../utils/paygira/pages/payments");
        req.body = { authorizationCode: code };
        const out = await run((rq, rs) => require("../../controllers/accountController").setPrimaryCardPost(rq, rs, db), req);
        return res.status(out && out.success ? 200 : 400).json(out && out.success ? { success: true, message: "Saved." } : out);
      }
      if (role !== "payouts" && role !== "backup") return res.status(400).json({ success: false, message: "Unknown choice." });
      if (!(await usesReady())) return res.status(503).json({ success: false, message: "This needs an update Managira hasn't finished yet. Try again later." });
      if (role === "payouts") {
        if (!card) return res.status(400).json({ success: false, message: "Choose a card for payouts." });
        await db.query("UPDATE stored_cards SET use_for_payouts = (id = $2), updated_at = NOW() WHERE organization_id = $1 AND is_active = true", [orgId, card.id]);
        // Every payout is paid by the chosen card.
        const moved = (await db.query("UPDATE org_payouts SET card_id = $2, updated_at = NOW() WHERE organization_id = $1 AND card_id <> $2 AND status IN ('active','paused')", [orgId, card.id]).catch(() => ({ rowCount: 0 }))).rowCount;
        return res.json({ success: true, message: moved ? `Saved. ${moved} payout${moved === 1 ? " now uses" : "s now use"} this card.` : "Saved." });
      }
      await db.query("UPDATE stored_cards SET is_backup = ($2::int IS NOT NULL AND id = $2), updated_at = NOW() WHERE organization_id = $1 AND is_active = true", [orgId, card ? card.id : null]);
      return res.json({ success: true, message: "Saved." });
    } catch (error) { return fail(res, error, "card role"); }
  });

  router.post("/finance/cards/name.json", isAuthenticated, cardPeople, async (req, res) => {
    const orgId = Number(req.session.organizationId);
    const name = String((req.body || {}).name || "").replace(/\s+/g, " ").trim().slice(0, 40);
    const r = await db.query("UPDATE stored_cards SET display_name = $3, updated_at = NOW() WHERE organization_id = $1 AND authorization_code = $2 AND is_active = true",
      [orgId, String((req.body || {}).authorizationCode || ""), name || null]).catch(() => ({ rowCount: 0 }));
    return r.rowCount ? res.json({ success: true, message: "Saved." }) : res.status(404).json({ success: false, message: "That card wasn’t found." });
  });

  // A card is removed only when nothing is switched on for it and no payout uses it.
  router.post("/finance/cards/remove.json", isAuthenticated, cardPeople, async (req, res) => {
    const orgId = Number(req.session.organizationId);
    const code = String((req.body || {}).authorizationCode || "");
    const gone = (await db.query("SELECT id FROM stored_cards WHERE organization_id = $1 AND authorization_code = $2 AND is_active = true", [orgId, code])).rows[0];
    if (!gone) return res.status(404).json({ success: false, message: "That card wasn’t found." });
    const uses = await cardRow(orgId, code);
    // A school in a hub has no plan card of its own (its hub pays the plan).
    const hubSchool = (await db.query("SELECT (is_hub_member AND hub_id IS NOT NULL) AS hub FROM organizations WHERE organization_id = $1", [orgId])).rows[0]?.hub === true;
    const roles = await rolesOf(orgId);
    if (uses && [roles.pay, hubSchool ? null : roles.plan, roles.backup].some((c) => c && Number(c.id) === Number(gone.id))) {
      return res.status(400).json({ success: false, message: "This card is in use. Choose another card above first." });
    }
    if (await payoutsOn(orgId, gone.id)) return res.status(400).json({ success: false, message: "A payout still uses this card. Choose another card for it first." });
    const { run } = require("../../utils/paygira/pages/payments");
    const out = await run((rq, rs) => require("../../controllers/accountController").removeCardPost(rq, rs, db), req);
    if (!out || !out.success) return res.status(400).json(out || { success: false, message: "That card wasn’t removed." });
    const next = (await db.query("SELECT id FROM stored_cards WHERE organization_id = $1 AND is_active = true ORDER BY is_primary DESC, id LIMIT 1", [orgId])).rows[0];
    let moved = 0;
    if (next) {
      moved = (await db.query("UPDATE org_payouts SET card_id = $3, updated_at = now() WHERE organization_id = $1 AND card_id = $2 AND status IN ('active','paused')", [orgId, gone.id, next.id]).catch(() => ({ rowCount: 0 }))).rowCount;
    }
    res.json({ success: true, message: moved ? `Card removed. ${moved} payout${moved === 1 ? "" : "s"} now use${moved === 1 ? "s" : ""} the default card.` : "Card removed." });
  });
};
