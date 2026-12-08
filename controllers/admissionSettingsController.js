// Admissions > Admission Settings: online admission (open/close, dates, fee)
// and the student form fields (utils/studentFormFields.js).
const db = require("../config/db");
const fields = require("../utils/studentFormFields");
const websiteExtras = require("../utils/websiteExtras");
const contacts = require("../utils/contacts");
const { userHasPermission, PERMISSIONS } = require("../middleware/permissionMiddleware");

function actor(req) {
  const s = req.session || {};
  return {
    userId: s.user?.user_id || s.userId || null,
    userRole: s.userRole || s.user?.account_type || null,
    organizationId: s.organizationId || null,
    accountType: s.accountType || s.user?.account_type || null,
    userEmail: s.user?.email || null,
  };
}

const canManage = (req) => userHasPermission(db, actor(req), PERMISSIONS.SETTINGS_ADMISSIONS).catch(() => false);
// The parents and guardians fields (the contact template) are edited here too: one
// place for everything a school records about its students and their families.
const canEditFamily = (req) => userHasPermission(db, actor(req), PERMISSIONS.EDIT_CONTACT_TEMPLATE).catch(() => false);

// Online admission needs the school website (its Apply Now button).
const hasWebsite = (res) => {
  const features = Array.isArray(res.locals.allowedFeatures) ? res.locals.allowedFeatures : [];
  return features.includes("School Website") || features.includes("SchoolWebsite");
};

function fail(res, err, fallback) {
  if (err instanceof fields.FieldError) return res.status(err.status).json({ success: false, error: err.message });
  console.error(`[AdmissionSettings] ${fallback}:`, err.message);
  return res.status(500).json({ success: false, error: fallback });
}

module.exports = {
  // GET /common/admissionSettings?tab=online|forms|family
  // Online admission and student fields need Admission Settings; the parents and
  // guardians fields need Edit Contact Template. Each person sees the tabs they can use.
  page: async (req, res) => {
    const [canAdmissions, canFamily] = await Promise.all([canManage(req), canEditFamily(req)]);
    if (!canAdmissions && !canFamily) {
      req.flash("error", "You don't have permission to change admission settings.");
      return res.redirect("/common/admissions");
    }
    try {
      const organizationId = Number(req.session.organizationId);
      const website = hasWebsite(res) && canAdmissions;
      const [orgRow, list, familyTemplate] = await Promise.all([
        db.query(
          `SELECT public_registration_enabled, registration_start_date, registration_end_date,
                  public_registration_price, public_registration_currency
             FROM organizations WHERE organization_id = $1`,
          [organizationId]
        ),
        canAdmissions ? fields.listFields(db, organizationId) : [],
        canFamily ? contacts.getTemplate(db, organizationId).catch(() => ({ sections: [], fields: [] })) : null,
      ]);
      const org = orgRow.rows[0] || {};
      // Student files on Add student (student files): required or not, off by default.
      const studentDocs = require("../utils/studentDocuments");
      const filesSettings = canAdmissions ? await studentDocs.settingsFor(db, organizationId) : null;
      // A note box on the online application (student notes): offered only where the feature is on and the school has online admission.
      const studentNotes = require("../utils/studentNotes");
      const noteSettings = canAdmissions && website && studentNotes.featureOn(organizationId) && (await studentNotes.applicationReady(db).catch(() => false)) && (await studentNotes.ready(db).catch(() => false))
        ? await studentNotes.settingsFor(db, organizationId) : null;
      // Application fees are paid online to the school's own account: say whether that is set up.
      const payments = website
        ? await require("../utils/payoutDestination").resolveSchoolPayoutDestination(organizationId, db)
          .then((d) => ({ connected: Boolean(d && d.provider), provider: d && d.provider === "paystack" ? "Paystack" : "Stripe" }))
          .catch(() => ({ connected: false, provider: "Stripe" }))
        : null;
      // Advanced enrolment: the optional questions this school can ask on its application (null: none to offer).
      const askChoices = website && canAdmissions ? await require("../utils/advancedEnrolment").askChoices(db, organizationId).catch(() => null) : null;
      const tabs = [website && "online", canAdmissions && "forms", canFamily && "family"].filter(Boolean);
      const tab = tabs.includes(req.query.tab) ? req.query.tab : tabs[0];
      return res.render("common/admissionSettings", {
        title: "Admission Settings",
        tab,
        canAdmissions,
        canFamily,
        familyTemplate,
        familyBaseFields: contacts.BASE_FIELDS,
        familyFieldTypes: contacts.FIELD_TYPES,
        hasWebsite: website,
        org,
        organizationId,
        registrationStatus: websiteExtras.registrationState(org),
        payments,
        formFields: list,
        askChoices,
        filesSettings: filesSettings && filesSettings.ready ? filesSettings : null,
        noteSettings: noteSettings && noteSettings.ready ? noteSettings : null,
        fieldTypes: fields.FIELD_TYPES,
        standardFields: fields.STANDARD_FIELDS,
        indicatorLabels: fields.INDICATORS.map((i) => i.label),
        // Parent details belong under Parents & guardians (kept once per parent). The student
        // form's Guardian Details part is offered only to schools already using it.
        fieldSections: (canFamily && !list.some((f) => f.section === "guardian"))
          ? Object.fromEntries(Object.entries(fields.SECTIONS).filter(([key]) => key !== "guardian"))
          : fields.SECTIONS,
        messages: req.flash(),
      });
    } catch (err) {
      console.error("[AdmissionSettings] page failed:", err.message);
      req.flash("error", "Could not load admission settings.");
      return res.redirect("/common/admissions");
    }
  },

  // POST /common/admissionSettings/files { requiredOnAdd }: whether Add student asks for a file.
  filesApi: async (req, res) => {
    try {
      if (!(await canManage(req))) return res.status(403).json({ success: false, error: "You don't have permission to change admission settings." });
      const organizationId = Number(req.session.organizationId);
      const studentDocs = require("../utils/studentDocuments");
      const saved = await studentDocs.saveSettings(db, organizationId, { requiredOnAdd: req.body && req.body.requiredOnAdd === true }, actor(req).userId);
      return res.json({ success: true, requiredOnAdd: saved.requiredOnAdd });
    } catch (err) {
      return fail(res, err, "Could not save the setting.");
    }
  },

  // POST /common/admissionSettings/asks { key: "transport" | "portal", on }: which optional questions the online application asks.
  asksApi: async (req, res) => {
    try {
      if (!(await canManage(req))) return res.status(403).json({ success: false, error: "You don't have permission to change admission settings." });
      const organizationId = Number(req.session.organizationId);
      const advanced = require("../utils/advancedEnrolment");
      const choices = await advanced.askChoices(db, organizationId);
      const key = String((req.body && req.body.key) || "");
      if (!choices || !choices.available[key]) return res.status(400).json({ success: false, error: "That question isn't available for your school." });
      const saved = await advanced.saveAsk(db, organizationId, key, req.body.on === true);
      return res.json({ success: true, key, on: Boolean(saved && saved[key]) });
    } catch (err) {
      return fail(res, err, "Could not save the question.");
    }
  },

  // POST /common/admissionSettings/note { onApplication }: whether the online application asks the family for a note.
  noteApi: async (req, res) => {
    try {
      if (!(await canManage(req))) return res.status(403).json({ success: false, error: "You don't have permission to change admission settings." });
      const organizationId = Number(req.session.organizationId);
      const studentNotes = require("../utils/studentNotes");
      if (!studentNotes.featureOn(organizationId)) return res.status(404).json({ success: false, error: "Not available." });
      const saved = await studentNotes.saveSettings(db, organizationId, { onApplication: req.body && req.body.onApplication === true }, actor(req).userId);
      return res.json({ success: true, onApplication: saved.onApplication });
    } catch (err) {
      return fail(res, err, "Could not save the setting.");
    }
  },

  // JSON API behind the Forms tab.
  fieldsApi: (action) => async (req, res) => {
    try {
      if (!(await canManage(req))) return res.status(403).json({ success: false, error: "You don't have permission to change admission settings." });
      const organizationId = Number(req.session.organizationId);
      const id = Number(req.params.id) || null;
      const body = req.body || {};
      if (action === "create") await fields.createField(db, organizationId, body, actor(req).userId);
      if (action === "update") await fields.updateField(db, organizationId, id, body);
      if (action === "status") await fields.setFieldStatus(db, organizationId, id, body.status);
      if (action === "delete") await fields.deleteField(db, organizationId, id);
      if (action === "order") await fields.saveOrder(db, organizationId, body.ids, body.sections);
      if (action === "indicators") await fields.addIndicators(db, organizationId, actor(req).userId);
      return res.json({ success: true, fields: await fields.listFields(db, organizationId) });
    } catch (err) {
      return fail(res, err, "Could not save the form.");
    }
  },
};
