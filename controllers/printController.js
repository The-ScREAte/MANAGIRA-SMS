const { BoundedMap } = require("../utils/boundedMap");
const {
  PutObjectCommand,
  DeleteObjectCommand,
} = require("@aws-sdk/client-s3");
const { s3Client } = require("../config/s3");
const db = require("../config/db");
const { isEmbeddedRequest } = require("../utils/embeddedMode");
const reportTemplate = require("../utils/reportTemplate");
const bcrypt = require("../utils/passwordHashing");
const {
  renderReportCardsPdf,
  renderReportCardsPerStudent,
  renderMeritSheetPdf,
  storePdf,
  safeFileSegment,
  sessionCookieFromHeader,
} = require("../utils/pdfService");
const { sendEmailInBackground, renderCleanEmail, escapeHtml } = require("../utils/emailHelper");
const { getOrganizationWebsiteInfo } = require("../utils/schoolWebsiteAccess");
const { buildStudentDisplayId, getOrganizationStudentIdSettings } = require("../utils/studentIdDisplay");
const { formatDisplayDate, formatDisplayName } = require("../utils/organizationDisplayPreferences");
const { parseMeritSheetColumns, meritSheetColumnFlags, buildMeritSheetData } = require("../utils/meritSheetData");
const notificationService = require("../utils/notificationService");
const { isEmailEnabledForRecipient } = require("../utils/emailPreferences");
const {
  getWhatsappIntegrationStatus,
  getWhatsappMessagingCredentials,
  getWhatsappRegistrationPinFromEnv,
  ensureWhatsappCloudReady,
  sendWhatsappTextMessage,
  sendWhatsappDocumentMessage,
} = require("../utils/whatsappIntegration");
const { getSmsIntegrationStatus, getTenantSmsCredentials, sendSms } = require("../utils/smsIntegration");
const { normalizeWhatsappPhoneNumber } = require("../utils/phoneNumber");
const { ensureStudentContactMethodsSchema } = require("../utils/studentContactMethods");
const { ensureObsoleteSchema, usesOf, inUseMessage, obsoleteSignaturePaths, setSignatureObsolete, signatureStillUsed, wantsJson } = require("../utils/obsolete");
const { REPORT_SIGNATURE_TERM_ID, ensurePersistentReportSignatures } = require("../utils/reportSignature");
const subjectScore = require("../utils/subjectScore");
const reportSnapshots = require("../utils/reportSnapshots");
const { UNIFORM_SUBJECT_SCALING_TERM_ID, normalizeUniformSubjectScaling, calculateUniformSubjectScores } = require("../utils/uniformSubjectScaling");
const termTotals = require("../utils/termTotals");
const reportClassTeachers = require("../utils/reportClassTeachers");
// Lightweight async wrapper to avoid dependency errors
const asyncHandler = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const organizationCache = {};
const CACHE_DURATION = 10 * 60 * 1000; // Cache organization data for 10 minutes
const NodeCache = require("node-cache");
const cache = new NodeCache({ stdTTL: 600 }); // Cache for 10 minutes
const reportCardPostJobs = new BoundedMap(500, { keepUnderPressure: true });
let ensuredDeliveryAuditTable = false;
let lastDeliveryRetentionCleanupAt = 0;

async function ensureDeliveryAuditTable(dbClient) {
  if (ensuredDeliveryAuditTable) return;
  await dbClient.query(`
    CREATE TABLE IF NOT EXISTS delivery_audit_history (
      id SERIAL PRIMARY KEY,
      organization_id INTEGER NOT NULL,
      event_domain VARCHAR(32) NOT NULL,
      event_name VARCHAR(64) NOT NULL,
      class_id INTEGER,
      term_id INTEGER,
      student_id INTEGER,
      student_name VARCHAR(255),
      actor_user_id INTEGER,
      actor_name VARCHAR(255),
      recipient_emails TEXT[],
      status VARCHAR(50),
      batch_id VARCHAR(120),
      pdf_url TEXT,
      notes TEXT,
      metadata JSONB DEFAULT '{}'::jsonb,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )
  `);
  await dbClient.query(
    `CREATE INDEX IF NOT EXISTS idx_delivery_audit_org_created ON delivery_audit_history(organization_id, created_at DESC)`
  );
  await dbClient.query(
    `CREATE INDEX IF NOT EXISTS idx_delivery_audit_domain_event ON delivery_audit_history(organization_id, event_domain, event_name)`
  );
  ensuredDeliveryAuditTable = true;
}

async function cleanupDeliveryHistoryRetention(dbClient) {
  const now = Date.now();
  // Run at most once every 6 hours per process.
  if (now - lastDeliveryRetentionCleanupAt < 6 * 60 * 60 * 1000) return;

  try {
    await dbClient.query(
      `DELETE FROM delivery_audit_history
       WHERE created_at < (CURRENT_TIMESTAMP - INTERVAL '3 months')`
    );
    await dbClient.query(
      `DELETE FROM email_history
       WHERE created_at < (CURRENT_TIMESTAMP - INTERVAL '3 months')`
    );
  } catch (cleanupErr) {
    console.error('[cleanupDeliveryHistoryRetention] Failed:', cleanupErr?.message || cleanupErr);
  } finally {
    lastDeliveryRetentionCleanupAt = now;
  }
}

// Ensure signature metadata columns exist (safe to call multiple times)
let ensuredSignatureMeta = false;
async function ensureSignatureMetaColumns(dbClient) {
  if (ensuredSignatureMeta) return;
  try {
    await dbClient.query(
      "ALTER TABLE report_settings ADD COLUMN IF NOT EXISTS signature_name TEXT"
    );
    await dbClient.query(
      "ALTER TABLE report_settings ADD COLUMN IF NOT EXISTS signature_title TEXT"
    );
    await dbClient.query(
      "ALTER TABLE report_settings ADD COLUMN IF NOT EXISTS display_settings JSONB"
    );
    ensuredSignatureMeta = true;
  } catch (err) {
    console.error("[ensureSignatureMetaColumns] Failed to add columns", err);
  }
}

let ensuredScoreRemarkGradeColumn = false;
async function ensureScoreRemarkGradeColumn(dbClient) {
  if (ensuredScoreRemarkGradeColumn) return;
  try {
    await dbClient.query(
      "ALTER TABLE score_remarks ADD COLUMN IF NOT EXISTS grade_label TEXT"
    );
    ensuredScoreRemarkGradeColumn = true;
  } catch (err) {
    console.error("[ensureScoreRemarkGradeColumn] Failed to add column", err);
  }
}

let ensuredScoreRemarkRangeUniqueConstraint = false;
async function ensureScoreRemarkRangeUniqueConstraint(dbClient) {
  if (ensuredScoreRemarkRangeUniqueConstraint) return;
  try {
    await dbClient.query(`
      WITH ranked AS (
        SELECT
          ctid,
          ROW_NUMBER() OVER (
            PARTITION BY organization_id, class_id, term_id, from_percentage, to_percentage
            ORDER BY id DESC
          ) AS rn
        FROM score_remarks
      )
      DELETE FROM score_remarks s
      USING ranked r
      WHERE s.ctid = r.ctid
        AND r.rn > 1
    `);

    await dbClient.query("ALTER TABLE score_remarks DROP CONSTRAINT IF EXISTS score_remarks_unique");
    await dbClient.query("ALTER TABLE score_remarks DROP CONSTRAINT IF EXISTS unique_organization_class_score");
    await dbClient.query("ALTER TABLE score_remarks DROP CONSTRAINT IF EXISTS unique_score_remark");

    await dbClient.query(`
      DO $$
      BEGIN
        IF NOT EXISTS (
          SELECT 1
          FROM pg_constraint
          WHERE conname = 'score_remarks_unique'
            AND conrelid = 'score_remarks'::regclass
        ) THEN
          ALTER TABLE score_remarks
          ADD CONSTRAINT score_remarks_unique
          UNIQUE (organization_id, class_id, term_id, from_percentage, to_percentage);
        END IF;
      END
      $$;
    `);

    ensuredScoreRemarkRangeUniqueConstraint = true;
  } catch (err) {
    console.error("[ensureScoreRemarkRangeUniqueConstraint] Failed to ensure range-based unique constraint", err);
  }
}

let ensuredScoreRemarkDefaultStateTable = false;
async function ensureScoreRemarkDefaultStateTable(dbClient) {
  if (ensuredScoreRemarkDefaultStateTable) return;
  await dbClient.query(`
    CREATE TABLE IF NOT EXISTS score_remark_default_state (
      organization_id INT NOT NULL,
      class_id INT NOT NULL,
      term_id INT NOT NULL,
      defaults_suppressed BOOLEAN NOT NULL DEFAULT FALSE,
      PRIMARY KEY (organization_id, class_id, term_id)
    )
  `);
  ensuredScoreRemarkDefaultStateTable = true;
}

let ensuredScoreRemarkRuleLockTable = false;
async function ensureScoreRemarkRuleLockTable(dbClient) {
  if (ensuredScoreRemarkRuleLockTable) return;
  await dbClient.query(`
    CREATE TABLE IF NOT EXISTS score_remark_rule_locks (
      organization_id INT NOT NULL,
      class_id INT NOT NULL,
      term_id INT NOT NULL,
      entry_type TEXT NOT NULL,
      from_percentage NUMERIC NOT NULL,
      to_percentage NUMERIC NOT NULL,
      is_locked BOOLEAN NOT NULL DEFAULT FALSE,
      updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (organization_id, class_id, term_id, entry_type, from_percentage, to_percentage),
      CHECK (entry_type IN ('grade', 'remark'))
    )
  `);
  ensuredScoreRemarkRuleLockTable = true;
}

let ensuredStudentReportManualAttendanceColumn = false;
async function ensureStudentReportManualAttendanceColumn(dbClient) {
  if (ensuredStudentReportManualAttendanceColumn) return;
  try {
    await dbClient.query(
      "ALTER TABLE student_reports ADD COLUMN IF NOT EXISTS manual_attendance_present_days INTEGER"
    );
    await dbClient.query(
      "ALTER TABLE student_reports ADD COLUMN IF NOT EXISTS manual_attendance_total_days INTEGER"
    );
    ensuredStudentReportManualAttendanceColumn = true;
  } catch (err) {
    console.error("[ensureStudentReportManualAttendanceColumn] Failed to add column", err);
  }
}

let ensuredClassDashboardLayoutColumns = false;
const CLASS_DASHBOARD_ORDER_SQL = `
  COALESCE(dashboard_sort_order, 2147483647),
  class_name ASC,
  class_id ASC
`;

async function ensureClassDashboardLayoutColumns(dbClient) {
  if (ensuredClassDashboardLayoutColumns) return;
  try {
    await dbClient.query(`
      ALTER TABLE classes
        ADD COLUMN IF NOT EXISTS dashboard_sort_order INTEGER,
        ADD COLUMN IF NOT EXISTS dashboard_break_after BOOLEAN NOT NULL DEFAULT FALSE
    `);

    await dbClient.query(`
      WITH ranked AS (
        SELECT
          class_id,
          ROW_NUMBER() OVER (
            PARTITION BY organization_id
            ORDER BY class_name ASC, class_id ASC
          ) AS sort_order
        FROM classes
      )
      UPDATE classes c
      SET dashboard_sort_order = ranked.sort_order
      FROM ranked
      WHERE c.class_id = ranked.class_id
        AND c.dashboard_sort_order IS NULL
    `);

    ensuredClassDashboardLayoutColumns = true;
  } catch (err) {
    console.error("[ensureClassDashboardLayoutColumns] Failed to ensure dashboard layout columns", err);
  }
}

let ensuredStudentReportPaygiraManualDataColumn = false;
async function ensureStudentReportPaygiraManualDataColumn(dbClient) {
  if (ensuredStudentReportPaygiraManualDataColumn) return;
  try {
    await dbClient.query(
      "ALTER TABLE student_reports ADD COLUMN IF NOT EXISTS paygira_manual_data JSONB"
    );
    ensuredStudentReportPaygiraManualDataColumn = true;
  } catch (err) {
    console.error("[ensureStudentReportPaygiraManualDataColumn] Failed to add column", err);
  }
}

let ensuredStudentReportCustomRemarksColumn = false;
async function ensureStudentReportCustomRemarksColumn(dbClient) {
  if (ensuredStudentReportCustomRemarksColumn) return;
  try {
    await dbClient.query(
      "ALTER TABLE student_reports ADD COLUMN IF NOT EXISTS custom_remarks_json JSONB"
    );
    ensuredStudentReportCustomRemarksColumn = true;
  } catch (err) {
    console.error("[ensureStudentReportCustomRemarksColumn] Failed to add column", err);
  }
}

let ensuredPostedReportCardsTable = false;
async function ensurePostedReportCardsTable(dbClient) {
  if (ensuredPostedReportCardsTable) return;
  try {
    await dbClient.query(`
      CREATE TABLE IF NOT EXISTS posted_report_cards (
        posted_report_card_id SERIAL PRIMARY KEY,
        organization_id INT NOT NULL,
        class_id INT NOT NULL,
        term_id INT NOT NULL,
        school_year_id INT NULL,
        student_id INT NOT NULL,
        pdf_s3_key TEXT NOT NULL,
        pdf_url TEXT NOT NULL,
        posted_by INT NULL,
        posted_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        UNIQUE (organization_id, class_id, term_id, student_id)
      )
    `);
    await dbClient.query(`
      CREATE INDEX IF NOT EXISTS posted_report_cards_student_idx
      ON posted_report_cards (organization_id, student_id, posted_at DESC)
    `);
    ensuredPostedReportCardsTable = true;
  } catch (err) {
    console.error("[ensurePostedReportCardsTable] Failed to ensure table", err);
  }
}

const PROMOTION_BASIS_PERCENTAGE = "percentage";
const PROMOTION_BASIS_TOTAL_SCORE = "total_score";

function normalizePromotionBasis(value) {
  return String(value || "").trim().toLowerCase() === PROMOTION_BASIS_TOTAL_SCORE
    ? PROMOTION_BASIS_TOTAL_SCORE
    : PROMOTION_BASIS_PERCENTAGE;
}

let ensuredStatusSettingsPromotionBasisColumn = false;
async function ensureStatusSettingsPromotionBasisColumn(dbClient) {
  if (ensuredStatusSettingsPromotionBasisColumn) return;
  try {
    await dbClient.query(
      "ALTER TABLE status_settings ADD COLUMN IF NOT EXISTS promotion_basis VARCHAR(30) DEFAULT 'percentage'"
    );
    await dbClient.query(
      "UPDATE status_settings SET promotion_basis = 'percentage' WHERE promotion_basis IS NULL OR TRIM(promotion_basis) = ''"
    );
    ensuredStatusSettingsPromotionBasisColumn = true;
  } catch (err) {
    console.error("[ensureStatusSettingsPromotionBasisColumn] Failed to add column", err);
  }
}

let ensuredReportPaygiraManualOverridesTable = false;
async function ensureReportPaygiraManualOverridesTable(dbClient) {
  if (ensuredReportPaygiraManualOverridesTable) return;
  try {
    await dbClient.query(`
      CREATE TABLE IF NOT EXISTS report_paygira_manual_overrides (
        id SERIAL PRIMARY KEY,
        organization_id INT NOT NULL,
        class_id INT NOT NULL,
        term_id INT NOT NULL,
        student_id INT NULL,
        fields JSONB NOT NULL DEFAULT '[]'::jsonb,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      )
    `);
    await dbClient.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS report_paygira_manual_overrides_class_unique
      ON report_paygira_manual_overrides (organization_id, class_id, term_id)
      WHERE student_id IS NULL
    `);
    await dbClient.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS report_paygira_manual_overrides_student_unique
      ON report_paygira_manual_overrides (organization_id, class_id, term_id, student_id)
      WHERE student_id IS NOT NULL
    `);
    ensuredReportPaygiraManualOverridesTable = true;
  } catch (err) {
    console.error("[ensureReportPaygiraManualOverridesTable] Failed to ensure table", err);
  }
}

function parsePositiveIntArray(value) {
  if (!Array.isArray(value)) return [];
  return [...new Set(value
    .map((entry) => parseInt(entry, 10))
    .filter((entry) => Number.isFinite(entry) && entry > 0))];
}

// Phone numbers for WhatsApp: utils/phoneNumber.js (any country).

// The classroom remark pop-up's list is one choice for the whole school: every class's row gets it,
// and every class of the term has a row holding it.
async function writeClassroomRemarkTypes(db, organizationId, termId, selectedRemarkTypes) {
  await db.query(
    `UPDATE report_settings
     SET display_settings = jsonb_set(
       COALESCE(display_settings, '{}'::jsonb),
       '{sections,classroomRemarkTypes}',
       to_jsonb($2::text[]),
       true
     )
     WHERE organization_id = $1`,
    [organizationId, selectedRemarkTypes]
  );

  // Ensure every class in the selected term has this global value stored.
  await db.query(
    `INSERT INTO report_settings (organization_id, class_id, term_id, display_settings)
     SELECT
       $1,
       c.class_id,
       $2,
       jsonb_build_object(
         'sections',
         jsonb_build_object('classroomRemarkTypes', to_jsonb($3::text[]))
       )
     FROM classes c
     WHERE c.organization_id = $1
     ON CONFLICT (organization_id, class_id, term_id)
     DO UPDATE SET display_settings = jsonb_set(
       COALESCE(report_settings.display_settings, '{}'::jsonb),
       '{sections,classroomRemarkTypes}',
       to_jsonb($3::text[]),
       true
     )`,
    [organizationId, termId, selectedRemarkTypes]
  );
}

function normalizeClassroomRemarkTypes(value) {
  const allowedTypes = ["teacher", "conduct", "interest", "attitude"];
  const incoming = Array.isArray(value)
    ? value
    : (value === undefined || value === null ? [] : [value]);

  const normalized = incoming
    .map((entry) => String(entry || "").trim().toLowerCase())
    .filter((entry) => allowedTypes.includes(entry) || entry.startsWith('custom:'));

  const unique = [...new Set(normalized)];
  return unique.length ? unique : ["teacher"];
}

function readClassroomRemarkTypesFromDisplaySettings(displaySettings) {
  const sections = displaySettings && typeof displaySettings.sections === 'object'
    ? displaySettings.sections
    : {};

  if (!Object.prototype.hasOwnProperty.call(sections, 'classroomRemarkTypes')) {
    return null;
  }

  return normalizeClassroomRemarkTypes(sections.classroomRemarkTypes);
}

function isTeacherOnlyRemarkTypeSet(types) {
  return Array.isArray(types) && types.length === 1 && types[0] === 'teacher';
}

function pickPreferredClassroomRemarkTypes(rows) {
  if (!Array.isArray(rows) || !rows.length) return null;

  const normalizedSets = rows
    .map((row) => readClassroomRemarkTypesFromDisplaySettings(row?.display_settings || {}))
    .filter((types) => Array.isArray(types) && types.length > 0);

  if (!normalizedSets.length) return null;

  const firstNonDefault = normalizedSets.find((types) => !isTeacherOnlyRemarkTypeSet(types));
  return firstNonDefault || normalizedSets[0];
}

async function getOrganizationClassroomRemarkTypes(dbClient, organizationId) {
  const result = await dbClient.query(
    `SELECT display_settings
     FROM report_settings
     WHERE organization_id = $1
       AND jsonb_typeof(display_settings->'sections') = 'object'
       AND (display_settings->'sections' ? 'classroomRemarkTypes')
     ORDER BY setting_id DESC`,
    [organizationId]
  );

  const selectedTypes = pickPreferredClassroomRemarkTypes(result.rows);
  return Array.isArray(selectedTypes) && selectedTypes.length
    ? selectedTypes
    : ["teacher"];
}

let ensuredOrganizationCustomRemarkTypesTable = false;
async function ensureOrganizationCustomRemarkTypesTable(dbClient) {
  if (ensuredOrganizationCustomRemarkTypesTable) return;
  await dbClient.query(`
    CREATE TABLE IF NOT EXISTS organization_custom_remark_types (
      id SERIAL PRIMARY KEY,
      organization_id INT NOT NULL,
      type_key TEXT NOT NULL,
      label TEXT NOT NULL,
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      UNIQUE (organization_id, type_key)
    )
  `);
  ensuredOrganizationCustomRemarkTypesTable = true;
}

let ensuredRemarksCustomTypeSupport = false;
async function ensureRemarksCustomTypeSupport(dbClient) {
  if (ensuredRemarksCustomTypeSupport) return;

  try {
    await dbClient.query(`
      ALTER TABLE remarks
      ALTER COLUMN remark_type TYPE TEXT
    `);

    await dbClient.query(`
      DO $$
      DECLARE
        constraint_name TEXT;
      BEGIN
        SELECT con.conname
        INTO constraint_name
        FROM pg_constraint con
        JOIN pg_class rel ON rel.oid = con.conrelid
        JOIN pg_namespace nsp ON nsp.oid = rel.relnamespace
        WHERE rel.relname = 'remarks'
          AND con.contype = 'c'
          AND pg_get_constraintdef(con.oid) ILIKE '%remark_type%teacher%conduct%interest%attitude%'
        LIMIT 1;

        IF constraint_name IS NOT NULL THEN
          EXECUTE format('ALTER TABLE remarks DROP CONSTRAINT %I', constraint_name);
        END IF;
      END
      $$;
    `);

    await dbClient.query(`
      DO $$
      BEGIN
        IF NOT EXISTS (
          SELECT 1
          FROM pg_constraint
          WHERE conname = 'remarks_remark_type_nonempty_check'
            AND conrelid = 'remarks'::regclass
        ) THEN
          ALTER TABLE remarks
          ADD CONSTRAINT remarks_remark_type_nonempty_check
          CHECK (length(btrim(COALESCE(remark_type, ''))) > 0);
        END IF;
      END
      $$;
    `);

    ensuredRemarksCustomTypeSupport = true;
  } catch (err) {
    console.error('[ensureRemarksCustomTypeSupport] Failed to update remarks.remark_type schema', err);
  }
}

function normalizeCustomRemarkTypeLabel(value) {
  return String(value || "")
    .trim()
    .replace(/\s+/g, " ")
    .slice(0, 60);
}

function buildCustomRemarkTypeKeyFromLabel(label) {
  const slug = String(label || "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
  return slug ? `custom:${slug}` : "";
}

function buildCustomRemarkTypeDisplayLabel(entry) {
  const rawLabel = normalizeCustomRemarkTypeLabel(entry?.label);
  if (rawLabel) return rawLabel;
  const fallbackKey = String(entry?.type_key || "").replace(/^custom:/, "");
  if (!fallbackKey) return "Custom Remarks";
  return fallbackKey
    .split(/[-_\s]+/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
}

async function getOrganizationCustomRemarkTypes(dbClient, organizationId) {
  await ensureOrganizationCustomRemarkTypesTable(dbClient);
  await ensureObsoleteSchema(dbClient);
  const result = await dbClient.query(
    `SELECT type_key, label, obsolete_at
     FROM organization_custom_remark_types
     WHERE organization_id = $1
     ORDER BY LOWER(label) ASC, id ASC`,
    [organizationId]
  );

  return (result.rows || [])
    .map((row) => ({
      type_key: String(row.type_key || "").trim().toLowerCase(),
      label: buildCustomRemarkTypeDisplayLabel(row),
      obsolete: Boolean(row.obsolete_at),
    }))
    .filter((row) => row.type_key.startsWith("custom:") && row.label);
}

// Report Settings › Advanced (feature report_remarks_forms): the Custom editor sections a class
// leaves off its report cards, { "<sectionId>": false }; a section not listed prints.
function normalizeCustomSectionsVisibility(value) {
  const source = value && typeof value === "object" && !Array.isArray(value) ? value : {};
  return Object.fromEntries(Object.entries(source).filter(([id, on]) => /^\d{1,9}$/.test(id) && typeof on === "boolean").slice(0, 500));
}

function normalizeCustomRemarkVisibilityMap(value, customRemarkTypes) {
  const source = value && typeof value === "object" ? value : {};
  const normalized = {};
  (Array.isArray(customRemarkTypes) ? customRemarkTypes : []).forEach((entry) => {
    const typeKey = String(entry?.type_key || "").trim().toLowerCase();
    if (!typeKey) return;
    normalized[typeKey] = source[typeKey] !== false;
  });
  return normalized;
}

async function getScopedTermRecord(dbClient, organizationId, termId) {
  if (!Number.isFinite(Number(termId))) return null;

  const termResult = await dbClient.query(
    `SELECT t.term_id, t.school_year_id, t.term_name, sy.year_label
     FROM terms t
     JOIN school_years sy ON sy.id = t.school_year_id
     WHERE t.term_id = $1 AND t.organization_id = $2 AND sy.organization_id = $2
     LIMIT 1`,
    [termId, organizationId]
  );

  return termResult.rows[0] || null;
}

async function getScopedClassIds(dbClient, organizationId, classIds) {
  const normalizedClassIds = parsePositiveIntArray(classIds);
  if (!normalizedClassIds.length) return [];

  const result = await dbClient.query(
    `SELECT class_id
     FROM classes
     WHERE organization_id = $1 AND class_id = ANY($2::int[])
     ORDER BY class_id ASC`,
    [organizationId, normalizedClassIds]
  );

  return result.rows
    .map((row) => Number(row.class_id))
    .filter((classId) => Number.isFinite(classId) && classId > 0);
}

const { stayedForTermSql } = require("../utils/stayedForTerm");

async function getScopedStudentIdsForClassTerm(dbClient, organizationId, classId, termId, studentIds) {
  const normalizedStudentIds = parsePositiveIntArray(studentIds);
  if (!normalizedStudentIds.length) return [];

  const result = await dbClient.query(
    `SELECT DISTINCT es.student_id
     FROM enrolled_students es
     JOIN enrollments e ON es.enrollment_id = e.enrollment_id
     WHERE es.class_id = $1
       AND e.term_id = $2
       AND e.organization_id = $3
       AND es.student_id = ANY($4::int[])
     ORDER BY es.student_id ASC`,
    [classId, termId, organizationId, normalizedStudentIds]
  );

  return result.rows
    .map((row) => Number(row.student_id))
    .filter((studentId) => Number.isFinite(studentId) && studentId > 0);
}

function normalizePaygiraManualField(field, index, sourceClassId) {
  if (!field || typeof field !== "object") return null;

  const label = String(field.label || "").trim();
  if (!label) return null;

  const keyCandidate = String(field.key || "").trim();
  const key = keyCandidate || label.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "") || `field_${index + 1}`;
  const defaultValueRaw = field.defaultValue;
  const defaultValue = defaultValueRaw === undefined || defaultValueRaw === null ? "" : String(defaultValueRaw).trim();

  const applyToClasses = parsePositiveIntArray(field.applyToClasses);
  if (Number.isFinite(sourceClassId) && sourceClassId > 0 && !applyToClasses.includes(sourceClassId)) {
    applyToClasses.unshift(sourceClassId);
  }

  return {
    key,
    label,
    defaultValue,
    applyToClasses,
  };
}

function normalizePaygiraManualFields(fields, sourceClassId) {
  if (!Array.isArray(fields)) return [];
  return fields
    .map((field, index) => normalizePaygiraManualField(field, index, sourceClassId))
    .filter(Boolean);
}

function normalizePaygiraManualTotal(total, index, allowedFieldKeys = []) {
  if (!total || typeof total !== 'object') return null;

  const label = String(total.label || '').trim();
  if (!label) return null;

  const keyCandidate = String(total.key || '').trim();
  const key = keyCandidate || label.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '') || `total_${index + 1}`;

  const allowedSet = new Set((Array.isArray(allowedFieldKeys) ? allowedFieldKeys : []).map((k) => String(k || '').trim()).filter(Boolean));
  const rawFieldKeys = Array.isArray(total.fieldKeys) ? total.fieldKeys : [];
  const normalizedFieldKeys = [...new Set(
    rawFieldKeys
      .map((k) => String(k || '').trim())
      .filter((k) => k && (allowedSet.size === 0 || allowedSet.has(k)))
  )];

  return {
    key,
    label,
    fieldKeys: normalizedFieldKeys,
    showOnReport: total.showOnReport !== false,
  };
}

function normalizePaygiraManualTotals(totals, allowedFieldKeys = []) {
  if (!Array.isArray(totals)) return [];
  return totals
    .map((total, index) => normalizePaygiraManualTotal(total, index, allowedFieldKeys))
    .filter(Boolean);
}

function buildReportPaygiraManualTotalsRows(fields, totals) {
  const safeFields = Array.isArray(fields) ? fields : [];
  const safeTotals = Array.isArray(totals) ? totals : [];

  const valueByKey = {};
  const labelByKey = {};
  safeFields.forEach((field) => {
    const key = String(field?.key || '').trim();
    if (!key) return;
    labelByKey[key] = String(field?.label || key).trim() || key;
    const numericValue = Number.parseFloat(String(field?.value ?? '').replace(/,/g, ''));
    valueByKey[key] = Number.isFinite(numericValue) ? numericValue : null;
  });

  return safeTotals
    .filter((total) => total && total.showOnReport !== false)
    .map((total) => {
      const selectedKeys = Array.isArray(total.fieldKeys)
        ? total.fieldKeys.map((k) => String(k || '').trim()).filter(Boolean)
        : [];

      const parts = selectedKeys.map((key) => {
        const label = labelByKey[key] || key;
        const value = valueByKey[key];
        return {
          key,
          label,
          value,
          displayValue: Number.isFinite(value) ? String(value) : '-',
        };
      });

      const numericParts = parts.filter((part) => Number.isFinite(part.value));
      const totalValue = numericParts.reduce((sum, part) => sum + Number(part.value || 0), 0);
      const valueDisplay = Number.isFinite(totalValue)
        ? (Number.isInteger(totalValue) ? String(totalValue) : totalValue.toFixed(2))
        : '-';
      const details = parts.length
        ? parts.map((part) => `${part.label}: ${part.displayValue}`).join(' + ')
        : 'No fields selected';

      return {
        key: String(total.key || '').trim(),
        label: String(total.label || '').trim() || 'Total',
        value: valueDisplay,
        details,
        fieldKeys: selectedKeys,
        parts,
      };
    });
}

function normalizeGradePresentationConfig(rawConfig) {
  const safe = rawConfig && typeof rawConfig === 'object' ? rawConfig : {};
  const rawMode = String(safe.mode || '').trim().toLowerCase();
  const mode = (rawMode === 'numbers' || rawMode === 'both') ? rawMode : 'letters';
  const showNumberTotalOnReport = safe.showNumberTotalOnReport === true;
  const rawTotalScoreStrategy = String(safe.totalScoreStrategy || '').trim();
  const mappedLegacySampled = rawTotalScoreStrategy === 'random_selected_subjects';
  const totalScoreStrategy = (
    rawTotalScoreStrategy === 'base_plus_best'
    || rawTotalScoreStrategy === 'base_plus_random'
  )
    ? rawTotalScoreStrategy
    : (mappedLegacySampled ? 'base_plus_best' : 'all_subjects');
  const legacyMappedOtherRaw = Number.parseInt(String(safe.randomSubjectCount ?? safe.otherSubjectCount ?? '').trim(), 10);
  const legacyMappedOtherCount = Number.isFinite(legacyMappedOtherRaw) && legacyMappedOtherRaw >= 0
    ? legacyMappedOtherRaw
    : 2;
  const defaultBaseCount = totalScoreStrategy === 'all_subjects'
    ? 0
    : (mappedLegacySampled ? 0 : 5);
  const defaultOtherCount = totalScoreStrategy === 'all_subjects'
    ? 0
    : (mappedLegacySampled
      ? legacyMappedOtherCount
      : 2);
  const defaultRandomCount = 0;
  const parsedBaseCount = Number.parseInt(String(safe.gradeBaseSubjectCount ?? '').trim(), 10);
  const parsedOtherCount = Number.parseInt(String(safe.otherSubjectCount ?? '').trim(), 10);
  const parsedRandomCount = Number.parseInt(String(safe.randomSubjectCount ?? '').trim(), 10);
  const gradeBaseSubjectCount = Number.isFinite(parsedBaseCount) && parsedBaseCount >= 0
    ? parsedBaseCount
    : defaultBaseCount;
  const otherSubjectCount = Number.isFinite(parsedOtherCount) && parsedOtherCount >= 0
    ? parsedOtherCount
    : defaultOtherCount;
  const randomSubjectCount = Number.isFinite(parsedRandomCount) && parsedRandomCount >= 0
    ? parsedRandomCount
    : defaultRandomCount;
  const coreSubjectIds = Array.isArray(safe.coreSubjectIds)
    ? [...new Set(
      safe.coreSubjectIds
        .map((entry) => parseInt(entry, 10))
        .filter((entry) => Number.isFinite(entry) && entry > 0)
    )]
    : [];
  const randomSubjectIds = Array.isArray(safe.randomSubjectIds)
    ? [...new Set(
      safe.randomSubjectIds
        .map((entry) => parseInt(entry, 10))
        .filter((entry) => Number.isFinite(entry) && entry > 0)
    )]
    : [];
  const rawRandomSelectionMode = String(safe.randomSelectionMode || '').trim().toLowerCase();
  const randomSelectionMode = (rawRandomSelectionMode === 'best' || rawRandomSelectionMode === 'any')
    ? rawRandomSelectionMode
    : 'any';
  const applyToClasses = parsePositiveIntArray(safe.applyToClasses);

  const isBasePlus = totalScoreStrategy === 'base_plus_best' || totalScoreStrategy === 'base_plus_random';
  const isRandomSelected = false;
  const usesCorePool = isBasePlus;
  const usesRandomPool = false;

  return {
    mode,
    showNumberTotalOnReport,
    totalScoreStrategy,
    gradeBaseSubjectCount: isBasePlus ? gradeBaseSubjectCount : 0,
    otherSubjectCount: isBasePlus ? otherSubjectCount : 0,
    randomSubjectCount: isRandomSelected ? randomSubjectCount : 0,
    coreSubjectIds: usesCorePool ? coreSubjectIds : [],
    randomSubjectIds: usesRandomPool ? randomSubjectIds : [],
    randomSelectionMode: isBasePlus ? randomSelectionMode : 'any',
    applyToClasses,
  };
}

function parseGradeLabelParts(label) {
  const text = String(label || '').trim();
  if (!text) return { letters: '', number: null };
  const numberMatch = text.match(/-?\d+(?:\.\d+)?/);
  const number = numberMatch ? Number(numberMatch[0]) : null;
  const letters = text
    .replace(/-?\d+(?:\.\d+)?/g, ' ')
    .replace(/[^A-Za-z]+/g, ' ')
    .trim();
  return {
    letters,
    number: Number.isFinite(number) ? number : null,
  };
}

function formatGradeByPresentation(label, mode) {
  const safeMode = (mode === 'numbers' || mode === 'both') ? mode : 'letters';
  const original = String(label || '').trim();
  const parts = parseGradeLabelParts(original);

  if (safeMode === 'numbers') {
    if (Number.isFinite(parts.number)) return String(parts.number);
    return original || '-';
  }

  if (safeMode === 'both') {
    // Keep custom grade labels exactly as configured in Grade Mapping.
    return original || '-';
  }

  // Letters mode should also display the exact saved label when present.
  return original || '-';
}

function hashStringSeed(value) {
  const input = String(value || '');
  let hash = 2166136261;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

function selectDeterministicRandomValues(values, count, seedToken) {
  const source = Array.isArray(values) ? values.filter((value) => Number.isFinite(Number(value))).map(Number) : [];
  const limit = Number.isFinite(Number(count)) ? Math.max(0, Math.floor(Number(count))) : 0;
  if (!source.length || limit <= 0) return [];

  const shuffled = [...source];
  let seed = hashStringSeed(seedToken);
  for (let i = shuffled.length - 1; i > 0; i -= 1) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    const j = seed % (i + 1);
    [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
  }
  return shuffled.slice(0, Math.min(limit, shuffled.length));
}

function selectScoresByMode(values, count, mode, seedToken) {
  const source = Array.isArray(values) ? values.filter((value) => Number.isFinite(Number(value))).map(Number) : [];
  const limit = Number.isFinite(Number(count)) ? Math.max(0, Math.floor(Number(count))) : 0;
  if (!source.length || limit <= 0) return [];

  if (mode === 'best') {
    // Grade numeric uses lower-is-better semantics (A1 < B2 < C3...),
    // so "best/top" must pick the lowest numeric values.
    return [...source].sort((a, b) => a - b).slice(0, Math.min(limit, source.length));
  }
  if (mode === 'poor') {
    // "poor" is the reverse of best for low-is-better grading.
    return [...source].sort((a, b) => b - a).slice(0, Math.min(limit, source.length));
  }
  return selectDeterministicRandomValues(source, limit, seedToken);
}

function calculateTotalGradeNumericScore(subjectRows, gradePresentation, seedToken = '') {
  const numericRows = (Array.isArray(subjectRows) ? subjectRows : [])
    .map((row, index) => {
      const score = Number(row?.gradeNumeric);
      const subjectIdRaw = row?.subject_id ?? row?.subjectId;
      const subjectId = Number.parseInt(String(subjectIdRaw ?? '').trim(), 10);
      return {
        rowKey: index,
        score,
        subjectId: Number.isFinite(subjectId) && subjectId > 0 ? subjectId : null,
      };
    })
    .filter((entry) => Number.isFinite(entry.score));
  if (!numericRows.length) return 0;

  const numericScores = numericRows.map((entry) => Number(entry.score));

  const gradeConfig = normalizeGradePresentationConfig(gradePresentation);
  if (gradeConfig.totalScoreStrategy === 'all_subjects') {
    return numericScores.reduce((sum, score) => sum + score, 0);
  }

  if (gradeConfig.totalScoreStrategy === 'random_selected_subjects') {
    const selectedSet = new Set(
      (Array.isArray(gradeConfig.randomSubjectIds) ? gradeConfig.randomSubjectIds : [])
        .map((entry) => Number(entry))
        .filter((entry) => Number.isFinite(entry) && entry > 0)
    );
    const poolRows = selectedSet.size
      ? numericRows.filter((entry) => entry.subjectId && selectedSet.has(entry.subjectId))
      : numericRows;
    const fallbackPoolRows = poolRows.length ? poolRows : numericRows;
    const poolScores = fallbackPoolRows.map((entry) => Number(entry.score));
    const randomCount = Math.min(
      Math.max(0, Number.isFinite(Number(gradeConfig.randomSubjectCount)) ? Number(gradeConfig.randomSubjectCount) : 0),
      poolScores.length
    );
    if (!poolScores.length || randomCount <= 0) return 0;
    const chosenScores = selectScoresByMode(
      poolScores,
      randomCount,
      gradeConfig.randomSelectionMode,
      `${seedToken}:random_selected_subjects`
    );
    return chosenScores.reduce((sum, score) => sum + score, 0);
  }

  const coreSet = new Set(
    (Array.isArray(gradeConfig.coreSubjectIds) ? gradeConfig.coreSubjectIds : [])
      .map((entry) => Number(entry))
      .filter((entry) => Number.isFinite(entry) && entry > 0)
  );
  const configuredCoreRows = coreSet.size
    ? numericRows.filter((entry) => entry.subjectId && coreSet.has(entry.subjectId))
    : numericRows;
  const fallbackCoreRows = configuredCoreRows.length ? configuredCoreRows : numericRows;
  // Lower numeric grade is better, so core ranking should be ascending.
  const rankedRows = [...fallbackCoreRows].sort((a, b) => a.score - b.score);
  const baseCount = Math.min(
    Math.max(0, Number.isFinite(Number(gradeConfig.gradeBaseSubjectCount)) ? Number(gradeConfig.gradeBaseSubjectCount) : 0),
    rankedRows.length
  );
  const baseRows = rankedRows.slice(0, baseCount);
  const baseScores = baseRows.map((entry) => Number(entry.score));
  const hasMappedCoreRows = coreSet.size > 0 && configuredCoreRows.length > 0;
  const usedKeys = new Set(baseRows.map((entry) => entry.rowKey));
  const remainingRows = hasMappedCoreRows
    ? numericRows.filter((entry) => !(entry.subjectId && coreSet.has(entry.subjectId)))
    : numericRows.filter((entry) => !usedKeys.has(entry.rowKey));
  const candidateScores = remainingRows.map((entry) => Number(entry.score));
  const otherCount = Math.min(
    Math.max(0, Number.isFinite(Number(gradeConfig.otherSubjectCount)) ? Number(gradeConfig.otherSubjectCount) : 0),
    candidateScores.length
  );
  const legacyRandom = gradeConfig.totalScoreStrategy === 'base_plus_random';
  const otherSelectionMode = legacyRandom
    ? 'any'
    : (gradeConfig.randomSelectionMode === 'best' || gradeConfig.randomSelectionMode === 'any')
      ? gradeConfig.randomSelectionMode
      : 'any';
  const otherScores = selectScoresByMode(candidateScores, otherCount, otherSelectionMode, `${seedToken}:base_plus`);

  return [...baseScores, ...otherScores].reduce((sum, score) => sum + score, 0);
}

function resolveClosestScoreRemarkRule(percentage, rules) {
  const value = Number(percentage);
  if (!Number.isFinite(value) || !Array.isArray(rules) || rules.length === 0) {
    return null;
  }

  const normalizedRules = rules
    .map((rule) => {
      const rawFrom = rule?.fromPercentage ?? rule?.from_percentage ?? rule?.from;
      const rawTo = rule?.toPercentage ?? rule?.to_percentage ?? rule?.to;
      const from = Number.parseFloat(rawFrom);
      const to = Number.parseFloat(rawTo);
      if (!Number.isFinite(from) || !Number.isFinite(to)) return null;
      return {
        from: Math.min(from, to),
        to: Math.max(from, to),
        rule,
      };
    })
    .filter(Boolean);

  if (normalizedRules.length === 0) return null;

  const inRangeRule = normalizedRules.find((entry) => value >= entry.from && value <= entry.to);
  if (inRangeRule) return inRangeRule.rule;

  // Clamp to nearest boundary for out-of-range values.
  let minRule = normalizedRules[0];
  let maxRule = normalizedRules[0];
  normalizedRules.forEach((entry) => {
    if (entry.from < minRule.from) minRule = entry;
    if (entry.to > maxRule.to) maxRule = entry;
  });

  if (value < minRule.from) return minRule.rule;
  if (value > maxRule.to) return maxRule.rule;

  // For internal gaps, use the closest immediate rule.
  let best = null;
  let bestDistance = Number.POSITIVE_INFINITY;
  normalizedRules.forEach((entry) => {
    // A band above the value counts as farther than any band below it, so a value in a gap between two bands
    // (69.94 between D 60-69 and C 70-79) takes the band below, as 69.99 does on a printed US scale.
    const distance = value < entry.from
      ? entry.from - value + 1000
      : value > entry.to
        ? value - entry.to
        : 0;

    if (distance < bestDistance) {
      best = entry;
      bestDistance = distance;
      return;
    }

    if (distance === bestDistance && best) {
      // Tie-break toward lower band to keep grading conservative.
      if (entry.to < best.to) {
        best = entry;
      }
    }
  });

  return best ? best.rule : null;
}

function normalizeReportPaygiraManualField(field, index) {
  if (!field || typeof field !== "object") return null;
  const label = String(field.label || "").trim();
  if (!label) return null;
  const keyCandidate = String(field.key || "").trim();
  const key = keyCandidate || label.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "") || `field_${index + 1}`;
  const valueRaw = field.value;
  const value = valueRaw === undefined || valueRaw === null ? "" : String(valueRaw);
  const totalKeyRaw = String(field.totalKey || "").trim();
  const totalKey = totalKeyRaw || "";
  return { key, label, value, totalKey };
}

function normalizeReportPaygiraManualFields(fields) {
  if (!Array.isArray(fields)) return [];
  return fields
    .map((field, index) => normalizeReportPaygiraManualField(field, index))
    .filter(Boolean);
}

function getDefaultGradeLabel(percentage) {
  const value = Number(percentage);
  if (!Number.isFinite(value)) return "-";
  if (value >= 90) return "A";
  if (value >= 80) return "B";
  if (value >= 70) return "C";
  if (value >= 60) return "D";
  return "F";
}

function resolveGradeLabelFromRule(rule, percentage) {
  const configured = String(rule?.gradeLabel || "").trim();
  if (configured) return configured;
  return getDefaultGradeLabel(percentage);
}

function getDefaultScoreRemark(percentage) {
  const value = Number(percentage);
  if (!Number.isFinite(value)) return "No Remark";
  if (value >= 90) return "Excellent";
  if (value >= 80) return "Very Good";
  if (value >= 70) return "Good";
  if (value >= 60) return "Needs Improvement";
  return "Unsatisfactory";
}

function buildDefaultScoreRemarkRows() {
  const ranges = [
    { from: 90, to: 100 },
    { from: 80, to: 89 },
    { from: 70, to: 79 },
    { from: 60, to: 69 },
    { from: 0, to: 59 },
  ];

  return ranges.map((r) => ({
    from: r.from,
    to: r.to,
    gradeLabel: getDefaultGradeLabel((r.from + r.to) / 2),
    remark: getDefaultScoreRemark((r.from + r.to) / 2),
  }));
}

async function setDefaultsSuppressedState(dbClient, organizationId, classId, termId, suppressed) {
  await ensureScoreRemarkDefaultStateTable(dbClient);
  await dbClient.query(
    `
      INSERT INTO score_remark_default_state (organization_id, class_id, term_id, defaults_suppressed)
      VALUES ($1, $2, $3, $4)
      ON CONFLICT (organization_id, class_id, term_id)
      DO UPDATE SET defaults_suppressed = EXCLUDED.defaults_suppressed
    `,
    [organizationId, classId, termId, suppressed]
  );
}

async function seedDefaultRowsIfEmpty(dbClient, organizationId, classId, termId) {
  const defaults = buildDefaultScoreRemarkRows();
  const existingRows = await getClassScoreRemarksRows(dbClient, organizationId, classId, termId);

  // Only seed defaults for a truly empty class/term configuration.
  // If any row already exists, user has started customizing and we must not
  // auto-create additional defaults that can clash with remark uniqueness.
  if (existingRows.length > 0) {
    return;
  }

  const existingRangeKeys = new Set(
    existingRows.map((row) => `${Number(row.from_percentage)}-${Number(row.to_percentage)}`)
  );

  for (const row of defaults) {
    const rangeKey = `${Number(row.from)}-${Number(row.to)}`;
    if (existingRangeKeys.has(rangeKey)) {
      continue;
    }

    // Constraint-independent upsert by exact range.
    const existingRangeResult = await dbClient.query(
      `
        SELECT id
        FROM score_remarks
        WHERE organization_id = $1
          AND class_id = $2
          AND term_id = $3
          AND from_percentage = $4
          AND to_percentage = $5
        ORDER BY id DESC
        LIMIT 1
      `,
      [organizationId, classId, termId, row.from, row.to]
    );

    const existingRangeRow = existingRangeResult.rows[0] || null;
    if (existingRangeRow) {
      await dbClient.query(
        `
          UPDATE score_remarks
          SET remark = $1,
              grade_label = $2
          WHERE id = $3
        `,
        [row.remark, row.gradeLabel, existingRangeRow.id]
      );
    } else {
      await dbClient.query(
        `
          INSERT INTO score_remarks (organization_id, class_id, term_id, remark, grade_label, from_percentage, to_percentage)
          VALUES ($1, $2, $3, $4, $5, $6, $7)
          ON CONFLICT DO NOTHING
        `,
        [organizationId, classId, termId, row.remark, row.gradeLabel, row.from, row.to]
      );
    }
  }

  await setDefaultsSuppressedState(dbClient, organizationId, classId, termId, false);
}

function getDefaultRowForRange(fromPct, toPct) {
  return buildDefaultScoreRemarkRows().find(
    (row) => Number(row.from) === Number(fromPct) && Number(row.to) === Number(toPct)
  ) || null;
}

async function getClassScoreRemarksRows(dbClient, organizationId, classId, termId) {
  const rowsResult = await dbClient.query(
    `
      SELECT *
      FROM score_remarks
      WHERE organization_id = $1 AND class_id = $2 AND term_id = $3
      ORDER BY from_percentage ASC, id ASC
    `,
    [organizationId, classId, termId]
  );
  return rowsResult.rows;
}

async function getClassScoreRemarksRowsByClassIds(dbClient, organizationId, classIds, termId) {
  const parsedClassIds = Array.isArray(classIds)
    ? [...new Set(classIds
      .map((classId) => Number(classId))
      .filter((classId) => Number.isInteger(classId) && classId > 0))]
    : [];

  if (!parsedClassIds.length) {
    return {};
  }

  const rowsResult = await dbClient.query(
    `
      SELECT *
      FROM score_remarks
      WHERE organization_id = $1
        AND term_id = $2
        AND class_id = ANY($3::int[])
      ORDER BY class_id ASC, from_percentage ASC, id ASC
    `,
    [organizationId, termId, parsedClassIds]
  );

  const classRowsMap = {};
  parsedClassIds.forEach((classId) => {
    classRowsMap[String(classId)] = [];
  });

  rowsResult.rows.forEach((row) => {
    const classKey = String(row.class_id);
    if (!classRowsMap[classKey]) {
      classRowsMap[classKey] = [];
    }
    classRowsMap[classKey].push(row);
  });

  return classRowsMap;
}

async function getLockedClassesForRule(dbClient, organizationId, termId, entryType, fromPct, toPct, classIds) {
  if (!Array.isArray(classIds) || !classIds.length) return [];
  const parsedFromPct = Number(fromPct);
  const parsedToPct = Number(toPct);
  if (!Number.isFinite(parsedFromPct) || !Number.isFinite(parsedToPct)) return [];

  const parsedClassIds = [...new Set(classIds
    .map((classId) => Number(classId))
    .filter((classId) => Number.isInteger(classId) && classId > 0))];
  if (!parsedClassIds.length) return [];

  const lockedResult = await dbClient.query(
    `
      SELECT l.class_id, c.class_name
      FROM score_remark_rule_locks l
      JOIN classes c
        ON c.class_id = l.class_id
       AND c.organization_id = l.organization_id
      WHERE l.organization_id = $1
        AND l.term_id = $2
        AND l.entry_type = $3
        AND l.from_percentage = $4
        AND l.to_percentage = $5
        AND l.is_locked = TRUE
        AND l.class_id = ANY($6::int[])
      ORDER BY COALESCE(c.dashboard_sort_order, 2147483647), c.class_name ASC, c.class_id ASC
    `,
    [organizationId, termId, entryType, parsedFromPct, parsedToPct, parsedClassIds]
  );

  return lockedResult.rows;
}

// A report card sent outside Managira (a text, WhatsApp): storage is private, so the message
// carries Managira's own short link (/r/<code>), signed when it is opened (utils/shortLink.js).
async function reportCardShortLink(req, organizationId, pdfUrl) {
  if (!pdfUrl) return "";
  const base = process.env.NODE_ENV === "production"
    ? String(process.env.BASE_URL_PRODUCTION || "https://managira.com")
    : `${req.protocol}://${req.get("host")}`;
  return require("../utils/shortLink").createShortLink(db, { targetUrl: pdfUrl, organizationId, baseUrl: base });
}

// Helper functions for S3 actions
async function uploadToS3(key, file) {
  const command = new PutObjectCommand({
    Bucket: process.env.S3_BUCKET_NAME,
    Key: key,
    Body: file.buffer,
    ContentType: file.mimetype,
  });

  try {
    await s3Client.send(command);
    return key;
  } catch (error) {
        throw new Error("Could not upload file to S3.");
  }
}

async function getFromS3(key) {
  try {
    // Return the full URL to the image in S3 (public access assumed)
    return `https://${process.env.S3_BUCKET_NAME}.s3.amazonaws.com/${key}`;
  } catch (error) {
        throw new Error("Could not retrieve image from S3.");
  }
}

// Helper function to get correct ordinal suffix
function getOrdinalSuffix(n) {
  const s = ["th", "st", "nd", "rd"];
  const v = n % 100;
  return s[(v - 20) % 10] || s[v] || s[0];
}

async function deleteFromS3(key) {
  const command = new DeleteObjectCommand({
    Bucket: process.env.S3_BUCKET_NAME,
    Key: key,
  });

  try {
    await s3Client.send(command);
  } catch (error) {
        throw new Error("Could not delete file from S3.");
  }
}

// A whole signature can't be deleted once report cards (or transcripts) print
// it: students in its classes already have scores that term (transcripts:
// the classes have students). It can be made obsolete instead.
async function signatureDeleteBlocker(organizationId, termId, signaturePath) {
  const params = [organizationId, termId, signaturePath];
  const { rows } = Number(termId) === -1
    ? await db.query(
        `SELECT COUNT(DISTINCT s.student_id)::int AS n
           FROM report_settings rs
           JOIN students s ON s.class_id = rs.class_id AND s.organization_id = rs.organization_id
          WHERE rs.organization_id = $1 AND rs.term_id = $2 AND rs.signature_image_path = $3`,
        params
      )
    : Number(termId) === REPORT_SIGNATURE_TERM_ID
      ? await db.query(
          `SELECT COUNT(DISTINCT ar.student_id)::int AS n
             FROM report_settings rs
             JOIN assessment_results ar ON ar.class_id = rs.class_id AND ar.organization_id = rs.organization_id
            WHERE rs.organization_id = $1 AND rs.term_id = $2 AND rs.signature_image_path = $3`,
          params
        )
      : await db.query(
        `SELECT COUNT(DISTINCT ar.student_id)::int AS n
           FROM report_settings rs
           JOIN assessment_results ar ON ar.class_id = rs.class_id AND ar.term_id = rs.term_id AND ar.organization_id = rs.organization_id
          WHERE rs.organization_id = $1 AND rs.term_id = $2 AND rs.signature_image_path = $3`,
        params
      );
  const n = Number(rows[0] && rows[0].n) || 0;
  if (!n) return null;
  const what = Number(termId) === -1 ? "transcripts" : "report cards";
  return `This signature can't be deleted because it is on ${n.toLocaleString("en-US")} student${n === 1 ? "'s" : "s'"} ${what}. ` +
    `Make it obsolete instead: it stays on those ${what} and can't be added to more classes.`;
}

// A signature image is shared: other terms (and transcripts) may still print
// it. The file is only removed once nothing anywhere points at it.
async function deleteSignatureFileIfUnused(organizationId, key) {
  const k = String(key || "");
  if (!k) return false;
  const used = await db.query(
    `SELECT 1 FROM report_settings
      WHERE organization_id = $1 AND (signature_image_path = $2 OR signature_image_path LIKE '%/' || $2)
      LIMIT 1`,
    [organizationId, k]
  );
  if (used.rows.length) return false;
  await deleteFromS3(k);
  return true;
}

// Helper function to fetch and cache organization details
async function getCachedOrganizationDetails(organizationId, db) {
  const cacheKey = `org_${organizationId}`;
  const cachedData = cache.get(cacheKey);
  if (cachedData) {
    return cachedData; // Data is already parsed
  }

  const organizationResult = await db.query(
    `
        SELECT organization_name, organization_address, organization_country, organization_province, organization_phone, email, logo_path, motto
        FROM organizations 
        WHERE organization_id = $1
    `,
    [organizationId]
  );

  const organization = organizationResult.rows[0];
  if (organization) {
    cache.set(cacheKey, organization); // Cache the data
  }

  return organization;
}

const assignScoreRemark = async (percentage, organizationId, db) => {
  const cacheKey = `remark_${organizationId}_${percentage}`;
  const cachedRemark = cache.get(cacheKey);
  if (cachedRemark) {
    return cachedRemark; // Data is already parsed in Node-Cache
  }

  const remarkResult = await db.query(
    `
        SELECT remark FROM score_remarks
        WHERE organization_id = $1
        AND $2::numeric BETWEEN from_percentage AND to_percentage
        LIMIT 1
    `,
    [organizationId, percentage]
  );

  const remark = remarkResult.rows[0]
    ? remarkResult.rows[0].remark
    : "No Remarks";

  cache.set(cacheKey, remark); // Cache the data
  return remark;
};

const printController = (db) => ({
  printStudentReport: async (req, res) => {
    const { classId, termId, studentId } = req.query;
    const isPostingMode = String(req.query.postingMode || '').trim() === '1';
    const organizationId = req.session.organizationId;
    await ensureSignatureMetaColumns(db);
    await ensureScoreRemarkGradeColumn(db);
    await ensureStudentReportManualAttendanceColumn(db);
    await ensureStudentReportPaygiraManualDataColumn(db);
    await ensureStudentReportCustomRemarksColumn(db);
    await ensureStatusSettingsPromotionBasisColumn(db);
    await ensureOrganizationCustomRemarkTypesTable(db);
    // Validate inputs
    if (!organizationId) {
      return res.status(400).send("Organization ID is not set in session.");
    }

    if (!classId || isNaN(classId)) {
      return res.status(400).send("Invalid or missing classId.");
    }

    if (!termId || isNaN(termId)) {
      return res.status(400).send("Invalid or missing termId.");
    }
    await ensurePersistentReportSignatures(db, organizationId);

    const parsedClassId = parseInt(classId, 10);
    const parsedTermId = parseInt(termId, 10);
    const parsedStudentId =
      studentId && !isNaN(studentId) ? parseInt(studentId, 10) : null;
    const parsedStudentIds = parsePositiveIntArray(
      String(req.query?.studentIds || "")
        .split(",")
        .map((id) => id.trim())
        .filter(Boolean)
    );
    const requestedStudentIds = parsedStudentIds.length
      ? parsedStudentIds
      : (parsedStudentId ? [parsedStudentId] : []);
    const studentFilterIds = requestedStudentIds.length ? requestedStudentIds : null;
    // Class positions must be ranked across the whole class, so data is loaded
    // for every student and narrowed to the requested ones only after ranking.
    const classWideFilterIds = null;

    try {
      // Fetch organization details
      const organization = await getCachedOrganizationDetails(
        organizationId,
        db
      );
      if (!organization) {
        return res.status(404).send("Organization not found.");
      }

      const websiteInfo = await getOrganizationWebsiteInfo(db, organizationId);

      const logoUrl = organization.logo_path
        ? await getFromS3(organization.logo_path)
        : null;

      // Fetch class and term details
      const [classResult, termResult, allClassesResult] = await Promise.all([
        db.query(
          "SELECT * FROM classes WHERE class_id = $1 AND organization_id = $2",
          [parsedClassId, organizationId]
        ),
        db.query(
          `SELECT t.term_name, t.start_date, t.end_date, t.school_year_id, sy.year_label
                     FROM terms t
                     JOIN school_years sy ON t.school_year_id = sy.id
                     WHERE t.term_id = $1 AND t.organization_id = $2`,
          [parsedTermId, organizationId]
        ),
        db.query(
          "SELECT class_id, class_name FROM classes WHERE organization_id = $1 ORDER BY class_id ASC",
          [organizationId]
        ),
      ]);

      const classData = classResult.rows[0];
      const term = termResult.rows[0];
      const allClasses = allClassesResult.rows || [];

      if (!classData) {
        return res
          .status(404)
          .send("Class not found for the given class ID and organization ID.");
      }

      if (!term) {
        return res.status(404).send("Term not found for the given term ID.");
      }

      // A term with no promotion settings yet starts from the term before it.
      await require("../utils/promotionSettings").carryForwardQuietly(db, organizationId, parsedTermId);
      await require("../utils/promotionSettings").carryForwardReportSettingsQuietly(db, organizationId, parsedTermId, { defaultScale: buildDefaultScoreRemarkRows() });

      // Fetch status settings
      const statusSettingsResult = await db.query(
        `SELECT cut_off_point, promoted_class, repeated_class, school_reopen_date, activate_promotion, term_end_date, promotion_basis
         FROM status_settings
         WHERE organization_id = $1 AND class_id = $2 AND term_id = $3
         LIMIT 1`,
        [organizationId, parsedClassId, parsedTermId]
      );

      const statusSettings = statusSettingsResult.rows[0] || {};
      const cutOffPoint = statusSettings.cut_off_point || 50;
      const promotionBasis = normalizePromotionBasis(statusSettings.promotion_basis);
      const orgDateDisplayFormat = req.session?.dateDisplayFormat;
      const orgNameDisplayFormat = req.session?.nameDisplayFormat;
      const schoolReopenDate = statusSettings.school_reopen_date
        ? formatDisplayDate(statusSettings.school_reopen_date, orgDateDisplayFormat)
        : "TBA";
      const termEndDate = statusSettings.term_end_date
        ? formatDisplayDate(statusSettings.term_end_date, orgDateDisplayFormat)
        : formatDisplayDate(term.end_date, orgDateDisplayFormat);

      const parsedPromotedClassId = parseInt(statusSettings.promoted_class, 10);
      const parsedRepeatedClassId = parseInt(statusSettings.repeated_class, 10);
      const promotedClassId = Number.isFinite(parsedPromotedClassId) ? parsedPromotedClassId : null;
      const repeatedClassId = Number.isFinite(parsedRepeatedClassId) ? parsedRepeatedClassId : null;

      // Fetch promoted/repeated class names
      const [promotedClassName, repeatedClassName] = await Promise.all([
        promotedClassId
          ? db
              .query("SELECT class_name FROM classes WHERE class_id = $1 AND organization_id = $2", [
                promotedClassId,
                organizationId,
              ])
              .then((res) => res.rows[0]?.class_name || "No Promoted Class")
          : "No Promoted Class",
        repeatedClassId
          ? db
              .query("SELECT class_name FROM classes WHERE class_id = $1 AND organization_id = $2", [
                repeatedClassId,
                organizationId,
              ])
              .then((res) => res.rows[0]?.class_name || "No Repeated Class")
          : "No Repeated Class",
      ]);

      // Fetch saved reports (filtered by selected student IDs if provided)
      const savedReportsQuery = `SELECT student_id, conduct_remarks, attitude_remarks, interest_remarks, teacher_remarks, custom_remarks_json, promotion_status, promotion_class_id, manual_attendance_present_days, manual_attendance_total_days, paygira_manual_data
         FROM student_reports
         WHERE organization_id = $1 AND class_id = $2 AND term_id = $3
           AND (
             $4::int[] IS NULL
             OR array_length($4::int[], 1) IS NULL
             OR student_id = ANY($4::int[])
           )`;

      const savedReportsParams = [organizationId, parsedClassId, parsedTermId, classWideFilterIds];

      const savedReportsResult = await db.query(
        savedReportsQuery,
        savedReportsParams
      );

      const savedReportsMap = Object.fromEntries(
        savedReportsResult.rows.map((report) => [report.student_id, report])
      );

      // Fetch attendance days
      const totalDaysResult = await db.query(
        `SELECT COUNT(*) AS total_days
                 FROM generate_series($1::date, LEAST($2::date, $3::date), '1 day') AS all_dates
                 WHERE EXTRACT(ISODOW FROM all_dates) < 6`,
        [term.start_date, term.end_date, require("../utils/localDate").todayKeyFor(req)]
      );
      const totalDays = totalDaysResult.rows[0]?.total_days || 0;

      const customRemarkTypes = await getOrganizationCustomRemarkTypes(db, organizationId);

      // Fetch students, subjects, remarks, and scores

      const [
        studentsResult,
        classStudentCountResult,
        subjectsResult,
        remarksResult,
        scoreRemarksResult,
        reportSettingsResult,
        attendanceResult,
        indivScoresResult,
        subjectPositionsResult,
        allAssessmentsResult,
        studentIdSettings,
      ] = await Promise.all([
        db.query(
          `SELECT DISTINCT es.student_id, s.custom_student_id, s.first_name, s.last_name, s.image_url, c.class_name
             FROM enrolled_students es
             JOIN students s ON es.student_id = s.student_id
             JOIN enrollments e ON es.enrollment_id = e.enrollment_id
             JOIN classes c ON es.class_id = c.class_id
             WHERE es.class_id = $1 AND e.term_id = $2 AND e.organization_id = $3
               AND e.school_year_id = $5
               AND ${stayedForTermSql("es.student_id", "es.class_id", "$2::int")}
               AND (
                 $4::int[] IS NULL
                 OR array_length($4::int[], 1) IS NULL
                 OR es.student_id = ANY($4::int[])
               )`,
          [parsedClassId, parsedTermId, organizationId, classWideFilterIds, Number(term.school_year_id)]
        ),
        db.query(
          `SELECT COUNT(DISTINCT es.student_id)::int AS total_students
             FROM enrolled_students es
             JOIN enrollments e ON es.enrollment_id = e.enrollment_id
             WHERE es.class_id = $1
               AND e.term_id = $2
               AND e.organization_id = $3
               AND e.school_year_id = $4
               AND ${stayedForTermSql("es.student_id", "es.class_id", "$2::int")}`,
          [parsedClassId, parsedTermId, organizationId, Number(term.school_year_id)]
        ),
        db.query(
          "SELECT subject_id, subject_name FROM subjects WHERE class_id = $1 AND organization_id = $2",
          [parsedClassId, organizationId]
        ),
        db.query(
          "SELECT id, remark, remark_type FROM remarks WHERE organization_id = $1 AND obsolete_at IS NULL",
          [organizationId]
        ),
        db.query(
          `SELECT
             from_percentage AS "fromPercentage",
             to_percentage AS "toPercentage",
             remark,
             grade_label AS "gradeLabel"
           FROM score_remarks
           WHERE organization_id = $1 AND class_id = $2 AND term_id = $3`,
          [organizationId, parsedClassId, parsedTermId]
        ),
        db.query(
          `SELECT
             CASE WHEN persistent.setting_id IS NOT NULL THEN persistent.signature_image_path ELSE current.signature_image_path END AS signature_image_path,
             CASE WHEN persistent.setting_id IS NOT NULL THEN persistent.signature_name ELSE current.signature_name END AS signature_name,
             CASE WHEN persistent.setting_id IS NOT NULL THEN persistent.signature_title ELSE current.signature_title END AS signature_title,
             current.display_settings,
             uniform.display_settings AS persistent_display_settings
           FROM (SELECT 1) seed
           LEFT JOIN report_settings current
             ON current.class_id = $1 AND current.term_id = $2 AND current.organization_id = $3
           LEFT JOIN report_settings persistent
             ON persistent.class_id = $1 AND persistent.term_id = $4 AND persistent.organization_id = $3
           LEFT JOIN report_settings uniform
             ON uniform.class_id = $1 AND uniform.term_id = $5 AND uniform.organization_id = $3`,
          [parsedClassId, parsedTermId, organizationId, REPORT_SIGNATURE_TERM_ID, UNIFORM_SUBJECT_SCALING_TERM_ID]
        ),
        db.query(
          `SELECT student_id, COUNT(*) FILTER (WHERE status = 'Present') AS present_days
             FROM attendance_records
             WHERE class_id = $1 AND term_id = $2 AND organization_id = $3
               AND (
                 $4::int[] IS NULL
                 OR array_length($4::int[], 1) IS NULL
                 OR student_id = ANY($4::int[])
               )
             GROUP BY student_id`,
          [parsedClassId, parsedTermId, organizationId, classWideFilterIds]
        ),
        db.query(
          `SELECT ar.student_id, ar.assessment_id, ar.score, ar.choice_label
             FROM assessment_results ar
             WHERE ar.class_id = $1 AND ar.term_id = $2 AND ar.organization_id = $3
               AND (
                 $4::int[] IS NULL
                 OR array_length($4::int[], 1) IS NULL
                 OR ar.student_id = ANY($4::int[])
               )`,
          [parsedClassId, parsedTermId, organizationId, classWideFilterIds]
        ),
        db.query(
          `SELECT student_id, subject_id, position
             FROM student_term_positions
             WHERE class_id = $1 AND term_id = $2 AND organization_id = $3
               AND (
                 $4::int[] IS NULL
                 OR array_length($4::int[], 1) IS NULL
                 OR student_id = ANY($4::int[])
               )`,
          [parsedClassId, parsedTermId, organizationId, classWideFilterIds]
        ),
        db.query(
          `SELECT assessment_id, subject_id, title, category, max_score, weight, COALESCE(scale_base, 100) AS scale_base,
                  COALESCE(entry_mode, 'score') AS entry_mode, choice_options, ${require("../utils/assessmentEntry").bandsSql("assessments")},
                  ${require("../utils/assessmentSimple").closedSql("")} AS closed
             FROM assessments
             WHERE class_id = $1 AND term_id = $2 AND organization_id = $3
             ORDER BY category, assessment_id`,
          [parsedClassId, parsedTermId, organizationId]
        ),
        getOrganizationStudentIdSettings(db, organizationId),
      ]);

      // --- Build individual score lookup: studentId_assessmentId → score ---
      const indivScoresMap = {};
      const indivChoicesMap = {}; // studentId_assessmentId -> "Yes" (choice assessments)
      indivScoresResult.rows.forEach((row) => {
        // A score that was never entered isn't counted (utils/termTotals.js), as in the gradebook.
        if (!termTotals.isBlank(row.score)) indivScoresMap[`${row.student_id}_${row.assessment_id}`] = parseFloat(row.score);
        if (row.choice_label) indivChoicesMap[`${row.student_id}_${row.assessment_id}`] = row.choice_label;
      });

      // --- Build subject position lookup ---
      const subjectPositionsMap = {};
      subjectPositionsResult.rows.forEach((row) => {
        subjectPositionsMap[`${row.student_id}_${row.subject_id}`] = row.position || null;
      });

      // --- All assessments for this class+term ---
      const allAssessments = allAssessmentsResult.rows;

      // --- Scale base per subject (max scale_base across assessments for that subject) ---
      const scaleBasesMap = {};
      allAssessments.forEach((a) => {
        const cur = scaleBasesMap[a.subject_id] || 0;
        scaleBasesMap[a.subject_id] = Math.max(cur, parseInt(a.scale_base) || 100);
      });

      // --- Build display settings with defaults (undefined or null = ON) ---
      const rawDisplaySettings = reportSettingsResult.rows[0]?.display_settings || {};
      const persistentScaling = reportSettingsResult.rows[0]?.persistent_display_settings?.sections?.uniformSubjectScaling;
      const rawDS = persistentScaling
        ? {
            ...rawDisplaySettings,
            sections: { ...(rawDisplaySettings.sections || {}), uniformSubjectScaling: persistentScaling },
          }
        : rawDisplaySettings;
      const colVis = rawDS.columns || {};
      const secVis = rawDS.sections || {};
      const paygiraBillsRaw = secVis.paygiraBills || {};
      const paygiraAutoRaw = paygiraBillsRaw.auto || {};
      const paygiraMetricsRaw = paygiraAutoRaw.metrics || {};
      const paygiraFutureRaw = paygiraAutoRaw.future || {};
      const paygiraManualRaw = paygiraBillsRaw.manual || {};
      const paygiraManualFieldsRaw = Array.isArray(paygiraManualRaw.fields) ? paygiraManualRaw.fields : [];
      const paygiraManualFields = normalizePaygiraManualFields(paygiraManualFieldsRaw, parsedClassId);
      const paygiraManualTotalsRaw = Array.isArray(paygiraManualRaw.totals) ? paygiraManualRaw.totals : [];
      const paygiraManualTotals = normalizePaygiraManualTotals(paygiraManualTotalsRaw, paygiraManualFields.map((field) => field.key));
      const gradePresentation = normalizeGradePresentationConfig(secVis.gradePresentation);
      const uniformSubjectScaling = normalizeUniformSubjectScaling(secVis.uniformSubjectScaling);
      // What the school takes in Managira: attendance or lunch it doesn't use is never printed (stored choices stay).
      const schoolSvc = await require("../utils/schoolServices").classServices(db, organizationId, parsedClassId);
      const displaySettings = {
        columns: {
          classScore:      colVis.classScore      !== false,
          examsScore:      colVis.examsScore      !== false,
          otherScore:      colVis.otherScore      !== false,
          totalScore:      colVis.totalScore      !== false,
          scaledScore:     colVis.scaledScore     !== false,
          totalPercentage: colVis.totalPercentage !== false,
          grade:           colVis.grade           !== false,
          position:        colVis.position        !== false,
          remarksCol:      colVis.remarksCol      !== false,
        },
        sections: {
          teacherRemarks:  secVis.teacherRemarks  !== false,
          conductRemarks:  secVis.conductRemarks  !== false,
          attitudeRemarks: secVis.attitudeRemarks !== false,
          interestRemarks: secVis.interestRemarks !== false,
          customRemarksVisibility: normalizeCustomRemarkVisibilityMap(secVis.customRemarksVisibility, customRemarkTypes),
          gradeKey:        secVis.gradeKey        !== false,
          gradePresentation,
          uniformSubjectScaling,
          attendance:      secVis.attendance      !== false && schoolSvc.attendance,
          turnOffAutoAttendance: secVis.turnOffAutoAttendance === true && schoolSvc.attendance,
          manualAttendanceOutOf: Number.isFinite(Number(secVis.manualAttendanceOutOf)) && Number(secVis.manualAttendanceOutOf) > 0
            ? Number(secVis.manualAttendanceOutOf)
            : null,
          // How the overall % is worked out: the average of the subjects (each counts the same) or all marks
          // over all marks possible. And whether the Total Score prints with what it's out of ("44 / 60").
          overall: secVis.overall !== false,
          overallScore: secVis.overallScore !== false,
          overallPercent: secVis.overallPercent !== false,
          wrapRawScore: secVis.wrapRawScore === true,
          paygiraBills: {
            enabled: paygiraBillsRaw.enabled === true,
            mode: paygiraBillsRaw.mode === 'manual' ? 'manual' : 'auto',
            auto: {
              scope: paygiraAutoRaw.scope === 'future' ? 'future' : 'past',
              dateFrom: paygiraAutoRaw.dateFrom || '',
              dateTo: paygiraAutoRaw.dateTo || '',
              future: {
                action: paygiraFutureRaw.action === 'custom' ? 'custom' : 'create',
                billName: String(paygiraFutureRaw.billName || '').trim(),
                createLink: '/account/settings/finance',
              },
              metrics: {
                totalPaid: paygiraMetricsRaw.totalPaid !== false,
                defaultArrears: paygiraMetricsRaw.defaultArrears !== false,
                latePayments: paygiraMetricsRaw.latePayments !== false,
                totalBilled: paygiraMetricsRaw.totalBilled !== false,
                totalOutstanding: paygiraMetricsRaw.totalOutstanding !== false,
                lastPaymentDate: paygiraMetricsRaw.lastPaymentDate !== false,
              },
            },
            manual: {
              fields: paygiraManualFields,
              totals: paygiraManualTotals,
            },
          },
          promotion:       secVis.promotion       !== false,
          // Results recorded as a choice (Yes / No ...), listed under the subjects.
          choiceResults:   secVis.choiceResults   !== false,
          // Custom editor sections marked "Show on report cards".
          customSections:  secVis.customSections  !== false,
          // GPA: off until the school turns it on.
          gpa:             secVis.gpa === true,
          // Overall lunch: off until the school turns it on.
          lunch:           secVis.lunch === true && schoolSvc.lunch,
          // Teachers under the report card (utils/reportClassTeachers.js): off until ticked.
          classTeachers:   reportClassTeachers.normalize(secVis.classTeachers),
        },
      };

      // --- Categories and what counts on the card ---
      // A category's switch (Class score, Exam score, Other score) decides only whether that category's own
      // score prints. What counts in a subject's score is every assessment of the term by the school's own
      // weights, except any assessment the school unticked under a category in Report Settings: hiding a
      // category's column never changes the subject score (the gradebook shows the same number).
      const CLASS_CATS  = ['Class Assessment'];
      const EXAMS_CATS  = ['Exams Assessment', 'Exam Assessment'];
      const categoryKeyOf = (assessment) => (CLASS_CATS.includes(assessment.category) ? "class" : EXAMS_CATS.includes(assessment.category) ? "exams" : "other");
      const untickedTitles = {
        class: colVis.classScore_items || {},
        exams: colVis.examsScore_items || {},
        other: colVis.otherScore_items || {},
      };
      // items keyed by title; absent/null = counts, explicit false = left out by the school
      const countedIds = new Set(allAssessments
        .filter((a) => (untickedTitles[categoryKeyOf(a)][a.title] ?? true) !== false)
        .map((a) => a.assessment_id));
      // Other score is a column only for a class and term with an assessment in that category: otherwise every
      // card would print "-" under it. Decided here, at render, never saved (the school's tick stays as it is).
      if (!allAssessments.some((assessment) => categoryKeyOf(assessment) === "other")) displaySettings.columns.otherScore = false;

      const students = studentsResult.rows.map((student) => ({
        ...student,
        display_name:
          formatDisplayName(student, orgNameDisplayFormat) ||
          [student.first_name, student.last_name].filter(Boolean).join(" ").trim(),
        display_student_id: buildStudentDisplayId(student, studentIdSettings),
      }));
      const classStudentCount = Number(classStudentCountResult.rows[0]?.total_students) || 0;
      const allSubjects = subjectsResult.rows;
      const teacherRemarks = remarksResult.rows.filter(
        (r) => r.remark_type === "teacher"
      );
      const conductRemarks = remarksResult.rows.filter(
        (r) => r.remark_type === "conduct"
      );
      const interestRemarks = remarksResult.rows.filter(
        (r) => r.remark_type === "interest"
      );
      const attitudeRemarks = remarksResult.rows.filter(
        (r) => r.remark_type === "attitude"
      );
      const customRemarkOptionsMap = {};
      customRemarkTypes.forEach((entry) => {
        customRemarkOptionsMap[entry.type_key] = remarksResult.rows.filter(
          (row) => String(row.remark_type || "").trim().toLowerCase() === entry.type_key
        );
      });
      const scoreRemarks = scoreRemarksResult.rows;
      const signatureImagePath =
        reportSettingsResult.rows[0]?.signature_image_path;
      const signatureName = reportSettingsResult.rows[0]?.signature_name || null;
      const signatureTitle = reportSettingsResult.rows[0]?.signature_title || null;
      const signatureImageUrl = signatureImagePath
        ? await getFromS3(signatureImagePath)
        : null;

      const attendanceMap = Object.fromEntries(
        attendanceResult.rows.map((record) => [
          record.student_id,
          record.present_days || 0,
        ])
      );
      // Days present before the school moved to Managira this term (data migration,
      // student_attendance_totals) count with the days marked here.
      const importedPresent = await db.query(
        `SELECT student_id, SUM(days_present) AS days FROM student_attendance_totals
          WHERE organization_id = $1 AND term_id = $2 GROUP BY student_id`,
        [organizationId, parsedTermId]
      ).then((r) => r.rows).catch(() => []);
      for (const row of importedPresent) {
        attendanceMap[row.student_id] = Number(attendanceMap[row.student_id] || 0) + Number(row.days || 0);
      }

      // Overall lunch (Report Settings › Advanced): for each student, the
      // term's days with lunch out of the days lunch was taken. One read for the class.
      const lunchMap = new Map();
      if (displaySettings.sections.lunch && students.length) {
        const lunchRows = await db.query(
          `SELECT student_id, COUNT(*) FILTER (WHERE had_lunch)::int AS had, COUNT(*)::int AS taken
             FROM class_lunch
            WHERE organization_id = $1 AND term_id = $2 AND student_id = ANY($3::int[])
            GROUP BY student_id`,
          [organizationId, parsedTermId, students.map((student) => Number(student.student_id))]
        ).then((r) => r.rows).catch(() => []);
        for (const row of lunchRows) lunchMap.set(Number(row.student_id), { days: Number(row.had) || 0, taken: Number(row.taken) || 0 });
      }

      // Teachers under the report card (Report Settings › What prints › Class teachers): the same for every pupil of the class.
      const reportTeacherLines = displaySettings.sections.classTeachers.enabled
        ? reportClassTeachers.linesFor((await reportClassTeachers.forClasses(db, organizationId, [parsedClassId]).catch(() => new Map())).get(parsedClassId), displaySettings.sections.classTeachers)
        : [];

      await ensureReportPaygiraManualOverridesTable(db);
      const studentIds = students.map((student) => Number(student.student_id)).filter((id) => Number.isFinite(id) && id > 0);
      const paygiraOverrideRowsResult = studentIds.length
        ? await db.query(
            `SELECT student_id, fields
             FROM report_paygira_manual_overrides
             WHERE organization_id = $1
               AND class_id = $2
               AND term_id = $3
               AND (student_id IS NULL OR student_id = ANY($4::int[]))`,
            [organizationId, parsedClassId, parsedTermId, studentIds]
          )
        : { rows: [] };
      const classLevelOverrideRow = paygiraOverrideRowsResult.rows.find((row) => row.student_id === null);
      const classLevelOverrideFields = normalizeReportPaygiraManualFields(classLevelOverrideRow?.fields || []);
      const studentLevelOverrideMap = new Map(
        paygiraOverrideRowsResult.rows
          .filter((row) => row.student_id !== null)
          .map((row) => [Number(row.student_id), normalizeReportPaygiraManualFields(row.fields || [])])
      );
      const templatePaygiraRows = (displaySettings.sections.paygiraBills?.manual?.fields || [])
        .map((field, index) => normalizeReportPaygiraManualField({
          key: field.key,
          label: field.label,
          value: field.defaultValue,
        }, index))
        .filter(Boolean);

      // Process students
      const getCategoryScore = (studentId, subjectId, categories) =>
        categories.reduce(
          (total, categoryName) =>
            total +
            parseFloat(scoresMap[`${studentId}_${subjectId}_${categoryName}`] || 0),
          0
        );

      const getSavedPromotionOverride = (savedReport) => {
        const savedStatus = String(savedReport?.promotion_status || "").trim();
        const normalizedStatus = savedStatus === "Promoted" || savedStatus === "Repeated"
          ? savedStatus
          : "";
        if (!normalizedStatus) return null;

        const savedClassIdRaw = Number(savedReport?.promotion_class_id);
        const statusClassId = normalizedStatus === "Promoted" ? Number(promotedClassId) : Number(repeatedClassId);
        const resolvedClassId = Number.isFinite(savedClassIdRaw) && savedClassIdRaw > 0
          ? savedClassIdRaw
          : (Number.isFinite(statusClassId) && statusClassId > 0 ? statusClassId : null);
        const resolvedClassName = normalizedStatus === "Promoted" ? promotedClassName : repeatedClassName;

        return {
          status: normalizedStatus,
          classId: resolvedClassId,
          className: resolvedClassName,
        };
      };

      // Custom editor sections marked "Show on report cards": each student's answers for this
      // term (one read for the class; schools without such a section cost nothing), less those
      // unticked in Report Settings › Advanced. A field that prints as a remark (feature
      // report_remarks_forms) fills that remark below instead of printing under its section.
      const customFormsCard = displaySettings.sections.customSections === false ? { sections: new Map(), remarks: new Map() }
        : await require("../utils/customForms").reportCard(db, organizationId, {
          classId: parsedClassId, termId: parsedTermId, studentIds: students.map((student) => Number(student.student_id)),
          visibility: normalizeCustomSectionsVisibility(secVis.customSectionsVisibility),
        }).catch(() => ({ sections: new Map(), remarks: new Map() }));
      const customSectionsByStudent = customFormsCard.sections;

      // A subject given to particular students (Edit student › Subjects) prints only on their cards: a
      // student who doesn't take it, and has nothing in it, gets no empty row or unticked skills for it.
      // A subject nobody is listed for (schools that don't use per-student subjects) prints for everyone.
      const takersBySubject = await require("../utils/studentSubjects")
        .limitedTakers(db, organizationId, parsedTermId, allSubjects.map((sub) => Number(sub.subject_id)))
        .catch(() => new Map());
      // Subjects whose assessments this term are all Yes / No choices (none scored).
      const choiceOnlySubjects = new Set();
      {
        const kinds = new Map();
        allAssessments.forEach((a) => {
          const id = Number(a.subject_id);
          // A choice whose answers carry points counts in the total, like a score.
          const options = Array.isArray(a.choice_options) ? a.choice_options : [];
          const scored = String(a.entry_mode || "score") !== "choice" || options.some((o) => o && o.points !== null && o.points !== undefined && o.points !== "");
          kinds.set(id, (kinds.get(id) || false) || scored);
        });
        kinds.forEach((hasScored, id) => { if (!hasScored) choiceOnlySubjects.add(id); });
      }
      const takesSubject = (studentId, subjectId) => {
        const set = takersBySubject.get(Number(subjectId));
        return !set || set.has(Number(studentId));
      };

      // GPA, where the school shows it: each subject's level (Honors, AP), what a level adds, and
      // (feature gpa_credits) its credits, so the report card's term GPA is the transcript's.
      const gpaUtil = require("../utils/gpa");
      const gpaContext = displaySettings.sections.gpa
        ? {
            settings: await gpaUtil.settingsFor(db, organizationId),
            levels: await gpaUtil.levelsFor(db, organizationId, { classId: parsedClassId }),
            credits: await gpaUtil.creditsFor(db, organizationId, { classId: parsedClassId }),
          }
        : null;
      students.forEach((student) => {
        const savedReport = savedReportsMap[student.student_id] || {};
        student.customSections = customSectionsByStudent.get(Number(student.student_id)) || [];

        student.conductRemarks = savedReport.conduct_remarks || "";
        student.attitudeRemarks = savedReport.attitude_remarks || "";
        student.interestRemarks = savedReport.interest_remarks || "";
        student.teacherRemarks = savedReport.teacher_remarks || "";
        student.customRemarks = (savedReport.custom_remarks_json && typeof savedReport.custom_remarks_json === 'object')
          ? savedReport.custom_remarks_json
          : {};
        // Remarks collected with the Custom editor print in their usual place (and in layouts'
        // remark fields); a remark its section has no answer for keeps the one saved here.
        // `formRemarks` (row key -> section name) shows them read-only; `savedRemarks` rides along
        // so Save Changes keeps what was saved here.
        const formRemarks = customFormsCard.remarks.get(Number(student.student_id));
        if (formRemarks) {
          student.savedRemarks = {
            teacher: student.teacherRemarks, conduct: student.conductRemarks, interest: student.interestRemarks, attitude: student.attitudeRemarks,
            custom: { ...student.customRemarks },
          };
          student.customRemarks = { ...student.customRemarks };
          student.formRemarks = {};
          Object.entries(formRemarks).forEach(([slot, answer]) => {
            if (slot.startsWith("custom:")) {
              student.customRemarks[slot] = answer.text;
              student.formRemarks[`customRemark_${slot.replace(/[^a-z0-9]+/gi, "_")}`] = answer.section;
            } else {
              student[`${slot}Remarks`] = answer.text;
              student.formRemarks[`${slot}Remarks`] = answer.section;
            }
          });
        }
        student.manualAttendancePresentDays = Number.isFinite(Number(savedReport.manual_attendance_present_days))
          ? Number(savedReport.manual_attendance_present_days)
          : null;
        student.manualAttendanceTotalDays = Number.isFinite(Number(savedReport.manual_attendance_total_days))
          ? Number(savedReport.manual_attendance_total_days)
          : null;
        student.paygiraManualData = (savedReport.paygira_manual_data && typeof savedReport.paygira_manual_data === 'object')
          ? savedReport.paygira_manual_data
          : {};
        const studentSpecificOverride = studentLevelOverrideMap.get(Number(student.student_id));
        if (Array.isArray(studentSpecificOverride) && studentSpecificOverride.length > 0) {
          student.paygiraManualResolvedFields = studentSpecificOverride;
        } else if (classLevelOverrideFields.length > 0) {
          student.paygiraManualResolvedFields = classLevelOverrideFields;
        } else {
          student.paygiraManualResolvedFields = templatePaygiraRows;
        }
        student.paygiraManualTotalsRows = buildReportPaygiraManualTotalsRows(
          student.paygiraManualResolvedFields,
          displaySettings.sections.paygiraBills?.manual?.totals || []
        );

        const gradePresentationSettings = normalizeGradePresentationConfig(displaySettings.sections?.gradePresentation);

        // ✅ NEW: Assign class position to student
        student.positionInClass = student.class_position
          ? `${student.class_position}${getOrdinalSuffix(
              student.class_position
            )} / ${classStudentCount} student${classStudentCount === 1 ? '' : 's'}`
          : "-";

        student.subjects = allSubjects.map((subject) => {
          // The one formula (utils/subjectScore.js), the same the gradebook and the stored totals use: the sum of
          // each assessment's earned / out of x the school's weight, out of the sum of the school's weights (a blank
          // adds 0 and keeps its weight in the total). Only when the school chose "Each subject out of N" is a
          // subject written out of N. Class Score, Exam Score and Other Score are each category's own score, out
          // of that category's own total weight.
          const subjectAssessments = allAssessments.filter((assessment) =>
            assessment.subject_id === subject.subject_id && countedIds.has(assessment.assessment_id));
          const scored = subjectScore.compute({
            assessments: subjectAssessments,
            scoreFor: (assessment) => {
              const key = `${student.student_id}_${assessment.assessment_id}`;
              return Object.prototype.hasOwnProperty.call(indivScoresMap, key) ? indivScoresMap[key] : null;
            },
            base: uniformSubjectScaling.enabled ? uniformSubjectScaling.baseMaxScore : null,
            categoryOf: categoryKeyOf,
            // A blank counts as 0 only after its deadline, and not for a subject this student doesn't take.
            autoZero: takesSubject(student.student_id, subject.subject_id),
          });
          const totalScore = scored.score;
          const filteredMaxScore = scored.maxScore;
          // A category prints "-" until something in it is scored (a blank is not a zero); else its score and its own total.
          // By default a category prints the raw marks earned in it (20 + 20 + 20 + 15 = 75, or 90 on a test out of
          // 100); only "Wrap raw score to 100%" prints the category's own score out of its total weight. Nothing
          // else (subject total, percentage, grade, position, overall) reads these cells.
          const wrapRawScore = displaySettings.sections?.wrapRawScore === true;
          const categoryCell = (key) => {
            const part = scored.categories[key];
            if (!(part && part.hasScores)) return { score: "-", max: part ? Number(termTotals.round2(part.max)) : null };
            return wrapRawScore
              ? { score: termTotals.round2(part.score).toFixed(2), max: Number(termTotals.round2(part.max)) }
              : { score: termTotals.round2(part.rawEarned).toFixed(2), max: Number(termTotals.round2(part.rawMax)) };
          };
          const classCell = categoryCell("class");
          const examsCell = categoryCell("exams");
          const otherCell = categoryCell("other");
          const hasScores = scored.hasScores;

          // Recalculate percentage from enabled max scores
          // Two decimals (halves up) like the gradebook, merit sheet and report builder; the grade follows.
          const totalPercentage = termTotals.percentOf(totalScore, filteredMaxScore) ?? 0;

          // Recalculate grade from score remarks
          const matchingRule = resolveClosestScoreRemarkRule(totalPercentage, scoreRemarks);
          const grade = hasScores
            ? (matchingRule
                ? resolveGradeLabelFromRule(matchingRule, totalPercentage)
                : getDefaultGradeLabel(totalPercentage))
            : "-";
          const gradeMode = gradePresentationSettings.mode;
          const parsedGradeParts = parseGradeLabelParts(grade);
          const gradeDisplay = hasScores ? formatGradeByPresentation(grade, gradeMode) : '-';

          // Recalculate remarks column
          const remarks = hasScores ? (matchingRule ? matchingRule.remark : "-") : "-";

          // "Scaled score" keeps the school's own "Scaled to" number for the subject (100 unless set).
          const scaleBase = scaleBasesMap[subject.subject_id] || 100;
          const scaledScore = hasScores
            ? `${(totalPercentage / 100 * scaleBase).toFixed(2)} / ${scaleBase}` : "-";

          // Subject position (from DB — reflects official full-score ranking)
          const subjectPos = subjectPositionsMap[`${student.student_id}_${subject.subject_id}`];

          return {
            subject_id: subject.subject_id,
            subject_name: subject.subject_name,
            classAssessmentScore: classCell.score,
            examsAssessmentScore: examsCell.score,
            otherAssessmentScore: otherCell.score,
            // What each category is out of (the sum of its own weights), printed beside its score.
            classAssessmentMax: classCell.max,
            examsAssessmentMax: examsCell.max,
            otherAssessmentMax: otherCell.max,
            totalScore: hasScores ? totalScore.toFixed(2) : "-",
            scaledScore,
            totalPercentage: hasScores ? `${totalPercentage.toFixed(2)} %` : "-",
            grade: gradeDisplay,
            gradeRaw: grade,
            gradeNumeric: Number.isFinite(parsedGradeParts.number) ? Number(parsedGradeParts.number) : null,
            remarks,
            position: hasScores && subjectPos
              ? `${subjectPos}${getOrdinalSuffix(subjectPos)}`
              : "-",
            scaledPercent: hasScores ? totalPercentage : null,
            gradedCount: scored.gradedCount,
            eligibleCount: scored.eligibleCount,
            // What the subject is out of: the sum of the school's weights (or the school's chosen total), known
            // before anything is entered.
            maxScore: filteredMaxScore > 0 ? Number(filteredMaxScore.toFixed(2)).toString() : null,
            // The subject's numbers as numbers, for the overall across subjects (utils/subjectScore.js `overall`).
            scoreValue: hasScores ? totalScore : null,
            maxValue: filteredMaxScore,
          };
        });

        // Choice assessments (Yes / No, Pass / Fail ...) and scores that give an answer (bands) for this student.
        const givesAnAnswer = (a) => String(a.entry_mode || "score") === "choice" || require("../utils/assessmentEntry").isBanded(a);
        const subjectNames = new Map(allSubjects.map((sub) => [Number(sub.subject_id), sub.subject_name]));
        // In the order the subjects print (then the gradebook's order within a subject), never by category.
        const subjectOrder = new Map(allSubjects.map((sub, i) => [Number(sub.subject_id), i]));
        const bySubjectOrder = (x, y) => (subjectOrder.get(Number(x.subject_id)) ?? 1e9) - (subjectOrder.get(Number(y.subject_id)) ?? 1e9);
        const orderedAssessments = allAssessments.filter(givesAnAnswer).map((a, i) => ({ a, i })).sort((x, y) => bySubjectOrder(x.a, y.a) || x.i - y.i).map((x) => x.a);
        student.choiceResults = orderedAssessments
          .map((a) => ({
            subject: subjectNames.get(Number(a.subject_id)) || "",
            title: a.title,
            choice: indivChoicesMap[`${student.student_id}_${a.assessment_id}`] || "",
          }))
          .filter((r) => r.choice && r.subject);
        // Every Yes / No assessment of the class, answered or not, in the gradebook's order: a report
        // template's "Please tick" rows ({{choice.title}}, {{choice.mark:Yes}}) list each skill once.
        student.choiceRows = orderedAssessments
          .map((a) => ({
            subject: subjectNames.get(Number(a.subject_id)) || "",
            title: a.title,
            choice: indivChoicesMap[`${student.student_id}_${a.assessment_id}`] || "",
            takes: takesSubject(student.student_id, a.subject_id),
          }))
          .filter((row) => row.takes || row.choice)
          .map(({ takes, ...row }) => row);
        // The same choices on each subject, for report card layouts ({{subject.choice:Practical}}).
        const choicesBySubject = new Map();
        student.choiceResults.forEach((r) => {
          if (!choicesBySubject.has(r.subject)) choicesBySubject.set(r.subject, {});
          choicesBySubject.get(r.subject)[r.title] = r.choice;
        });
        student.subjects.forEach((sub) => { sub.choices = choicesBySubject.get(sub.subject_name) || {}; });
        // Each subject's Yes / No assessments by name, answered or not (a template's {{subject.choice:Final exams=Yes}}).
        const choiceTitlesBySubject = new Map();
        student.choiceRows.forEach((r) => {
          if (!choiceTitlesBySubject.has(r.subject)) choiceTitlesBySubject.set(r.subject, []);
          choiceTitlesBySubject.get(r.subject).push(r.title);
        });
        student.subjects.forEach((sub) => { sub.choiceTitles = choiceTitlesBySubject.get(sub.subject_name) || []; });
        // Only the subjects this student takes (or has marks or answers in) print on their card.
        student.subjects = student.subjects.filter((sub) => takesSubject(student.student_id, sub.subject_id)
          || sub.totalScore !== "-" || Object.keys(sub.choices || {}).length > 0);
        // Templates may tick a Yes / No-only subject in a subject row; the standard score table leaves it out.
        student.templateSubjects = student.subjects.slice();
        student.subjects = student.subjects
          // A subject marked only with Yes / No choices prints its answers in the Yes / No table and a template's
          // "Please tick" rows, not as an empty row of scores.
          // (With that table switched off in Report Settings the subject keeps its row, so none goes missing.)
          .filter((sub) => displaySettings.sections.choiceResults === false || !choiceOnlySubjects.has(Number(sub.subject_id)));
        

        // The overall across subjects (utils/subjectScore.js `overall`): every subject's score over every subject's
        // maximum, scored yet or not (15 subjects each out of 100 make 1,500; other totals add up as they are). A
        // subject with nothing entered adds 0 to the score and its full maximum to what the overall is out of
        // ("0 / 1000" before any score). Class position and promotion follow it.
        const overall = subjectScore.overall(student.subjects.map((sub) => ({
          hasScores: sub.scoreValue !== null && sub.scoreValue !== undefined,
          score: sub.scoreValue,
          max: sub.maxValue,
        })));
        student.overallPossible = Number(overall.possible.toFixed(2));
        student.totalScoreSum = overall.earned;
        student.totalMaxScoreSum = Number(overall.possible.toFixed(2));
        student.overallMethod = overall.possible > 0 ? 'marks' : 'average';
        student.overallSubjectCount = overall.count;
        student.overallPercentage = overall.percent === null ? "0.00" : overall.percent.toFixed(2);
        student.totalGradeNumericScore = Number(
          calculateTotalGradeNumericScore(
            student.subjects,
            gradePresentationSettings,
            `${parsedClassId}:${parsedTermId}:${student.student_id}`
          ).toFixed(2)
        );

        student.attendance = {
          presentDays: attendanceMap[student.student_id] || 0,
          totalDays,
        };
        // Days with lunch out of days taken; null where lunch was never taken this term.
        if (displaySettings.sections.lunch) student.lunch = lunchMap.get(Number(student.student_id)) || null;
        // The term's GPA from the subjects' grade letters (utils/gpa.js): unweighted, and weighted
        // when an Honors or AP subject adds to a pass.
        if (gpaContext) {
          const termGpa = gpaUtil.gpaOf(student.subjects.map((sub) => ({ grade: sub.gradeRaw, level: gpaContext.levels.get(Number(sub.subject_id)) || null, credits: gpaContext.credits.get(Number(sub.subject_id)) })), gpaContext.settings);
          student.gpa = termGpa.unweighted;
          student.gpaWeighted = termGpa.weighted;
        }

        const promotionMetric = promotionBasis === PROMOTION_BASIS_TOTAL_SCORE
          ? Number(student.totalScoreSum || 0)
          : Number.parseFloat(student.overallPercentage) || 0;

        student.promotionClass =
          promotionMetric >= cutOffPoint
            ? promotedClassName
            : repeatedClassName;
        student.promotionStatus =
          promotionMetric >= cutOffPoint ? "Promoted" : "Repeated";
        student.promotionClassId =
          promotionMetric >= cutOffPoint ? promotedClassId : repeatedClassId;

        const savedPromotionOverride = getSavedPromotionOverride(savedReport);
        if (savedPromotionOverride) {
          student.promotionStatus = savedPromotionOverride.status;
          student.promotionClassId = savedPromotionOverride.classId;
          student.promotionClass = savedPromotionOverride.className;
        }
      });

      if (displaySettings.sections.paygiraBills.enabled && displaySettings.sections.paygiraBills.mode === 'auto' && students.length) {
        const paygiraCfg = displaySettings.sections.paygiraBills;
        const metrics = paygiraCfg.auto?.metrics || {};
        const dateFrom = paygiraCfg.auto?.dateFrom || null;
        const dateTo = paygiraCfg.auto?.dateTo || null;
        const studentIds = students.map((s) => Number(s.student_id)).filter((id) => Number.isFinite(id));

        try {
          const paymentsFilterClauses = ["p.organization_id = $1", "p.student_id = ANY($2::int[])"];
          const assignmentsFilterClauses = ["a.organization_id = $1", "a.student_id = ANY($2::int[])", "a.status <> 'cancelled'", "COALESCE(b.status, 'active') <> 'cancelled'"];
          const paymentsParams = [organizationId, studentIds];
          const assignmentsParams = [organizationId, studentIds];

          if (dateFrom) {
            paymentsParams.push(dateFrom);
            paymentsFilterClauses.push(`p.received_at::date >= $${paymentsParams.length}::date`);
            assignmentsParams.push(dateFrom);
            assignmentsFilterClauses.push(`b.due_date >= $${assignmentsParams.length}::date`);
          }
          if (dateTo) {
            paymentsParams.push(dateTo);
            paymentsFilterClauses.push(`p.received_at::date <= $${paymentsParams.length}::date`);
            assignmentsParams.push(dateTo);
            assignmentsFilterClauses.push(`b.due_date <= $${assignmentsParams.length}::date`);
          }

          const [paymentsAggResult, assignmentsAggResult, assignmentLifetimeAggResult, creditsAggResult] = await Promise.all([
            db.query(
              `SELECT
                 p.student_id,
                 COALESCE(SUM(CASE WHEN p.is_refund = TRUE THEN -ABS(p.amount) ELSE p.amount END), 0) AS total_paid,
                 COUNT(*) FILTER (WHERE b.due_date IS NOT NULL AND p.received_at::date > b.due_date) AS payment_events_after_due,
                 MAX(p.received_at) AS last_payment_at
               FROM finance_payments p
               LEFT JOIN finance_bills b ON b.bill_id = p.bill_id
               WHERE ${paymentsFilterClauses.join(' AND ')}
               GROUP BY p.student_id`,
              paymentsParams,
            ),
            db.query(
              `SELECT
                 a.student_id,
                 COALESCE(SUM(a.amount + COALESCE(a.late_fee_applied, 0)), 0) AS total_billed_in_range,
                 COALESCE(SUM(a.amount_paid), 0) AS total_paid_assignments_in_range,
                 COALESCE(SUM(GREATEST((a.amount + COALESCE(a.late_fee_applied, 0)) - COALESCE(a.amount_paid, 0), 0)), 0) AS outstanding_in_range,
                 COALESCE(SUM(CASE WHEN a.status = 'defaulted' THEN GREATEST((a.amount + COALESCE(a.late_fee_applied, 0)) - COALESCE(a.amount_paid, 0), 0) ELSE 0 END), 0) AS default_arrears,
                 COUNT(*) FILTER (WHERE a.status IN ('overdue', 'defaulted')) AS late_assignments,
                 COUNT(*) FILTER (WHERE GREATEST((a.amount + COALESCE(a.late_fee_applied, 0)) - COALESCE(a.amount_paid, 0), 0) > 0) AS open_bill_count
               FROM finance_bill_assignments a
               JOIN finance_bills b ON b.bill_id = a.bill_id
               WHERE ${assignmentsFilterClauses.join(' AND ')}
               GROUP BY a.student_id`,
              assignmentsParams,
            ),
            db.query(
              `SELECT
                 a.student_id,
                 COALESCE(SUM(a.amount + COALESCE(a.late_fee_applied, 0)), 0) AS total_billed_lifetime,
                 COALESCE(SUM(a.amount_paid), 0) AS total_paid_lifetime,
                 COALESCE(SUM(GREATEST((a.amount + COALESCE(a.late_fee_applied, 0)) - COALESCE(a.amount_paid, 0), 0)), 0) AS outstanding_lifetime,
                 COUNT(*) FILTER (WHERE a.status = 'defaulted') AS defaulted_bill_count,
                 COUNT(*) FILTER (WHERE a.status = 'never_paid') AS never_paid_bill_count,
                 COUNT(*) FILTER (WHERE a.status = 'partial') AS partial_bill_count,
                 COUNT(*) FILTER (WHERE a.status = 'overdue') AS overdue_bill_count
               FROM finance_bill_assignments a
               JOIN finance_bills b ON b.bill_id = a.bill_id
               WHERE a.organization_id = $1
                 AND a.student_id = ANY($2::int[])
                 AND a.status <> 'cancelled'
                 AND COALESCE(b.status, 'active') <> 'cancelled'
               GROUP BY a.student_id`,
              [organizationId, studentIds],
            ),
            db.query(
              `SELECT student_id, COALESCE(amount, 0) AS credit_amount
               FROM finance_student_credits
               WHERE organization_id = $1 AND student_id = ANY($2::int[])`,
              [organizationId, studentIds],
            ),
          ]);

          const paymentsByStudent = Object.fromEntries(
            paymentsAggResult.rows.map((row) => [String(row.student_id), row])
          );
          const assignmentsByStudent = Object.fromEntries(
            assignmentsAggResult.rows.map((row) => [String(row.student_id), row])
          );
          const assignmentLifetimeByStudent = Object.fromEntries(
            assignmentLifetimeAggResult.rows.map((row) => [String(row.student_id), row])
          );
          const creditsByStudent = Object.fromEntries(
            creditsAggResult.rows.map((row) => [String(row.student_id), Number(row.credit_amount || 0)])
          );

          students.forEach((student) => {
            const paymentRow = paymentsByStudent[String(student.student_id)] || {};
            const assignmentRow = assignmentsByStudent[String(student.student_id)] || {};
            const lifetimeRow = assignmentLifetimeByStudent[String(student.student_id)] || {};
            const studentCredit = Number(creditsByStudent[String(student.student_id)] || 0);
            const totalPaidValue = (dateFrom || dateTo)
              ? Number(paymentRow.total_paid || 0)
              : Number(lifetimeRow.total_paid_lifetime || assignmentRow.total_paid_assignments_in_range || 0);
            const totalBilledValue = (dateFrom || dateTo)
              ? Number(assignmentRow.total_billed_in_range || 0)
              : Number(lifetimeRow.total_billed_lifetime || assignmentRow.total_billed_in_range || 0);
            const grossOutstandingValue = (dateFrom || dateTo)
              ? Number(assignmentRow.outstanding_in_range || 0)
              : Number(lifetimeRow.outstanding_lifetime || assignmentRow.outstanding_in_range || 0);
            const outstandingValue = Math.max(grossOutstandingValue - studentCredit, 0);
            const latePaymentsValue = Number(assignmentRow.late_assignments || 0);
            const defaultedBillCount = Number(lifetimeRow.defaulted_bill_count || 0);
            const neverPaidBillCount = Number(lifetimeRow.never_paid_bill_count || 0);
            const partialBillCount = Number(lifetimeRow.partial_bill_count || 0);
            const overdueBillCount = Number(lifetimeRow.overdue_bill_count || 0);
            let primaryStatus = 'Clear';
            if (outstandingValue > 0) {
              if (defaultedBillCount > 0) primaryStatus = 'Defaulted';
              else if (neverPaidBillCount > 0 && totalPaidValue <= 0) primaryStatus = 'Never Paid';
              else if (partialBillCount > 0 || totalPaidValue > 0) primaryStatus = 'Partial';
              else if (overdueBillCount > 0) primaryStatus = 'Overdue';
              else primaryStatus = 'Owing';
            }
            const autoRows = [];
            // The fee lines in the order a family reads them, named as in Report Settings.
            if (metrics.totalBilled) autoRows.push({ label: 'Total billed', value: totalBilledValue.toFixed(2) });
            if (metrics.totalPaid) autoRows.push({ label: 'Total paid', value: totalPaidValue.toFixed(2) });
            if (metrics.totalOutstanding) autoRows.push({ label: 'Balance owed', value: outstandingValue.toFixed(2) });
            if (metrics.defaultArrears) autoRows.push({ label: 'Arrears', value: Number(assignmentRow.default_arrears || 0).toFixed(2) });
            if (metrics.latePayments) autoRows.push({ label: 'Overdue bills', value: String(latePaymentsValue) });
            if (metrics.lastPaymentDate) autoRows.push({ label: 'Last payment date', value: paymentRow.last_payment_at ? formatDisplayDate(paymentRow.last_payment_at, orgDateDisplayFormat, req.schoolTimeZone) : '-' });
            if (outstandingValue > 0) {
              autoRows.push({ label: 'Status', value: primaryStatus });
            }
            if (studentCredit > 0) {
              autoRows.push({ label: 'Credit', value: studentCredit.toFixed(2) });
            }
            student.paygiraAutoRows = autoRows;
          });
        } catch (paygiraErr) {
          console.error('[printStudentReport] Failed to load paygira auto data', paygiraErr);
          students.forEach((student) => {
            student.paygiraAutoRows = [];
          });
        }
      } else {
        students.forEach((student) => {
          student.paygiraAutoRows = [];
        });
      }
      // With Subject scaling on, a subject's position ranks the scaled numbers this card prints (ties share
      // a place, as the class position below does); without it the stored ranking stands, the same one
      // the rest of the app shows.
      {
        allSubjects.forEach((subject) => {
          const rows = students
            .map((s) => (s.subjects || []).find((row) => row.subject_id === subject.subject_id))
            .filter((row) => row && Number.isFinite(row.scaledPercent))
            .sort((a, b) => b.scaledPercent - a.scaledPercent);
          let place = 0;
          rows.forEach((row, index) => {
            if (index === 0 || row.scaledPercent !== rows[index - 1].scaledPercent) place = index + 1;
            row.position = `${place}${getOrdinalSuffix(place)}`;
          });
        });
      }

      // Assign class position based on overall percentage
      students
        .filter((s) => !isNaN(parseFloat(s.overallPercentage)))
        .sort(
          (a, b) =>
            parseFloat(b.overallPercentage) - parseFloat(a.overallPercentage)
        )
        .forEach((student, index, arr) => {
          if (
            index > 0 &&
            parseFloat(student.overallPercentage) ===
              parseFloat(arr[index - 1].overallPercentage)
          ) {
            student.class_position = arr[index - 1].class_position; // Tie: same position as previous
          } else {
            student.class_position = index + 1; // Otherwise assign current index + 1
          }

          // Add ordinal suffix
          student.positionInClass = `${student.class_position}${getOrdinalSuffix(student.class_position)} / ${classStudentCount} student${classStudentCount === 1 ? '' : 's'}`;

          const promotionMetric = promotionBasis === PROMOTION_BASIS_TOTAL_SCORE
            ? Number(student.totalScoreSum || 0)
            : Number.parseFloat(student.overallPercentage) || 0;

          const savedPromotionOverride = getSavedPromotionOverride(savedReportsMap[student.student_id]);
          if (savedPromotionOverride) {
            student.promotionStatus = savedPromotionOverride.status;
            student.promotionClassId = savedPromotionOverride.classId;
            student.promotionClass = savedPromotionOverride.className;
          } else if (promotionMetric >= cutOffPoint) {
            student.promotionClass = promotedClassName;
            student.promotionStatus = "Promoted";
            student.promotionClassId = promotedClassId;
          } else {
            student.promotionClass = repeatedClassName;
            student.promotionStatus = "Repeated";
            student.promotionClassId = repeatedClassId;
          }
        });

      // Positions are ranked; keep only the requested students from here on.
      if (studentFilterIds) {
        const requestedIdSet = new Set(studentFilterIds);
        for (let index = students.length - 1; index >= 0; index -= 1) {
          if (!requestedIdSet.has(Number(students[index].student_id))) {
            students.splice(index, 1);
          }
        }
      }

      // Posted cards keep their numbers (feature frozen_report_cards). A render the post route asked for
      // hands what it printed back to be kept; any other render of a posted card shows what was kept
      // (?live=1 shows a fresh calculation).
      const captureRecord = reportSnapshots.captureFor(req.query.freeze, { organizationId, classId: parsedClassId, termId: parsedTermId });
      if (captureRecord) {
        students.forEach((student) => {
          if (captureRecord.studentIds.has(Number(student.student_id))) captureRecord.captured.set(Number(student.student_id), reportSnapshots.extract(student));
        });
      } else if (students.length && reportSnapshots.featureOn(organizationId)) {
        try {
          const kept = await reportSnapshots.load(db, { organizationId, classId: parsedClassId, termId: parsedTermId, studentIds: studentFilterIds ? Array.from(studentFilterIds) : null });
          if (kept.size) {
            const showLive = String(req.query.live || "") === "1";
            const liveQuery = new URLSearchParams({ ...req.query, live: "1" }).toString();
            students.forEach((student) => {
              const snap = kept.get(Number(student.student_id));
              if (!snap) return;
              const changed = reportSnapshots.differs(reportSnapshots.extract(student), snap.data);
              if (showLive) return;
              reportSnapshots.apply(student, snap.data);
              student.frozen = { changed, postedOn: formatDisplayDate(snap.postedAt, orgDateDisplayFormat, req.schoolTimeZone), liveQuery };
            });
          }
        } catch (error) {
          console.error("[printStudentReport] Could not read the posted numbers:", error.message);
        }
      }

      // ✅ Auto-save promotion status to student_reports so promotion scheduler has data
      if (!isPostingMode && statusSettings.activate_promotion && cutOffPoint > 0) {
        try {
          // One statement for the whole class, and only rows whose promotion changed are written
          // (opening the report cards used to rewrite every student's row, one query each).
          const byStudent = new Map();
          students
            .filter(s => s.promotionStatus && Number.isFinite(Number(s.promotionClassId)))
            .forEach((student) => byStudent.set(Number(student.student_id), student));
          if (byStudent.size) {
            const rows = Array.from(byStudent.values());
            await db.query(
              `INSERT INTO student_reports (
                organization_id, class_id, term_id, student_id,
                promotion_status, promotion_class_id
              )
              SELECT $1, $2, $3, s.student_id, s.promotion_status, s.promotion_class_id
                FROM unnest($4::int[], $5::text[], $6::int[]) AS s(student_id, promotion_status, promotion_class_id)
              ON CONFLICT (organization_id, class_id, term_id, student_id)
              DO UPDATE SET
                promotion_status = EXCLUDED.promotion_status,
                promotion_class_id = EXCLUDED.promotion_class_id,
                updated_at = CURRENT_TIMESTAMP
              WHERE student_reports.promotion_status IS DISTINCT FROM EXCLUDED.promotion_status
                 OR student_reports.promotion_class_id IS DISTINCT FROM EXCLUDED.promotion_class_id`,
              [
                organizationId,
                parsedClassId,
                parsedTermId,
                rows.map((student) => Number(student.student_id)),
                rows.map((student) => student.promotionStatus),
                rows.map((student) => Number(student.promotionClassId)),
              ]
            );
          }
        } catch (autoSaveErr) {
          console.error("[printStudentReport] Auto-save promotion status failed (non-blocking):", autoSaveErr.message);
        }
      }

      const whatsappIntegrationStatus = await getWhatsappIntegrationStatus(db, organizationId).catch(() => ({
        activated: false,
        connected: false,
      }));
      const canSendByWhatsapp = Boolean(whatsappIntegrationStatus.activated && whatsappIntegrationStatus.connected);

      const smsIntegrationStatusForReport = await getSmsIntegrationStatus(db, organizationId).catch(() => ({ activeProvider: "", providers: {} }));
      const smsActiveProviderForReport = smsIntegrationStatusForReport.activeProvider || "";
      const canSendBySms = Boolean(
        smsActiveProviderForReport && smsIntegrationStatusForReport.providers?.[smsActiveProviderForReport]?.configured
      );

      // Render the report
      const isEmbedded = isEmbeddedRequest(req, "printStudentReport");
      const reportLocals = {
        reportTeacherLines,
        title: "Student Final Report",
        isEmbedded,
        hideGlobalHeader: isEmbedded,
        hideGlobalFooter: isEmbedded,
        hideGlobalChatbot: isEmbedded,
        disableMainZoom: true,
        students,
        orgName: organization.organization_name || "Default School Name",
        orgAddress: organization.organization_address,
        orgCountry: organization.organization_country,
        orgProvince: organization.organization_province,
        orgPhone: organization.organization_phone,
        email: organization.email,
        logoUrl,
        signatureImageUrl,
        signatureName,
        signatureTitle,
        term,
        schoolYearLabel: term.year_label || "No School Year Available",
        termEndDate,
        teacherRemarks,
        conductRemarks,
        interestRemarks,
        attitudeRemarks,
        scoreRemarks,
        classId: parsedClassId,
        termId: parsedTermId,
        schoolReopenDate,
        promotedClass: promotedClassName,
        repeatedClass: repeatedClassName,
        activatePromotion: statusSettings.activate_promotion,
        remarks: {
          teacher: teacherRemarks,
          conduct: conductRemarks,
          interest: interestRemarks,
          attitude: attitudeRemarks,
          custom: customRemarkOptionsMap,
        },
        customRemarkTypes,
        promotedClassId,
        repeatedClassId,
        displaySettings,
        paygiraManualResolvedByStudent: Object.fromEntries(
          students.map((student) => [
            student.student_id,
            Array.isArray(student.paygiraManualResolvedFields) ? student.paygiraManualResolvedFields : [],
          ])
        ),
        reportStudentOptions: students.map((student) => ({
          student_id: Number(student.student_id),
          name: student.display_name,
        })),
        reportClassOptions: allClasses.map((cls) => ({
          class_id: Number(cls.class_id),
          class_name: cls.class_name,
        })),
        hasSchoolWebsite: websiteInfo.hasWebsite,
        schoolWebsiteHost: websiteInfo.websiteHost,
        reportYear: require("../utils/schoolTime").parts(req).year,
        canSendByWhatsapp,
        canSendBySms,
      };

      // The class's own report card template (built in Docs & Sheets), unless
      // the standard layout is asked for. ?template=<id> previews any template.
      const previewTemplateId = Number(req.query.template) || null;
      const reportTemplateDoc = req.query.layout === 'default'
        ? null
        : previewTemplateId
          ? await reportTemplate.templateById(db, organizationId, previewTemplateId, req.session.userId || (req.session.user && req.session.user.user_id))
          : await reportTemplate.templateForClass(db, organizationId, parsedClassId);
      if (reportTemplateDoc) {
        // Student details, guardians, teachers, the bus, files and forms the layout uses: one query
        // per kind for the whole page, and only for kinds its fields name (utils/reportFields.js).
        const firstSubjects = (students[0] && students[0].subjects) || [];
        await require("../utils/reportFields").load(db, organizationId, {
          students, classId: parsedClassId, termId: parsedTermId, template: reportTemplateDoc,
          formVisibility: normalizeCustomSectionsVisibility(secVis.customSectionsVisibility),
          subjectIds: [...new Set(firstSubjects.map((x) => Number(x.subject_id)).filter(Boolean))],
        }).catch((error) => console.error("[printStudentReport] template fields:", error.message));
        // Remark fields in the layout are the same editable boxes (with their
        // remark lists) as the standard card, so Save Changes works the same.
        const escHtml = (v) => String(v === null || v === undefined ? "" : v).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
        const slugKey = (v) => String(v || "").toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "");
        const remarkDefs = [
          { key: "conduct", rowKey: "conductRemarks", value: (st) => st.conductRemarks, options: reportLocals.remarks.conduct, typeKey: "" },
          { key: "attitude", rowKey: "attitudeRemarks", value: (st) => st.attitudeRemarks, options: reportLocals.remarks.attitude, typeKey: "" },
          { key: "interest", rowKey: "interestRemarks", value: (st) => st.interestRemarks, options: reportLocals.remarks.interest, typeKey: "" },
          { key: "teacher", rowKey: "teacherRemarks", value: (st) => st.teacherRemarks, options: reportLocals.remarks.teacher, typeKey: "" },
          ...(customRemarkTypes || []).map((entry) => {
            const typeKey = String(entry.type_key || "");
            return {
              key: slugKey(typeKey.replace(/^custom:/, "")),
              label: slugKey(entry.label),
              rowKey: `customRemark_${typeKey.replace(/[^a-z0-9]+/gi, "_")}`,
              value: (st) => ((st.customRemarks && typeof st.customRemarks === "object") ? st.customRemarks[typeKey] : "") || "",
              options: (reportLocals.remarks.custom || {})[typeKey] || [],
              typeKey,
            };
          }),
        ];
        const remarkOff = (def) => (def.typeKey
          ? (displaySettings.sections.customRemarksVisibility || {})[def.typeKey] === false
          : displaySettings.sections[def.rowKey] === false);
        const usedRemarks = new Map();
        const usedAttendance = new Set();
        // A remark collected with the Custom editor shows read-only; the one saved here rides
        // along unseen so Save Changes keeps it.
        const savedRemark = (def, st) => (!st.savedRemarks ? def.value(st)
          : def.typeKey ? (st.savedRemarks.custom || {})[def.typeKey] || "" : st.savedRemarks[def.key] || "");
        const remarkBox = (def, student, hidden) => {
          const id = `${def.rowKey}-${student.student_id}`;
          const fromForm = (student.formRemarks || {})[def.rowKey];
          const area = `<textarea id="${id}" name="${id}" data-custom-remark-type="${escHtml(def.typeKey)}" maxlength="150" rows="1"${hidden || fromForm ? " hidden" : ' data-onfocus="misc.select"'}>${escHtml(fromForm ? savedRemark(def, student) : def.value(student))}</textarea>`;
          if (hidden) return area;
          if (fromForm) {
            return `<span class="remark-line rt-remark rt-remark--form"><textarea class="remark-from-form" rows="1" readonly tabindex="-1" aria-readonly="true" title="${escHtml(`Collected with the Custom editor › ${fromForm}`)}">${escHtml(def.value(student))}</textarea>${area}</span>`;
          }
          const options = (def.options || []).map((r) => `<div class="remark-dropdown-option" data-onclick="print.selectRemark" data-mga0="${escHtml(def.rowKey)}" data-mga1="${Number(student.student_id)}">${escHtml(r.remark)}</div>`).join("");
          return `<span class="remark-line rt-remark">${area}<span class="remark-arrow" id="arrow-${id}" data-onclick="print.toggleDropdown" data-mga0="${escHtml(def.rowKey)}" data-mga1="${Number(student.student_id)}">▼</span><div class="remark-dropdown" id="dropdown-${id}">${options}</div></span>`;
        };
        const templateCtx = {
          locals: reportLocals,
          logo: (req.session && req.session.logo) || logoUrl || null, // same logo as the standard card
          // Pictures go through Managira's image route, signed for this session (the same session
          // Puppeteer uses for the PDF): storage itself is private (utils/storedFiles.js).
          image: (value) => (value && typeof res.locals.publicImageUrl === "function" ? res.locals.publicImageUrl(value) : value),
          motto: organization.motto || '',
          className: classData && classData.class_name,
          classSize: classStudentCount,
          date: (v) => (v instanceof Date ? formatDisplayDate(v, orgDateDisplayFormat, req.schoolTimeZone) : (v || '')),
          // Attendance entered by hand (Report Settings › What prints › Attendance): the same number box the standard
          // card has, so a layout's "Days present" is typed on the card and saved with Save Changes.
          attendanceField: (student) => {
            const sec = displaySettings.sections || {};
            if (sec.attendance === false || sec.turnOffAutoAttendance !== true) return null;
            const used = usedAttendance.has(student.student_id);
            usedAttendance.add(student.student_id);
            if (used) return null; // the box exists once per card (its id is how Save Changes finds it)
            const typed = student.manualAttendancePresentDays;
            return `<span class="att-manual"><input type="number" min="0" class="attendance-manual-input" id="manualAttendance-${Number(student.student_id)}" value="${typed !== null && typed !== undefined ? escHtml(typed) : ""}" aria-label="Days present"></span>`;
          },
          // The Billing block (Report Settings › What prints › Fees), the same one the standard card ends with.
          billingBlock: (student) => reportTemplate.billingBlockHtml(reportLocals, student),
          remarkField: (key, student) => {
            const want = slugKey(key);
            const def = remarkDefs.find((d) => d.key === want || d.label === want);
            if (!def) return "";
            // A remark type turned off in Report Settings › What prints shows nothing here, as on the standard card
            // (its box still rides along unseen, so saving keeps what was written).
            if (remarkOff(def)) return "";
            const used = usedRemarks.get(student.student_id) || new Set();
            usedRemarks.set(student.student_id, used);
            if (used.has(def.rowKey)) return escHtml(def.value(student));
            used.add(def.rowKey);
            return remarkBox(def, student, false);
          },
        };
        const showPromotion = !!(statusSettings.activate_promotion && displaySettings.sections.promotion);
        const templateCards = {};
        students.forEach((student) => {
          const html = reportTemplate.renderTemplate(reportTemplateDoc, templateCtx, student);
          const used = usedRemarks.get(student.student_id) || new Set();
          // Remarks this layout doesn't show (and the promotion choice) ride along
          // unseen, so saving never clears them.
          const carried = remarkDefs.filter((d) => !used.has(d.rowKey)).map((d) => remarkBox(d, student, true)).join("") +
            (showPromotion
              ? `<input type="hidden" id="promotionStatus-${student.student_id}" value="${escHtml(student.promotionStatus || "")}"><span hidden id="promotionClass-${student.student_id}" data-class-id="${escHtml(student.promotionClassId || "")}"></span>`
              : "");
          templateCards[student.student_id] = { html, carried };
        });
        reportLocals.templateCards = templateCards;
        reportLocals.templateLayout = { id: reportTemplateDoc.id, title: reportTemplateDoc.title, docType: reportTemplateDoc.doc_type, placesFees: reportTemplate.placesFees(reportTemplateDoc.content) };
      }
      res.render("print/printStudentReport", reportLocals);
    } catch (error) {
      console.error("[printStudentReport] Error:", {
        organizationId,
        classId,
        termId,
        error,
      });
      res.status(500).send("Failed to generate student report.");
    }
  },

  reportSettingsPage: async (req, res) => {
    const { classId, termId } = req.query;
    const organizationId = req.session.organizationId;
    const isEmbedded = isEmbeddedRequest(req, "reportSettings");
    await ensureSignatureMetaColumns(db);
    await ensureScoreRemarkGradeColumn(db);
    await ensureScoreRemarkDefaultStateTable(db);
    await ensureScoreRemarkRuleLockTable(db);
    await ensureScoreRemarkRangeUniqueConstraint(db);
    await ensureClassDashboardLayoutColumns(db);
    await ensureStatusSettingsPromotionBasisColumn(db);
    await ensureOrganizationCustomRemarkTypesTable(db);

    try {
      // The terms to choose from (the page works on one term; it opens on the current one), and, for a term
      // that isn't the current one, the classes that term actually has (those with enrolled students; a term with none lists every class).
      // Read before the carry-forward below, which adds settings.
      const termChoices = (await db.query(
        `SELECT t.term_id, t.term_name, t.current, sy.year_label
           FROM terms t LEFT JOIN school_years sy ON sy.id = t.school_year_id
          WHERE t.organization_id = $1 ORDER BY t.start_date DESC, t.term_id DESC`,
        [organizationId],
      )).rows;
      let termClassIds = null;
      const wantedTerm = Number(termId);
      const wantedRow = termChoices.find((t) => Number(t.term_id) === wantedTerm);
      if (wantedRow && !wantedRow.current) {
        const had = await db.query(
          `SELECT DISTINCT es.class_id FROM enrolled_students es JOIN enrollments e ON e.enrollment_id = es.enrollment_id
            WHERE e.organization_id = $1 AND e.term_id = $2`,
          [organizationId, wantedTerm],
        );
        if (had.rows.length) termClassIds = new Set(had.rows.map((r) => Number(r.class_id)));
      }
      if (Number.isInteger(Number(termId)) && Number(termId) > 0) {
        await require("../utils/promotionSettings").carryForwardQuietly(db, organizationId, Number(termId));
        await require("../utils/promotionSettings").carryForwardReportSettingsQuietly(db, organizationId, Number(termId), { defaultScale: buildDefaultScoreRemarkRows() });
      }
      // Obsolete classes only show when they already have report settings.
      const organizationClassesResult = await db.query(
        `SELECT class_id, class_name, obsolete_at FROM classes c
          WHERE organization_id = $1
            AND (obsolete_at IS NULL
                 OR EXISTS (SELECT 1 FROM report_settings rs WHERE rs.organization_id = c.organization_id AND rs.class_id = c.class_id))
          ORDER BY ${CLASS_DASHBOARD_ORDER_SQL}`,
        [organizationId],
      );
      // A teacher sets up reports for the classes they teach.
      const teacherClasses = await require("../utils/classScope").listScope(db, req);
      const ownClasses = teacherClasses
        ? organizationClassesResult.rows.filter((cls) => teacherClasses.has(Number(cls.class_id)))
        : organizationClassesResult.rows;
      const inTerm = termClassIds ? ownClasses.filter((cls) => termClassIds.has(Number(cls.class_id))) : ownClasses;
      const organizationClasses = inTerm.length ? inTerm : ownClasses;

      const currentTermResult = await db.query(
        `SELECT term_id FROM terms WHERE organization_id = $1 AND current = TRUE ORDER BY start_date DESC LIMIT 1`,
        [organizationId],
      );

      let fallbackTermId = currentTermResult.rows[0]?.term_id;
      if (!fallbackTermId) {
        const latestTermResult = await db.query(
          `SELECT term_id FROM terms WHERE organization_id = $1 ORDER BY start_date DESC LIMIT 1`,
          [organizationId],
        );
        fallbackTermId = latestTermResult.rows[0]?.term_id;
      }

      if (organizationClasses.length === 0 || !fallbackTermId) {
        return res.render("print/reportSettings", {
          title: "Report Settings",
          isEmbedded,
          hideGlobalHeader: isEmbedded,
          hideGlobalFooter: isEmbedded,
          hideGlobalChatbot: isEmbedded,
          statusSettings: {},
          groupedStatusSettings: [],
          remarks: [],
          scoreRemarks: [],
          availableClasses: [],
          signatureImageUrl: null,
          signatureName: null,
          signatureTitle: null,
          signatureGroups: {},
          transcriptSignatureGroups: {},
          statusSettingsClasses: [],
          enrolledClasses: organizationClasses,
          classId: null,
          termId: fallbackTermId || null,
          setupRequired: true,
          setupMessage: teacherClasses
            ? "You are not assigned to any classes yet. A manager can add you to your classes."
            : "This is for classes. Kindly start by adding classes and setting up your school first to be able to access it.",
          customRemarkTypes: [],
          allSubjectsByClassMap: {},
          messages: req.flash(),
        });
      }

      const customRemarkTypes = await getOrganizationCustomRemarkTypes(db, organizationId);

      let resolvedClassId = classId;
      let resolvedTermId = termId;

      // "New layout" (Docs & sheets links here with ?newLayout=1) must survive the redirect that picks a class and term.
      const keepNewLayout = String(req.query.newLayout || "") === "1" ? "&newLayout=1" : "";
      if (!resolvedClassId || isNaN(resolvedClassId) || !resolvedTermId || isNaN(resolvedTermId)) {
        return res.redirect(
          `/print/reportSettings?classId=${organizationClasses[0].class_id}&termId=${fallbackTermId}&remember=1${keepNewLayout}${isEmbedded ? "&embed=workspace" : ""}`,
        );
      }

      const parsedClassId = parseInt(resolvedClassId, 10);
      const parsedTermId = parseInt(resolvedTermId, 10);

      // Validate that classId belongs to current organization
      if (!organizationClasses.some((cls) => Number(cls.class_id) === parsedClassId)) {
        // ClassId doesn't belong to this org, redirect to fallback
        return res.redirect(`/print/reportSettings?classId=${organizationClasses[0].class_id}&termId=${parsedTermId}&remember=1${keepNewLayout}${isEmbedded ? "&embed=workspace" : ""}`);
      }
  
      // Fetch all classes with saved status settings for the given term
      const savedClassesResult = await db.query(
        `SELECT DISTINCT class_id FROM status_settings 
         WHERE organization_id = $1 AND term_id = $2`,
        [organizationId, parsedTermId]
      );
      const statusSettingsClasses = savedClassesResult.rows.map(
        (row) => row.class_id
      );
  
      // Fetch enrolled classes
      const enrolledClasses = organizationClasses;

      await ensureScoreRemarkDefaultStateTable(db);

      // Ensure each class has real default rows (with DB ids) unless the class
      // explicitly suppressed defaults by deleting all its rows.
      const initialDefaultsStateResult = await db.query(
        `
          SELECT class_id, defaults_suppressed
          FROM score_remark_default_state
          WHERE organization_id = $1 AND term_id = $2
        `,
        [organizationId, parsedTermId]
      );
      const initialDefaultsSuppressedMap = {};
      initialDefaultsStateResult.rows.forEach((row) => {
        initialDefaultsSuppressedMap[String(row.class_id)] = !!row.defaults_suppressed;
      });

      // Seed default grading bands only for classes that have none yet (one
      // query for all classes instead of one per class).
      const seedCandidateClassIds = enrolledClasses
        .map((cls) => Number(cls.class_id))
        .filter((cid) => initialDefaultsSuppressedMap[String(cid)] !== true);
      const classesWithBandsResult = seedCandidateClassIds.length
        ? await db.query(
            `SELECT DISTINCT class_id
             FROM score_remarks
             WHERE organization_id = $1 AND term_id = $2 AND class_id = ANY($3::int[])`,
            [organizationId, parsedTermId, seedCandidateClassIds]
          )
        : { rows: [] };
      const classesWithBands = new Set(classesWithBandsResult.rows.map((row) => Number(row.class_id)));
      for (const cid of seedCandidateClassIds) {
        if (!classesWithBands.has(cid)) {
          await seedDefaultRowsIfEmpty(db, organizationId, cid, parsedTermId);
        }
      }
  
      // Everything below needs only the organization, class and term, so the
      // reads run together instead of one after another.
      const enrolledClassIds = enrolledClasses.map(c => c.class_id);
      await ensurePersistentReportSignatures(db, organizationId);
      const [
        remarksResult,
        scoreRemarksResult,
        classLocksResult,
        reportSettingsResult,
        allClassDsResult,
        allClassSubjectsResult,
        allClassAssessmentsResult,
        signatureClassesResult,
        transcriptSignatureClassesResult,
        groupedStatusSettingsResult,
        assessmentsForSettingsResult,
        organizationClassroomRemarkTypes,
      ] = await Promise.all([
        db.query(
          `SELECT id, remark, remark_type, obsolete_at FROM remarks 
           WHERE organization_id = $1`,
          [organizationId]
        ),
        db.query(
          `SELECT * FROM score_remarks 
           WHERE organization_id = $1 AND term_id = $2
           ORDER BY class_id, from_percentage ASC`,
          [organizationId, parsedTermId]
        ),
        db.query(
          `
            SELECT class_id, entry_type, from_percentage, to_percentage, is_locked
            FROM score_remark_rule_locks
            WHERE organization_id = $1
              AND term_id = $2
              AND is_locked = TRUE
          `,
          [organizationId, parsedTermId]
        ),
        db.query(
          `SELECT
             CASE WHEN persistent.setting_id IS NOT NULL THEN persistent.signature_image_path ELSE current.signature_image_path END AS signature_image_path,
             CASE WHEN persistent.setting_id IS NOT NULL THEN persistent.signature_name ELSE current.signature_name END AS signature_name,
             CASE WHEN persistent.setting_id IS NOT NULL THEN persistent.signature_title ELSE current.signature_title END AS signature_title,
             current.display_settings,
             uniform.display_settings AS persistent_display_settings
           FROM (SELECT 1) seed
           LEFT JOIN report_settings current
             ON current.organization_id = $1 AND current.class_id = $2 AND current.term_id = $3
           LEFT JOIN report_settings persistent
             ON persistent.organization_id = $1 AND persistent.class_id = $2 AND persistent.term_id = $4
           LEFT JOIN report_settings uniform
             ON uniform.organization_id = $1 AND uniform.class_id = $2 AND uniform.term_id = $5`,
          [organizationId, parsedClassId, parsedTermId, REPORT_SIGNATURE_TERM_ID, UNIFORM_SUBJECT_SCALING_TERM_ID]
        ),
        db.query(
          `SELECT class_id, term_id, display_settings FROM report_settings
           WHERE organization_id = $1 AND term_id IN ($2, $3) AND class_id = ANY($4::int[])`,
          [organizationId, parsedTermId, UNIFORM_SUBJECT_SCALING_TERM_ID, enrolledClassIds]
        ),
        db.query(
          `SELECT class_id, subject_id, subject_name
           FROM subjects
           WHERE organization_id = $1
             AND class_id = ANY($2::int[])
           ORDER BY class_id ASC, subject_name ASC`,
          [organizationId, enrolledClassIds]
        ),
        db.query(
          `SELECT class_id, title, category FROM assessments
           WHERE term_id = $1 AND organization_id = $2 AND class_id = ANY($3::int[])
           GROUP BY class_id, title, category
           ORDER BY class_id, category, MIN(assessment_id)`,
          [parsedTermId, organizationId, enrolledClassIds]
        ),
        db.query(
          `SELECT DISTINCT class_id, signature_image_path, signature_name, signature_title FROM report_settings 
           WHERE organization_id = $1 AND term_id = $2 AND signature_image_path IS NOT NULL`,
          [organizationId, REPORT_SIGNATURE_TERM_ID]
        ),
        db.query(
          `SELECT DISTINCT class_id, signature_image_path, signature_name, signature_title FROM report_settings 
           WHERE organization_id = $1 AND term_id = -1 AND signature_image_path IS NOT NULL`,
          [organizationId]
        ),
        db.query(
          `SELECT 
            promoted_class, 
            repeated_class, 
            activate_promotion, 
            cut_off_point, 
            promotion_basis,
            school_reopen_date,
            array_agg(class_id ORDER BY class_id ASC) AS classes
          FROM status_settings
          WHERE organization_id = $1 AND term_id = $2
          GROUP BY promoted_class, repeated_class, activate_promotion, cut_off_point, promotion_basis, school_reopen_date`,
          [organizationId, parsedTermId]
        ),
        db.query(
          `SELECT title, category FROM assessments
           WHERE class_id = $1 AND term_id = $2 AND organization_id = $3
           GROUP BY title, category
           ORDER BY category, MIN(assessment_id)`,
          [parsedClassId, parsedTermId, organizationId]
        ),
        getOrganizationClassroomRemarkTypes(db, organizationId),
      ]);

      // Fetch remarks
      const remarks = remarksResult.rows || [];
  
      // Fetch score remarks for all classes in this term
      const scoreRemarks = scoreRemarksResult.rows || [];

      // Seeding does not change this table, so the earlier read is current.
      const defaultsStateResult = initialDefaultsStateResult;
      const defaultsSuppressedMap = {};
      defaultsStateResult.rows.forEach((row) => {
        defaultsSuppressedMap[String(row.class_id)] = !!row.defaults_suppressed;
      });

      const ruleLocksMap = { grade: {}, remark: {} };
      classLocksResult.rows.forEach((row) => {
        const safeEntryType = row.entry_type === "grade" ? "grade" : (row.entry_type === "remark" ? "remark" : null);
        if (!safeEntryType) return;
        const classKey = String(row.class_id);
        const rangeKey = `${Number(row.from_percentage)}__${Number(row.to_percentage)}`;
        if (!ruleLocksMap[safeEntryType][classKey] || typeof ruleLocksMap[safeEntryType][classKey] !== "object") {
          ruleLocksMap[safeEntryType][classKey] = {};
        }
        ruleLocksMap[safeEntryType][classKey][rangeKey] = true;
      });
  
      // Fetch signature image for this class/term
      const reportSettings = reportSettingsResult.rows[0];
      let signatureImageUrl = null;
      const signatureName = reportSettings?.signature_name || null;
      const signatureTitle = reportSettings?.signature_title || null;
      if (reportSettings && reportSettings.signature_image_path) {
        signatureImageUrl = await getFromS3(reportSettings.signature_image_path);
      }


      // Fetch display settings for ALL enrolled classes (for the dynamic per-class Advanced panel)
      const allDisplaySettingsMap = {};
      enrolledClasses.forEach(cls => {
        const row = allClassDsResult.rows.find(r => r.class_id === cls.class_id && Number(r.term_id) === parsedTermId)
          || allClassDsResult.rows.find(r => r.class_id === cls.class_id);
        const persistentRow = allClassDsResult.rows.find(r => r.class_id === cls.class_id && Number(r.term_id) === UNIFORM_SUBJECT_SCALING_TERM_ID);
        const rawCurrent = row?.display_settings || {};
        const persistentScaling = persistentRow?.display_settings?.sections?.uniformSubjectScaling;
        const raw = persistentScaling
          ? { ...rawCurrent, sections: { ...(rawCurrent.sections || {}), uniformSubjectScaling: persistentScaling } }
          : rawCurrent;
        const col = raw.columns || {};
        const sec = raw.sections || {};
        const paygiraBillsRaw = sec.paygiraBills || {};
        const paygiraAutoRaw = paygiraBillsRaw.auto || {};
        const paygiraMetricsRaw = paygiraAutoRaw.metrics || {};
        const paygiraFutureRaw = paygiraAutoRaw.future || {};
        const paygiraManualRaw = paygiraBillsRaw.manual || {};
        const paygiraManualFieldsRaw = Array.isArray(paygiraManualRaw.fields) ? paygiraManualRaw.fields : [];
        const paygiraManualFields = normalizePaygiraManualFields(paygiraManualFieldsRaw, cls.class_id);
        const paygiraManualTotalsRaw = Array.isArray(paygiraManualRaw.totals) ? paygiraManualRaw.totals : [];
        const paygiraManualTotals = normalizePaygiraManualTotals(paygiraManualTotalsRaw, paygiraManualFields.map((field) => field.key));
        const gradePresentation = normalizeGradePresentationConfig(sec.gradePresentation);
        allDisplaySettingsMap[cls.class_id] = {
          columns: {
            classScore:       col.classScore       !== false,
            classScore_items: col.classScore_items  || {},
            examsScore:       col.examsScore        !== false,
            examsScore_items: col.examsScore_items   || {},
            otherScore:       col.otherScore        !== false,
            otherScore_items: col.otherScore_items   || {},
            totalScore:       col.totalScore        !== false,
            scaledScore:      col.scaledScore       !== false,
            totalPercentage:  col.totalPercentage   !== false,
            grade:            col.grade             !== false,
            position:         col.position          !== false,
            remarksCol:       col.remarksCol        !== false,
          },
          sections: {
            teacherRemarks:  sec.teacherRemarks  !== false,
            conductRemarks:  sec.conductRemarks  !== false,
            attitudeRemarks: sec.attitudeRemarks !== false,
            interestRemarks: sec.interestRemarks !== false,
            customRemarksVisibility: normalizeCustomRemarkVisibilityMap(sec.customRemarksVisibility, customRemarkTypes),
            classroomRemarkTypes: organizationClassroomRemarkTypes,
            gradeKey:        sec.gradeKey        !== false,
            gradePresentation,
            uniformSubjectScaling: normalizeUniformSubjectScaling(sec.uniformSubjectScaling),
            attendance:      sec.attendance      !== false,
            turnOffAutoAttendance: sec.turnOffAutoAttendance === true,
            manualAttendanceOutOf: Number.isFinite(Number(sec.manualAttendanceOutOf)) && Number(sec.manualAttendanceOutOf) > 0
              ? Number(sec.manualAttendanceOutOf)
              : null,
            // How the overall % is worked out: the average of the subjects (each counts the same) or all marks
            // over all marks possible. And whether the Total Score prints with what it's out of ("44 / 60").
            overall: sec.overall !== false,
            overallScore: sec.overallScore !== false,
            overallPercent: sec.overallPercent !== false,
            wrapRawScore: sec.wrapRawScore === true,
            paygiraBills: {
              enabled: paygiraBillsRaw.enabled === true,
              mode: paygiraBillsRaw.mode === 'manual' ? 'manual' : 'auto',
              auto: {
                scope: paygiraAutoRaw.scope === 'future' ? 'future' : 'past',
                dateFrom: paygiraAutoRaw.dateFrom || '',
                dateTo: paygiraAutoRaw.dateTo || '',
                future: {
                  action: paygiraFutureRaw.action === 'custom' ? 'custom' : 'create',
                  billName: String(paygiraFutureRaw.billName || '').trim(),
                  createLink: '/account/settings/finance',
                },
                metrics: {
                  totalPaid: paygiraMetricsRaw.totalPaid !== false,
                  defaultArrears: paygiraMetricsRaw.defaultArrears !== false,
                  latePayments: paygiraMetricsRaw.latePayments !== false,
                  totalBilled: paygiraMetricsRaw.totalBilled !== false,
                  totalOutstanding: paygiraMetricsRaw.totalOutstanding !== false,
                  lastPaymentDate: paygiraMetricsRaw.lastPaymentDate !== false,
                },
              },
              manual: {
                fields: paygiraManualFields,
                totals: paygiraManualTotals,
              },
            },
            promotion:       sec.promotion       !== false,
            choiceResults:   sec.choiceResults   !== false,
            customSections:  sec.customSections  !== false,
            customSectionsVisibility: normalizeCustomSectionsVisibility(sec.customSectionsVisibility),
            gpa:             sec.gpa === true,
            lunch:           sec.lunch === true,
            classTeachers:   reportClassTeachers.normalize(sec.classTeachers),
          },
        };
      });

      // Fetch subjects for ALL enrolled classes (used by grade numeric random subject selection UI)
      const allSubjectsByClassMap = {};
      enrolledClasses.forEach((cls) => {
        allSubjectsByClassMap[String(cls.class_id)] = [];
      });
      allClassSubjectsResult.rows.forEach((row) => {
        const classKey = String(row.class_id);
        if (!allSubjectsByClassMap[classKey]) {
          allSubjectsByClassMap[classKey] = [];
        }
        const subjectId = Number(row.subject_id);
        if (!Number.isFinite(subjectId) || subjectId <= 0) {
          return;
        }
        allSubjectsByClassMap[classKey].push({
          subject_id: subjectId,
          subject_name: String(row.subject_name || '').trim() || `Subject ${subjectId}`,
        });
      });

      // Fetch assessments for ALL enrolled classes (unique titles per class, for sub-toggle items)
      const allAssessmentsByCategoryMap = {};
      allClassAssessmentsResult.rows.forEach(a => {
        if (!allAssessmentsByCategoryMap[a.class_id]) allAssessmentsByCategoryMap[a.class_id] = {};
        const key = a.category || 'Other';
        if (!allAssessmentsByCategoryMap[a.class_id][key]) allAssessmentsByCategoryMap[a.class_id][key] = [];
        allAssessmentsByCategoryMap[a.class_id][key].push({ title: a.title });
      });

      // Fetch all signature groups for current term
  
      const signatureGroups = {};
      for (const row of signatureClassesResult.rows) {
        if (!signatureGroups[row.signature_image_path]) {
          signatureGroups[row.signature_image_path] = {
            classes: [],
            signature_image_url: await getFromS3(row.signature_image_path),
            signature_name: row.signature_name || null,
            signature_title: row.signature_title || null,
          };
        }
        const classInfo = enrolledClasses.find(
          (c) => c.class_id === row.class_id
        );
        signatureGroups[row.signature_image_path].classes.push({
          class_id: row.class_id,
          class_name: classInfo?.class_name || "Unknown Class",
        });
      }
      
      const assignedClassIds = signatureClassesResult.rows.map(
        (row) => row.class_id
      );
      const availableClasses = enrolledClasses.filter(
        (c) => !assignedClassIds.includes(c.class_id)
      );

      // Fetch transcript signatures (term_id = -1)

      const transcriptSignatureGroups = {};
      for (const row of transcriptSignatureClassesResult.rows) {
        if (!transcriptSignatureGroups[row.signature_image_path]) {
          transcriptSignatureGroups[row.signature_image_path] = {
            classes: [],
            signature_image_url: await getFromS3(row.signature_image_path),
            signature_name: row.signature_name || null,
            signature_title: row.signature_title || null,
          };
        }
        const classInfo = enrolledClasses.find(
          (c) => c.class_id === row.class_id
        );
        transcriptSignatureGroups[row.signature_image_path].classes.push({
          class_id: row.class_id,
          class_name: classInfo?.class_name || "Unknown Class",
        });
      }
      
      // Obsolete signatures stay on their classes; marked so they can't be added to more.
      const [obsoleteReportSigs, obsoleteTranscriptSigs] = await Promise.all([
        obsoleteSignaturePaths(db, organizationId, "report"),
        obsoleteSignaturePaths(db, organizationId, "transcript"),
      ]).catch(() => [new Set(), new Set()]);
      Object.keys(signatureGroups).forEach((p) => { signatureGroups[p].obsolete = obsoleteReportSigs.has(p); });
      Object.keys(transcriptSignatureGroups).forEach((p) => { transcriptSignatureGroups[p].obsolete = obsoleteTranscriptSigs.has(p); });

      // ✅ Fetch grouped status settings for this term only
  
      // ✅ Map with correct typing
      const groupedStatusSettings = groupedStatusSettingsResult.rows.map(
        (setting) => ({
          ...setting,
          promoted_class: setting.promoted_class
            ? parseInt(setting.promoted_class)
            : null,
          repeated_class: setting.repeated_class
            ? parseInt(setting.repeated_class)
            : null,
          promotion_basis: normalizePromotionBasis(setting.promotion_basis),
          classes: setting.classes.map((id) => parseInt(id)),
        })
      );

      // Fetch assessments for this class+term grouped by category (for display settings UI)
      // GROUP BY title+category so each assessment name appears only once (assessments are per-subject)
      const assessmentsByCategory = {};
      assessmentsForSettingsResult.rows.forEach((a) => {
        const key = a.category || 'Other';
        if (!assessmentsByCategory[key]) assessmentsByCategory[key] = [];
        assessmentsByCategory[key].push({ title: a.title });
      });

      // Build display settings with defaults for the settings UI
      const persistentScaling2 = reportSettings?.persistent_display_settings?.sections?.uniformSubjectScaling;
      const rawDisplaySettings2 = reportSettings?.display_settings || {};
      const rawDS2 = persistentScaling2
        ? { ...rawDisplaySettings2, sections: { ...(rawDisplaySettings2.sections || {}), uniformSubjectScaling: persistentScaling2 } }
        : rawDisplaySettings2;
      const colVis2 = rawDS2.columns || {};
      const secVis2 = rawDS2.sections || {};
      const paygiraBillsRaw2 = secVis2.paygiraBills || {};
      const paygiraAutoRaw2 = paygiraBillsRaw2.auto || {};
      const paygiraMetricsRaw2 = paygiraAutoRaw2.metrics || {};
      const paygiraFutureRaw2 = paygiraAutoRaw2.future || {};
      const paygiraManualRaw2 = paygiraBillsRaw2.manual || {};
      const paygiraManualFieldsRaw2 = Array.isArray(paygiraManualRaw2.fields) ? paygiraManualRaw2.fields : [];
      const paygiraManualFields2 = normalizePaygiraManualFields(paygiraManualFieldsRaw2, parsedClassId);
      const paygiraManualTotalsRaw2 = Array.isArray(paygiraManualRaw2.totals) ? paygiraManualRaw2.totals : [];
      const paygiraManualTotals2 = normalizePaygiraManualTotals(paygiraManualTotalsRaw2, paygiraManualFields2.map((field) => field.key));
      const gradePresentation2 = normalizeGradePresentationConfig(secVis2.gradePresentation);
      const currentDisplaySettings = {
        columns: {
          classScore:      colVis2.classScore      !== false,
          classScore_items: colVis2.classScore_items || {},
          examsScore:      colVis2.examsScore      !== false,
          examsScore_items: colVis2.examsScore_items || {},
          otherScore:      colVis2.otherScore      !== false,
          otherScore_items: colVis2.otherScore_items || {},
          totalScore:      colVis2.totalScore      !== false,
          scaledScore:     colVis2.scaledScore     !== false,
          totalPercentage: colVis2.totalPercentage !== false,
          grade:           colVis2.grade           !== false,
          position:        colVis2.position        !== false,
          remarksCol:      colVis2.remarksCol      !== false,
        },
        sections: {
          teacherRemarks:  secVis2.teacherRemarks  !== false,
          conductRemarks:  secVis2.conductRemarks  !== false,
          attitudeRemarks: secVis2.attitudeRemarks !== false,
          interestRemarks: secVis2.interestRemarks !== false,
          customRemarksVisibility: normalizeCustomRemarkVisibilityMap(secVis2.customRemarksVisibility, customRemarkTypes),
          classroomRemarkTypes: organizationClassroomRemarkTypes,
          gradeKey:        secVis2.gradeKey        !== false,
          gradePresentation: gradePresentation2,
          uniformSubjectScaling: normalizeUniformSubjectScaling(secVis2.uniformSubjectScaling),
          attendance:      secVis2.attendance      !== false,
          turnOffAutoAttendance: secVis2.turnOffAutoAttendance === true,
          manualAttendanceOutOf: Number.isFinite(Number(secVis2.manualAttendanceOutOf)) && Number(secVis2.manualAttendanceOutOf) > 0
            ? Number(secVis2.manualAttendanceOutOf)
            : null,
          // How the overall % is worked out: the average of the subjects (each counts the same) or all marks
          // over all marks possible. And whether the Total Score prints with what it's out of ("44 / 60").
          overall: secVis2.overall !== false,
          overallScore: secVis2.overallScore !== false,
          overallPercent: secVis2.overallPercent !== false,
          wrapRawScore: secVis2.wrapRawScore === true,
          paygiraBills: {
            enabled: paygiraBillsRaw2.enabled === true,
            mode: paygiraBillsRaw2.mode === 'manual' ? 'manual' : 'auto',
            auto: {
              scope: paygiraAutoRaw2.scope === 'future' ? 'future' : 'past',
              dateFrom: paygiraAutoRaw2.dateFrom || '',
              dateTo: paygiraAutoRaw2.dateTo || '',
              future: {
                action: paygiraFutureRaw2.action === 'custom' ? 'custom' : 'create',
                billName: String(paygiraFutureRaw2.billName || '').trim(),
                createLink: '/account/settings/finance',
              },
              metrics: {
                totalPaid: paygiraMetricsRaw2.totalPaid !== false,
                defaultArrears: paygiraMetricsRaw2.defaultArrears !== false,
                latePayments: paygiraMetricsRaw2.latePayments !== false,
                totalBilled: paygiraMetricsRaw2.totalBilled !== false,
                totalOutstanding: paygiraMetricsRaw2.totalOutstanding !== false,
                lastPaymentDate: paygiraMetricsRaw2.lastPaymentDate !== false,
              },
            },
            manual: {
              fields: paygiraManualFields2,
              totals: paygiraManualTotals2,
            },
          },
          promotion:       secVis2.promotion       !== false,
          choiceResults:   secVis2.choiceResults   !== false,
          customSections:  secVis2.customSections  !== false,
          customSectionsVisibility: normalizeCustomSectionsVisibility(secVis2.customSectionsVisibility),
          gpa:             secVis2.gpa === true,
          lunch:           secVis2.lunch === true,
          classTeachers:   reportClassTeachers.normalize(secVis2.classTeachers),
        },
      };

      // Report card layouts: the school's templates and which class uses which.
      await reportTemplate.ensureReportTemplateSchema(db);
      const [reportTemplatesResult, reportTemplateMapResult] = await Promise.all([
        db.query(`SELECT id, title, doc_type, content FROM documents WHERE organization_id = $1 AND report_template = TRUE AND is_deleted = FALSE ORDER BY title`, [organizationId]),
        db.query(`SELECT class_id, document_id FROM report_template_classes WHERE organization_id = $1`, [organizationId]),
      ]);

      // GPA weights: what Honors and AP add, each subject's level and (feature
      // gpa_credits) its credits; credits is null where the school doesn't have course credits.
      const gpaUtil = require("../utils/gpa");
      const gpaWeights = await gpaUtil.weightsReady(db)
        ? {
            ...(await gpaUtil.settingsFor(db, organizationId)),
            levels: Object.fromEntries(await gpaUtil.levelsFor(db, organizationId)),
            credits: gpaUtil.creditsOn(organizationId) && await gpaUtil.creditsReady(db) ? Object.fromEntries(await gpaUtil.creditsFor(db, organizationId)) : null,
            // The bonuses are the school's: its managers and supervisors set them.
            canSetBonuses: String(req.session.accountType || "").toLowerCase() === "organization" || require("../utils/sessionRole").lookingIn(req.session) || ["manager", "supervisor"].includes(String(req.session.userRole || req.session.user?.account_type || "").toLowerCase()),
          }
        : null;

      // Remarks in the Custom editor (feature report_remarks_forms; null where it's off): remarks
      // are set up and collected there, so the remarks card isn't shown, and Advanced ticks which
      // Custom editor sections each class prints.
      const customFormSections = await require("../utils/customForms").reportSettingsSections(db, organizationId).catch(() => null);
      // Report remarks (the school's built-in Custom editor section): on, off or not set up, and
      // whether this person may open the Custom editor to change it.
      const reportRemarks = await require("../utils/customForms").remarksCard(db, organizationId).catch(() => ({ state: "unavailable", fields: [] }));
      const canBuildForms = (res.locals.userPermissions || []).includes("custom_forms");

      // Transcript design (utils/transcriptDesign.js): which one the school prints.
      const transcriptDesignUtil = require("../utils/transcriptDesign");
      const transcriptDesign = await transcriptDesignUtil.designFor(db, organizationId).catch(() => transcriptDesignUtil.DEFAULT);

      // What each class takes (school and class switches): the attendance and lunch choices of a class that doesn't take
      // them show switched off (classServicesWhy says whether the school or the class turned it off).
      const schoolServices = require("../utils/schoolServices");
      const schoolSvcNow = await schoolServices.services(db, organizationId);
      const svcByClass = await schoolServices.classServicesFor(db, organizationId, organizationClasses.map((cls) => cls.class_id));
      const classServicesMap = {};
      const classServicesWhy = {};
      svcByClass.forEach((svc, id) => {
        classServicesMap[id] = { attendance: svc.attendance, lunch: svc.lunch };
        classServicesWhy[id] = { attendance: schoolSvcNow.attendance ? "class" : "school", lunch: schoolSvcNow.lunch ? "class" : "school" };
      });
      // Class teachers (What prints › Class teachers): each class's main and assistant teachers and its subjects' teachers, by name.
      const classTeacherInfo = await reportClassTeachers.forClasses(db, organizationId, organizationClasses.map((cls) => cls.class_id)).catch(() => new Map());
      const classTeachersMap = {};
      const strip = (list) => list.map((p) => p.name);
      classTeacherInfo.forEach((info, id) => {
        classTeachersMap[id] = { main: strip(info.main), assistants: strip(info.assistants), phoneShared: info.phoneShared, subjects: info.subjects.map((s) => ({ id: s.id, name: s.name, teachers: strip(s.teachers) })) };
      });
      res.render("print/reportSettings", {
        termChoices,
        classTeachersMap,
        classServicesMap,
        classServicesWhy,
        reportRemarks,
        canBuildForms,
        transcriptDesign,
        transcriptDesigns: transcriptDesignUtil.DESIGNS,
        customFormSections,
        gpaWeights,
        title: "Report Settings",
        isEmbedded,
        hideGlobalHeader: isEmbedded,
        hideGlobalFooter: isEmbedded,
        hideGlobalChatbot: isEmbedded,
        // Title and what each layout places (never its content): Report Settings says what a layout is missing.
        reportTemplates: reportTemplatesResult.rows.map((t) => ({ id: t.id, title: t.title, doc_type: t.doc_type, places: reportTemplate.placesOf(t.content) })),
        signatureByClass: Object.fromEntries(signatureClassesResult.rows.map((row) => [row.class_id, { name: row.signature_name || "", title: row.signature_title || "" }])),
        reportTemplateMap: Object.fromEntries(reportTemplateMapResult.rows.map((r) => [r.class_id, r.document_id])),
        statusSettings: {},
        groupedStatusSettings,
        remarks,
        scoreRemarks,
        defaultsSuppressedMap,
        ruleLocksMap,
        availableClasses,
        signatureImageUrl,
        signatureName,
        signatureTitle,
        signatureGroups,
        transcriptSignatureGroups,
        statusSettingsClasses,
        enrolledClasses,
        classId: parsedClassId,
        termId: parsedTermId,
        setupRequired: false,
        setupMessage: null,
        assessmentsByCategory,
        currentDisplaySettings,
        customRemarkTypes,
        classroomRemarkTypes: organizationClassroomRemarkTypes,
        allDisplaySettingsMap,
        allSubjectsByClassMap,
        allAssessmentsByCategoryMap,
        promotionCopyOn: require("../utils/shards/features").isOn("promotion_rules_copy", { organizationId }),
        messages: req.flash(),
      });
    } catch (error) {
      console.error("[reportSettingsPage] error", error);
      res.status(500).send("Failed to load report settings page.");
    }
  },

  // Which report card each class prints: a template, or the standard one.
  saveReportTemplates: async (req, res) => {
    try {
      const organizationId = req.session.organizationId;
      if (!organizationId) return res.status(401).json({ success: false, message: "Please sign in again." });
      await reportTemplate.ensureReportTemplateSchema(db);
      const assignments = req.body && typeof req.body.assignments === "object" ? req.body.assignments : {};
      const classIds = Object.keys(assignments).map(Number).filter((n) => Number.isInteger(n) && n > 0);
      if (!classIds.length) return res.json({ success: true });
      const [ownedClasses, ownedTemplates, currentRows] = await Promise.all([
        db.query("SELECT class_id FROM classes WHERE organization_id = $1 AND class_id = ANY($2::int[])", [organizationId, classIds]),
        db.query("SELECT id FROM documents WHERE organization_id = $1 AND report_template = TRUE AND is_deleted = FALSE", [organizationId]),
        db.query("SELECT class_id, document_id FROM report_template_classes WHERE organization_id = $1", [organizationId]),
      ]);
      const classOk = new Set(ownedClasses.rows.map((r) => r.class_id));
      const templateOk = new Set(ownedTemplates.rows.map((r) => r.id));
      // Each change says what the class used when the page loaded; if that's
      // no longer true (changed elsewhere since), it's skipped, not overwritten.
      const current = new Map(currentRows.rows.map((r) => [r.class_id, r.document_id]));
      // Worked out in memory, then written in two statements (it used to write each class on its own).
      const stale = [], setIds = [], setDocs = [], clearIds = [];
      for (const classId of classIds) {
        if (!classOk.has(classId)) continue;
        const change = assignments[classId];
        if (!change || typeof change !== "object" || !("from" in change)) { stale.push(classId); continue; }
        if ((Number(change.from) || null) !== (current.get(classId) || null)) { stale.push(classId); continue; }
        const docId = Number(change.to) || null;
        if (docId && templateOk.has(docId)) { setIds.push(classId); setDocs.push(docId); } else clearIds.push(classId);
      }
      await Promise.all([
        setIds.length ? db.query(`
          INSERT INTO report_template_classes (class_id, organization_id, document_id)
          SELECT t.class_id, $1, t.document_id FROM unnest($2::int[], $3::int[]) AS t(class_id, document_id)
          ON CONFLICT (class_id) DO UPDATE SET document_id = EXCLUDED.document_id, organization_id = EXCLUDED.organization_id, updated_at = NOW()
        `, [organizationId, setIds, setDocs]) : null,
        clearIds.length ? db.query("DELETE FROM report_template_classes WHERE organization_id = $1 AND class_id = ANY($2::int[])", [organizationId, clearIds]) : null,
      ]);
      if (stale.length) return res.json({ success: false, stale, message: "Some classes were changed somewhere else. Reload this page and try again." });
      res.json({ success: true });
    } catch (error) {
      console.error("[saveReportTemplates] error", error);
      res.status(500).json({ success: false, message: "Could not save the report templates." });
    }
  },

  saveDisplaySettings: async (req, res) => {
    const { classId, termId, activatePromotion } = req.query;
    const organizationId = req.session.organizationId;
    if (!organizationId || !classId || !termId)
      return res.status(400).json({ error: 'Missing parameters' });
    try {
      const parsedClassId = parseInt(classId, 10);
      const parsedTermId = parseInt(termId, 10);
      if (!Number.isFinite(parsedClassId) || !Number.isFinite(parsedTermId)) {
        return res.status(400).json({ error: 'Invalid classId or termId' });
      }

      // Every read this save needs, together: the term, the school's classes (one read for all
      // and active ones), and this class's own two settings rows.
      const [scopedTerm, organizationClassesResult, existingPrimaryResult, existingScalingResult] = await Promise.all([
        getScopedTermRecord(db, organizationId, parsedTermId),
        db.query(`SELECT class_id, (obsolete_at IS NULL) AS active FROM classes WHERE organization_id = $1 ORDER BY class_id ASC`, [organizationId]),
        db.query(
          `SELECT display_settings
           FROM report_settings
           WHERE organization_id = $1 AND class_id = $2 AND term_id = $3
           LIMIT 1`,
          [organizationId, parsedClassId, parsedTermId]
        ),
        db.query(
          `SELECT display_settings
           FROM report_settings
           WHERE organization_id = $1 AND class_id = $2 AND term_id = $3
           LIMIT 1`,
          [organizationId, parsedClassId, UNIFORM_SUBJECT_SCALING_TERM_ID]
        ),
      ]);

      const organizationClassIdSet = new Set(
        organizationClassesResult.rows
          .map((row) => Number(row.class_id))
          .filter((classIdValue) => Number.isFinite(classIdValue) && classIdValue > 0)
      );
      const activeOrganizationClassIdSet = new Set(
        organizationClassesResult.rows
          .filter((row) => row.active)
          .map((row) => Number(row.class_id))
          .filter((classIdValue) => Number.isFinite(classIdValue) && classIdValue > 0)
      );

      if (!organizationClassIdSet.has(parsedClassId) || !scopedTerm) {
        return res.status(404).json({ error: 'Class or term not found for this organization' });
      }

      const displaySettings = req.body && typeof req.body === 'object' ? req.body : {};

      // Normalize manual Paygira fields and keep class apply metadata consistent.
      const sections = displaySettings.sections && typeof displaySettings.sections === 'object'
        ? displaySettings.sections
        : {};
      const paygiraBills = sections.paygiraBills && typeof sections.paygiraBills === 'object'
        ? sections.paygiraBills
        : {};
      const paygiraManual = paygiraBills.manual && typeof paygiraBills.manual === 'object'
        ? paygiraBills.manual
        : {};
      const gradePresentationRaw = sections.gradePresentation && typeof sections.gradePresentation === 'object'
        ? sections.gradePresentation
        : {};
      const uniformSubjectScalingRaw = sections.uniformSubjectScaling && typeof sections.uniformSubjectScaling === 'object'
        ? sections.uniformSubjectScaling
        : {};
      if (uniformSubjectScalingRaw.enabled === true) {
        const baseMaxScore = Number(uniformSubjectScalingRaw.baseMaxScore);
        if (!Number.isFinite(baseMaxScore) || baseMaxScore <= 0) {
          return res.status(400).json({ success: false, error: 'Base max score per subject must be greater than zero.' });
        }
      }
      const normalizedManualFields = normalizePaygiraManualFields(paygiraManual.fields, parsedClassId)
        .map((field) => ({
          ...field,
          applyToClasses: parsePositiveIntArray(field.applyToClasses).filter((targetClassId) => organizationClassIdSet.has(targetClassId)),
        }));
      const normalizedManualTotals = normalizePaygiraManualTotals(
        paygiraManual.totals,
        normalizedManualFields.map((field) => field.key)
      );

      const existingPrimaryDisplaySettings = existingPrimaryResult.rows[0]?.display_settings || {};
      const existingPrimarySections = existingPrimaryDisplaySettings.sections && typeof existingPrimaryDisplaySettings.sections === 'object'
        ? existingPrimaryDisplaySettings.sections
        : {};
      const requestedClassroomRemarkTypes = normalizeClassroomRemarkTypes(sections.classroomRemarkTypes);
      const existingClassroomRemarkTypes = normalizeClassroomRemarkTypes(existingPrimarySections.classroomRemarkTypes);
      const shouldApplyRequestedClassroomTypes = Object.prototype.hasOwnProperty.call(sections, 'classroomRemarkTypes');
      const effectiveClassroomRemarkTypes = shouldApplyRequestedClassroomTypes
        ? requestedClassroomRemarkTypes
        : existingClassroomRemarkTypes;

      const normalizedDisplaySettings = {
        ...displaySettings,
        sections: {
          ...sections,
          classroomRemarkTypes: effectiveClassroomRemarkTypes,
          customSectionsVisibility: normalizeCustomSectionsVisibility(sections.customSectionsVisibility),
          classTeachers: reportClassTeachers.normalize(sections.classTeachers),
          paygiraBills: {
            ...paygiraBills,
            manual: {
              ...paygiraManual,
              fields: normalizedManualFields,
              totals: normalizedManualTotals,
            },
          },
          gradePresentation: normalizeGradePresentationConfig(gradePresentationRaw),
          uniformSubjectScaling: normalizeUniformSubjectScaling(uniformSubjectScalingRaw),
        },
      };

      const initialGradePresentation = normalizedDisplaySettings.sections?.gradePresentation || {};
      const requestedGradeApplyToClasses = parsePositiveIntArray(initialGradePresentation.applyToClasses)
        .filter((targetClassId) => organizationClassIdSet.has(targetClassId));
      if (!requestedGradeApplyToClasses.includes(parsedClassId)) {
        requestedGradeApplyToClasses.unshift(parsedClassId);
      }
      const normalizedGradePresentation = normalizeGradePresentationConfig({
        ...initialGradePresentation,
        applyToClasses: requestedGradeApplyToClasses,
      });
      normalizedDisplaySettings.sections.gradePresentation = normalizedGradePresentation;

      const uniformScalingTargets = parsePositiveIntArray(normalizedDisplaySettings.sections.uniformSubjectScaling.applyToClasses)
        .filter((targetClassId) => activeOrganizationClassIdSet.has(targetClassId));
      if (!uniformScalingTargets.includes(parsedClassId)) {
        uniformScalingTargets.unshift(parsedClassId);
      }
      normalizedDisplaySettings.sections.uniformSubjectScaling = {
        ...normalizedDisplaySettings.sections.uniformSubjectScaling,
        applyToClasses: uniformScalingTargets,
      };

      const existingScaling = normalizeUniformSubjectScaling(
        existingScalingResult.rows[0]?.display_settings?.sections?.uniformSubjectScaling
      );
      const removedScalingTargets = existingScaling.applyToClasses.filter((targetClassId) =>
        organizationClassIdSet.has(targetClassId) && !uniformScalingTargets.includes(targetClassId)
      );

      // The rows this save changes, worked out in memory first and written in a few statements
      // (it used to read and write each class on its own, one after another: over forty queries
      // for a school-wide save). Changes to one class are applied in the same order as before:
      // grade presentation, then uniform scaling, then manual fields.
      const gradePresentationTargets = requestedGradeApplyToClasses.filter((targetClassId) => targetClassId !== parsedClassId);
      const uniformTargetsToCopy = uniformScalingTargets.filter((targetId) => targetId !== parsedClassId);

      // Apply manual field definitions to selected classes per field.
      const fieldCopiesByClass = new Map();
      normalizedManualFields.forEach((field) => {
        const applyTargets = parsePositiveIntArray(field.applyToClasses).filter((cid) => cid !== parsedClassId);
        applyTargets.forEach((targetClassId) => {
          if (!fieldCopiesByClass.has(targetClassId)) fieldCopiesByClass.set(targetClassId, []);
          fieldCopiesByClass.get(targetClassId).push({
            ...field,
            applyToClasses: [targetClassId],
          });
        });
      });

      const otherClassIds = [...new Set([...gradePresentationTargets, ...uniformTargetsToCopy, ...fieldCopiesByClass.keys()])];
      const otherExistingResult = otherClassIds.length
        ? await db.query(
            `SELECT class_id, display_settings
               FROM report_settings
              WHERE organization_id = $1 AND term_id = $3 AND class_id = ANY($2::int[])`,
            [organizationId, otherClassIds, parsedTermId]
          )
        : { rows: [] };
      const otherExisting = new Map(otherExistingResult.rows.map((row) => [Number(row.class_id), row.display_settings || {}]));

      const rowClassIds = [parsedClassId];
      const rowSettings = [JSON.stringify(normalizedDisplaySettings)];

      for (const targetClassId of otherClassIds) {
        let working = otherExisting.get(targetClassId) || {};
        const sectionsOf = (settings) => (settings.sections && typeof settings.sections === 'object' ? settings.sections : {});

        if (gradePresentationTargets.includes(targetClassId)) {
          working = {
            ...working,
            sections: {
              ...sectionsOf(working),
              gradePresentation: {
                ...normalizedGradePresentation,
                applyToClasses: requestedGradeApplyToClasses,
              },
            },
          };
        }

        if (uniformTargetsToCopy.includes(targetClassId)) {
          working = {
            ...working,
            sections: {
              ...sectionsOf(working),
              uniformSubjectScaling: normalizedDisplaySettings.sections.uniformSubjectScaling,
            },
          };
        }

        const incomingFields = fieldCopiesByClass.get(targetClassId);
        if (incomingFields && incomingFields.length) {
          const existingSections = sectionsOf(working);
          const existingPaygiraBills = existingSections.paygiraBills && typeof existingSections.paygiraBills === 'object'
            ? existingSections.paygiraBills
            : {};
          const existingPaygiraManual = existingPaygiraBills.manual && typeof existingPaygiraBills.manual === 'object'
            ? existingPaygiraBills.manual
            : {};
          const existingFieldsRaw = Array.isArray(existingPaygiraManual.fields) ? existingPaygiraManual.fields : [];
          const existingFields = normalizePaygiraManualFields(existingFieldsRaw, targetClassId);

          const mergedByKey = new Map(existingFields.map((field) => [field.key, field]));
          incomingFields.forEach((field) => {
            mergedByKey.set(field.key, field);
          });

          const mergedFields = Array.from(mergedByKey.values());
          const existingTotalsRaw = Array.isArray(existingPaygiraManual.totals) ? existingPaygiraManual.totals : [];
          const incomingTotals = normalizedManualTotals
            .filter((total) => Array.isArray(total.fieldKeys) && total.fieldKeys.some((fieldKey) => mergedByKey.has(fieldKey)))
            .map((total) => ({
              ...total,
              fieldKeys: total.fieldKeys.filter((fieldKey) => mergedByKey.has(fieldKey)),
            }));
          const mergedTotalsByKey = new Map(
            normalizePaygiraManualTotals(existingTotalsRaw, mergedFields.map((field) => field.key)).map((total) => [total.key, total])
          );
          incomingTotals.forEach((total) => {
            mergedTotalsByKey.set(total.key, total);
          });
          const mergedTotals = normalizePaygiraManualTotals(
            Array.from(mergedTotalsByKey.values()),
            mergedFields.map((field) => field.key)
          );

          working = {
            ...working,
            sections: {
              ...existingSections,
              paygiraBills: {
                ...existingPaygiraBills,
                manual: {
                  ...existingPaygiraManual,
                  fields: mergedFields,
                  totals: mergedTotals,
                },
              },
            },
          };
        }

        rowClassIds.push(targetClassId);
        rowSettings.push(JSON.stringify(working));
      }

      // The classes' own rows for this term: one statement.
      const writeTermRows = db.query(
        `INSERT INTO report_settings (organization_id, class_id, term_id, display_settings)
         SELECT $1, t.class_id, $2, t.settings::jsonb
           FROM unnest($3::int[], $4::text[]) AS t(class_id, settings)
         ON CONFLICT (organization_id, class_id, term_id)
         DO UPDATE SET display_settings = EXCLUDED.display_settings`,
        [organizationId, parsedTermId, rowClassIds, rowSettings]
      );

      // The school-wide uniform scaling choice kept for each class it covers or no longer covers: one statement.
      const persistentScalingSettings = JSON.stringify({
        sections: {
          uniformSubjectScaling: normalizedDisplaySettings.sections.uniformSubjectScaling,
        },
      });
      const scalingClassIds = [];
      const scalingSettings = [];
      for (const targetClassId of uniformScalingTargets) {
        scalingClassIds.push(targetClassId);
        scalingSettings.push(persistentScalingSettings);
      }
      for (const targetClassId of removedScalingTargets) {
        if (scalingClassIds.includes(targetClassId)) continue;
        scalingClassIds.push(targetClassId);
        scalingSettings.push(JSON.stringify({
          sections: {
            uniformSubjectScaling: {
              enabled: false,
              baseMaxScore: existingScaling.baseMaxScore,
              applyToClasses: [targetClassId],
            },
          },
        }));
      }
      const writeScalingRows = scalingClassIds.length
        ? db.query(
            `INSERT INTO report_settings (organization_id, class_id, term_id, display_settings)
             SELECT $1, t.class_id, $2, t.settings::jsonb
               FROM unnest($3::int[], $4::text[]) AS t(class_id, settings)
             ON CONFLICT (organization_id, class_id, term_id)
             DO UPDATE SET display_settings = jsonb_set(
               COALESCE(report_settings.display_settings, '{}'::jsonb),
               '{sections}',
               COALESCE(report_settings.display_settings->'sections', '{}'::jsonb)
                 || jsonb_build_object('uniformSubjectScaling', EXCLUDED.display_settings #> '{sections,uniformSubjectScaling}'),
               TRUE
             )`,
            [organizationId, UNIFORM_SUBJECT_SCALING_TERM_ID, scalingClassIds, scalingSettings]
          )
        : Promise.resolve();
      await Promise.all([writeTermRows, writeScalingRows]);

      // Also persist activate_promotion to status_settings if provided
      if (activatePromotion !== undefined) {
        const apBool = activatePromotion === 'true';
        const updateResult = await db.query(
          `UPDATE status_settings
           SET activate_promotion = $4
           WHERE organization_id = $1 AND class_id = $2 AND term_id = $3`,
          [organizationId, parsedClassId, parsedTermId, apBool]
        );

        if (updateResult.rowCount === 0) {
          // Each term keeps its own settings: a new term gets its own row,
          // starting from the class's latest promotion settings, and the
          // previous term's row stays as it was.
          await db.query(
            `INSERT INTO status_settings
               (organization_id, class_id, term_id, activate_promotion, cut_off_point, promoted_class, repeated_class, promotion_basis)
             SELECT $1, $2, $3, $4, prev.cut_off_point, prev.promoted_class, prev.repeated_class,
                    COALESCE(prev.promotion_basis, 'percentage')
               FROM (SELECT 1) AS one
               LEFT JOIN LATERAL (
                 SELECT cut_off_point, promoted_class, repeated_class, promotion_basis
                   FROM status_settings
                  WHERE organization_id = $1 AND class_id = $2
                  ORDER BY id DESC
                  LIMIT 1
               ) AS prev ON TRUE
             ON CONFLICT (organization_id, class_id, term_id) DO UPDATE SET activate_promotion = EXCLUDED.activate_promotion`,
            [organizationId, parsedClassId, parsedTermId, apBool]
          );
        }
      }
      res.json({ success: true });
    } catch (err) {
      console.error('[saveDisplaySettings]', err);
      res.status(500).json({ error: 'Failed to save' });
    }
  },

  deleteStatusSettings: async (req, res) => {
    const { classId, termId } = req.query;
    const organizationId = req.session.organizationId;

    try {
      await db.query(
        `DELETE FROM status_settings WHERE organization_id = $1 AND class_id = $2 AND term_id = $3`,
        [organizationId, classId, termId]
      );
      req.flash("success_msg", "Status settings deleted.");
      res.redirect(`/print/reportSettings?classId=${classId}&termId=${termId}`);
    } catch (error) {
            req.flash("error_msg", "Failed to delete.");
      res.redirect(`/print/reportSettings?classId=${classId}`);
    }
  },
  
  updateReportSettings: async (req, res) => {
    const { classId, termId } = req.query;
    const organizationId = req.session.organizationId;
    const { schoolReopenDate, activatePromotion } = req.body;

    try {
      const activatePromotionStatus = activatePromotion === "on"; // If checked, this will be 'on'

      await db.query(
        `
                UPDATE status_settings 
                SET school_reopen_date = $1, activate_promotion = $2 
                WHERE organization_id = $3 AND class_id = $4 AND term_id = $5
            `,
        [schoolReopenDate, activatePromotionStatus, organizationId, classId, termId]
      );

      req.flash("success", "Settings updated successfully");
      res.redirect(`/print/reportSettings?classId=${classId}&termId=${termId}`);
    } catch (error) {
            req.flash("error", "Failed to update settings.");
      res.redirect(`/print/reportSettings?classId=${classId}&termId=${termId}`);
    }
  },

  savePromotionSettings: async (req, res) => {
    const {
      cutOffPoint,
      promotedClass,
      repeatedClass,
      schoolReopenDate,
      termEndDate,
      promotionBasis,
      activatePromotion,
      selectedStatusClasses,
      statusRowClassId,
      statusRowPromotedClass,
      statusRowRepeatedClass,
      statusRowCutOffPoint,
      statusRowPromotionBasis,
      statusRowSchoolReopenDate,
      classId: formClassId,
      termId: formTermId,
    } = req.body;
  
    const organizationId = req.session.organizationId;
    const fallbackClassId = formClassId || req.query.classId;
    const termId = formTermId || req.query.termId;
    const expectsJson = String(req.get("content-type") || "").includes("application/json")
      || String(req.get("accept") || "").includes("application/json")
      || req.body?.responseMode === "json";

    const redirectUrl = `/print/reportSettings?classId=${fallbackClassId}&termId=${termId}`;
    const respondError = (message, statusCode = 400) => {
      if (expectsJson) {
        return res.status(statusCode).json({ success: false, message });
      }
      req.flash("error", message);
      return res.redirect(redirectUrl);
    };

    const respondSuccess = (message, payload = {}) => {
      if (expectsJson) {
        return res.json({ success: true, message, ...payload });
      }
      req.flash("success", message);
      return res.redirect(`/print/reportSettings?classId=${fallbackClassId}&termId=${parsedTermIdForResponse(payload.termId || termId)}`);
    };

    const parsedTermIdForResponse = (value) => {
      const parsedValue = parseInt(value, 10);
      return Number.isInteger(parsedValue) ? parsedValue : termId;
    };

    const toIsoDateString = (value) => {
      if (!value) return null;
      const parsedDate = value instanceof Date ? value : new Date(value);
      return Number.isNaN(parsedDate.getTime()) ? null : parsedDate.toISOString().slice(0, 10);
    };

    const normalizeDateInputToIso = (value) => {
      const rawValue = String(value ?? "").trim();
      if (!rawValue) return null;
      if (/^\d{4}-\d{2}-\d{2}$/.test(rawValue)) return rawValue;

      const slashMatch = rawValue.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
      if (slashMatch) {
        const month = Number(slashMatch[1]);
        const day = Number(slashMatch[2]);
        const year = Number(slashMatch[3]);
        const candidate = new Date(Date.UTC(year, month - 1, day));
        if (
          candidate.getUTCFullYear() === year
          && candidate.getUTCMonth() === month - 1
          && candidate.getUTCDate() === day
        ) {
          return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
        }
      }

      const dashMatch = rawValue.match(/^(\d{1,2})-(\d{1,2})-(\d{4})$/);
      if (dashMatch) {
        const month = Number(dashMatch[1]);
        const day = Number(dashMatch[2]);
        const year = Number(dashMatch[3]);
        const candidate = new Date(Date.UTC(year, month - 1, day));
        if (
          candidate.getUTCFullYear() === year
          && candidate.getUTCMonth() === month - 1
          && candidate.getUTCDate() === day
        ) {
          return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
        }
      }

      return toIsoDateString(rawValue);
    };
  
    try {
      await ensureStatusSettingsPromotionBasisColumn(db);

      if (!organizationId) {
        return respondError("Organization ID is not set in session.", 401);
      }
  
      if (!termId || isNaN(termId)) {
        return respondError("Invalid or missing termId.");
      }
  
      const parsedTermId = parseInt(termId, 10);
      const parsedClassId = parseInt(formClassId || fallbackClassId, 10);
  
      if (isNaN(parsedClassId) || isNaN(parsedTermId)) {
        return respondError("Invalid class or term ID.");
      }

      const toArray = (value) => {
        if (Array.isArray(value)) return value;
        if (value === undefined || value === null) return [];
        return [value];
      };

      const parseSelectedClassIds = (rawValue) => {
        const pieces = toArray(rawValue)
          .flatMap((item) => String(item ?? "").split(","))
          .map((item) => item.trim())
          .filter(Boolean);
        const parsed = pieces
          .map((item) => parseInt(item, 10))
          .filter((item) => Number.isInteger(item) && item > 0);
        return [...new Set(parsed)];
      };

      const rowClassIdsRaw = toArray(statusRowClassId ?? req.body["statusRowClassId[]"]);
      const rowPromotedRaw = toArray(statusRowPromotedClass ?? req.body["statusRowPromotedClass[]"]);
      const rowRepeatedRaw = toArray(statusRowRepeatedClass ?? req.body["statusRowRepeatedClass[]"]);
      const rowCutOffRaw = toArray(statusRowCutOffPoint ?? req.body["statusRowCutOffPoint[]"]);
      const rowPromotionBasisRaw = toArray(statusRowPromotionBasis ?? req.body["statusRowPromotionBasis[]"]);
      const rowReopenRaw = toArray(statusRowSchoolReopenDate ?? req.body["statusRowSchoolReopenDate[]"]);

      if (rowClassIdsRaw.length) {
        const rowMap = new Map();
        rowClassIdsRaw.forEach((rawClassId, index) => {
          const classIdNum = parseInt(rawClassId, 10);
          if (!Number.isInteger(classIdNum) || classIdNum <= 0) {
            return;
          }

          const promotedValue = String(rowPromotedRaw[index] ?? "").trim();
          const repeatedValue = String(rowRepeatedRaw[index] ?? "").trim();
          const cutOffRawValue = String(rowCutOffRaw[index] ?? "").trim();
          const reopenDateValue = normalizeDateInputToIso(rowReopenRaw[index]);
          const parsedCutOff = cutOffRawValue === "" ? null : parseInt(cutOffRawValue, 10);
          const parsedPromoted = promotedValue === "" ? null : parseInt(promotedValue, 10);
          const parsedRepeated = repeatedValue === "" ? null : parseInt(repeatedValue, 10);

          rowMap.set(classIdNum, {
            classId: classIdNum,
            promotedClass: Number.isInteger(parsedPromoted) ? parsedPromoted : null,
            repeatedClass: Number.isInteger(parsedRepeated) ? parsedRepeated : null,
            cutOffPoint: Number.isInteger(parsedCutOff) ? parsedCutOff : null,
            promotionBasis: normalizePromotionBasis(rowPromotionBasisRaw[index]),
            schoolReopenDate: reopenDateValue,
          });
        });

        const candidateRows = [...rowMap.values()];
        if (!candidateRows.length) {
          return respondError("No valid class rows were provided for status settings.");
        }

        const explicitlySelectedClassIds = parseSelectedClassIds(selectedStatusClasses);
        const scopedCandidateRows = explicitlySelectedClassIds.length
          ? candidateRows.filter((row) => explicitlySelectedClassIds.includes(row.classId))
          : candidateRows;

        if (!scopedCandidateRows.length) {
          return respondError("No edited classes matched the selected class scope.");
        }

        const scopedTerm = await getScopedTermRecord(db, organizationId, parsedTermId);
        if (!scopedTerm) {
          return respondError("Selected term is outside this organization.");
        }

        const candidateClassIds = scopedCandidateRows.map((row) => row.classId);
        const validClassIds = await getScopedClassIds(db, organizationId, candidateClassIds);
        if (validClassIds.length !== candidateClassIds.length) {
          return respondError("One or more row classes are outside this organization.");
        }

        const existingRowsResult = await db.query(
          `SELECT class_id
           FROM status_settings
           WHERE organization_id = $1 AND term_id = $2 AND class_id = ANY($3::int[])`,
          [organizationId, parsedTermId, validClassIds]
        );
        const existingClassSet = new Set(existingRowsResult.rows.map((row) => Number(row.class_id)));

        const rowsToPersist = scopedCandidateRows.filter((row) => {
          const hasAnyValue = row.promotedClass !== null
            || row.repeatedClass !== null
            || row.cutOffPoint !== null
            || row.promotionBasis !== PROMOTION_BASIS_PERCENTAGE
            || row.schoolReopenDate !== null;
          return hasAnyValue || existingClassSet.has(row.classId);
        });

        if (!rowsToPersist.length) {
          return respondError("No row values were provided to save.");
        }

        const normalizedTermEndDate = typeof termEndDate === "string" && termEndDate.trim()
          ? termEndDate.trim()
          : null;
        const activatePromotionValue = typeof activatePromotion === "undefined"
          ? null
          : (activatePromotion === "on");

        const persistedRowsResult = await db.query(
          `WITH incoming AS (
             SELECT *
             FROM jsonb_to_recordset($1::jsonb) AS row_data(
               class_id int,
               promoted_class int,
               repeated_class int,
               cut_off_point int,
               promotion_basis text,
               school_reopen_date date
             )
           )
           INSERT INTO status_settings (
             organization_id,
             class_id,
             term_id,
             cut_off_point,
             promotion_basis,
             promoted_class,
             repeated_class,
             school_reopen_date,
             term_end_date,
             activate_promotion
           )
           SELECT
             $2,
             incoming.class_id,
             $3,
             incoming.cut_off_point,
             CASE
               WHEN incoming.promotion_basis = 'total_score' THEN 'total_score'
               ELSE 'percentage'
             END,
             incoming.promoted_class,
             incoming.repeated_class,
             incoming.school_reopen_date,
             $4::date,
             COALESCE($5::boolean, false)
           FROM incoming
           ON CONFLICT (organization_id, class_id, term_id) DO UPDATE SET
             cut_off_point = EXCLUDED.cut_off_point,
             promotion_basis = EXCLUDED.promotion_basis,
             promoted_class = EXCLUDED.promoted_class,
             repeated_class = EXCLUDED.repeated_class,
             school_reopen_date = EXCLUDED.school_reopen_date,
             term_end_date = COALESCE(EXCLUDED.term_end_date, status_settings.term_end_date),
             activate_promotion = CASE
               WHEN $5::boolean IS NULL THEN status_settings.activate_promotion
               ELSE $5::boolean
             END
           RETURNING class_id, promoted_class, repeated_class, cut_off_point, promotion_basis, school_reopen_date, term_end_date, activate_promotion`,
          [
            JSON.stringify(rowsToPersist.map((row) => ({
              class_id: row.classId,
              promoted_class: row.promotedClass,
              repeated_class: row.repeatedClass,
              cut_off_point: row.cutOffPoint,
              promotion_basis: row.promotionBasis,
              school_reopen_date: row.schoolReopenDate,
            }))),
            organizationId,
            parsedTermId,
            normalizedTermEndDate,
            activatePromotionValue,
          ]
        );

        const savedRows = persistedRowsResult.rows.map((row) => ({
          class_id: Number(row.class_id),
          promoted_class: row.promoted_class === null || row.promoted_class === undefined ? null : Number(row.promoted_class),
          repeated_class: row.repeated_class === null || row.repeated_class === undefined ? null : Number(row.repeated_class),
          cut_off_point: row.cut_off_point === null || row.cut_off_point === undefined ? null : Number(row.cut_off_point),
          promotion_basis: normalizePromotionBasis(row.promotion_basis),
          school_reopen_date: toIsoDateString(row.school_reopen_date),
          term_end_date: toIsoDateString(row.term_end_date),
          activate_promotion: row.activate_promotion === true,
        }));

        return respondSuccess(
          `Promotion settings saved for ${rowsToPersist.length} class(es).`,
          { savedRows, termId: parsedTermId }
        );
      }
  
      let classesToApply = Array.isArray(selectedStatusClasses)
        ? selectedStatusClasses.map((id) => parseInt(id, 10))
        : selectedStatusClasses
        ? [parseInt(selectedStatusClasses, 10)]
        : [parsedClassId];

      classesToApply = classesToApply.filter((id) => !isNaN(id));

      if (!classesToApply.length) {
        return respondError("No class selected for status settings.");
      }
  
      const validClassIds = await getScopedClassIds(db, organizationId, classesToApply);
      if (validClassIds.length !== classesToApply.length) {
        return respondError("One or more selected classes are outside this organization.");
      }

      const scopedTerm = await getScopedTermRecord(db, organizationId, parsedTermId);
      if (!scopedTerm) {
        return respondError("Selected term is outside this organization.");
      }

      const normalizedPromotionBasis = normalizePromotionBasis(promotionBasis);

      for (const classIdToSave of validClassIds) {
        const updateResult = await db.query(
          `UPDATE status_settings SET
            cut_off_point = $1,
            promoted_class = $2,
            repeated_class = $3,
            school_reopen_date = $4,
            term_end_date = $5,
            activate_promotion = $6,
            promotion_basis = $7
          WHERE organization_id = $8 AND class_id = $9 AND term_id = $10`,
          [
            parseInt(cutOffPoint, 10) || null,
            promotedClass || null,
            repeatedClass || null,
            normalizeDateInputToIso(schoolReopenDate),
            normalizeDateInputToIso(termEndDate),
            activatePromotion === "on",
            normalizedPromotionBasis,
            organizationId,
            classIdToSave,
            parsedTermId,
          ]
        );

        if (updateResult.rowCount === 0) {
          await db.query(
            `INSERT INTO status_settings (
              organization_id, class_id, term_id, cut_off_point, promoted_class,
              repeated_class, school_reopen_date, term_end_date, activate_promotion, promotion_basis
            ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
            [
              organizationId,
              classIdToSave,
              parsedTermId,
              parseInt(cutOffPoint, 10) || null,
              promotedClass || null,
              repeatedClass || null,
              normalizeDateInputToIso(schoolReopenDate),
              normalizeDateInputToIso(termEndDate),
              activatePromotion === "on",
              normalizedPromotionBasis,
            ]
          );
        }
      }
  
      return respondSuccess("Promotion settings processed.", { termId: parsedTermId });
    } catch (error) {
      console.error("[savePromotionSettings] error", error);
      return respondError("Error saving promotion settings.", 500);
    }
  },
  

  // Report Settings › What prints › Scores: a class's assessments for the term with the school's own weight and out of,
  // so the page can show each weight beside its name, each category's total weight and the total the subject is out of.
  // Read only; `edit` says whether the person may open that assessment's edit page (Manage Assessments, and for a
  // teacher only the subjects they teach, the same as the page the pencil opens).
  classAssessments: async (req, res) => {
    const organizationId = req.session.organizationId;
    try {
      const classId = Number.parseInt(req.query.classId, 10);
      const termId = Number.parseInt(req.query.termId, 10);
      if (!(classId > 0) || !(termId > 0)) return res.status(400).json({ success: false, message: "Choose a class and term." });
      const classScope = require("../utils/classScope");
      const allowed = await classScope.listScope(db, req);
      if (allowed && !allowed.has(classId)) return res.status(403).json({ success: false, message: "You can only open your own classes." });
      const { rows } = await db.query(
        `SELECT a.group_id, a.subject_id, s.subject_name, a.title, a.category, a.weight, a.max_score
           FROM assessments a
           JOIN classes c ON c.class_id = a.class_id AND c.organization_id = a.organization_id
           LEFT JOIN subjects s ON s.subject_id = a.subject_id
          WHERE a.class_id = $1 AND a.term_id = $2 AND a.organization_id = $3
          ORDER BY a.category, a.assessment_id`,
        [classId, termId, organizationId]
      );
      const { sessionActor, userHasPermission, PERMISSIONS } = require("../middleware/permissionMiddleware");
      const mayManage = await userHasPermission(db, sessionActor(req), PERMISSIONS.MANAGE_ASSESSMENTS).catch(() => false);
      const teacherOnly = mayManage ? await classScope.teacherScope(db, req) : null;
      const editable = new Map();
      for (const row of rows) {
        const key = Number(row.subject_id);
        if (editable.has(key)) continue;
        editable.set(key, mayManage && (!teacherOnly || await classScope.withinScope(db, organizationId, teacherOnly, { classId, subjectId: key })));
      }
      return res.json({
        success: true,
        rows: rows.map((row) => ({
          g: Number(row.group_id), s: Number(row.subject_id), sn: row.subject_name || "", t: row.title, c: row.category || "Other",
          w: row.weight === null ? null : Number(row.weight), m: row.max_score === null ? null : Number(row.max_score),
          e: editable.get(Number(row.subject_id)) === true,
        })),
      });
    } catch (error) {
      console.error("[classAssessments] error", error);
      return res.status(500).json({ success: false, message: "The weights couldn't be loaded." });
    }
  },

  // "Also use for other classes" in Report Settings: the picker's list of classes (with which already have the part)
  // and the apply itself, for Promotion, Grade scale and What prints (utils/applyReportPart.js).
  applyPartTargets: async (req, res) => {
    const organizationId = req.session.organizationId;
    try {
      const allowed = await require("../utils/classScope").listScope(db, req);
      const result = await require("../utils/applyReportPart").targets(db, {
        part: String(req.query.part || ""), organizationId, termId: req.query.termId, sourceClassId: req.query.classId, allowed,
      });
      if (result.error) return res.status(400).json({ success: false, message: result.error });
      return res.json({ success: true, classes: result.classes });
    } catch (error) {
      console.error("[applyPartTargets] error", error);
      return res.status(500).json({ success: false, message: "The classes couldn't be loaded. Try again." });
    }
  },

  applyPart: async (req, res) => {
    const organizationId = req.session.organizationId;
    try {
      await ensureStatusSettingsPromotionBasisColumn(db);
      await ensureScoreRemarkRuleLockTable(db);
      const body = req.body && typeof req.body === "object" ? req.body : {};
      const applyReportPart = require("../utils/applyReportPart");
      const allowed = await require("../utils/classScope").listScope(db, req);
      const result = await applyReportPart.apply(db, {
        part: String(body.part || ""), organizationId, termId: body.termId, sourceClassId: body.sourceClassId,
        classIds: body.classIds, confirmed: body.confirmed, allowed,
      });
      if (result.error) return res.status(400).json({ success: false, message: result.error });
      return res.json({ success: true, message: applyReportPart.message(result, String(body.part || "")), applied: result.applied, skipped: result.skipped });
    } catch (error) {
      console.error("[applyPart] error", error);
      return res.status(500).json({ success: false, message: "It couldn't be applied. Try again." });
    }
  },

  saveRemarks: async (req, res) => {
    const organizationId = req.session.organizationId;
    const remarks = req.body["remarks[]"] || req.body.remarks || [];
    const remarkTypes = req.body["remarkType[]"] || req.body.remarkType || [];
    const { classId, termId } = req.query; // Get classId and termId from the query parameters

    if (!organizationId) {
      req.flash("error", "Organization ID is not set in session.");
      return res.redirect(`/print/reportSettings`);
    }

    try {
      await ensureRemarksCustomTypeSupport(db);
      const customRemarkTypes = await getOrganizationCustomRemarkTypes(db, organizationId);
      const remarksArray = Array.isArray(remarks) ? remarks : [remarks];
      const remarkTypesArray = Array.isArray(remarkTypes)
        ? remarkTypes
        : [remarkTypes];

      const allowedTypes = new Set([
        "teacher",
        "conduct",
        "interest",
        "attitude",
        ...customRemarkTypes.map((entry) => entry.type_key),
      ]);
      const batchedRows = [];
      for (let i = 0; i < remarksArray.length; i += 1) {
        const text = String(remarksArray[i] || "").trim();
        const type = String(remarkTypesArray[i] || "teacher").trim().toLowerCase();
        if (!text) continue;
        if (!allowedTypes.has(type)) continue;
        batchedRows.push({ text, type });
      }

      if (!batchedRows.length) {
        req.flash("error", "Please add at least one valid remark before saving.");
        return res.redirect(`/print/reportSettings?classId=${classId}&termId=${termId}`);
      }

      const remarkValues = batchedRows.map((row) => row.text);
      const typeValues = batchedRows.map((row) => row.type);

      await db.query(
        `
          INSERT INTO remarks (organization_id, remark, remark_type)
          SELECT $1, remark_value, remark_type
          FROM unnest($2::text[], $3::text[]) AS t(remark_value, remark_type)
        `,
        [organizationId, remarkValues, typeValues]
      );

      req.flash("success", "Remarks saved successfully.");
      res.redirect(`/print/reportSettings?classId=${classId}&termId=${termId}`);
    } catch (error) {
      console.error('[saveRemarks] error', error);
      req.flash("error", "Failed to save remarks.");
      res.redirect(`/print/reportSettings?classId=${classId}&termId=${termId}`);
    }
  },

  // Report Settings › Report remarks: where the section stands and its remarks, read again after
  // the Custom editor drawer closes.
  reportRemarksState: async (req, res) => {
    try {
      const state = await require("../utils/customForms").remarksCard(db, req.session.organizationId);
      const types = await getOrganizationCustomRemarkTypes(db, req.session.organizationId).catch(() => []);
      return res.json({ success: true, ...state, customRemarkTypes: types.map((type) => ({ type_key: type.type_key, label: type.label, obsolete: Boolean(type.obsolete) })) });
    } catch (error) {
      return res.status(500).json({ success: false, message: "Report remarks could not be read." });
    }
  },

  createCustomRemarkTypeAjax: async (req, res) => {
    const organizationId = req.session.organizationId;
    const labelRaw = req.body?.label;
    const label = normalizeCustomRemarkTypeLabel(labelRaw);

    if (!organizationId) {
      return res.status(401).json({ success: false, message: "Unauthorized." });
    }

    if (!label || label.length < 3) {
      return res.status(400).json({ success: false, message: "Enter at least 3 characters for the custom remark name." });
    }

    try {
      await ensureOrganizationCustomRemarkTypesTable(db);

      const typeKey = buildCustomRemarkTypeKeyFromLabel(label);
      if (!typeKey) {
        return res.status(400).json({ success: false, message: "Invalid custom remark name." });
      }

      const existingByLabel = await db.query(
        `SELECT type_key, label
         FROM organization_custom_remark_types
         WHERE organization_id = $1
           AND LOWER(label) = LOWER($2)
         LIMIT 1`,
        [organizationId, label]
      );
      if (existingByLabel.rows.length) {
        return res.status(409).json({ success: false, message: "That custom remark type already exists." });
      }

      await db.query(
        `INSERT INTO organization_custom_remark_types (organization_id, type_key, label)
         VALUES ($1, $2, $3)
         ON CONFLICT (organization_id, type_key)
         DO UPDATE SET label = EXCLUDED.label, updated_at = CURRENT_TIMESTAMP`,
        [organizationId, typeKey, label]
      );

      const customRemarkTypes = await getOrganizationCustomRemarkTypes(db, organizationId);
      return res.json({
        success: true,
        message: "Custom remark type created.",
        created: { type_key: typeKey, label },
        customRemarkTypes,
      });
    } catch (error) {
      return res.status(500).json({ success: false, message: "Failed to create custom remark type." });
    }
  },

  deleteCustomRemarkTypeAjax: async (req, res) => {
    const organizationId = req.session.organizationId;
    const typeKeyRaw = req.body?.typeKey;
    const typeKey = String(typeKeyRaw || "").trim().toLowerCase();

    if (!organizationId) {
      return res.status(401).json({ success: false, message: "Unauthorized." });
    }

    if (!typeKey || !typeKey.startsWith("custom:")) {
      return res.status(400).json({ success: false, message: "Invalid custom remark type." });
    }

    try {
      await ensureOrganizationCustomRemarkTypesTable(db);

      const usageCheck = await db.query(
        `SELECT 1
         FROM remarks
         WHERE organization_id = $1
           AND remark_type = $2
         LIMIT 1`,
        [organizationId, typeKey]
      );

      // Saved remarks of this type, or report cards that carry it.
      const typeUses = await usesOf(db, "remarkType", organizationId, [typeKey]);
      if (usageCheck.rows.length || typeUses.length) {
        return res.status(409).json({
          success: false,
          canObsolete: true,
          message: inUseMessage("This remark type", typeUses.length ? typeUses : [{ count: 1, text: "saved remarks" }]),
        });
      }

      const deleted = await db.query(
        `DELETE FROM organization_custom_remark_types
         WHERE organization_id = $1
           AND type_key = $2`,
        [organizationId, typeKey]
      );

      if (!deleted.rowCount) {
        return res.status(404).json({ success: false, message: "Custom remark type not found." });
      }

      await db.query(
        `UPDATE report_settings
         SET display_settings = jsonb_set(
           COALESCE(display_settings, '{}'::jsonb),
           '{sections,customRemarksVisibility}',
           COALESCE(
             COALESCE(display_settings, '{}'::jsonb)->'sections'->'customRemarksVisibility',
             '{}'::jsonb
           ) - $2,
           true
         )
         WHERE organization_id = $1
           AND COALESCE(display_settings, '{}'::jsonb)->'sections'->'customRemarksVisibility' ? $2`,
        [organizationId, typeKey]
      );

      const customRemarkTypes = await getOrganizationCustomRemarkTypes(db, organizationId);
      return res.json({
        success: true,
        message: "Custom remark type deleted.",
        deleted: { type_key: typeKey },
        customRemarkTypes,
      });
    } catch (error) {
      return res.status(500).json({ success: false, message: "Failed to delete custom remark type." });
    }
  },

  // Report Settings › Remarks: the one list. Checked remarks are the ones teachers fill in from the class
  // (Report remarks' fields, the icon beside each student); the classroom pop-up gets the same list.
  saveClassRemarks: async (req, res) => {
    const organizationId = req.session.organizationId;
    const termId = Number.parseInt(req.body.termId, 10);
    const raw = Array.isArray(req.body.inClass) ? req.body.inClass : [];
    const keys = [...new Set(raw.map((key) => String(key || "").trim().toLowerCase()).filter((key) => ["teacher", "conduct", "interest", "attitude"].includes(key) || /^custom:[a-z0-9][a-z0-9_-]{0,59}$/.test(key)))];
    if (!organizationId || !Number.isInteger(termId)) return res.status(400).json({ success: false, message: "Missing the term." });
    if (!keys.length) return res.status(400).json({ success: false, message: "Keep at least one remark in class." });
    try {
      const term = await getScopedTermRecord(db, organizationId, termId);
      if (!term) return res.status(404).json({ success: false, message: "Term not found." });
      const actorId = req.session.userId || (req.session.user && req.session.user.user_id) || null;
      await require("../utils/customForms").setClassRemarks(db, organizationId, keys, actorId);
      await writeClassroomRemarkTypes(db, organizationId, termId, keys);
      return res.json({ success: true, inClass: keys });
    } catch (error) {
      console.error("[saveClassRemarks]", error.message);
      return res.status(500).json({ success: false, message: "Couldn't save the remarks. Try again." });
    }
  },

  saveClassroomRemarkTypes: async (req, res) => {
    const organizationId = req.session.organizationId;
    const classId = Number.parseInt(req.query.classId || req.body.classId, 10);
    const termId = Number.parseInt(req.query.termId || req.body.termId, 10);
    const selectedRemarkTypesRaw = req.body["classroomRemarkTypes[]"] || req.body.classroomRemarkTypes || [];
    const selectedRemarkTypes = normalizeClassroomRemarkTypes(selectedRemarkTypesRaw);

    if (!organizationId || !Number.isInteger(classId) || !Number.isInteger(termId)) {
      req.flash("error", "Missing class or term context for classroom remark visibility settings.");
      return res.redirect(`/print/reportSettings?classId=${classId || ""}&termId=${termId || ""}`);
    }

    try {
      const [scopedClassIds, scopedTerm] = await Promise.all([
        getScopedClassIds(db, organizationId, [classId]),
        getScopedTermRecord(db, organizationId, termId),
      ]);

      if (!scopedClassIds.length || !scopedTerm) {
        req.flash("error", "Class or term not found for this organization.");
        return res.redirect(`/print/reportSettings?classId=${classId}&termId=${termId}`);
      }

      await writeClassroomRemarkTypes(db, organizationId, termId, selectedRemarkTypes);

      req.flash("success", "Classroom remark visibility updated for all classes.");
      return res.redirect(`/print/reportSettings?classId=${classId}&termId=${termId}`);
    } catch (error) {
      req.flash("error", "Failed to update classroom remark visibility.");
      return res.redirect(`/print/reportSettings?classId=${classId}&termId=${termId}`);
    }
  },

  deleteRemark: async (req, res) => {
    const { id } = req.params;
    const { classId, termId } = req.query; // Get classId and termId from the query parameters
    const organizationId = req.session.organizationId;

    try {
      if (!organizationId) {
        req.flash("error", "Unauthorized.");
        return res.redirect(`/print/reportSettings?classId=${classId}&termId=${termId}`);
      }
      // A remark already on report cards is kept (it can be made obsolete).
      const uses = await usesOf(db, "remark", organizationId, [Number(id)].filter(Number.isInteger));
      if (uses.length) {
        req.flash("error", inUseMessage("This remark", uses));
        return res.redirect(`/print/reportSettings?classId=${classId}&termId=${termId}`);
      }
      // Tenant boundary: remark id must belong to caller's org.
      await db.query(
        "DELETE FROM remarks WHERE id = $1 AND organization_id = $2",
        [id, organizationId]
      );
      req.flash("success", "Remark deleted successfully.");
      res.redirect(`/print/reportSettings?classId=${classId}&termId=${termId}`);
    } catch (error) {
            req.flash("error", "Error deleting remark.");
      res.redirect(`/print/reportSettings?classId=${classId}&termId=${termId}`);
    }
  },

  deleteScoreRemark: async (req, res) => {
    await ensureScoreRemarkRuleLockTable(db);
    const { id } = req.params;
    const { termId, classId } = req.query;
    const organizationId = req.session.organizationId;

    try {
      if (!termId) {
        req.flash("error", "Invalid or missing termId.");
        return res.redirect("/print/reportSettings");
      }

      const parsedTermId = parseInt(termId, 10);

      const existingRowResult = await db.query(
        `
          SELECT id, class_id, term_id, from_percentage, to_percentage
          FROM score_remarks
          WHERE id = $1 AND organization_id = $2
          LIMIT 1
        `,
        [id, organizationId]
      );
      if (!existingRowResult.rows.length) {
        req.flash("error", "Score remark not found.");
        return res.redirect(`/print/reportSettings?classId=${classId || ""}&termId=${termId}`);
      }

      const targetRow = existingRowResult.rows[0];
      const targetClassId = Number(targetRow.class_id);
      const effectiveTermId = Number(targetRow.term_id) || parsedTermId;
      const targetFromPct = Number(targetRow.from_percentage);
      const targetToPct = Number(targetRow.to_percentage);
      const lockCheckResult = await db.query(
        `
          SELECT entry_type
          FROM score_remark_rule_locks
          WHERE organization_id = $1
            AND class_id = $2
            AND term_id = $3
            AND from_percentage = $4
            AND to_percentage = $5
            AND is_locked = TRUE
        `,
        [organizationId, targetClassId, effectiveTermId, targetFromPct, targetToPct]
      );
      if (lockCheckResult.rows.length) {
        const lockLabel = lockCheckResult.rows
          .map((row) => row.entry_type === "grade" ? "grade" : "score remark")
          .join(", ");
        req.flash("error", `Cannot delete from locked class rules (${lockLabel}). Unlock first to continue.`);
        return res.redirect(`/print/reportSettings?classId=${classId || ""}&termId=${termId}`);
      }

      await db.query(
        "DELETE FROM score_remarks WHERE id = $1 AND organization_id = $2",
        [id, organizationId]
      );

      const parsedClassId = (classId && !Number.isNaN(Number(classId)))
        ? Number(classId)
        : targetClassId;
      if (Number.isInteger(parsedClassId) && parsedClassId > 0) {
        const remainingRows = await getClassScoreRemarksRows(
          db,
          organizationId,
          parsedClassId,
          effectiveTermId
        );
        await setDefaultsSuppressedState(db, organizationId, parsedClassId, effectiveTermId, remainingRows.length === 0);
      }

      req.flash("success", "Score remark deleted successfully.");
      res.redirect(`/print/reportSettings?classId=${classId || ""}&termId=${termId}`);
    } catch (error) {
            req.flash("error", "Error deleting score remark.");
      res.redirect(`/print/reportSettings?classId=${classId || ""}&termId=${termId}`);
    }
  },

  

  

  saveScoreRemarksAjax: async (req, res) => {
    await ensureScoreRemarkGradeColumn(db);
    await ensureScoreRemarkDefaultStateTable(db);
    await ensureScoreRemarkRuleLockTable(db);
    await ensureScoreRemarkRangeUniqueConstraint(db);
    const {
      remark,
      grade_label,
      from_percentage,
      to_percentage,
      termId,
      selectedClasses,
      entryType,
      rowId,
      action,
      bypassOverrideClassIds,
      ruleBatch,
    } = req.body;
    const organizationId = req.session.organizationId;

    try {
      if (!organizationId) {
        return res.json({ success: false, message: "Organization ID is not set in session." });
      }

      if (!termId || isNaN(termId)) {
        return res.json({ success: false, message: "Invalid or missing term ID." });
      }

      if (!selectedClasses || !Array.isArray(selectedClasses) || selectedClasses.length === 0) {
        return res.json({ success: false, message: "Please select at least one class." });
      }

      const normalizedRemark = String(remark || "").trim();
      const normalizedGradeLabelInput = String(grade_label || "").trim();
      const hasSubmittedRemark = normalizedRemark.length > 0;

      const safeEntryType = entryType === "grade" ? "grade" : (entryType === "remark" ? "remark" : null);
      if (!safeEntryType) {
        return res.json({ success: false, message: "Invalid entry type." });
      }

      const isBulkBatchAction = action === "bulkUpsertBatch";
      const hasRuleBatch = isBulkBatchAction && Array.isArray(ruleBatch) && ruleBatch.length > 0;

      const parsedBypassOverrideClassIds = Array.isArray(bypassOverrideClassIds)
        ? [...new Set(bypassOverrideClassIds
            .map((classId) => parseInt(classId, 10))
            .filter((classId) => Number.isInteger(classId) && classId > 0))]
        : [];

      if (!hasRuleBatch && action !== "deleteDefault" && safeEntryType === "remark" && !normalizedRemark) {
        return res.json({ success: false, message: "Remark text is required." });
      }

      if (!hasRuleBatch && action !== "deleteDefault" && safeEntryType === "grade" && !normalizedGradeLabelInput) {
        return res.json({ success: false, message: "Grade label is required." });
      }

      const parsedTermId = parseInt(termId, 10);
      const fromPct = parseFloat(from_percentage);
      const toPct = parseFloat(to_percentage);
      const parsedRowId = Number(rowId);
      const formatRangeLabel = (fromValue, toValue) => `${Number(fromValue)}% - ${Number(toValue)}%`;
      const parsedSelectedClassIds = selectedClasses
        .map((classId) => parseInt(classId, 10))
        .filter((classId) => Number.isInteger(classId) && classId > 0);

      if (parsedSelectedClassIds.length !== selectedClasses.length) {
        return res.json({ success: false, message: "Invalid class selection." });
      }

      const classOwnershipResult = await db.query(
        `
          SELECT class_id
          FROM classes
          WHERE organization_id = $1
            AND class_id = ANY($2::int[])
        `,
        [organizationId, parsedSelectedClassIds]
      );
      const allowedClassIds = new Set(classOwnershipResult.rows.map((row) => Number(row.class_id)));
      const unauthorizedClassId = parsedSelectedClassIds.find((classId) => !allowedClassIds.has(classId));
      if (unauthorizedClassId) {
        return res.json({
          success: false,
          message: `Access denied: class ${unauthorizedClassId} does not belong to your organization.`,
        });
      }

      if (!hasRuleBatch && (
        Number.isNaN(fromPct) ||
        Number.isNaN(toPct) ||
        fromPct > toPct
      )) {
        return res.json({ success: false, message: "Provide a valid percentage range (numeric values, from <= to)." });
      }

      if (!hasRuleBatch) {
        const lockedClasses = await getLockedClassesForRule(
          db,
          organizationId,
          parsedTermId,
          safeEntryType,
          fromPct,
          toPct,
          parsedSelectedClassIds
        );
        if (lockedClasses.length) {
          const lockedLabel = lockedClasses
            .map((row) => row.class_name || `Class ${row.class_id}`)
            .join(", ");
          return res.json({
            success: false,
            message: `Cannot update locked classes: ${lockedLabel}. Unlock them first to continue.`,
            lockedClassIds: lockedClasses.map((row) => Number(row.class_id)),
            lockedRange: { from: fromPct, to: toPct },
          });
        }
      }

      const savedRemarks = [];
      const classRowsMap = {};

      if (action === "bulkUpsert" || action === "bulkUpsertBatch") {
        const attemptedClassIds = new Set(parsedSelectedClassIds);
        const processedClassIds = [];
        const skippedOverrideClassIds = [];
        let lockedSkippedCount = 0;

        const rowPlans = hasRuleBatch
          ? ruleBatch
          : [{
              from_percentage,
              to_percentage,
              grade_label: normalizedGradeLabelInput,
              remark: normalizedRemark,
              selectedClasses: parsedSelectedClassIds,
              bypassOverrideClassIds: parsedBypassOverrideClassIds,
            }];

        for (let rowIndex = 0; rowIndex < rowPlans.length; rowIndex += 1) {
          const rowPlan = rowPlans[rowIndex] || {};
          const rowFromPct = parseFloat(rowPlan.from_percentage);
          const rowToPct = parseFloat(rowPlan.to_percentage);
          if (Number.isNaN(rowFromPct) || Number.isNaN(rowToPct) || rowFromPct > rowToPct) {
            return res.json({
              success: false,
              message: `Rule ${rowIndex + 1}: provide a valid percentage range (numeric values, from <= to).`,
            });
          }

          const rowGradeLabelInput = String(rowPlan.grade_label || "").trim();
          const rowRemarkInput = String(rowPlan.remark || "").trim();
          const rowHasSubmittedRemark = rowRemarkInput.length > 0;

          if (safeEntryType === "remark" && !rowRemarkInput) {
            return res.json({
              success: false,
              message: `Rule ${rowIndex + 1}: remark text is required.`,
            });
          }

          if (safeEntryType === "grade" && !rowGradeLabelInput) {
            return res.json({
              success: false,
              message: `Rule ${rowIndex + 1}: grade label is required.`,
            });
          }

          const rowSelectedClassIdsRaw = Array.isArray(rowPlan.selectedClasses) && rowPlan.selectedClasses.length
            ? rowPlan.selectedClasses
            : parsedSelectedClassIds;
          const rowSelectedClassIds = [...new Set(rowSelectedClassIdsRaw
            .map((classId) => parseInt(classId, 10))
            .filter((classId) => Number.isInteger(classId) && classId > 0))];

          if (!rowSelectedClassIds.length) {
            continue;
          }

          const unauthorizedRowClassId = rowSelectedClassIds.find((classId) => !allowedClassIds.has(classId));
          if (unauthorizedRowClassId) {
            return res.json({
              success: false,
              message: `Access denied: class ${unauthorizedRowClassId} does not belong to your organization.`,
            });
          }

          rowSelectedClassIds.forEach((classId) => attemptedClassIds.add(classId));

          const rowLockedClasses = await getLockedClassesForRule(
            db,
            organizationId,
            parsedTermId,
            safeEntryType,
            rowFromPct,
            rowToPct,
            rowSelectedClassIds
          );
          const rowLockedClassIdSet = new Set(rowLockedClasses.map((row) => Number(row.class_id)));
          lockedSkippedCount += rowLockedClassIdSet.size;

          const rowUnlockedClassIds = rowSelectedClassIds.filter((classId) => !rowLockedClassIdSet.has(classId));
          if (!rowUnlockedClassIds.length) {
            continue;
          }

          const rowParsedBypassOverrideClassIds = Array.isArray(rowPlan.bypassOverrideClassIds)
            ? [...new Set(rowPlan.bypassOverrideClassIds
                .map((classId) => parseInt(classId, 10))
                .filter((classId) => Number.isInteger(classId) && classId > 0))]
            : parsedBypassOverrideClassIds;
          const rowBypassOverrideClassIdSet = new Set(rowParsedBypassOverrideClassIds);

          const sameRemarkRowsByClassId = new Map();
          if (safeEntryType === "remark" || rowHasSubmittedRemark) {
            const remarkRowsResult = await db.query(
              `
                SELECT id, class_id, from_percentage, to_percentage, remark, grade_label
                FROM score_remarks
                WHERE organization_id = $1
                  AND class_id = ANY($2::int[])
                  AND term_id = $3
                  AND lower(trim(remark)) = lower(trim($4))
                ORDER BY class_id ASC, id DESC
              `,
              [organizationId, rowUnlockedClassIds, parsedTermId, rowRemarkInput || ""]
            );

            remarkRowsResult.rows.forEach((row) => {
              const remarkClassId = Number(row.class_id);
              if (!Number.isInteger(remarkClassId) || remarkClassId <= 0) {
                return;
              }
              if (!sameRemarkRowsByClassId.has(remarkClassId)) {
                sameRemarkRowsByClassId.set(remarkClassId, []);
              }
              sameRemarkRowsByClassId.get(remarkClassId).push(row);
            });
          }

          const allOverlappingRowsResult = await db.query(
            `
              SELECT id, class_id, from_percentage, to_percentage, remark, grade_label
              FROM score_remarks
              WHERE organization_id = $1
                AND class_id = ANY($2::int[])
                AND term_id = $3
                AND from_percentage <= $4
                AND to_percentage >= $5
              ORDER BY class_id ASC, from_percentage ASC, to_percentage ASC, id DESC
            `,
            [organizationId, rowUnlockedClassIds, parsedTermId, rowToPct, rowFromPct]
          );

          const overlappingRowsByClassId = new Map();
          allOverlappingRowsResult.rows.forEach((row) => {
            const overlapClassId = Number(row.class_id);
            if (!Number.isInteger(overlapClassId) || overlapClassId <= 0) {
              return;
            }
            if (!overlappingRowsByClassId.has(overlapClassId)) {
              overlappingRowsByClassId.set(overlapClassId, []);
            }
            overlappingRowsByClassId.get(overlapClassId).push(row);
          });

          const rowConflictClassIds = [];
          const rowNoConflictClassIds = [];
          rowUnlockedClassIds.forEach((classId) => {
            const overlappingRows = overlappingRowsByClassId.get(classId) || [];
            const sameRemarkRows = sameRemarkRowsByClassId.get(classId) || [];
            const hasConflicts = overlappingRows.length > 0 || sameRemarkRows.length > 0;
            if (hasConflicts && rowBypassOverrideClassIdSet.has(classId)) {
              skippedOverrideClassIds.push(classId);
              return;
            }
            if (hasConflicts) {
              rowConflictClassIds.push(classId);
            } else {
              rowNoConflictClassIds.push(classId);
            }
          });

          const matchingDefaultRow = getDefaultRowForRange(rowFromPct, rowToPct);
          const defaultGradeLabel = matchingDefaultRow?.gradeLabel || getDefaultGradeLabel((rowFromPct + rowToPct) / 2);
          const defaultRemark = matchingDefaultRow?.remark || getDefaultScoreRemark((rowFromPct + rowToPct) / 2);

          if (rowNoConflictClassIds.length) {
            const rowFinalGradeLabelForInsert = safeEntryType === "grade"
              ? (rowGradeLabelInput || defaultGradeLabel)
              : defaultGradeLabel;
            const rowFinalRemarkForInsert = (safeEntryType === "remark" || rowHasSubmittedRemark)
              ? (rowRemarkInput || defaultRemark)
              : defaultRemark;

            if (safeEntryType === "remark" || rowHasSubmittedRemark) {
              const remarkConflictResult = await db.query(
                `
                  SELECT class_id, from_percentage, to_percentage
                  FROM score_remarks
                  WHERE organization_id = $1
                    AND class_id = ANY($2::int[])
                    AND term_id = $3
                    AND lower(trim(remark)) = lower(trim($4))
                  ORDER BY class_id ASC, id DESC
                  LIMIT 1
                `,
                [
                  organizationId,
                  rowNoConflictClassIds,
                  parsedTermId,
                  rowFinalRemarkForInsert,
                ]
              );
              const remarkConflictRow = remarkConflictResult.rows[0] || null;
              if (remarkConflictRow) {
                return res.json({
                  success: false,
                  message: `Class ${Number(remarkConflictRow.class_id)}: remark "${rowFinalRemarkForInsert}" already exists for range ${formatRangeLabel(remarkConflictRow.from_percentage, remarkConflictRow.to_percentage)}.`,
                });
              }
            }

            let insertNoConflictResult;
            try {
              insertNoConflictResult = await db.query(
                `
                  INSERT INTO score_remarks (organization_id, class_id, term_id, remark, grade_label, from_percentage, to_percentage)
                  SELECT
                    $1,
                    class_id,
                    $2,
                    $3,
                    $4,
                    $5,
                    $6
                  FROM unnest($7::int[]) AS class_id
                  RETURNING *
                `,
                [
                  organizationId,
                  parsedTermId,
                  rowFinalRemarkForInsert,
                  rowFinalGradeLabelForInsert,
                  rowFromPct,
                  rowToPct,
                  rowNoConflictClassIds,
                ]
              );
            } catch (insertError) {
              if (
                insertError?.code === "23505"
                && (insertError?.constraint === "unique_score_remark" || insertError?.constraint === "score_remarks_unique")
              ) {
                return res.json({
                  success: false,
                  message: `One or more selected classes already have this rule/remark. Please refresh and try again.`,
                });
              }
              throw insertError;
            }

            if (Array.isArray(insertNoConflictResult.rows) && insertNoConflictResult.rows.length) {
              savedRemarks.push(...insertNoConflictResult.rows);
            }

            await db.query(
              `
                INSERT INTO score_remark_default_state (organization_id, class_id, term_id, defaults_suppressed)
                SELECT $1, class_id, $2, FALSE
                FROM unnest($3::int[]) AS class_id
                ON CONFLICT (organization_id, class_id, term_id)
                DO UPDATE SET defaults_suppressed = EXCLUDED.defaults_suppressed
              `,
              [organizationId, parsedTermId, rowNoConflictClassIds]
            );

            processedClassIds.push(...rowNoConflictClassIds);
          }

          for (const parsedClassId of rowConflictClassIds) {
            const overlappingRows = overlappingRowsByClassId.get(parsedClassId) || [];
            const sameRemarkRows = sameRemarkRowsByClassId.get(parsedClassId) || [];
            const exactRangeRow = overlappingRows.find((row) => (
              Number(row?.from_percentage) === rowFromPct
              && Number(row?.to_percentage) === rowToPct
            )) || null;
            const hasConflicts = overlappingRows.length > 0 || sameRemarkRows.length > 0;

            if (hasConflicts) {
              const lockedOverlapResult = await db.query(
                `
                  SELECT class_id, from_percentage, to_percentage
                  FROM score_remark_rule_locks
                  WHERE organization_id = $1
                    AND class_id = $2
                    AND term_id = $3
                    AND entry_type = $4
                    AND is_locked = TRUE
                    AND from_percentage <= $5
                    AND to_percentage >= $6
                  ORDER BY from_percentage ASC
                  LIMIT 1
                `,
                [organizationId, parsedClassId, parsedTermId, safeEntryType, rowToPct, rowFromPct]
              );
              const lockedOverlapRow = lockedOverlapResult.rows[0] || null;
              if (lockedOverlapRow) {
                return res.json({
                  success: false,
                  message: `Class ${parsedClassId}: cannot override locked range ${formatRangeLabel(lockedOverlapRow.from_percentage, lockedOverlapRow.to_percentage)}. Unlock it first to continue.`,
                  lockedClassIds: [parsedClassId],
                  lockedRange: {
                    from: Number(lockedOverlapRow.from_percentage),
                    to: Number(lockedOverlapRow.to_percentage),
                  },
                });
              }
            }

            const sourceRowForFallback = exactRangeRow || overlappingRows[0] || sameRemarkRows[0] || null;

            const finalGradeLabel = safeEntryType === "grade"
              ? (rowGradeLabelInput || sourceRowForFallback?.grade_label || defaultGradeLabel)
              : (sourceRowForFallback?.grade_label || defaultGradeLabel);
            const finalRemark = (safeEntryType === "remark" || rowHasSubmittedRemark)
              ? (rowRemarkInput || sourceRowForFallback?.remark || defaultRemark)
              : (sourceRowForFallback?.remark || defaultRemark);

            if (safeEntryType === "remark" || rowHasSubmittedRemark) {
              const excludedConflictIds = [...overlappingRows, ...sameRemarkRows]
                .map((row) => Number(row?.id))
                .filter((id) => Number.isInteger(id) && id > 0);
              const exclusionIds = excludedConflictIds.length ? excludedConflictIds : [0];
              const remarkConflictResult = await db.query(
                `
                  SELECT id, from_percentage, to_percentage
                  FROM score_remarks
                  WHERE organization_id = $1
                    AND class_id = $2
                    AND term_id = $3
                    AND lower(trim(remark)) = lower(trim($4))
                    AND NOT (id = ANY($5::int[]))
                  ORDER BY id DESC
                  LIMIT 1
                `,
                [
                  organizationId,
                  parsedClassId,
                  parsedTermId,
                  finalRemark,
                  exclusionIds,
                ]
              );
              const remarkConflictRow = remarkConflictResult.rows[0] || null;
              if (remarkConflictRow) {
                return res.json({
                  success: false,
                  message: `Class ${parsedClassId}: remark "${finalRemark}" already exists for range ${formatRangeLabel(remarkConflictRow.from_percentage, remarkConflictRow.to_percentage)}.`,
                });
              }
            }

            const conflictingRowIds = [...overlappingRows, ...sameRemarkRows]
              .map((row) => Number(row?.id))
              .filter((id) => Number.isInteger(id) && id > 0);

            if (conflictingRowIds.length) {
              await db.query(
                `
                  DELETE FROM score_remarks
                  WHERE organization_id = $1
                    AND class_id = $2
                    AND term_id = $3
                    AND id = ANY($4::int[])
                `,
                [organizationId, parsedClassId, parsedTermId, conflictingRowIds]
              );
            }

            let upsertedRow = null;
            try {
              const insertResult = await db.query(
                `
                  INSERT INTO score_remarks (organization_id, class_id, term_id, remark, grade_label, from_percentage, to_percentage)
                  VALUES ($1, $2, $3, $4, $5, $6, $7)
                  RETURNING *
                `,
                [organizationId, parsedClassId, parsedTermId, finalRemark, finalGradeLabel, rowFromPct, rowToPct]
              );
              upsertedRow = insertResult.rows[0] || null;
            } catch (insertError) {
              if (
                insertError?.code === "23505"
                && (insertError?.constraint === "unique_score_remark" || insertError?.constraint === "score_remarks_unique")
              ) {
                return res.json({
                  success: false,
                  message: `Class ${parsedClassId}: remark "${finalRemark}" already exists in this term. Use a different score remark text for this range.`,
                });
              }
              throw insertError;
            }

            if (upsertedRow) {
              savedRemarks.push(upsertedRow);
            }
            await setDefaultsSuppressedState(db, organizationId, parsedClassId, parsedTermId, false);
            processedClassIds.push(parsedClassId);
          }
        }

        const uniqueProcessedClassIds = [...new Set(processedClassIds)];
        if (uniqueProcessedClassIds.length) {
          const updatedClassRowsMap = await getClassScoreRemarksRowsByClassIds(
            db,
            organizationId,
            uniqueProcessedClassIds,
            parsedTermId
          );
          Object.assign(classRowsMap, updatedClassRowsMap);
        }

        const includesSubmittedRemark = hasRuleBatch
          ? rowPlans.some((plan) => String(plan?.remark || "").trim().length > 0)
          : hasSubmittedRemark;
        const actionLabel = safeEntryType === "grade"
          ? (includesSubmittedRemark ? "Grade & score rule" : "Grade mapping")
          : "Score remark";
        const processedLabel = uniqueProcessedClassIds.length
          ? `${uniqueProcessedClassIds.length} class(es) updated.`
          : "No class was updated.";
        const bypassCount = [...new Set(skippedOverrideClassIds)].length;
        const bypassLabel = bypassCount
          ? ` ${bypassCount} class(es) bypassed.`
          : "";
        const lockedLabel = lockedSkippedCount
          ? ` ${lockedSkippedCount} locked class update(s) skipped.`
          : "";

        return res.json({
          success: true,
          savedRemarks,
          classRowsMap,
          attemptedClassIds: [...attemptedClassIds],
          processedClassIds: uniqueProcessedClassIds,
          skippedOverrideClassIds: [...new Set(skippedOverrideClassIds)],
          lockedSkippedCount,
          message: `${actionLabel} bulk save complete. ${processedLabel}${bypassLabel}${lockedLabel}`,
        });
      }

      if (Number.isInteger(parsedRowId) && parsedRowId > 0) {
        const editableRowResult = await db.query(
          `
            SELECT id, class_id, term_id, remark, grade_label, from_percentage, to_percentage
            FROM score_remarks
            WHERE id = $1 AND organization_id = $2
            LIMIT 1
          `,
          [parsedRowId, organizationId]
        );

        if (!editableRowResult.rows.length) {
          return res.json({ success: false, message: "Could not find the record to edit." });
        }

        const editableRow = editableRowResult.rows[0];
        const targetClassId = Number(editableRow.class_id);
        const editableTermId = Number(editableRow.term_id) || parsedTermId;
        const editableFromPct = Number(editableRow.from_percentage);
        const editableToPct = Number(editableRow.to_percentage);

        const targetClassLocks = await getLockedClassesForRule(
          db,
          organizationId,
          editableTermId,
          safeEntryType,
          editableFromPct,
          editableToPct,
          [targetClassId]
        );
        if (targetClassLocks.length) {
          const targetClassName = targetClassLocks[0].class_name || `Class ${targetClassId}`;
          return res.json({
            success: false,
            message: `Cannot update locked class: ${targetClassName}. Unlock it first to continue.`,
            lockedClassIds: [targetClassId],
            lockedRange: { from: editableFromPct, to: editableToPct },
          });
        }

        const finalFromPct = Number.isNaN(fromPct) ? Number(editableRow.from_percentage) : fromPct;
        const finalToPct = Number.isNaN(toPct) ? Number(editableRow.to_percentage) : toPct;
        const finalGradeLabel = normalizedGradeLabelInput || editableRow.grade_label || getDefaultGradeLabel((finalFromPct + finalToPct) / 2);
        const finalRemark = hasSubmittedRemark
          ? normalizedRemark
          : (editableRow.remark || "No Remark");

        if (
          Number.isNaN(finalFromPct) ||
          Number.isNaN(finalToPct) ||
          finalFromPct > finalToPct
        ) {
          return res.json({ success: false, message: "Provide a valid percentage range (numeric values, from <= to)." });
        }

        const rangeConflictResult = await db.query(
          `
            SELECT id, remark, grade_label
            FROM score_remarks
            WHERE organization_id = $1
              AND class_id = $2
              AND term_id = $3
              AND from_percentage = $4
              AND to_percentage = $5
              AND id <> $6
            ORDER BY id DESC
            LIMIT 1
          `,
          [organizationId, targetClassId, parsedTermId, finalFromPct, finalToPct, parsedRowId]
        );
        const rangeConflictRow = rangeConflictResult.rows[0] || null;
        if (rangeConflictRow) {
          return res.json({
            success: false,
            message: `Class ${targetClassId}: range ${formatRangeLabel(finalFromPct, finalToPct)} already exists (remark: ${rangeConflictRow.remark || "-"}, grade: ${rangeConflictRow.grade_label || "-"}).`,
          });
        }

        const overlapRangeResult = await db.query(
          `
            SELECT id, from_percentage, to_percentage, remark, grade_label
            FROM score_remarks
            WHERE organization_id = $1
              AND class_id = $2
              AND term_id = $3
              AND from_percentage <= $4
              AND to_percentage >= $5
              AND id <> $6
            ORDER BY from_percentage ASC
            LIMIT 1
          `,
          [organizationId, targetClassId, parsedTermId, finalToPct, finalFromPct, parsedRowId]
        );
        const overlapRangeRow = overlapRangeResult.rows[0] || null;
        if (overlapRangeRow) {
          return res.json({
            success: false,
            message: `Class ${targetClassId}: range ${formatRangeLabel(finalFromPct, finalToPct)} overlaps existing range ${formatRangeLabel(overlapRangeRow.from_percentage, overlapRangeRow.to_percentage)} (remark: ${overlapRangeRow.remark || "-"}, grade: ${overlapRangeRow.grade_label || "-"}).`,
          });
        }

        if (safeEntryType === "remark" || hasSubmittedRemark) {
          const remarkConflictResult = await db.query(
            `
              SELECT id, from_percentage, to_percentage
              FROM score_remarks
              WHERE organization_id = $1
                AND class_id = $2
                AND term_id = $3
                AND lower(trim(remark)) = lower(trim($4))
                AND id <> $5
              ORDER BY id DESC
              LIMIT 1
            `,
            [organizationId, targetClassId, parsedTermId, finalRemark, parsedRowId]
          );
          const remarkConflictRow = remarkConflictResult.rows[0] || null;
          if (remarkConflictRow) {
            return res.json({
              success: false,
              message: `Class ${targetClassId}: remark "${finalRemark}" already exists for range ${formatRangeLabel(remarkConflictRow.from_percentage, remarkConflictRow.to_percentage)}.`,
            });
          }
        }

        const editedResult = await db.query(
          `
            UPDATE score_remarks
            SET from_percentage = $1,
                to_percentage = $2,
                remark = $3,
                grade_label = $4,
                term_id = $5,
                class_id = $6
            WHERE id = $7
            RETURNING *
          `,
          [finalFromPct, finalToPct, finalRemark, finalGradeLabel, parsedTermId, targetClassId, parsedRowId]
        );

        await setDefaultsSuppressedState(db, organizationId, targetClassId, parsedTermId, false);
        classRowsMap[String(targetClassId)] = await getClassScoreRemarksRows(db, organizationId, targetClassId, parsedTermId);

        return res.json({
          success: true,
          savedRemarks: editedResult.rows,
          classRowsMap,
          message: safeEntryType === "grade"
            ? (hasSubmittedRemark ? "Grade & score rule updated successfully." : "Grade mapping updated successfully.")
            : "Score remark updated successfully.",
        });
      }

      for (const parsedClassId of parsedSelectedClassIds) {

        if (action === "deleteDefault") {
          continue;
        }

        const existingRangeResult = await db.query(
          `
            SELECT id, remark, grade_label
            FROM score_remarks
            WHERE organization_id = $1
              AND class_id = $2
              AND term_id = $3
              AND from_percentage = $4
              AND to_percentage = $5
            ORDER BY id DESC
            LIMIT 1
          `,
          [organizationId, parsedClassId, parsedTermId, fromPct, toPct]
        );
        const existingRangeRow = existingRangeResult.rows[0] || null;
        if (existingRangeRow) {
          return res.json({
            success: false,
            message: `Class ${parsedClassId}: range ${formatRangeLabel(fromPct, toPct)} already exists (remark: ${existingRangeRow.remark || "-"}, grade: ${existingRangeRow.grade_label || "-"}).`,
          });
        }

        const overlapRangeResult = await db.query(
          `
            SELECT id, from_percentage, to_percentage, remark, grade_label
            FROM score_remarks
            WHERE organization_id = $1
              AND class_id = $2
              AND term_id = $3
              AND from_percentage <= $4
              AND to_percentage >= $5
            ORDER BY from_percentage ASC
            LIMIT 1
          `,
          [organizationId, parsedClassId, parsedTermId, toPct, fromPct]
        );
        const overlapRangeRow = overlapRangeResult.rows[0] || null;
        if (overlapRangeRow) {
          return res.json({
            success: false,
            message: `Class ${parsedClassId}: range ${formatRangeLabel(fromPct, toPct)} overlaps existing range ${formatRangeLabel(overlapRangeRow.from_percentage, overlapRangeRow.to_percentage)} (remark: ${overlapRangeRow.remark || "-"}, grade: ${overlapRangeRow.grade_label || "-"}).`,
          });
        }

        if (safeEntryType === "remark" || hasSubmittedRemark) {
          const matchingDefaultRow = getDefaultRowForRange(fromPct, toPct);
          const finalRemarkForValidation = hasSubmittedRemark
            ? normalizedRemark
            : (matchingDefaultRow?.remark || getDefaultScoreRemark((fromPct + toPct) / 2));
          const existingRemarkResult = await db.query(
            `
              SELECT id, from_percentage, to_percentage
              FROM score_remarks
              WHERE organization_id = $1
                AND class_id = $2
                AND term_id = $3
                AND lower(trim(remark)) = lower(trim($4))
              ORDER BY id DESC
              LIMIT 1
            `,
            [organizationId, parsedClassId, parsedTermId, finalRemarkForValidation]
          );
          const existingRemarkRow = existingRemarkResult.rows[0] || null;
          if (existingRemarkRow) {
            return res.json({
              success: false,
              message: `Class ${parsedClassId}: remark "${finalRemarkForValidation}" already exists for range ${formatRangeLabel(existingRemarkRow.from_percentage, existingRemarkRow.to_percentage)}.`,
            });
          }
        }
      }

      for (const parsedClassId of parsedSelectedClassIds) {

        if (action === "deleteDefault") {
          await db.query(
            `
              DELETE FROM score_remarks
              WHERE ctid IN (
                SELECT ctid
                FROM score_remarks
                WHERE organization_id = $1
                  AND class_id = $2
                  AND term_id = $3
                  AND from_percentage = $4
                  AND to_percentage = $5
                LIMIT 1
              )
            `,
            [organizationId, parsedClassId, parsedTermId, fromPct, toPct]
          );

          const remainingRows = await getClassScoreRemarksRows(db, organizationId, parsedClassId, parsedTermId);
          await setDefaultsSuppressedState(db, organizationId, parsedClassId, parsedTermId, remainingRows.length === 0);
          classRowsMap[String(parsedClassId)] = remainingRows;
          continue;
        }

        const matchingDefaultRow = getDefaultRowForRange(fromPct, toPct);
        const finalGradeLabel = normalizedGradeLabelInput || matchingDefaultRow?.gradeLabel || getDefaultGradeLabel((fromPct + toPct) / 2);
        const finalRemark = hasSubmittedRemark
          ? normalizedRemark
          : (matchingDefaultRow?.remark || getDefaultScoreRemark((fromPct + toPct) / 2));

        let result;
        try {
          result = await db.query(
            `
              INSERT INTO score_remarks (organization_id, class_id, term_id, remark, grade_label, from_percentage, to_percentage)
              VALUES ($1, $2, $3, $4, $5, $6, $7)
              RETURNING *
            `,
            [organizationId, parsedClassId, parsedTermId, finalRemark, finalGradeLabel, fromPct, toPct]
          );
        } catch (insertError) {
          if (insertError?.code === "23505" && insertError?.constraint === "unique_score_remark") {
            return res.json({
              success: false,
              message: `Class ${parsedClassId}: remark "${finalRemark}" already exists in this term. Use a different score remark text for this range.`,
            });
          }
          throw insertError;
        }

        savedRemarks.push(result.rows[0]);
        await setDefaultsSuppressedState(db, organizationId, parsedClassId, parsedTermId, false);
        classRowsMap[String(parsedClassId)] = await getClassScoreRemarksRows(db, organizationId, parsedClassId, parsedTermId);
      }

      return res.json({
        success: true,
        savedRemarks,
        classRowsMap,
        message:
          action === "deleteDefault"
            ? (safeEntryType === "grade" ? "Default grade mapping deleted successfully." : "Default score remark deleted successfully.")
            : (safeEntryType === "grade"
              ? (hasSubmittedRemark ? "Grade & score rule saved successfully." : "Grade mapping saved successfully.")
              : "Score remark saved successfully."),
      });
    } catch (error) {
      console.error("[saveScoreRemarksAjax] error", error);
      return res.json({ success: false, message: "Failed to save score remark." });
    }
  },

  uploadSignatureImage: async (req, res) => {
    const { file } = req;
    const organizationId = req.session.organizationId;
    const { classId, termId, applyAllClasses, selectedSignatureClasses, signatureName, signatureTitle } =
      req.body;
    await ensureSignatureMetaColumns(db);

    if (!file) {
      req.flash("error", "No signature provided.");
      return res.redirect(
        `/print/reportSettings?classId=${classId}&termId=${termId}`
      );
    }

    try {
      if (!organizationId) {
        req.flash("error", "Organization ID is not set in session.");
        return res.redirect(
          `/print/reportSettings?classId=${classId}&termId=${termId}`
        );
      }

      if (!termId) {
        req.flash("error", "Invalid or missing termId.");
        return res.redirect(`/print/reportSettings?classId=${classId}`);
      }

      const parsedTermId = parseInt(termId, 10);
      if (!Number.isFinite(parsedTermId)) {
        req.flash("error", "Invalid term selected.");
        return res.redirect(`/print/reportSettings?classId=${classId}`);
      }

      let requestedClassIds = [];
      if (applyAllClasses) {
        const allClassesResult = await db.query(
          "SELECT class_id FROM classes WHERE organization_id = $1 AND obsolete_at IS NULL",
          [organizationId]
        );
        requestedClassIds = allClassesResult.rows.map((row) => row.class_id);
      } else if (Array.isArray(selectedSignatureClasses)) {
        requestedClassIds = selectedSignatureClasses;
      } else if (selectedSignatureClasses) {
        requestedClassIds = [selectedSignatureClasses];
      } else if (classId) {
        requestedClassIds = [classId];
      }

      requestedClassIds = parsePositiveIntArray(requestedClassIds);
      if (!requestedClassIds.length) {
        req.flash("error", "Please select at least one valid class.");
        return res.redirect(`/print/reportSettings?classId=${classId}&termId=${parsedTermId}`);
      }

      const classesToApply = await getScopedClassIds(db, organizationId, requestedClassIds);
      if (classesToApply.length !== requestedClassIds.length) {
        req.flash("error", "One or more selected classes are outside this organization.");
        return res.redirect(`/print/reportSettings?classId=${classId}&termId=${parsedTermId}`);
      }

      await ensurePersistentReportSignatures(db, organizationId);
      const timestamp = Date.now();
      const randomSuffix = Math.random().toString(36).substring(2, 8);
      const filename = `signature-${timestamp}-${randomSuffix}.png`;
      const key = `images/reportsignature/${organizationId}/${filename}`;
      const uploadedKey = await uploadToS3(key, file);
      const replacedSignaturePaths = new Set();
      
      console.log(`[uploadSignatureImage] Created new signature: ${filename} for classes:`, classesToApply);

      for (const currentClassId of classesToApply) {
        const existingSignatureResult = await db.query(
          `SELECT signature_image_path 
           FROM report_settings 
           WHERE organization_id = $1 AND class_id = $2 AND term_id = $3`,
          [organizationId, currentClassId, REPORT_SIGNATURE_TERM_ID]
        );

        const existingSignaturePath = existingSignatureResult.rows[0]?.signature_image_path;
        if (existingSignaturePath && existingSignaturePath !== uploadedKey) {
          replacedSignaturePaths.add(existingSignaturePath);
        }

        await db.query(
          `INSERT INTO report_settings (organization_id, class_id, term_id, signature_image_path, signature_name, signature_title)
           VALUES ($1, $2, $3, $4, $5, $6)
           ON CONFLICT (organization_id, class_id, term_id)
           DO UPDATE SET signature_image_path = EXCLUDED.signature_image_path,
                         signature_name = EXCLUDED.signature_name,
                         signature_title = EXCLUDED.signature_title`,
          [organizationId, currentClassId, REPORT_SIGNATURE_TERM_ID, uploadedKey, signatureName || null, signatureTitle || null]
        );

      }

      for (const replacedPath of replacedSignaturePaths) {
        const remainingAssignments = await db.query(
          `SELECT 1
           FROM report_settings
           WHERE organization_id = $1 AND term_id = $2 AND signature_image_path = $3
           LIMIT 1`,
          [organizationId, REPORT_SIGNATURE_TERM_ID, replacedPath]
        );
        if (!remainingAssignments.rows.length) {
          await setSignatureObsolete(db, organizationId, "report", replacedPath, true, req.session.userId);
        }
      }

      req.flash("success", "Signature image uploaded successfully.");
      res.redirect(`/print/reportSettings?classId=${classId}&termId=${parsedTermId}`);
    } catch (error) {
      console.error("[uploadSignatureImage] error", error);
      req.flash("error", "Failed to upload signature image.");
      res.redirect(`/print/reportSettings?classId=${classId}&termId=${termId}`);
    }
  },

  

  deleteSignatureForClass: async (req, res) => {
    const organizationId = req.session.organizationId;
    const { classId, termId } = req.query;

    if (!organizationId) {
      req.flash("error", "Organization ID is not set in session.");
      return res.redirect(`/print/reportSettings?classId=${classId}&termId=${termId}`);
    }

    if (!termId || !classId) {
      req.flash("error", "Invalid or missing parameters.");
      return res.redirect(`/print/reportSettings`);
    }

    const parsedTermId = parseInt(termId, 10);
    const parsedClassId = parseInt(classId, 10);
    if (!Number.isFinite(parsedTermId) || !Number.isFinite(parsedClassId)) {
      req.flash("error", "Invalid class or term.");
      return res.redirect(`/print/reportSettings?classId=${classId}&termId=${termId}`);
    }

    try {
      const scopedClassIds = await getScopedClassIds(db, organizationId, [parsedClassId]);
      if (!scopedClassIds.length) {
        req.flash("error", "Selected class is outside this organization.");
        return res.redirect(`/print/reportSettings?classId=${classId}&termId=${termId}`);
      }

      // Get the signature path before deleting
      await ensurePersistentReportSignatures(db, organizationId);
      const sigResult = await db.query(
        "SELECT signature_image_path FROM report_settings WHERE organization_id = $1 AND class_id = $2 AND term_id = $3",
        [organizationId, parsedClassId, REPORT_SIGNATURE_TERM_ID]
      );
      const signaturePath = sigResult.rows[0]?.signature_image_path;

      // Remove the signature assignment for this class
      await db.query(
        "UPDATE report_settings SET signature_image_path = NULL WHERE organization_id = $1 AND class_id = $2 AND term_id = $3",
        [organizationId, parsedClassId, REPORT_SIGNATURE_TERM_ID]
      );

      // Check if this signature is used by any other class
      if (signaturePath) {
        const otherClassesResult = await db.query(
          "SELECT COUNT(*) as count FROM report_settings WHERE organization_id = $1 AND term_id = $2 AND signature_image_path = $3",
          [organizationId, REPORT_SIGNATURE_TERM_ID, signaturePath]
        );

        const otherClassesCount = parseInt(otherClassesResult.rows[0]?.count || 0);

        if (otherClassesCount === 0) {
          if (await signatureStillUsed(db, organizationId, signaturePath)) {
            await setSignatureObsolete(db, organizationId, "report", signaturePath, true, req.session.userId);
          } else {
            const s3Prefix = `https://${process.env.S3_BUCKET_NAME}.s3.${process.env.AWS_REGION}.amazonaws.com/`;
            const signatureKey = signaturePath.startsWith(s3Prefix)
              ? signaturePath.substring(s3Prefix.length)
              : signaturePath;
            await deleteSignatureFileIfUnused(organizationId, signatureKey);
          }
        }
      }

      req.flash("success", "Signature removed from class successfully.");
      res.redirect(`/print/reportSettings?classId=${classId}&termId=${termId}`);
    } catch (error) {
      console.error("[deleteSignatureForClass] error", error);
      req.flash("error", "Failed to remove signature.");
      res.redirect(`/print/reportSettings?classId=${classId}&termId=${termId}`);
    }
  },

  deleteEntireSignature: async (req, res) => {
    const organizationId = req.session.organizationId;
    const { signaturePath, termId } = req.query;

    if (!organizationId) {
      req.flash("error", "Organization ID is not set in session.");
      return res.redirect(`/print/reportSettings?termId=${termId}`);
    }

    if (!termId || !signaturePath) {
      req.flash("error", "Invalid or missing parameters.");
      return res.redirect(`/print/reportSettings?termId=${termId}`);
    }

    const parsedTermId = parseInt(termId, 10);
    if (!Number.isFinite(parsedTermId)) {
      req.flash("error", "Invalid term.");
      return res.redirect(`/print/reportSettings?termId=${termId}`);
    }

    try {
      await ensurePersistentReportSignatures(db, organizationId);
      const ownershipResult = await db.query(
        `SELECT COUNT(*)::int AS count
         FROM report_settings
         WHERE organization_id = $1 AND term_id = $2 AND signature_image_path = $3`,
        [organizationId, REPORT_SIGNATURE_TERM_ID, signaturePath]
      );
      const ownedCount = Number(ownershipResult.rows[0]?.count || 0);
      if (ownedCount === 0) {
        req.flash("error", "Signature not found in this organization.");
        return res.redirect(`/print/reportSettings?termId=${parsedTermId}`);
      }

      const blocker = await signatureDeleteBlocker(organizationId, REPORT_SIGNATURE_TERM_ID, signaturePath);
      if (blocker) {
        if (wantsJson(req)) return res.status(409).json({ success: false, message: blocker, canObsolete: true });
        req.flash("error", blocker);
        return res.redirect(`/print/reportSettings?termId=${parsedTermId}`);
      }

      // Remove signature from all classes in this organization and term
      await db.query(
        "UPDATE report_settings SET signature_image_path = NULL WHERE organization_id = $1 AND term_id = $2 AND signature_image_path = $3",
        [organizationId, REPORT_SIGNATURE_TERM_ID, signaturePath]
      );

      if (await signatureStillUsed(db, organizationId, signaturePath)) {
        await setSignatureObsolete(db, organizationId, "report", signaturePath, true, req.session.userId);
      } else {
        const s3Prefix = `https://${process.env.S3_BUCKET_NAME}.s3.${process.env.AWS_REGION}.amazonaws.com/`;
        const signatureKey = signaturePath.startsWith(s3Prefix)
          ? signaturePath.substring(s3Prefix.length)
          : signaturePath;
        await deleteSignatureFileIfUnused(organizationId, signatureKey);
      }

      req.flash("success", "Signature removed from current use.");
      res.redirect(`/print/reportSettings?termId=${parsedTermId}`);
    } catch (error) {
      console.error("[deleteEntireSignature] error", error);
      req.flash("error", "Failed to delete signature.");
      res.redirect(`/print/reportSettings?termId=${parsedTermId}`);
    }
  },

  addClassesToSignature: async (req, res) => {
    const { signaturePath, termId, selectedClasses } = req.body;
    const organizationId = req.session.organizationId;

    console.log("[addClassesToSignature] incoming", {
      signaturePath,
      termId,
      selectedClasses,
      organizationId,
    });

    try {
      if (!organizationId) {
        return res.json({ success: false, message: "Organization ID is not set in session." });
      }

      if (!termId || !signaturePath || !Array.isArray(selectedClasses) || selectedClasses.length === 0) {
        return res.json({ success: false, message: "Invalid parameters." });
      }

      const parsedTermId = parseInt(termId, 10);
      if (!Number.isFinite(parsedTermId)) {
        return res.json({ success: false, message: "Invalid term." });
      }

      await ensurePersistentReportSignatures(db, organizationId);
      const ownershipResult = await db.query(
        `SELECT COUNT(*)::int AS count
         FROM report_settings
         WHERE organization_id = $1 AND term_id <> -1 AND signature_image_path = $2`,
        [organizationId, signaturePath]
      );
      const ownedCount = Number(ownershipResult.rows[0]?.count || 0);
      if (ownedCount === 0) {
        return res.json({ success: false, message: "Signature not found in this organization." });
      }
      if ((await obsoleteSignaturePaths(db, organizationId, "report")).has(String(signaturePath))) {
        return res.json({ success: false, message: "This signature is obsolete. Restore it first to add it to more classes." });
      }

      const requestedClassIds = parsePositiveIntArray(selectedClasses);
      const validClassIds = await getScopedClassIds(db, organizationId, requestedClassIds);
      if (!requestedClassIds.length || validClassIds.length !== requestedClassIds.length) {
        return res.json({ success: false, message: "One or more selected classes are outside this organization." });
      }

      // Add signature to selected classes
      for (const parsedClassId of validClassIds) {
        
        await db.query(
          `
            INSERT INTO report_settings (organization_id, class_id, term_id, signature_image_path)
            VALUES ($1, $2, $3, $4)
            ON CONFLICT (organization_id, class_id, term_id)
            DO UPDATE SET signature_image_path = EXCLUDED.signature_image_path
          `,
          [organizationId, parsedClassId, REPORT_SIGNATURE_TERM_ID, signaturePath]
        );
      }

      console.log("[addClassesToSignature] Successfully added classes to signature");
      res.json({ success: true });
    } catch (error) {
      console.error("[addClassesToSignature] error", error);
      res.json({ success: false, message: "Failed to add classes to signature." });
    }
  },

  // Transcript Signature Methods
  uploadTranscriptSignature: async (req, res) => {
    const { file } = req;
    const organizationId = req.session.organizationId;
    const { selectedTranscriptClasses, transcriptSignatureName, transcriptSignatureTitle } = req.body;
    await ensureSignatureMetaColumns(db);

    if (!file) {
      req.flash("error", "No signature provided.");
      return res.redirect(`/print/reportSettings`);
    }

    try {
      if (!organizationId) {
        req.flash("error", "Organization ID is not set in session.");
        return res.redirect(`/print/reportSettings`);
      }

      const normalizedTranscriptClasses = Array.isArray(selectedTranscriptClasses)
        ? selectedTranscriptClasses
        : selectedTranscriptClasses
        ? [selectedTranscriptClasses]
        : [];

      if (normalizedTranscriptClasses.length === 0) {
        req.flash("error", "Please select at least one class.");
        return res.redirect(`/print/reportSettings`);
      }

      const requestedClassIds = parsePositiveIntArray(normalizedTranscriptClasses);
      const classesToApply = await getScopedClassIds(db, organizationId, requestedClassIds);
      if (!requestedClassIds.length || classesToApply.length !== requestedClassIds.length) {
        req.flash("error", "One or more selected classes are outside this organization.");
        return res.redirect(`/print/reportSettings`);
      }

      const timestamp = Date.now();
      const randomSuffix = Math.random().toString(36).substring(2, 8);
      const filename = `transcript-signature-${timestamp}-${randomSuffix}.png`;
      const key = `images/transcriptsignature/${organizationId}/${filename}`;
      const uploadedKey = await uploadToS3(key, file);
      
      console.log(`[uploadTranscriptSignature] Created new transcript signature: ${filename} for classes:`, classesToApply);

      const transcriptTermId = -1; // Transcript signatures use term_id = -1

      for (const currentClassId of classesToApply) {
        // Get existing transcript signature
        const existingSignatureResult = await db.query(
          `SELECT signature_image_path 
           FROM report_settings 
           WHERE organization_id = $1 AND class_id = $2 AND term_id = $3`,
          [organizationId, currentClassId, transcriptTermId]
        );

        const existingSignaturePath = existingSignatureResult.rows[0]?.signature_image_path;

        // Insert or update
        await db.query(
          `INSERT INTO report_settings (organization_id, class_id, term_id, signature_image_path, signature_name, signature_title)
           VALUES ($1, $2, $3, $4, $5, $6)
           ON CONFLICT (organization_id, class_id, term_id)
           DO UPDATE SET signature_image_path = EXCLUDED.signature_image_path,
                         signature_name = EXCLUDED.signature_name,
                         signature_title = EXCLUDED.signature_title`,
          [organizationId, currentClassId, transcriptTermId, uploadedKey, transcriptSignatureName || null, transcriptSignatureTitle || null]
        );

        // Cleanup old signature if orphaned
        if (existingSignaturePath && existingSignaturePath !== uploadedKey) {
          const otherUsesResult = await db.query(
            `SELECT COUNT(*) as count 
             FROM report_settings 
             WHERE organization_id = $1 AND term_id = $2 AND signature_image_path = $3`,
            [organizationId, transcriptTermId, existingSignaturePath]
          );

          const otherUsesCount = parseInt(otherUsesResult.rows[0]?.count || 0);

          if (otherUsesCount === 0) {
            const s3Prefix = `https://${process.env.S3_BUCKET_NAME}.s3.${process.env.AWS_REGION}.amazonaws.com/`;
            let oldSignatureKey = existingSignaturePath;
            if (existingSignaturePath.startsWith(s3Prefix)) {
              oldSignatureKey = existingSignaturePath.substring(s3Prefix.length);
            }
            await deleteSignatureFileIfUnused(organizationId, oldSignatureKey);
            console.log(`[uploadTranscriptSignature] Deleted orphaned signature: ${oldSignatureKey}`);
          }
        }
      }

      req.flash("success", "Transcript signature uploaded successfully.");
      res.redirect(`/print/reportSettings`);
    } catch (error) {
      console.error("[uploadTranscriptSignature] error", error);
      req.flash("error", "Failed to upload transcript signature.");
      res.redirect(`/print/reportSettings`);
    }
  },

  deleteTranscriptSignatureForClass: async (req, res) => {
    const organizationId = req.session.organizationId;
    const { classId } = req.query;

    try {
      const transcriptTermId = -1;
      const parsedClassId = parseInt(classId, 10);
      if (!Number.isFinite(parsedClassId)) {
        req.flash("error", "Invalid class.");
        return res.redirect(`/print/reportSettings`);
      }

      const scopedClassIds = await getScopedClassIds(db, organizationId, [parsedClassId]);
      if (!scopedClassIds.length) {
        req.flash("error", "Selected class is outside this organization.");
        return res.redirect(`/print/reportSettings`);
      }

      const sigResult = await db.query(
        "SELECT signature_image_path FROM report_settings WHERE organization_id = $1 AND class_id = $2 AND term_id = $3",
        [organizationId, parsedClassId, transcriptTermId]
      );
      const signaturePath = sigResult.rows[0]?.signature_image_path;

      await db.query(
        "UPDATE report_settings SET signature_image_path = NULL WHERE organization_id = $1 AND class_id = $2 AND term_id = $3",
        [organizationId, parsedClassId, transcriptTermId]
      );

      if (signaturePath) {
        const otherClassesResult = await db.query(
          "SELECT COUNT(*) as count FROM report_settings WHERE organization_id = $1 AND term_id = $2 AND signature_image_path = $3",
          [organizationId, transcriptTermId, signaturePath]
        );

        const otherClassesCount = parseInt(otherClassesResult.rows[0]?.count || 0);

        if (otherClassesCount === 0) {
          const s3Prefix = `https://${process.env.S3_BUCKET_NAME}.s3.${process.env.AWS_REGION}.amazonaws.com/`;
          let signatureKey = signaturePath;
          if (signaturePath.startsWith(s3Prefix)) {
            signatureKey = signaturePath.substring(s3Prefix.length);
          }
          await deleteSignatureFileIfUnused(organizationId, signatureKey);
          console.log(`[deleteTranscriptSignatureForClass] Deleted orphaned signature: ${signatureKey}`);
        }
      }

      req.flash("success", "Transcript signature removed from class.");
      res.redirect(`/print/reportSettings`);
    } catch (error) {
      console.error("[deleteTranscriptSignatureForClass] error", error);
      req.flash("error", "Failed to remove transcript signature.");
      res.redirect(`/print/reportSettings`);
    }
  },

  deleteEntireTranscriptSignature: async (req, res) => {
    const organizationId = req.session.organizationId;
    const { signaturePath } = req.query;

    try {
      const transcriptTermId = -1;

      const ownershipResult = await db.query(
        `SELECT COUNT(*)::int AS count
         FROM report_settings
         WHERE organization_id = $1 AND term_id = $2 AND signature_image_path = $3`,
        [organizationId, transcriptTermId, signaturePath]
      );
      const ownedCount = Number(ownershipResult.rows[0]?.count || 0);
      if (ownedCount === 0) {
        req.flash("error", "Signature not found in this organization.");
        return res.redirect(`/print/reportSettings`);
      }

      const blocker = await signatureDeleteBlocker(organizationId, transcriptTermId, signaturePath);
      if (blocker) {
        if (wantsJson(req)) return res.status(409).json({ success: false, message: blocker, canObsolete: true });
        req.flash("error", blocker);
        return res.redirect(`/print/reportSettings`);
      }

      await db.query(
        "UPDATE report_settings SET signature_image_path = NULL WHERE organization_id = $1 AND term_id = $2 AND signature_image_path = $3",
        [organizationId, transcriptTermId, signaturePath]
      );

      const s3Prefix = `https://${process.env.S3_BUCKET_NAME}.s3.${process.env.AWS_REGION}.amazonaws.com/`;
      let signatureKey = signaturePath;
      if (signaturePath.startsWith(s3Prefix)) {
        signatureKey = signaturePath.substring(s3Prefix.length);
      }
      await deleteSignatureFileIfUnused(organizationId, signatureKey);

      console.log(`[deleteEntireTranscriptSignature] Deleted signature: ${signatureKey}`);
      req.flash("success", "Transcript signature deleted successfully.");
      res.redirect(`/print/reportSettings`);
    } catch (error) {
      console.error("[deleteEntireTranscriptSignature] error", error);
      req.flash("error", "Failed to delete transcript signature.");
      res.redirect(`/print/reportSettings`);
    }
  },

  addClassesToTranscriptSignature: async (req, res) => {
    const { signaturePath, selectedClasses } = req.body;
    const organizationId = req.session.organizationId;

    try {
      if (!organizationId) {
        return res.json({ success: false, message: "Organization ID is not set in session." });
      }

      if (!signaturePath || !Array.isArray(selectedClasses) || selectedClasses.length === 0) {
        return res.json({ success: false, message: "Invalid parameters." });
      }

      const transcriptTermId = -1;

      const ownershipResult = await db.query(
        `SELECT COUNT(*)::int AS count
         FROM report_settings
         WHERE organization_id = $1 AND term_id = $2 AND signature_image_path = $3`,
        [organizationId, transcriptTermId, signaturePath]
      );
      const ownedCount = Number(ownershipResult.rows[0]?.count || 0);
      if (ownedCount === 0) {
        return res.json({ success: false, message: "Signature not found in this organization." });
      }
      if ((await obsoleteSignaturePaths(db, organizationId, "transcript")).has(String(signaturePath))) {
        return res.json({ success: false, message: "This signature is obsolete. Restore it first to add it to more classes." });
      }

      const requestedClassIds = parsePositiveIntArray(selectedClasses);
      const validClassIds = await getScopedClassIds(db, organizationId, requestedClassIds);
      if (!requestedClassIds.length || validClassIds.length !== requestedClassIds.length) {
        return res.json({ success: false, message: "One or more selected classes are outside this organization." });
      }

      for (const parsedClassId of validClassIds) {
        
        await db.query(
          `INSERT INTO report_settings (organization_id, class_id, term_id, signature_image_path)
           VALUES ($1, $2, $3, $4)
           ON CONFLICT (organization_id, class_id, term_id)
           DO UPDATE SET signature_image_path = EXCLUDED.signature_image_path`,
          [organizationId, parsedClassId, transcriptTermId, signaturePath]
        );
      }

      res.json({ success: true });
    } catch (error) {
      console.error("[addClassesToTranscriptSignature] error", error);
      res.json({ success: false, message: "Failed to add classes to transcript signature." });
    }
  },

  meritSheetPage: async (req, res) => {
    const { classId, termId } = req.query;
    const organizationId = req.session.organizationId;

    try {
      // Fetch organization details
      const organizationResult = await db.query(
        `
            SELECT organization_name, logo_path 
            FROM organizations 
            WHERE organization_id = $1
        `,
        [organizationId]
      );

      const organization = organizationResult.rows[0];
      if (!organization) {
        return res.status(404).send("Organization not found.");
      }

      const logoUrl = organization.logo_path
        ? `https://${process.env.S3_BUCKET_NAME}.s3.amazonaws.com/${organization.logo_path}`
        : null;

      // Fetch class, term, and school year information
      const classDetailsResult = await db.query(
        `
            SELECT c.class_name, t.term_name, sy.year_label
            FROM classes c
            JOIN terms t ON c.class_id = $1 AND t.term_id = $2
            JOIN school_years sy ON t.school_year_id = sy.id
            WHERE c.organization_id = $3
        `,
        [classId, termId, organizationId]
      );

      if (classDetailsResult.rows.length === 0) {
        return res.status(404).send("Class or term details not found.");
      }

      const {
        class_name: className,
        term_name: termName,
        year_label: schoolYear,
      } = classDetailsResult.rows[0];

      const studentIdSettings = await getOrganizationStudentIdSettings(db, organizationId);
      const orgNameDisplayFormat = req.session?.nameDisplayFormat;

      // Fetch subjects for the class
      const subjectsResult = await db.query(
        `
            SELECT subject_id, subject_name
            FROM subjects
            WHERE class_id = $1 AND organization_id = $2
            ORDER BY subject_name ASC, subject_id ASC
        `,
        [classId, organizationId]
      );

      const subjects = await Promise.all(
        subjectsResult.rows.map(async (subject) => {
          const assessmentsResult = await db.query(
            `
                SELECT assessment_id, title, weight, category
                FROM assessments
                WHERE subject_id = $1 AND class_id = $2 AND term_id = $3 AND organization_id = $4
                ORDER BY assessment_id ASC
            `,
            [subject.subject_id, classId, termId, organizationId]
          );

          return {
            ...subject,
            assessments: assessmentsResult.rows,
          };
        })
      );

      // "Change selection" links carry the previous choices so the form
      // reopens with them ticked. The ids only pre-tick boxes in this class's
      // own list. A fresh visit starts with nothing ticked and the default
      // columns.
      const linkedAssessmentIds = String(req.query.assessments || "")
        .split(",")
        .map((value) => Number(value))
        .filter((value) => Number.isInteger(value) && value > 0);
      const previousSelection = {
        assessmentIds: linkedAssessmentIds,
        columns: meritSheetColumnFlags(parseMeritSheetColumns(req.query.columns)),
      };

      // Render the page with organization name and logo
      const isEmbedded = isEmbeddedRequest(req, "meritSheetPage");
      res.render("print/meritSheetPage", {
        title: "Merit Sheet Page",
        isEmbedded,
        hideGlobalHeader: isEmbedded,
        hideGlobalFooter: isEmbedded,
        hideGlobalChatbot: isEmbedded,
        classId,
        termId,
        className,
        termName,
        schoolYear,
        subjects,
        meritSheet: [], // Initialize meritSheet to avoid ReferenceError
        previousSelection,
        orgName: organization.organization_name,
        logoUrl: logoUrl,
      });
    } catch (error) {
            res.status(500).send("Failed to load merit sheet page.");
    }
  },

  getAssessmentsForSubject: async (req, res) => {
    const { subjectId, classId, termId } = req.query;
    const organizationId = req.session.organizationId;

    try {
      // Fetch assessments for the specified subject, class, term, and organization
      const assessmentsResult = await db.query(
        `
            SELECT a.assessment_id, a.title, a.weight, a.category, a.max_score
            FROM assessments a
            WHERE a.subject_id = $1 AND a.class_id = $2 AND a.term_id = $3 AND a.organization_id = $4
        `,
        [subjectId, classId, termId, organizationId]
      );

      res.json(assessmentsResult.rows);
    } catch (error) {
            res.status(500).send("Failed to fetch assessments.");
    }
  },

  generateMeritSheet: async (req, res) => {
    const organizationId = req.session.organizationId;
    const isEmbedded = isEmbeddedRequest(req, "meritSheetPage");
    const meritSheetBaseUrl = `/print/meritSheetPage${isEmbedded ? "?embed=workspace" : ""}`;

    // Accept payload from POST body or GET query; fall back to last run for refreshes
    const payload = req.method === 'GET' ? req.query : req.body;
    let { classId, termId, selectedSubjects, selectedAssessments, columns } = payload;

    // Helper to normalize ids from array, comma string, or single value
    const normalizeIds = (input) => {
      if (!input) return [];
      if (Array.isArray(input)) return input.map((id) => Number(id)).filter((n) => !Number.isNaN(n));
      if (typeof input === 'string' && input.includes(',')) {
        return input
          .split(',')
          .map((id) => Number(id.trim()))
          .filter((n) => !Number.isNaN(n));
      }
      const single = Number(input);
      return Number.isNaN(single) ? [] : [single];
    };

    // Fall back to last successful run stored in session when refreshing
    if ((!classId || !termId || !selectedSubjects || !selectedAssessments) && req.session.lastMeritSheet) {
      const last = req.session.lastMeritSheet;
      classId = classId || last.classId;
      termId = termId || last.termId;
      if (!selectedSubjects) selectedSubjects = last.selectedSubjectIds;
      if (!selectedAssessments) selectedAssessments = last.selectedAssessmentIds;
      if (columns === undefined) columns = last.columns;
    }

    const subjectIds = normalizeIds(selectedSubjects);
    const assessmentIds = normalizeIds(selectedAssessments);
    const columnKeys = parseMeritSheetColumns(columns);

    try {
      if (!classId || !termId || !organizationId || !subjectIds.length || !assessmentIds.length) {
        // Redirect to the base page if we don't have enough info (e.g., first load without form submit)
        return res.redirect(meritSheetBaseUrl);
      }

      // Parse as integers
      const parsedClassId = parseInt(classId, 10);
      const parsedTermId = parseInt(termId, 10);

      if (isNaN(parsedClassId) || isNaN(parsedTermId)) {
        req.flash('error', 'Invalid class or term ID.');
        return res.redirect(meritSheetBaseUrl);
      }

      const meritSheetResult = await buildMeritSheetData(db, {
        organizationId,
        classId: parsedClassId,
        termId: parsedTermId,
        subjectIds,
        assessmentIds,
        nameDisplayFormat: req.session?.nameDisplayFormat,
      });

      const organization = meritSheetResult.organization;
      if (!organization) {
        return res.status(404).send("Organization not found.");
      }

      const logoUrl = organization.logo_path
        ? `https://${process.env.S3_BUCKET_NAME}.s3.amazonaws.com/${organization.logo_path}`
        : null;

      if (!meritSheetResult.classDetails) {
        req.flash("error", "Class or term details not found. Please regenerate.");
        const qs = parsedClassId && parsedTermId
          ? `?classId=${parsedClassId}&termId=${parsedTermId}${isEmbedded ? "&embed=workspace" : ""}`
          : (isEmbedded ? "?embed=workspace" : "");
        return res.redirect(`/print/meritSheetPage${qs}`);
      }

      const {
        class_name: className,
        term_name: termName,
        year_label: schoolYear,
      } = meritSheetResult.classDetails;
      const selectedSubjectsData = meritSheetResult.subjects;
      const meritSheetData = meritSheetResult.meritSheet;

      // Cache last run to support refresh on the same URL (before render in case render fails)
      req.session.lastMeritSheet = {
        classId: parsedClassId,
        termId: parsedTermId,
        selectedSubjectIds: subjectIds,
        selectedAssessmentIds: assessmentIds,
        columns: columnKeys,
      };

      res.render("print/meritSheetPage", {
        title: "Merit Sheet",
        isEmbedded,
        hideGlobalHeader: isEmbedded,
        hideGlobalFooter: isEmbedded,
        hideGlobalChatbot: isEmbedded,
        orgName: organization.organization_name,
        logoUrl,
        className,
        termName,
        schoolYear,
        subjects: selectedSubjectsData,
        meritSheet: meritSheetData,
        meritColumns: meritSheetColumnFlags(columnKeys),
        meritSheetSelection: {
          classId: parsedClassId,
          termId: parsedTermId,
          subjectIds,
          assessmentIds,
          columns: columnKeys,
        },
        changeSelectionUrl: `/print/meritSheetPage?${new URLSearchParams({
          classId: String(parsedClassId),
          termId: String(parsedTermId),
          assessments: assessmentIds.join(","),
          columns: ["name", ...columnKeys].join(","),
          ...(isEmbedded ? { embed: "workspace" } : {}),
        }).toString()}`,
      });
    } catch (error) {
      console.error("[generateMeritSheet] Error:", {
        organizationId,
        classId,
        termId,
        error,
      });
      res.status(500).send("Failed to generate merit sheet.");
    }
  },

  // Merit sheet as a PDF, rendered from the merit sheet page itself.
  downloadMeritSheet: async (req, res) => {
    try {
      const organizationId = Number(req.session.organizationId);
      const classId = Number(req.body?.classId);
      const termId = Number(req.body?.termId);
      const subjectIds = parsePositiveIntArray(req.body?.subjectIds);
      const assessmentIds = parsePositiveIntArray(req.body?.assessmentIds);
      const columnKeys = parseMeritSheetColumns(req.body?.columns);

      if (!organizationId || !classId || !termId || !subjectIds.length || !assessmentIds.length) {
        return res.status(400).json({ success: false, message: "Select at least one subject and one assessment." });
      }

      const sessionCookie = sessionCookieFromHeader(req.headers.cookie);
      if (!sessionCookie) {
        return res.status(401).json({ success: false, message: "Session cookie missing. Refresh the page and try again." });
      }

      const [classResult, termResult] = await Promise.all([
        db.query(`SELECT class_name FROM classes WHERE class_id = $1 AND organization_id = $2`, [classId, organizationId]),
        db.query(`SELECT term_name FROM terms WHERE term_id = $1 AND organization_id = $2`, [termId, organizationId]),
      ]);
      if (!classResult.rows.length || !termResult.rows.length) {
        return res.status(404).json({ success: false, message: "Class or term not found." });
      }

      const pdfBuffer = await renderMeritSheetPdf({
        baseUrl: `${req.protocol}://${req.get("host")}`,
        sessionCookie,
        classId,
        termId,
        subjectIds,
        assessmentIds,
        columns: columnKeys,
      });

      const fileName = `merit_sheet_${safeFileSegment(classResult.rows[0].class_name, `class_${classId}`)}_${safeFileSegment(termResult.rows[0].term_name, `term_${termId}`)}.pdf`;
      res.setHeader("Content-Type", "application/pdf");
      res.setHeader("Content-Disposition", `attachment; filename="${fileName}"`);
      res.setHeader("Content-Length", String(pdfBuffer.length));
      return res.send(pdfBuffer);
    } catch (error) {
      console.error("[downloadMeritSheet] Error:", error);
      return res.status(500).json({ success: false, message: error?.userMessage || "Failed to download the merit sheet. Please try again." });
    }
  },

  saveReportChanges: async (req, res) => {
    const { classId, termId } = req.query;
    const organizationId = req.session.organizationId;
    const { studentReports } = req.body;
    const actorUserId = Number(req.session.userId || req.session?.user?.user_id) || null;
    const activityBatchId = `rsave_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  
    if (!organizationId || !classId || !termId || !studentReports) {
      return res.status(400).send("Missing required fields.");
    }
  
    try {
      await ensureStudentReportManualAttendanceColumn(db);
      await ensureStudentReportPaygiraManualDataColumn(db);
      await ensureStudentReportCustomRemarksColumn(db);
      await ensureDeliveryAuditTable(db);
      await cleanupDeliveryHistoryRetention(db);
      const parsedClassId = parseInt(classId, 10);
      const parsedTermId = parseInt(termId, 10);

      if (!Number.isFinite(parsedClassId) || !Number.isFinite(parsedTermId)) {
        return res.status(400).send("Invalid class or term.");
      }

      const [scopedClassIds, scopedTerm] = await Promise.all([
        getScopedClassIds(db, organizationId, [parsedClassId]),
        getScopedTermRecord(db, organizationId, parsedTermId),
      ]);

      if (!scopedClassIds.length || !scopedTerm) {
        return res.status(404).send("Class or term not found for this organization.");
      }

      const requestedStudentIds = parsePositiveIntArray(studentReports.map((studentReport) => studentReport?.studentId));
      const validStudentIds = await getScopedStudentIdsForClassTerm(
        db,
        organizationId,
        parsedClassId,
        parsedTermId,
        requestedStudentIds,
      );
      const validStudentIdSet = new Set(validStudentIds);

      const actorNameResult = actorUserId
        ? await db.query(
            `SELECT COALESCE(NULLIF(TRIM(CONCAT(first_name, ' ', last_name)), ''), email, 'Unknown') AS actor_name
             FROM users
             WHERE user_id = $1 AND organization_id = $2
             LIMIT 1`,
            [actorUserId, organizationId]
          )
        : { rows: [] };
      const actorName = String(actorNameResult.rows[0]?.actor_name || 'Unknown').trim() || 'Unknown';

      const studentNamesResult = validStudentIds.length
        ? await db.query(
            `SELECT student_id, COALESCE(NULLIF(TRIM(CONCAT(first_name, ' ', last_name)), ''), CONCAT('Student ', student_id)) AS student_name
             FROM students
             WHERE organization_id = $1 AND student_id = ANY($2::int[])`,
            [organizationId, validStudentIds]
          )
        : { rows: [] };
      const studentNameById = new Map(
        (studentNamesResult.rows || []).map((row) => [Number(row.student_id), String(row.student_name || '').trim()])
      );

      if (requestedStudentIds.length !== validStudentIds.length) {
        return res.status(400).send("One or more students do not belong to the selected class and term.");
      }
  
      // One connection and one transaction for the whole save: every
      // student's changes are kept, or none are.
      const client = await db.connect();
      const savedStudentIds = [];
      try {
        await client.query("BEGIN");

        for (const studentReport of studentReports) {
          const {
            studentId,
            conductRemarks,
            attitudeRemarks,
            interestRemarks,
            teacherRemarks,
            customRemarks,
            promotionStatus,       // ✅ from frontend
            promotionClassId,      // ✅ from frontend
            manualAttendancePresentDays,
            manualAttendanceTotalDays,
            paygiraManualData,
          } = studentReport;
  
          if (!studentId || isNaN(studentId) || studentId <= 0) {
                      continue; // skip invalid rows
          }

          if (!validStudentIdSet.has(Number(studentId))) {
            continue;
          }
  
          const manualAttendanceProvided = Object.prototype.hasOwnProperty.call(studentReport, "manualAttendancePresentDays");
          let manualAttendanceValue = null;
          if (manualAttendanceProvided && manualAttendancePresentDays !== "" && manualAttendancePresentDays !== null && manualAttendancePresentDays !== undefined) {
            const parsedManualAttendance = parseInt(manualAttendancePresentDays, 10);
            manualAttendanceValue = Number.isFinite(parsedManualAttendance) && parsedManualAttendance >= 0
              ? parsedManualAttendance
              : null;
          }

          const manualAttendanceTotalProvided = Object.prototype.hasOwnProperty.call(studentReport, "manualAttendanceTotalDays");
          let manualAttendanceTotalValue = null;
          if (manualAttendanceTotalProvided && manualAttendanceTotalDays !== "" && manualAttendanceTotalDays !== null && manualAttendanceTotalDays !== undefined) {
            const parsedManualAttendanceTotal = parseInt(manualAttendanceTotalDays, 10);
            manualAttendanceTotalValue = Number.isFinite(parsedManualAttendanceTotal) && parsedManualAttendanceTotal >= 0
              ? parsedManualAttendanceTotal
              : null;
          }

          const paygiraManualDataProvided = Object.prototype.hasOwnProperty.call(studentReport, "paygiraManualData");
          const paygiraManualDataValue = paygiraManualDataProvided && paygiraManualData && typeof paygiraManualData === 'object' && !Array.isArray(paygiraManualData)
            ? paygiraManualData
            : null;

          const customRemarksValue = customRemarks && typeof customRemarks === 'object' && !Array.isArray(customRemarks)
            ? customRemarks
            : {};

          await client.query(
            `
              INSERT INTO student_reports (
                organization_id, class_id, term_id, student_id, 
                conduct_remarks, attitude_remarks, interest_remarks, teacher_remarks, custom_remarks_json,
                promotion_status, promotion_class_id, manual_attendance_present_days, manual_attendance_total_days, paygira_manual_data
              ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
              ON CONFLICT (organization_id, class_id, term_id, student_id)
              DO UPDATE SET
                conduct_remarks = EXCLUDED.conduct_remarks,
                attitude_remarks = EXCLUDED.attitude_remarks,
                interest_remarks = EXCLUDED.interest_remarks,
                teacher_remarks = EXCLUDED.teacher_remarks,
                custom_remarks_json = EXCLUDED.custom_remarks_json,
                promotion_status = EXCLUDED.promotion_status,
                promotion_class_id = EXCLUDED.promotion_class_id,
                manual_attendance_present_days = CASE
                  WHEN $15 THEN EXCLUDED.manual_attendance_present_days
                  ELSE student_reports.manual_attendance_present_days
                END,
                manual_attendance_total_days = CASE
                  WHEN $16 THEN EXCLUDED.manual_attendance_total_days
                  ELSE student_reports.manual_attendance_total_days
                END,
                paygira_manual_data = CASE
                  WHEN $17 THEN EXCLUDED.paygira_manual_data
                  ELSE student_reports.paygira_manual_data
                END,
                updated_at = CURRENT_TIMESTAMP
            `,
            [
              organizationId,
              parsedClassId,
              parsedTermId,
              studentId,
              conductRemarks,
              attitudeRemarks,
              interestRemarks,
              teacherRemarks,
              customRemarksValue,
              promotionStatus,
              promotionClassId ? parseInt(promotionClassId, 10) : null, // ensure numeric or null
              manualAttendanceValue,
              manualAttendanceTotalValue,
              paygiraManualDataValue,
              manualAttendanceProvided,
              manualAttendanceTotalProvided,
              paygiraManualDataProvided,
            ]
          );

          savedStudentIds.push(Number(studentId));
        }

        if (savedStudentIds.length) {
          await client.query(
            `INSERT INTO delivery_audit_history (
               organization_id, event_domain, event_name, class_id, term_id, student_id,
               student_name, actor_user_id, actor_name, status, batch_id, notes, metadata
             )
             SELECT $1, 'report', 'report_saved', $2, $3, saved.student_id,
                    saved.student_name, $4, $5, 'saved', $6, $7, $8::jsonb
             FROM unnest($9::int[], $10::text[]) AS saved(student_id, student_name)`,
            [
              organizationId,
              parsedClassId,
              parsedTermId,
              actorUserId,
              actorName,
              activityBatchId,
              'Report data saved from printStudentReport page.',
              JSON.stringify({ source: 'saveReportChanges' }),
              savedStudentIds,
              savedStudentIds.map((id) => studentNameById.get(id) || `Student ${id}`),
            ]
          );
        }

        await client.query("COMMIT");
      } catch (saveError) {
        await client.query("ROLLBACK").catch(() => {});
        throw saveError;
      } finally {
        client.release();
      }

      res.status(200).send("Changes saved successfully.");
    } catch (error) {
      console.error("[saveReportChanges] Error:", error);
      res.status(500).send("Failed to save report changes.");
    }
  },

  savePaygiraReportOverrides: async (req, res) => {
    const { classId, termId } = req.query;
    const organizationId = req.session.organizationId;
    const { studentId, fields, applyToAllStudents, applyToAllClasses, selectedStudentIds, selectedClassIds } = req.body || {};

    if (!organizationId || !classId || !termId) {
      return res.status(400).json({ success: false, error: "Missing required fields." });
    }

    try {
      await ensureReportPaygiraManualOverridesTable(db);
      const parsedClassId = parseInt(classId, 10);
      const parsedTermId = parseInt(termId, 10);
      const parsedStudentId = parseInt(studentId, 10);
      const shouldApplyAllStudents = applyToAllStudents === true;
      const shouldApplyAllClasses = applyToAllClasses === true;
      const normalizedSelectedStudents = parsePositiveIntArray(selectedStudentIds);
      const normalizedSelectedClasses = parsePositiveIntArray(selectedClassIds);

      if (!Number.isFinite(parsedClassId) || !Number.isFinite(parsedTermId)) {
        return res.status(400).json({ success: false, error: "Invalid class or term." });
      }

      const [scopedClassIds, scopedTerm] = await Promise.all([
        getScopedClassIds(db, organizationId, [parsedClassId]),
        getScopedTermRecord(db, organizationId, parsedTermId),
      ]);

      if (!scopedClassIds.length || !scopedTerm) {
        return res.status(404).json({ success: false, error: "Class or term not found for this organization." });
      }

      if (!shouldApplyAllStudents && !Number.isFinite(parsedStudentId) && normalizedSelectedStudents.length === 0) {
        return res.status(400).json({ success: false, error: "Student is required when not applying to all students." });
      }

      const normalizedFields = normalizeReportPaygiraManualFields(fields);
      if (!normalizedFields.length) {
        return res.status(400).json({ success: false, error: "No valid fields to save." });
      }

      let targetClassIds = [parsedClassId];
      if (shouldApplyAllStudents) {
        if (shouldApplyAllClasses) {
          targetClassIds = (await db.query(
            `SELECT class_id FROM classes WHERE organization_id = $1 ORDER BY class_id ASC`,
            [organizationId]
          )).rows.map((row) => Number(row.class_id)).filter((id) => Number.isFinite(id) && id > 0);
        } else if (normalizedSelectedClasses.length > 0) {
          targetClassIds = await getScopedClassIds(db, organizationId, normalizedSelectedClasses);
          if (targetClassIds.length !== normalizedSelectedClasses.length) {
            return res.status(400).json({ success: false, error: "One or more selected classes are outside this organization." });
          }
        }
      }

      const targetStudentIds = shouldApplyAllStudents
        ? []
        : (normalizedSelectedStudents.length > 0 ? normalizedSelectedStudents : [parsedStudentId]);

      if (!shouldApplyAllStudents) {
        const validStudentIds = await getScopedStudentIdsForClassTerm(
          db,
          organizationId,
          parsedClassId,
          parsedTermId,
          targetStudentIds,
        );

        if (validStudentIds.length !== targetStudentIds.length) {
          return res.status(400).json({ success: false, error: "One or more selected students are outside the active class or term." });
        }
      }

      const writeAsClassLevel = shouldApplyAllStudents;

      for (const targetClassId of targetClassIds) {
        if (writeAsClassLevel) {
          await db.query(
            `INSERT INTO report_paygira_manual_overrides (organization_id, class_id, term_id, student_id, fields, updated_at)
             VALUES ($1, $2, $3, NULL, $4, CURRENT_TIMESTAMP)
             ON CONFLICT (organization_id, class_id, term_id) WHERE student_id IS NULL
             DO UPDATE SET fields = EXCLUDED.fields, updated_at = CURRENT_TIMESTAMP`,
            [organizationId, targetClassId, parsedTermId, JSON.stringify(normalizedFields)]
          );

          // Ensure class-level truly applies to every student by removing student-specific overrides.
          await db.query(
            `DELETE FROM report_paygira_manual_overrides
             WHERE organization_id = $1 AND class_id = $2 AND term_id = $3 AND student_id IS NOT NULL`,
            [organizationId, targetClassId, parsedTermId]
          );
        } else {
          for (const targetStudentId of targetStudentIds) {
            await db.query(
              `INSERT INTO report_paygira_manual_overrides (organization_id, class_id, term_id, student_id, fields, updated_at)
               VALUES ($1, $2, $3, $4, $5, CURRENT_TIMESTAMP)
               ON CONFLICT (organization_id, class_id, term_id, student_id) WHERE student_id IS NOT NULL
               DO UPDATE SET fields = EXCLUDED.fields, updated_at = CURRENT_TIMESTAMP`,
              [organizationId, parsedClassId, parsedTermId, targetStudentId, JSON.stringify(normalizedFields)]
            );
          }
        }
      }

      return res.json({
        success: true,
        targetClassCount: targetClassIds.length,
        appliedToAllStudents: writeAsClassLevel,
      });
    } catch (error) {
      console.error("[savePaygiraReportOverrides]", error);
      return res.status(500).json({ success: false, error: "Failed to save Paygira overrides." });
    }
  },
  
  

  postReportCards: async (req, res) => {
    try {
      const organizationId = Number(req.session.organizationId);
      const postedBy = Number(req.session.userId || req.session?.user?.user_id) || null;
      const classId = Number(req.body?.classId);
      const termId = Number(req.body?.termId);
      const selectedStudentIds = parsePositiveIntArray(req.body?.studentIds);
      // False when the same request also emails each report card as a PDF (Mira's "post and
      // email"), so families don't get two emails about one report card.
      const emailGuardians = req.body?.emailGuardians !== false;
      const activityBatchId = `rpost_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;

      if (!organizationId || !classId || !termId) {
        return res.status(400).json({ success: false, message: "Missing classId or termId." });
      }
      const jobKey = `${organizationId}:${classId}:${termId}`;
      const existingJob = reportCardPostJobs.get(jobKey);
      if (existingJob && (existingJob.status === "queued" || existingJob.status === "running")) {
        return res.status(202).json({
          success: true,
          background: true,
          message: "Report posting is already running in the background. You will be notified when it is ready.",
          jobKey,
        });
      }

      // Always regenerate by default so a re-post after score or remark
      // changes never leaves parents with an outdated report card.
      const reuseExistingPdfs = req.body?.reuseExisting === true;
      const protocol = req.protocol;
      const host = req.get("host");
      const cookieHeader = String(req.headers.cookie || "");

      reportCardPostJobs.set(jobKey, {
        status: "queued",
        startedAt: new Date().toISOString(),
        organizationId,
        classId,
        termId,
        postedBy,
      });

      const runBackgroundPosting = async () => {
        const posted = [];
        const postedRecords = [];
        const failed = [];
        let generatedCount = 0;
        let reusedCount = 0;
        let schoolYearId = null;
        let termName = `Term ${termId}`;
        let className = `Class ${classId}`;
        let studentsToPost = [];

        try {
          reportCardPostJobs.set(jobKey, {
            ...reportCardPostJobs.get(jobKey),
            status: "running",
            queuedAt: new Date().toISOString(),
          });

          await ensureDeliveryAuditTable(db);
          await cleanupDeliveryHistoryRetention(db);
          await ensurePostedReportCardsTable(db);

          const termResult = await db.query(
            `SELECT term_id, school_year_id, term_name
             FROM terms
             WHERE term_id = $1 AND organization_id = $2
             LIMIT 1`,
            [termId, organizationId]
          );

          if (!termResult.rows.length) {
            throw new Error("Term not found.");
          }

          schoolYearId = Number(termResult.rows[0].school_year_id) || null;
          termName = String(termResult.rows[0].term_name || `Term ${termId}`).trim();

          const classResult = await db.query(
            `SELECT class_name
             FROM classes
             WHERE class_id = $1 AND organization_id = $2
             LIMIT 1`,
            [classId, organizationId]
          );
          className = String(classResult.rows[0]?.class_name || `Class ${classId}`).trim();

          const scopedStudentsResult = await db.query(
            `SELECT DISTINCT es.student_id, s.first_name, s.last_name
             FROM enrolled_students es
             JOIN enrollments e ON e.enrollment_id = es.enrollment_id
             JOIN students s ON s.student_id = es.student_id AND s.organization_id = e.organization_id
             WHERE es.class_id = $1
               AND e.term_id = $2
               AND e.organization_id = $3
               AND ($4::int IS NULL OR e.school_year_id = $4)
               AND (
                 $5::int[] IS NULL
                 OR array_length($5::int[], 1) IS NULL
                 OR es.student_id = ANY($5::int[])
               )
             ORDER BY s.last_name ASC, s.first_name ASC, es.student_id ASC`,
            [classId, termId, organizationId, schoolYearId, selectedStudentIds.length ? selectedStudentIds : null]
          );

          studentsToPost = scopedStudentsResult.rows || [];
          if (!studentsToPost.length) {
            throw new Error("No enrolled students found for posting.");
          }

          const existingPostedResult = await db.query(
            `SELECT student_id, pdf_s3_key, pdf_url
             FROM posted_report_cards
             WHERE organization_id = $1
               AND class_id = $2
               AND term_id = $3
               AND student_id = ANY($4::int[])`,
            [
              organizationId,
              classId,
              termId,
              studentsToPost.map((student) => Number(student.student_id)).filter((id) => Number.isFinite(id) && id > 0),
            ]
          );

          const existingByStudentId = new Map(
            (existingPostedResult.rows || []).map((row) => [Number(row.student_id), row])
          );

          const parsedConcurrency = Number(process.env.POST_REPORT_CARDS_CONCURRENCY || 10);
          const concurrency = Math.max(1, Math.min(12, Number.isFinite(parsedConcurrency) ? parsedConcurrency : 10));

          const studentsToGenerate = [];
          const studentNameById = new Map();
          studentsToPost.forEach((student) => {
            const studentIdNum = Number(student.student_id);
            const studentName = `${student.first_name || ""} ${student.last_name || ""}`.trim() || `Student ${studentIdNum}`;
            studentNameById.set(studentIdNum, studentName);
            const existing = existingByStudentId.get(studentIdNum);
            const existingKey = String(existing?.pdf_s3_key || "").trim();
            const resolvedUrl = String(existing?.pdf_url || "").trim();

            if (reuseExistingPdfs && existingKey && resolvedUrl) {
              postedRecords.push({
                organizationId,
                classId,
                termId,
                schoolYearId,
                studentId: studentIdNum,
                pdfKey: existingKey,
                pdfUrl: resolvedUrl,
                postedBy,
              });
              posted.push({ studentId: studentIdNum, name: studentName });
              reusedCount += 1;
            } else {
              studentsToGenerate.push(student);
            }
          });

          const studentsQueue = [...studentsToGenerate];
          let freezeToken = null;

          const uploadStudentPdf = async (student, pdfBuffer) => {
            try {
              const safeStudentName = safeFileSegment(
                `${student.first_name || "student"}_${student.last_name || student.student_id}`,
                `student_${student.student_id}`
              );
              const pdfKey = `report-cards/org_${organizationId}/term_${termId}/class_${classId}/student_${student.student_id}_${Date.now()}_${safeStudentName}.pdf`;
              const pdfUrl = await storePdf(pdfKey, pdfBuffer);

              postedRecords.push({
                organizationId,
                classId,
                termId,
                schoolYearId,
                studentId: Number(student.student_id),
                pdfKey,
                pdfUrl,
                postedBy,
              });

              posted.push({ studentId: Number(student.student_id), name: studentNameById.get(Number(student.student_id)) || `Student ${student.student_id}` });
              generatedCount += 1;
            } catch (error) {
              failed.push({ studentId: Number(student.student_id), message: error?.message || "Failed to post report card" });
            }
          };

          if (studentsToGenerate.length > 0) {
            const sessionCookieValue = sessionCookieFromHeader(cookieHeader);
            if (!sessionCookieValue) {
              throw new Error("Session cookie missing. Please refresh and try again.");
            }

            const studentById = new Map(studentsToGenerate.map((student) => [Number(student.student_id), student]));
            // What these cards print is kept with the posted record (feature frozen_report_cards).
            if (reportSnapshots.featureOn(organizationId)) {
              freezeToken = reportSnapshots.begin({ organizationId, classId, termId, studentIds: Array.from(studentById.keys()) });
            }
            // All report cards come from one page load; uploads run while the
            // next PDFs render, a few at a time.
            let pendingUploads = [];
            await renderReportCardsPerStudent(
              {
                baseUrl: `${protocol}://${host}`,
                sessionCookie: sessionCookieValue,
                classId,
                termId,
                studentIds: Array.from(studentById.keys()),
                freeze: freezeToken,
              },
              {
                onReport: async (studentId, pdfBuffer) => {
                  const student = studentById.get(studentId);
                  if (!student) return;
                  pendingUploads.push(uploadStudentPdf(student, pdfBuffer));
                  if (pendingUploads.length >= concurrency) {
                    await Promise.all(pendingUploads);
                    pendingUploads = [];
                  }
                },
                onError: async (studentId, error) => {
                  failed.push({ studentId, message: error?.userMessage || error?.message || "Failed to post report card" });
                },
              }
            );
            await Promise.all(pendingUploads);
          }

          if (postedRecords.length) {
            await db.query(
              `INSERT INTO posted_report_cards (
                 organization_id, class_id, term_id, school_year_id, student_id, pdf_s3_key, pdf_url, posted_by, posted_at, updated_at
               )
               SELECT batch.*, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
               FROM UNNEST(
                 $1::int[],
                 $2::int[],
                 $3::int[],
                 $4::int[],
                 $5::int[],
                 $6::text[],
                 $7::text[],
                 $8::int[]
               ) AS batch(
                 organization_id,
                 class_id,
                 term_id,
                 school_year_id,
                 student_id,
                 pdf_s3_key,
                 pdf_url,
                 posted_by
               )
               ON CONFLICT (organization_id, class_id, term_id, student_id)
               DO UPDATE SET
                 school_year_id = EXCLUDED.school_year_id,
                 pdf_s3_key = EXCLUDED.pdf_s3_key,
                 pdf_url = EXCLUDED.pdf_url,
                 posted_by = EXCLUDED.posted_by,
                 posted_at = CURRENT_TIMESTAMP,
                 updated_at = CURRENT_TIMESTAMP`,
              [
                postedRecords.map((item) => item.organizationId),
                postedRecords.map((item) => item.classId),
                postedRecords.map((item) => item.termId),
                postedRecords.map((item) => item.schoolYearId),
                postedRecords.map((item) => item.studentId),
                postedRecords.map((item) => item.pdfKey),
                postedRecords.map((item) => item.pdfUrl),
                postedRecords.map((item) => item.postedBy),
              ]
            );
          }

          if (freezeToken) {
            const captured = reportSnapshots.finish(freezeToken);
            const savedFor = postedRecords.map((r) => r.studentId).filter((id) => captured.has(id));
            await reportSnapshots.save(db, { organizationId, classId, termId, postedBy, captured, studentIds: savedFor })
              .catch((error) => console.error("[postReportCards] Could not keep the posted numbers:", error.message));
          }

          if (postedRecords.length) {
            // Which layout these cards were made from (the class's template, else the standard card).
            const { layoutTitleFor, recordLayout } = require("../utils/reportPdf");
            await recordLayout(db, { organizationId, classId, termId, studentIds: postedRecords.map((r) => r.studentId), layoutTitle: await layoutTitleFor(db, organizationId, classId) });
          }

          if (postedRecords.length) {
            const readyLink = `/print/printStudentReport?classId=${classId}&termId=${termId}`;
            const postedStudentIds = Array.from(new Set(postedRecords.map((item) => Number(item.studentId)).filter((id) => Number.isFinite(id) && id > 0)));

            const staffRecipientsResult = await db.query(
              `SELECT DISTINCT u.user_id, u.email, u.first_name, u.last_name, u.account_type::text AS role,
                      EXISTS (SELECT 1 FROM user_classes ucx WHERE ucx.user_id = u.user_id AND ucx.class_id = $2) AS in_class
               FROM users u
               WHERE u.organization_id = $1
                 AND COALESCE(u.on_hold, FALSE) = FALSE
                 AND (
                   u.account_type::text IN ('Teacher', 'Manager', 'Supervisor', 'Organization')
                   OR EXISTS (
                     SELECT 1 FROM user_classes uc
                     WHERE uc.user_id = u.user_id
                       AND uc.class_id = $2
                   )
                 )`,
              [organizationId, classId]
            );

            const guardianRecipientsResult = postedStudentIds.length
              ? await db.query(
                  // A parent's children are guardian_students rows (parent profile to student). The
                  // older per-student guardians rows are numbered separately: they only add email
                  // addresses, never a bell notice (their ids would reach another family's bell).
                  `SELECT DISTINCT gs.student_id,
                          gp.guardian_id,
                          'profile' AS source,
                          gp.email,
                          COALESCE(NULLIF(TRIM(CONCAT(gp.first_name, ' ', gp.last_name)), ''), 'Guardian') AS guardian_name,
                          TRIM(COALESCE(gp.first_name, '')) AS guardian_first_name,
                          TRIM(COALESCE(gp.phone, '')) AS guardian_phone
                   FROM guardian_students gs
                   JOIN guardian_profiles gp
                     ON gp.guardian_id = gs.guardian_id
                    AND gp.organization_id = $1
                   WHERE gs.student_id = ANY($2::int[])

                   UNION

                   SELECT DISTINCT g.student_id,
                          g.guardian_id,
                          'legacy' AS source,
                          g.email,
                          COALESCE(NULLIF(TRIM(CONCAT(g.first_name, ' ', g.last_name)), ''), 'Guardian') AS guardian_name,
                          TRIM(COALESCE(g.first_name, '')) AS guardian_first_name,
                          '' AS guardian_phone
                   FROM guardians g
                   WHERE g.organization_id = $1
                     AND g.student_id = ANY($2::int[])`,
                  [organizationId, postedStudentIds]
                )
              : { rows: [] };

            const studentNameById = new Map(posted.map((item) => [Number(item.studentId), item.name]));

            const guardianNotifications = [];
            const guardianTextTargets = [];
            const guardianEmailTargets = [];
            const seenGuardianEmailKey = new Set();
            // Class settings › Share with › Report cards · Parents: a class that doesn't share report
            // cards with parents sends them no notice or email (the parent portal hides them too).
            const parentsShare = await require("../utils/classSettings")
              .parentsSeeFor(db, organizationId, (guardianRecipientsResult.rows || []).map((row) => row.student_id))
              .catch(() => new Map());

            // A parent who chose how to hear about report cards (Settings › Notifications, feature
            // alert_rules) gets them that way; everyone else gets the bell and the email as always.
            const reportChoices = await require("../utils/alertRules").choicesFor(
              db, organizationId, "report_card",
              (guardianRecipientsResult.rows || []).filter((row) => row.source === "profile" && Number(row.guardian_id) > 0)
                .map((row) => ({ id: Number(row.guardian_id), studentId: Number(row.student_id) }))
            );

            (guardianRecipientsResult.rows || []).forEach((row) => {
              const guardianId = Number(row.guardian_id);
              const studentId = Number(row.student_id);
              if ((parentsShare.get(studentId) || {}).reportCards === false) return;
              const choice = row.source === "profile" && guardianId > 0 ? reportChoices.get(`${guardianId}:${studentId}`) : null;
              if (choice && !choice.enabled) return;
              const studentName = studentNameById.get(studentId) || `Student ${studentId}`;
              const guardianEmail = String(row.email || '').trim().toLowerCase();
              const guardianName = String(row.guardian_name || 'Guardian').trim() || 'Guardian';

              // The bell belongs to a parent account (guardian_profiles). An older per-student
              // guardians row is numbered separately, so its id is never a parent's: it only gets the email.
              if (guardianId > 0 && row.source === 'profile' && (!choice || choice.channels.includes('bell'))) {
                guardianNotifications.push({
                  orgId: organizationId,
                  recipientType: 'guardian',
                  recipientId: guardianId,
                  type: 'report_card_ready',
                  title: 'Report card ready to view',
                  body: `${studentName}'s report card for ${termName} is now ready in the parent portal.`,
                  link: `/guardian/academic-details?studentId=${studentId}&termId=${termId}`,
                  refId: studentId,
                });
              }

              // A text only goes to a parent who chose it (Settings › Notifications).
              if (choice && choice.channels.includes('sms') && row.guardian_phone) {
                guardianTextTargets.push({ phone: String(row.guardian_phone), studentName });
              }

              if (guardianEmail && (!choice || choice.channels.includes('email'))) {
                const emailKey = `${guardianEmail}:${studentId}`;
                if (!seenGuardianEmailKey.has(emailKey)) {
                  seenGuardianEmailKey.add(emailKey);
                  guardianEmailTargets.push({ guardianEmail, guardianName, guardianFirstName: String(row.guardian_first_name || '').trim(), studentId, studentName });
                }
              }
            });

            const postActorResult = postedBy
              ? await db.query(
                  `SELECT COALESCE(NULLIF(TRIM(CONCAT(first_name, ' ', last_name)), ''), email, 'Unknown') AS actor_name
                   FROM users
                   WHERE user_id = $1 AND organization_id = $2
                   LIMIT 1`,
                  [postedBy, organizationId]
                )
              : { rows: [] };
            const postActorName = String(postActorResult.rows[0]?.actor_name || 'Unknown').trim() || 'Unknown';

            const guardianEmailsByStudent = new Map();
            guardianEmailTargets.forEach((target) => {
              const sid = Number(target.studentId);
              if (!Number.isFinite(sid) || sid <= 0) return;
              if (!guardianEmailsByStudent.has(sid)) {
                guardianEmailsByStudent.set(sid, new Set());
              }
              if (target.guardianEmail) {
                guardianEmailsByStudent.get(sid).add(String(target.guardianEmail).trim().toLowerCase());
              }
            });

            if (postedRecords.length) {
              await db.query(
                // Each row's recipient list goes in as a JSON array: UNNEST would
                // flatten a two-dimensional text array into single emails.
                `INSERT INTO delivery_audit_history (
                   organization_id, event_domain, event_name, class_id, term_id, student_id,
                   student_name, actor_user_id, actor_name, recipient_emails, status, batch_id, pdf_url, notes, metadata
                 )
                 SELECT b.organization_id, b.event_domain, b.event_name, b.class_id, b.term_id, b.student_id,
                        b.student_name, b.actor_user_id, b.actor_name,
                        ARRAY(SELECT jsonb_array_elements_text(b.recipients)),
                        b.status, b.batch_id, b.pdf_url, b.notes, b.metadata
                 FROM UNNEST(
                   $1::int[],
                   $2::text[],
                   $3::text[],
                   $4::int[],
                   $5::int[],
                   $6::int[],
                   $7::text[],
                   $8::int[],
                   $9::text[],
                   $10::jsonb[],
                   $11::text[],
                   $12::text[],
                   $13::text[],
                   $14::text[],
                   $15::jsonb[]
                 ) AS b(organization_id, event_domain, event_name, class_id, term_id, student_id,
                        student_name, actor_user_id, actor_name, recipients, status, batch_id, pdf_url, notes, metadata)`,
                [
                  postedRecords.map(() => organizationId),
                  postedRecords.map(() => 'report'),
                  postedRecords.map(() => 'report_posted'),
                  postedRecords.map(() => classId),
                  postedRecords.map(() => termId),
                  postedRecords.map((item) => Number(item.studentId)),
                  postedRecords.map((item) => studentNameById.get(Number(item.studentId)) || `Student ${item.studentId}`),
                  postedRecords.map(() => postedBy),
                  postedRecords.map(() => postActorName),
                  postedRecords.map((item) => JSON.stringify(Array.from(guardianEmailsByStudent.get(Number(item.studentId)) || []))),
                  postedRecords.map(() => 'posted'),
                  postedRecords.map(() => activityBatchId),
                  postedRecords.map((item) => String(item.pdfUrl || '')),
                  postedRecords.map(() => `Report posted for ${className} (${termName}).`),
                  postedRecords.map(() => JSON.stringify({ source: 'postReportCards' })),
                ]
              );
            }

            const staffNotifications = (staffRecipientsResult.rows || [])
              .map((row) => Number(row.user_id))
              .filter((userId) => Number.isFinite(userId) && userId > 0)
              .map((userId) => ({
                orgId: organizationId,
                recipientType: 'staff',
                recipientId: userId,
                type: 'report_cards_ready',
                title: 'Report cards are ready',
                body: `${postedRecords.length} report card${postedRecords.length === 1 ? '' : 's'} for ${className} (${termName}) ${failed.length ? 'finished with some failures' : 'are now ready'}.`,
                link: readyLink,
                refId: classId,
              }));

            await notificationService.createNotifications(db, [...guardianNotifications, ...staffNotifications]);

            // Texts: only to parents who chose them, one short line each, never holding up the post.
            if (guardianTextTargets.length) {
              (async () => {
                try {
                  const tenantSms = await getTenantSmsCredentials(db, organizationId);
                  if (!tenantSms || !tenantSms.provider) return;
                  const seenText = new Set();
                  for (const target of guardianTextTargets) {
                    const key = `${target.phone}:${target.studentName}`;
                    if (seenText.has(key)) continue;
                    seenText.add(key);
                    await sendSms(tenantSms, `${target.studentName}'s report card for ${termName} is ready in the parent portal.`.slice(0, 300), [target.phone]);
                  }
                } catch (error) {
                  console.warn('[Alerts] report card texts not sent:', error.message);
                }
              })();
            }

            // Report card emails speak for the school: its name on them, replies to it.
            const schoolName = (await db.query(
              `SELECT organization_name FROM organizations WHERE organization_id = $1`,
              [organizationId]
            ).catch(() => ({ rows: [] }))).rows[0]?.organization_name || '';
            // Links go to Managira's public address: a posting Mira starts runs on an internal host.
            const siteBase = process.env.NODE_ENV === 'production' ? 'https://www.managira.com' : `${protocol}://${host}`;
            const oneLine = (text) => String(text || '').replace(/\s+/g, ' ').trim();

            for (const target of emailGuardians ? guardianEmailTargets : []) {
              try {
                const allowed = await isEmailEnabledForRecipient(db, target.guardianEmail, 'report_card_email');
                if (!allowed) continue;
              } catch (_) {
                // Ignore preference lookup failures and continue best-effort.
              }

              const guardianFirstName = target.guardianFirstName;
              const guardianEmailHtml = renderCleanEmail({
                title: 'Report card ready',
                security: "This link opens the parent portal, where you sign in to see the report card. We never ask for your password by email.",
                greeting: guardianFirstName ? `Hi ${escapeHtml(guardianFirstName)},` : 'Hello,',
                paragraphs: [
                  `<strong>${escapeHtml(target.studentName)}</strong>'s report card for ${escapeHtml(termName)} is ready in the parent portal.`,
                ],
                details: [
                  { label: 'Class', value: escapeHtml(className) },
                  { label: 'Term', value: escapeHtml(termName) },
                ],
                cta: { text: 'View report card', url: `${siteBase}/guardian/academic-details?studentId=${Number(target.studentId)}&termId=${Number(termId)}` },
                schoolName,
                organizationId,
              });

              sendEmailInBackground({
                to: target.guardianEmail,
                sender: "reports",
                subject: oneLine(`Report card for ${target.studentName}`),
                html: guardianEmailHtml,
                category: 'report_card_email',
                onBehalfOf: organizationId,
              }, 'Report Card Ready Guardian');
            }

            // Staff hear only about their own class: the person who posted, and the class's
            // own staff (not every teacher, manager and supervisor in the school, and never a
            // driver). Everyone listed still gets the in-app notice above.
            const staffEmailRows = (staffRecipientsResult.rows || [])
              .filter((row) => String(row.email || '').trim())
              .filter((row) => Number(row.user_id) === Number(postedBy) || (row.in_class && row.role !== 'Driver'))
              .map((row) => ({
                email: String(row.email || '').trim().toLowerCase(),
                firstName: String(row.first_name || '').trim(),
              }));

            const staffEmailSet = new Set();
            for (const staff of staffEmailRows) {
              if (!staff.email || staffEmailSet.has(staff.email)) continue;
              staffEmailSet.add(staff.email);

              const staffEmailHtml = renderCleanEmail({
                title: 'Report cards posted',
                greeting: staff.firstName ? `Hi ${escapeHtml(staff.firstName)},` : 'Hello,',
                paragraphs: [
                  `${postedRecords.length} report card${postedRecords.length === 1 ? '' : 's'} for ${escapeHtml(className)} (${escapeHtml(termName)}) ${postedRecords.length === 1 ? 'is' : 'are'} now in the parent portal.${failed.length ? ` ${failed.length} could not be posted; you can post ${failed.length === 1 ? 'it' : 'them'} again from the report cards page.` : ''}`,
                ],
                cta: { text: 'View report cards', url: `${siteBase}${readyLink}` },
                schoolName,
                organizationId,
              });

              sendEmailInBackground({
                to: staff.email,
                sender: "reports",
                subject: oneLine(`Report cards posted for ${className}`),
                html: staffEmailHtml,
                onBehalfOf: organizationId,
              }, 'Report Card Ready Staff');
            }
          }

          reportCardPostJobs.set(jobKey, {
            ...reportCardPostJobs.get(jobKey),
            status: failed.length === 0 ? "completed" : "completed_with_errors",
            completedAt: new Date().toISOString(),
            postedCount: posted.length,
            generatedCount,
            reusedCount,
            failedCount: failed.length,
          });
        } catch (error) {
          console.error("[postReportCards][background] Error:", error?.message || error);
          reportCardPostJobs.set(jobKey, {
            ...reportCardPostJobs.get(jobKey),
            status: "failed",
            completedAt: new Date().toISOString(),
            error: error?.message || "Failed to post report cards.",
          });
        } finally {
          setTimeout(() => {
            const current = reportCardPostJobs.get(jobKey);
            if (!current) return;
            if (["completed", "completed_with_errors", "failed"].includes(current.status)) {
              reportCardPostJobs.delete(jobKey);
            }
          }, 30 * 60 * 1000);
        }
      };

      const responsePayload = {
        success: true,
        background: true,
        message: "Posting started in background. Parents and teachers will be notified by email and portal notifications when reports are ready.",
        jobKey,
      };

      res.status(202).json(responsePayload);

      setImmediate(() => {
        runBackgroundPosting().catch((error) => {
          console.error("[postReportCards] Background launch error:", error?.message || error);
        });
      });

      return;
    } catch (error) {
      console.error("[postReportCards] Error:", error);
      return res.status(500).json({ success: false, message: "Failed to post report cards." });
    }
  },

  getReportPostJobStatus: async (req, res) => {
    try {
      const organizationId = Number(req.session.organizationId);
      const classId = Number(req.query?.classId);
      const termId = Number(req.query?.termId);

      if (!organizationId || !classId || !termId) {
        return res.status(400).json({ success: false, message: "Missing classId or termId." });
      }

      const jobKey = `${organizationId}:${classId}:${termId}`;
      const job = reportCardPostJobs.get(jobKey);

      if (!job) {
        return res.json({
          success: true,
          exists: false,
          status: "not_found",
          message: "No active background posting job for this class and term.",
          jobKey,
        });
      }

      return res.json({
        success: true,
        exists: true,
        status: String(job.status || "unknown"),
        jobKey,
        startedAt: job.startedAt || null,
        queuedAt: job.queuedAt || null,
        completedAt: job.completedAt || null,
        postedCount: Number(job.postedCount || 0),
        generatedCount: Number(job.generatedCount || 0),
        reusedCount: Number(job.reusedCount || 0),
        failedCount: Number(job.failedCount || 0),
        error: job.error || null,
      });
    } catch (error) {
      console.error("[getReportPostJobStatus] Error:", error);
      return res.status(500).json({ success: false, message: "Failed to fetch post status." });
    }
  },

  downloadReports: async (req, res) => {
    try {
      const organizationId = Number(req.session.organizationId);
      const classId = Number(req.query?.classId || req.body?.classId);
      const termId = Number(req.query?.termId || req.body?.termId);
      const selectedStudentIds = parsePositiveIntArray(req.body?.studentIds || []);

      if (!organizationId || !classId || !termId) {
        return res.status(400).json({ success: false, message: "Missing classId or termId." });
      }

      const [termResult, classResult] = await Promise.all([
        db.query(
          `SELECT term_id, school_year_id, term_name
           FROM terms
           WHERE term_id = $1 AND organization_id = $2
           LIMIT 1`,
          [termId, organizationId]
        ),
        db.query(
          `SELECT class_name
           FROM classes
           WHERE class_id = $1 AND organization_id = $2
           LIMIT 1`,
          [classId, organizationId]
        ),
      ]);

      if (!termResult.rows.length || !classResult.rows.length) {
        return res.status(404).json({ success: false, message: "Class or term not found." });
      }

      const schoolYearId = Number(termResult.rows[0].school_year_id) || null;
      const className = String(classResult.rows[0].class_name || `Class ${classId}`).trim();
      const termName = String(termResult.rows[0].term_name || `Term ${termId}`).trim();

      const scopedStudentsResult = await db.query(
        `SELECT DISTINCT es.student_id
         FROM enrolled_students es
         JOIN enrollments e ON e.enrollment_id = es.enrollment_id
         JOIN students s ON s.student_id = es.student_id AND s.organization_id = e.organization_id
         WHERE es.class_id = $1
           AND e.term_id = $2
           AND e.organization_id = $3
           AND ($4::int IS NULL OR e.school_year_id = $4)
           AND (
             $5::int[] IS NULL
             OR array_length($5::int[], 1) IS NULL
             OR es.student_id = ANY($5::int[])
           )
         ORDER BY es.student_id ASC`,
        [classId, termId, organizationId, schoolYearId, selectedStudentIds.length ? selectedStudentIds : null]
      );

      const targetStudentIds = (scopedStudentsResult.rows || [])
        .map((row) => Number(row.student_id))
        .filter((id) => Number.isFinite(id) && id > 0);

      if (!targetStudentIds.length) {
        return res.status(404).json({ success: false, message: "No students found for download." });
      }

      const sessionCookieValue = sessionCookieFromHeader(req.headers.cookie);
      if (!sessionCookieValue) {
        return res.status(401).json({ success: false, message: "Session cookie missing. Refresh the page and try again." });
      }

      const { buffer: pdfBinary } = await renderReportCardsPdf({
        baseUrl: `${req.protocol}://${req.get("host")}`,
        sessionCookie: sessionCookieValue,
        classId,
        termId,
        studentIds: targetStudentIds,
      });

      const safeClassName = safeFileSegment(className, `class_${classId}`);
      const safeTermName = safeFileSegment(termName, `term_${termId}`);
      const scopeLabel = selectedStudentIds.length ? `${targetStudentIds.length}_selected` : "all";
      const fileName = `report_cards_${safeClassName}_${safeTermName}_${scopeLabel}.pdf`;

      res.setHeader("Content-Type", "application/pdf");
      res.setHeader("Content-Disposition", `attachment; filename="${fileName}"`);
      res.setHeader("Content-Length", String(pdfBinary.length));
      return res.send(pdfBinary);
    } catch (error) {
      console.error("[downloadReports] Error:", error);
      return res.status(500).json({ success: false, message: error?.userMessage || "Failed to download reports. Please try again." });
    }
  },

  logDeliveryEvent: async (req, res) => {
    try {
      const organizationId = Number(req.session.organizationId);
      const actorUserId = Number(req.session.userId || req.session?.user?.user_id) || null;
      if (!organizationId) {
        return res.status(401).json({ success: false, message: 'Unauthorized' });
      }

      await ensureDeliveryAuditTable(db);

      const eventDomain = String(req.body?.eventDomain || '').trim().toLowerCase();
      const eventName = String(req.body?.eventName || '').trim().toLowerCase();
      const classId = Number(req.body?.classId) || null;
      const termId = Number(req.body?.termId) || null;
      const singleStudentId = Number(req.body?.studentId) || null;
      const studentIds = parsePositiveIntArray(req.body?.studentIds || []);
      const payloadRecipientEmails = Array.isArray(req.body?.recipientEmails)
        ? req.body.recipientEmails.map((v) => String(v || '').trim().toLowerCase()).filter(Boolean)
        : [];
      const status = String(req.body?.status || 'recorded').trim().toLowerCase() || 'recorded';
      const batchId = String(req.body?.batchId || '').trim();
      const notes = String(req.body?.notes || '').trim();

      if (!eventDomain || !eventName) {
        return res.status(400).json({ success: false, message: 'eventDomain and eventName are required.' });
      }

      const targetStudentIds = Array.from(new Set([
        ...(studentIds || []),
        ...(Number.isFinite(singleStudentId) && singleStudentId > 0 ? [singleStudentId] : []),
      ])).filter((id) => Number.isFinite(id) && id > 0);

      const actorNameResult = actorUserId
        ? await db.query(
            `SELECT COALESCE(NULLIF(TRIM(CONCAT(first_name, ' ', last_name)), ''), email, 'Unknown') AS actor_name
             FROM users
             WHERE user_id = $1 AND organization_id = $2
             LIMIT 1`,
            [actorUserId, organizationId]
          )
        : { rows: [] };
      const actorName = String(actorNameResult.rows[0]?.actor_name || 'Unknown').trim() || 'Unknown';

      const studentRows = targetStudentIds.length
        ? (await db.query(
            `SELECT student_id,
                    class_id,
                    COALESCE(NULLIF(TRIM(CONCAT(first_name, ' ', last_name)), ''), CONCAT('Student ', student_id)) AS student_name
             FROM students
             WHERE organization_id = $1 AND student_id = ANY($2::int[])`,
            [organizationId, targetStudentIds]
          )).rows
        : [];

      const studentNameById = new Map(studentRows.map((row) => [Number(row.student_id), String(row.student_name || '').trim()]));
      const studentClassById = new Map(studentRows.map((row) => [Number(row.student_id), Number(row.class_id) || null]));

      const resolvedStudentIds = targetStudentIds.length ? targetStudentIds.filter((id) => studentNameById.has(id)) : [];
      const effectiveStudentIds = resolvedStudentIds.length ? resolvedStudentIds : [null];

      const guardianEmailsByStudent = new Map();
      if (resolvedStudentIds.length && payloadRecipientEmails.length === 0) {
        const guardianRows = (await db.query(
          `SELECT gs.student_id, gp.email
             FROM guardian_students gs
             JOIN guardian_profiles gp
               ON gp.guardian_id = gs.guardian_id
              AND gp.organization_id = $1
            WHERE gs.student_id = ANY($2::int[])
              AND gp.email IS NOT NULL
           UNION
           SELECT g.student_id, g.email
             FROM guardians g
            WHERE g.organization_id = $1
              AND g.student_id = ANY($2::int[])
              AND g.email IS NOT NULL`,
          [organizationId, resolvedStudentIds]
        )).rows;

        guardianRows.forEach((row) => {
          const sid = Number(row.student_id);
          const email = String(row.email || '').trim().toLowerCase();
          if (!Number.isFinite(sid) || sid <= 0 || !email) return;
          if (!guardianEmailsByStudent.has(sid)) guardianEmailsByStudent.set(sid, new Set());
          guardianEmailsByStudent.get(sid).add(email);
        });
      }

      const rowsToInsert = effectiveStudentIds.map((sid) => {
        const recipients = payloadRecipientEmails.length
          ? payloadRecipientEmails
          : (sid && guardianEmailsByStudent.has(sid) ? Array.from(guardianEmailsByStudent.get(sid)) : []);
        return {
          organizationId,
          eventDomain,
          eventName,
          classId: Number.isFinite(classId) && classId > 0 ? classId : (sid ? studentClassById.get(sid) || null : null),
          termId: Number.isFinite(termId) && termId > 0 ? termId : null,
          studentId: sid,
          studentName: sid ? (studentNameById.get(sid) || `Student ${sid}`) : null,
          actorUserId,
          actorName,
          recipientEmails: recipients,
          status,
          batchId,
          notes,
          metadata: {
            source: 'logDeliveryEvent',
            providedRecipientCount: payloadRecipientEmails.length,
          },
        };
      });

      if (rowsToInsert.length) {
        await db.query(
          `INSERT INTO delivery_audit_history (
             organization_id, event_domain, event_name, class_id, term_id, student_id,
             student_name, actor_user_id, actor_name, recipient_emails, status, batch_id, notes, metadata
           )
           SELECT organization_id, event_domain, event_name, class_id, term_id, student_id,
                  student_name, actor_user_id, actor_name,
                  CASE WHEN recipient_emails_csv = '' THEN ARRAY[]::text[] ELSE string_to_array(recipient_emails_csv, ',') END,
                  status, batch_id, notes, metadata
           FROM UNNEST(
             $1::int[],
             $2::text[],
             $3::text[],
             $4::int[],
             $5::int[],
             $6::int[],
             $7::text[],
             $8::int[],
             $9::text[],
             $10::text[],
             $11::text[],
             $12::text[],
             $13::text[],
             $14::jsonb[]
           ) AS t(
             organization_id, event_domain, event_name, class_id, term_id, student_id,
             student_name, actor_user_id, actor_name, recipient_emails_csv, status, batch_id, notes, metadata
           )`,
          [
            rowsToInsert.map((r) => r.organizationId),
            rowsToInsert.map((r) => r.eventDomain),
            rowsToInsert.map((r) => r.eventName),
            rowsToInsert.map((r) => r.classId),
            rowsToInsert.map((r) => r.termId),
            rowsToInsert.map((r) => r.studentId),
            rowsToInsert.map((r) => r.studentName),
            rowsToInsert.map((r) => r.actorUserId),
            rowsToInsert.map((r) => r.actorName),
            // Comma-joined instead of a nested text[][] — UNNEST needs a
            // strictly rectangular array for a nested column, which broke
            // whenever rows had a different number of recipients each.
            rowsToInsert.map((r) => (r.recipientEmails || []).join(',')),
            rowsToInsert.map((r) => r.status),
            rowsToInsert.map((r) => r.batchId || null),
            rowsToInsert.map((r) => r.notes || ''),
            rowsToInsert.map((r) => r.metadata || {}),
          ]
        );
      }

      return res.json({ success: true, inserted: rowsToInsert.length });
    } catch (error) {
      return res.status(500).json({ success: false, message: 'Failed to log delivery event.' });
    }
  },

  // Get guardian emails for selected students
  getGuardianEmails: async (req, res) => {
    try {
      const organizationId = req.session.organizationId;
      const { studentIds } = req.query;

      if (!organizationId || !studentIds) {
        return res.status(400).json({ success: false, message: "Missing parameters." });
      }

      const ids = studentIds.split(',').map(id => parseInt(id, 10)).filter(id => !isNaN(id));
      if (ids.length === 0) {
        return res.status(400).json({ success: false, message: "No valid student IDs." });
      }

      await ensureStudentContactMethodsSchema();
      // Fetch students with their guardian emails (new guardian_profiles + legacy guardians table).
      // guardian_id + source are included so an edit in the Send Report
      // modal can be saved back to the exact guardian row it came from.
      const result = await db.query(
        `SELECT s.student_id,
                s.first_name,
                s.last_name,
                c.class_name,
                COALESCE(
                  jsonb_agg(DISTINCT jsonb_build_object('email', ge.email, 'contactName', ge.contact_name, 'relationship', ge.relationship, 'guardianId', ge.guardian_id, 'source', ge.source))
                  FILTER (WHERE ge.email IS NOT NULL),
                  '[]'::jsonb
                ) AS emails
         FROM students s
         LEFT JOIN classes c ON s.class_id = c.class_id
         LEFT JOIN (
           -- Modern guardian profiles mapped through guardian_students
           SELECT gs.student_id,
                  gp.email,
                  COALESCE(NULLIF(TRIM(CONCAT(gp.first_name, ' ', gp.last_name)), ''), 'Guardian') AS contact_name,
                  COALESCE(gs.relationship, 'Guardian') AS relationship,
                  gp.guardian_id AS guardian_id,
                  'profile' AS source
           FROM guardian_students gs
           JOIN guardian_profiles gp
             ON gp.guardian_id = gs.guardian_id
            AND gp.organization_id = $2
           WHERE gp.email IS NOT NULL

           UNION ALL

           -- Legacy guardians table fallback
           SELECT g.student_id,
                  g.email,
                  COALESCE(NULLIF(TRIM(CONCAT(g.first_name, ' ', g.last_name)), ''), 'Guardian') AS contact_name,
                  'Guardian' AS relationship,
                  g.guardian_id AS guardian_id,
                  'legacy' AS source
           FROM guardians g
           WHERE g.organization_id = $2
             AND g.email IS NOT NULL

           UNION ALL

           SELECT scm.student_id,
                  scm.value AS email,
                  scm.contact_name,
                  'Student contact' AS relationship,
                  scm.contact_method_id AS guardian_id,
                  'student_contact' AS source
           FROM student_contact_methods scm
           WHERE scm.organization_id = $2
             AND scm.contact_type = 'email'
         ) ge ON ge.student_id = s.student_id
         WHERE s.student_id = ANY($1)
           AND s.organization_id = $2
         GROUP BY s.student_id, s.first_name, s.last_name, c.class_name
         ORDER BY s.last_name, s.first_name`,
        [ids, organizationId]
      );

      return res.json({ success: true, students: result.rows });
    } catch (error) {
      console.error('[getGuardianEmails] Error:', error);
      return res.status(500).json({ success: false, message: "Failed to fetch emails." });
    }
  },

  // Get guardian WhatsApp numbers for selected students
  getGuardianWhatsappNumbers: async (req, res) => {
    try {
      const organizationId = Number(req.session.organizationId || 0);
      const { studentIds } = req.query;

      if (!organizationId || !studentIds) {
        return res.status(400).json({ success: false, message: "Missing parameters." });
      }

      const ids = String(studentIds || "")
        .split(",")
        .map((id) => parseInt(id, 10))
        .filter((id) => Number.isFinite(id) && id > 0);

      if (!ids.length) {
        return res.status(400).json({ success: false, message: "No valid student IDs." });
      }

      await ensureStudentContactMethodsSchema();
      const orgResult = await db.query(
        `SELECT organization_country
         FROM organizations
         WHERE organization_id = $1
         LIMIT 1`,
        [organizationId]
      );
      const organizationCountryCode = String(orgResult.rows[0]?.organization_country || "").trim().toUpperCase();

      const result = await db.query(
        `SELECT s.student_id,
                s.first_name,
                s.last_name,
                c.class_name,
                COALESCE(
                  jsonb_agg(DISTINCT jsonb_build_object('phone', gpv.phone, 'contactName', gpv.contact_name, 'relationship', gpv.relationship, 'guardianId', gpv.guardian_id, 'source', gpv.source))
                  FILTER (WHERE gpv.phone IS NOT NULL),
                  '[]'::jsonb
                ) AS phones
         FROM students s
         LEFT JOIN classes c ON s.class_id = c.class_id
         LEFT JOIN (
           SELECT gs.student_id,
                  gp.phone,
                  COALESCE(NULLIF(TRIM(CONCAT(gp.first_name, ' ', gp.last_name)), ''), 'Guardian') AS contact_name,
                  COALESCE(gs.relationship, 'Guardian') AS relationship,
                  gp.guardian_id AS guardian_id,
                  'profile' AS source
           FROM guardian_students gs
           JOIN guardian_profiles gp
             ON gp.guardian_id = gs.guardian_id
            AND gp.organization_id = $2
           WHERE gp.phone IS NOT NULL

           UNION ALL

           SELECT g.student_id,
                  g.phone,
                  COALESCE(NULLIF(TRIM(CONCAT(g.first_name, ' ', g.last_name)), ''), 'Guardian') AS contact_name,
                  'Guardian' AS relationship,
                  g.guardian_id AS guardian_id,
                  'legacy' AS source
           FROM guardians g
           WHERE g.organization_id = $2
             AND g.phone IS NOT NULL

           UNION ALL

           SELECT scm.student_id,
                  scm.value AS phone,
                  scm.contact_name,
                  'Student contact' AS relationship,
                  scm.contact_method_id AS guardian_id,
                  'student_contact' AS source
           FROM student_contact_methods scm
           WHERE scm.organization_id = $2
             AND scm.contact_type = 'phone'
         ) gpv ON gpv.student_id = s.student_id
         WHERE s.student_id = ANY($1)
           AND s.organization_id = $2
         GROUP BY s.student_id, s.first_name, s.last_name, c.class_name
         ORDER BY s.last_name, s.first_name`,
        [ids, organizationId]
      );

      const students = (result.rows || []).map((row) => {
        const seen = new Set();
        const phones = (Array.isArray(row.phones) ? row.phones : [])
          .map((entry) => {
            const rawPhone = String(entry?.phone || "").trim();
            const normalized = normalizeWhatsappPhoneNumber(rawPhone, organizationCountryCode);
            if (!rawPhone) return null;
            const dedupeKey = normalized.normalized || rawPhone;
            if (seen.has(dedupeKey)) return null;
            seen.add(dedupeKey);
            return {
              phone: rawPhone,
              contactName: String(entry?.contactName || "Guardian").trim() || "Guardian",
              relationship: String(entry?.relationship || "Guardian").trim() || "Guardian",
              normalizedPhone: normalized.normalized || "",
              valid: normalized.valid,
              guardianId: entry?.guardianId ?? null,
              source: entry?.source || null,
            };
          })
          .filter(Boolean);

        return {
          student_id: row.student_id,
          first_name: row.first_name,
          last_name: row.last_name,
          class_name: row.class_name,
          phones,
        };
      });

      return res.json({ success: true, students, organizationCountryCode });
    } catch (error) {
      console.error('[getGuardianWhatsappNumbers] Error:', error);
      return res.status(500).json({ success: false, message: "Failed to fetch WhatsApp numbers." });
    }
  },

  // Send reports to guardians by WhatsApp (message + PDF document)
  whatsappReports: async (req, res) => {
    try {
      const organizationId = Number(req.session.organizationId || 0);
      const { classId, termId, password, whatsappData } = req.body || {};

      if (!organizationId || !password || !Array.isArray(whatsappData) || !classId || !termId) {
        return res.status(400).json({ success: false, message: "Missing required fields." });
      }

      const parsedClassId = Number(classId);
      const parsedTermId = Number(termId);
      if (!Number.isFinite(parsedClassId) || parsedClassId <= 0 || !Number.isFinite(parsedTermId) || parsedTermId <= 0) {
        return res.status(400).json({ success: false, message: "Invalid class or term." });
      }

      await ensureDeliveryAuditTable(db);

      const activityBatchId = `rwa_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
      const actorUserId = Number(req.session.userId || (req.session.user && req.session.user.user_id)) || null;
      const actorNameResult = actorUserId
        ? await db.query(
            `SELECT COALESCE(NULLIF(TRIM(CONCAT(first_name, ' ', last_name)), ''), email, 'Unknown') AS actor_name
             FROM users
             WHERE user_id = $1 AND organization_id = $2
             LIMIT 1`,
            [actorUserId, organizationId]
          )
        : { rows: [] };
      const actorName = String(actorNameResult.rows[0]?.actor_name || 'Unknown').trim() || 'Unknown';

      let passwordMatch = false;
      const userId = req.session.userId || (req.session.user && req.session.user.user_id);

      if (userId) {
        const userResult = await db.query(
          'SELECT password FROM users WHERE user_id = $1 AND organization_id = $2',
          [userId, organizationId]
        );
        if (userResult.rows.length > 0 && userResult.rows[0].password) {
          passwordMatch = await bcrypt.compare(password, userResult.rows[0].password);
        }
      }
      if (!passwordMatch) {
        const orgResult = await db.query(
          'SELECT password FROM organizations WHERE organization_id = $1',
          [organizationId]
        );
        if (orgResult.rows.length > 0) {
          passwordMatch = await bcrypt.compare(password, orgResult.rows[0].password);
        }
      }
      if (!passwordMatch) {
        return res.status(401).json({ success: false, message: "Incorrect password." });
      }

      const integrationStatus = await getWhatsappIntegrationStatus(db, organizationId);
      if (!integrationStatus.activated || !integrationStatus.connected) {
        return res.status(400).json({
          success: false,
          message: "WhatsApp is not fully connected for this school. Activate and reconnect WhatsApp in Settings.",
        });
      }

      const credentials = await getWhatsappMessagingCredentials(db, organizationId);
      if (!credentials?.configured || !credentials.phoneNumberId || !credentials.accessToken) {
        return res.status(400).json({
          success: false,
          message: "WhatsApp credentials are incomplete. Reconnect WhatsApp in Settings.",
        });
      }

      const envRegistrationPin = getWhatsappRegistrationPinFromEnv();

      await ensureWhatsappCloudReady(
        credentials.accessToken,
        integrationStatus.wabaId,
        credentials.phoneNumberId,
        envRegistrationPin || null
      );

      const [orgResult, classResult, termResult] = await Promise.all([
        db.query(
          `SELECT organization_name, organization_country
           FROM organizations
           WHERE organization_id = $1
           LIMIT 1`,
          [organizationId]
        ),
        db.query(
          `SELECT class_name
           FROM classes
           WHERE class_id = $1 AND organization_id = $2
           LIMIT 1`,
          [parsedClassId, organizationId]
        ),
        db.query(
          `SELECT term_name
           FROM terms
           WHERE term_id = $1 AND organization_id = $2
           LIMIT 1`,
          [parsedTermId, organizationId]
        ),
      ]);

      const orgName = String(orgResult.rows[0]?.organization_name || "Your School").trim() || "Your School";
      const organizationCountryCode = String(orgResult.rows[0]?.organization_country || "").trim().toUpperCase();
      const className = String(classResult.rows[0]?.class_name || `Class ${parsedClassId}`).trim();
      const termName = String(termResult.rows[0]?.term_name || `Term ${parsedTermId}`).trim();

      const requestedStudentIds = parsePositiveIntArray(whatsappData.map((entry) => entry?.studentId));
      if (!requestedStudentIds.length) {
        return res.status(400).json({ success: false, message: "No valid students selected for WhatsApp send." });
      }

      const validStudentIds = await getScopedStudentIdsForClassTerm(
        db,
        organizationId,
        parsedClassId,
        parsedTermId,
        requestedStudentIds
      );
      const validStudentIdSet = new Set(validStudentIds);

      if (!validStudentIds.length) {
        return res.status(400).json({ success: false, message: "None of the selected students are in this class and term." });
      }

      const studentRowsResult = await db.query(
        `SELECT student_id, first_name, last_name
         FROM students
         WHERE organization_id = $1
           AND student_id = ANY($2::int[])`,
        [organizationId, validStudentIds]
      );
      const studentNameById = new Map(
        (studentRowsResult.rows || []).map((row) => {
          const full = `${row.first_name || ""} ${row.last_name || ""}`.trim() || `Student ${row.student_id}`;
          return [Number(row.student_id), full];
        })
      );

      const postedRowsResult = await db.query(
        `SELECT student_id, pdf_url
         FROM posted_report_cards
         WHERE organization_id = $1
           AND class_id = $2
           AND term_id = $3
           AND student_id = ANY($4::int[])`,
        [organizationId, parsedClassId, parsedTermId, validStudentIds]
      );
      const pdfUrlByStudentId = new Map(
        (postedRowsResult.rows || []).map((row) => [Number(row.student_id), String(row.pdf_url || "").trim()])
      );

      const cookieHeader = String(req.headers.cookie || "");
      const sessionCookieMatch = cookieHeader.match(/(?:^|;\s*)connect\.sid=([^;]+)/);
      const sessionCookieValue = sessionCookieMatch ? sessionCookieMatch[1] : "";
      const host = String(req.get('host') || '').trim();
      const protocol = String(req.protocol || 'https').trim();
      const ensureStudentPdfUrl = async (studentId) => {
        const existing = String(pdfUrlByStudentId.get(studentId) || "").trim();
        if (existing) return existing;

        if (!sessionCookieValue) {
          throw new Error(`Session cookie missing for PDF generation (student ${studentId}). Refresh the page and retry.`);
        }

        const { buffer: pdfBuffer } = await renderReportCardsPdf({
          baseUrl: `${protocol}://${host}`,
          sessionCookie: sessionCookieValue,
          classId: parsedClassId,
          termId: parsedTermId,
          studentIds: [studentId],
        });

        const safeStudentName = safeFileSegment(studentNameById.get(studentId), `student_${studentId}`);
        const pdfKey = `report-cards/org_${organizationId}/term_${parsedTermId}/class_${parsedClassId}/student_${studentId}_${Date.now()}_${safeStudentName}.pdf`;
        const pdfUrl = await storePdf(pdfKey, pdfBuffer);
        pdfUrlByStudentId.set(studentId, pdfUrl);
        return pdfUrl;
      };

      const sent = [];
      const failed = [];
      const deliveryAuditRows = [];

      const appendDeliveryAuditRow = ({
        studentId = null,
        studentName = null,
        status = 'failed',
        notes = '',
        metadata = {},
      }) => {
        deliveryAuditRows.push({
          organizationId,
          eventDomain: 'whatsapp',
          eventName: 'report_whatsapp_sent',
          classId: parsedClassId,
          termId: parsedTermId,
          studentId: Number.isFinite(Number(studentId)) && Number(studentId) > 0 ? Number(studentId) : null,
          studentName: studentName || null,
          actorUserId,
          actorName,
          recipientEmails: [],
          status,
          batchId: activityBatchId,
          pdfUrl: null,
          notes,
          metadata: {
            source: 'whatsappReports',
            ...metadata,
          },
        });
      };

      for (const entry of whatsappData) {
        const studentId = Number(entry?.studentId || 0);
        if (!Number.isFinite(studentId) || studentId <= 0 || !validStudentIdSet.has(studentId)) {
          continue;
        }

        const studentName = studentNameById.get(studentId) || `Student ${studentId}`;
        const phones = Array.isArray(entry?.phones)
          ? entry.phones.map((phone) => String(phone || "").trim()).filter(Boolean)
          : [];

        if (!phones.length) {
          failed.push({ studentId, studentName, phone: "", message: "No phone numbers provided." });
          appendDeliveryAuditRow({
            studentId,
            studentName,
            status: 'failed',
            notes: 'No phone numbers provided for student.',
            metadata: {
              channel: 'whatsapp',
              reportType: 'report_card',
              className,
              termName,
              recipientPhone: null,
              failureReason: 'No phone numbers provided.',
              failedStage: 'phone_validation',
            },
          });
          continue;
        }

        let pdfUrl;
        try {
          pdfUrl = await ensureStudentPdfUrl(studentId);
        } catch (error) {
          const pdfError = error?.message || "Failed to generate report PDF.";
          failed.push({
            studentId,
            studentName,
            phone: "",
            message: pdfError,
          });
          appendDeliveryAuditRow({
            studentId,
            studentName,
            status: 'failed',
            notes: 'Failed to generate student report PDF before WhatsApp send.',
            metadata: {
              channel: 'whatsapp',
              reportType: 'report_card',
              className,
              termName,
              recipientPhone: null,
              failureReason: pdfError,
              failedStage: 'pdf_generation',
            },
          });
          continue;
        }

        for (const phone of phones) {
          const normalized = normalizeWhatsappPhoneNumber(phone, organizationCountryCode);
          if (!normalized.valid || !normalized.normalized) {
            const invalidReason = normalized.reason || "Invalid WhatsApp number format.";
            failed.push({
              studentId,
              studentName,
              phone,
              message: invalidReason,
            });
            appendDeliveryAuditRow({
              studentId,
              studentName,
              status: 'failed',
              notes: 'Phone normalization failed before WhatsApp API send.',
              metadata: {
                channel: 'whatsapp',
                reportType: 'report_card',
                className,
                termName,
                recipientPhone: String(phone || '').trim() || null,
                failureReason: invalidReason,
                failedStage: 'phone_normalization',
              },
            });
            continue;
          }

          try {
            const fileName = `${studentName.replace(/[^a-zA-Z0-9_-]+/g, '_')}_Report.pdf`;
            // Meta fetches the document itself within minutes: a link that works for an hour.
            const documentLink = await require("../utils/storedFiles").signedUrl(pdfUrl, { seconds: 3600 });
            const documentResult = await sendWhatsappDocumentMessage(credentials.accessToken, credentials.phoneNumberId, {
              to: normalized.normalized,
              documentLink,
              filename: fileName,
              caption: `${studentName} report card (${termName})`,
            });

            const messageId = documentResult?.messages?.[0]?.id || null;

            sent.push({
              studentId,
              studentName,
              phone: normalized.normalized,
              messageId,
            });

            appendDeliveryAuditRow({
              studentId,
              studentName,
              status: 'sent',
              notes: `Report card sent by WhatsApp to ${normalized.normalized}.`,
              metadata: {
                channel: 'whatsapp',
                reportType: 'report_card',
                className,
                termName,
                recipientPhone: normalized.normalized,
                messageId,
                pdfUrl,
                deliveryMode: 'document',
                senderPhoneNumberId: credentials.phoneNumberId,
              },
            });
          } catch (documentError) {
            const documentApiMessage = documentError?.response?.data?.error?.message || documentError?.message || "Failed to send WhatsApp document.";
            const documentErrorCode = Number(documentError?.response?.data?.error?.code || 0);

            try {
              const fallbackLink = await reportCardShortLink(req, organizationId, pdfUrl);
              const fallbackMessage = `Hello, this is ${orgName}. ${studentName}'s report card for ${termName} (${className}) is ready. Download it here: ${fallbackLink}`;
              const fallbackResult = await sendWhatsappTextMessage(credentials.accessToken, credentials.phoneNumberId, {
                to: normalized.normalized,
                text: fallbackMessage,
              });

              const fallbackMessageId = fallbackResult?.messages?.[0]?.id || null;
              sent.push({
                studentId,
                studentName,
                phone: normalized.normalized,
                messageId: fallbackMessageId,
              });

              appendDeliveryAuditRow({
                studentId,
                studentName,
                status: 'sent',
                notes: `Document send failed; fallback text with report link sent to ${normalized.normalized}.`,
                metadata: {
                  channel: 'whatsapp',
                  reportType: 'report_card',
                  className,
                  termName,
                  recipientPhone: normalized.normalized,
                  messageId: fallbackMessageId,
                  pdfUrl,
                  deliveryMode: 'text_link_fallback',
                  documentFailureReason: documentApiMessage,
                  documentMetaErrorCode: documentErrorCode || null,
                  documentMetaErrorType: documentError?.response?.data?.error?.type || null,
                  documentMetaErrorSubcode: documentError?.response?.data?.error?.error_subcode || null,
                  senderPhoneNumberId: credentials.phoneNumberId,
                },
              });
            } catch (fallbackError) {
              const fallbackApiMessage = fallbackError?.response?.data?.error?.message || fallbackError?.message || "Failed to send WhatsApp message.";
              const fallbackErrorCode = Number(fallbackError?.response?.data?.error?.code || 0);
              const enhancedMessage = fallbackErrorCode === 133010
                ? `Meta could not route to this recipient number (${normalized.normalized}). Confirm this number can receive WhatsApp in Meta API Setup for the currently connected sender line, and if this sender is still in test/development mode add this number as an allowed test recipient. Reconnect WhatsApp if you recently changed the connected business line.`
                : fallbackApiMessage;

              failed.push({
                studentId,
                studentName,
                phone: normalized.normalized,
                message: enhancedMessage,
              });

              appendDeliveryAuditRow({
                studentId,
                studentName,
                status: 'failed',
                notes: `WhatsApp document and fallback text send both failed for ${normalized.normalized}.`,
                metadata: {
                  channel: 'whatsapp',
                  reportType: 'report_card',
                  className,
                  termName,
                  recipientPhone: normalized.normalized,
                  failureReason: enhancedMessage,
                  failedStage: 'meta_send_and_fallback',
                  documentFailureReason: documentApiMessage,
                  documentMetaErrorCode: documentErrorCode || null,
                  documentMetaErrorType: documentError?.response?.data?.error?.type || null,
                  documentMetaErrorSubcode: documentError?.response?.data?.error?.error_subcode || null,
                  fallbackMetaErrorCode: fallbackErrorCode || null,
                  fallbackMetaErrorType: fallbackError?.response?.data?.error?.type || null,
                  fallbackMetaErrorSubcode: fallbackError?.response?.data?.error?.error_subcode || null,
                  senderPhoneNumberId: credentials.phoneNumberId,
                },
              });
            }
          }
        }
      }

      let auditWriteError = "";
      if (deliveryAuditRows.length) {
        try {
          await db.query(
            `INSERT INTO delivery_audit_history (
               organization_id, event_domain, event_name, class_id, term_id, student_id,
               student_name, actor_user_id, actor_name, recipient_emails, status, batch_id, pdf_url, notes, metadata
             )
             SELECT *
             FROM UNNEST(
               $1::int[],
               $2::text[],
               $3::text[],
               $4::int[],
               $5::int[],
               $6::int[],
               $7::text[],
               $8::int[],
               $9::text[],
               $10::text[][],
               $11::text[],
               $12::text[],
               $13::text[],
               $14::text[],
               $15::jsonb[]
             )`,
            [
              deliveryAuditRows.map((row) => row.organizationId),
              deliveryAuditRows.map((row) => row.eventDomain),
              deliveryAuditRows.map((row) => row.eventName),
              deliveryAuditRows.map((row) => row.classId),
              deliveryAuditRows.map((row) => row.termId),
              deliveryAuditRows.map((row) => row.studentId),
              deliveryAuditRows.map((row) => row.studentName),
              deliveryAuditRows.map((row) => row.actorUserId),
              deliveryAuditRows.map((row) => row.actorName),
              deliveryAuditRows.map((row) => row.recipientEmails),
              deliveryAuditRows.map((row) => row.status),
              deliveryAuditRows.map((row) => row.batchId),
              deliveryAuditRows.map((row) => row.pdfUrl),
              deliveryAuditRows.map((row) => row.notes),
              deliveryAuditRows.map((row) => row.metadata || {}),
            ]
          );
        } catch (auditError) {
          auditWriteError = String(auditError?.message || "").trim();
          console.error('[whatsappReports] Audit insert failed:', auditWriteError || auditError);
        }
      }

      return res.json({
        success: failed.length === 0,
        message: failed.length
          ? `WhatsApp sent to ${sent.length} number(s) with ${failed.length} failure(s).`
          : `WhatsApp sent successfully to ${sent.length} number(s).`,
        sentCount: sent.length,
        failedCount: failed.length,
        batchId: activityBatchId,
        trackedCount: deliveryAuditRows.length,
        trackingWarning: auditWriteError || null,
        sent,
        failed,
      });
    } catch (error) {
      console.error('[whatsappReports] Error:', error);
      const details = String(error?.message || "").trim();
      return res.status(500).json({
        success: false,
        message: details ? `Failed to send reports by WhatsApp. ${details}` : "Failed to send reports by WhatsApp.",
      });
    }
  },

  // Send reports to guardians by SMS. Deliberately lean compared to
  // whatsappReports: it only uses a PDF link that's already been posted
  // (posted_report_cards.pdf_url) rather than generating one via Puppeteer —
  // SMS is a text link either way, so there's no need to duplicate that
  // generation pipeline here. If a student's report hasn't been posted yet,
  // the guardian still gets a message, just without a working link.
  smsReports: async (req, res) => {
    try {
      const organizationId = Number(req.session.organizationId || 0);
      const { classId, termId, password, smsData } = req.body || {};

      if (!organizationId || !password || !Array.isArray(smsData) || !classId || !termId) {
        return res.status(400).json({ success: false, message: "Missing required fields." });
      }

      const parsedClassId = Number(classId);
      const parsedTermId = Number(termId);
      if (!Number.isFinite(parsedClassId) || parsedClassId <= 0 || !Number.isFinite(parsedTermId) || parsedTermId <= 0) {
        return res.status(400).json({ success: false, message: "Invalid class or term." });
      }

      await ensureDeliveryAuditTable(db);

      const activityBatchId = `rsa_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
      const userId = req.session.userId || (req.session.user && req.session.user.user_id);

      let passwordMatch = false;
      if (userId) {
        const userResult = await db.query(
          "SELECT password FROM users WHERE user_id = $1 AND organization_id = $2",
          [userId, organizationId]
        );
        if (userResult.rows.length > 0 && userResult.rows[0].password) {
          passwordMatch = await bcrypt.compare(password, userResult.rows[0].password);
        }
      }
      if (!passwordMatch) {
        const orgResult = await db.query("SELECT password FROM organizations WHERE organization_id = $1", [organizationId]);
        if (orgResult.rows.length > 0) {
          passwordMatch = await bcrypt.compare(password, orgResult.rows[0].password);
        }
      }
      if (!passwordMatch) {
        return res.status(401).json({ success: false, message: "Incorrect password." });
      }

      const smsStatus = await getSmsIntegrationStatus(db, organizationId);
      const activeProvider = smsStatus.activeProvider;
      if (!activeProvider || !smsStatus.providers?.[activeProvider]?.configured) {
        return res.status(400).json({
          success: false,
          message: "SMS is not set up for this school yet. Configure a provider in Management Tools → Products & integrations.",
        });
      }
      const tenant = await getTenantSmsCredentials(db, organizationId);

      const [orgResult, classResult, termResult] = await Promise.all([
        db.query("SELECT organization_name FROM organizations WHERE organization_id = $1 LIMIT 1", [organizationId]),
        db.query("SELECT class_name FROM classes WHERE class_id = $1 AND organization_id = $2 LIMIT 1", [parsedClassId, organizationId]),
        db.query("SELECT term_name FROM terms WHERE term_id = $1 AND organization_id = $2 LIMIT 1", [parsedTermId, organizationId]),
      ]);
      const orgName = String(orgResult.rows[0]?.organization_name || "Your School").trim() || "Your School";
      const className = String(classResult.rows[0]?.class_name || `Class ${parsedClassId}`).trim();
      const termName = String(termResult.rows[0]?.term_name || `Term ${parsedTermId}`).trim();

      const requestedStudentIds = parsePositiveIntArray(smsData.map((entry) => entry?.studentId));
      if (!requestedStudentIds.length) {
        return res.status(400).json({ success: false, message: "No valid students selected for SMS send." });
      }

      const validStudentIds = await getScopedStudentIdsForClassTerm(db, organizationId, parsedClassId, parsedTermId, requestedStudentIds);
      const validStudentIdSet = new Set(validStudentIds);
      if (!validStudentIds.length) {
        return res.status(400).json({ success: false, message: "None of the selected students are in this class and term." });
      }

      const studentRowsResult = await db.query(
        `SELECT student_id, first_name, last_name FROM students WHERE organization_id = $1 AND student_id = ANY($2::int[])`,
        [organizationId, validStudentIds]
      );
      const studentNameById = new Map(
        (studentRowsResult.rows || []).map((row) => {
          const full = `${row.first_name || ""} ${row.last_name || ""}`.trim() || `Student ${row.student_id}`;
          return [Number(row.student_id), full];
        })
      );

      const postedRowsResult = await db.query(
        `SELECT student_id, pdf_url FROM posted_report_cards WHERE organization_id = $1 AND class_id = $2 AND term_id = $3 AND student_id = ANY($4::int[])`,
        [organizationId, parsedClassId, parsedTermId, validStudentIds]
      );
      const pdfUrlByStudentId = new Map(
        (postedRowsResult.rows || []).map((row) => [Number(row.student_id), String(row.pdf_url || "").trim()])
      );

      const sent = [];
      const failed = [];
      const deliveryAuditRows = [];

      const appendDeliveryAuditRow = ({ studentId = null, studentName = null, status = "failed", notes = "", metadata = {} }) => {
        deliveryAuditRows.push({
          organizationId,
          eventDomain: "sms",
          eventName: "report_sms_sent",
          classId: parsedClassId,
          termId: parsedTermId,
          studentId: Number.isFinite(Number(studentId)) && Number(studentId) > 0 ? Number(studentId) : null,
          studentName: studentName || null,
          actorUserId: userId || null,
          actorName: "",
          recipientEmails: [],
          status,
          batchId: activityBatchId,
          pdfUrl: null,
          notes,
          metadata: { source: "smsReports", ...metadata },
        });
      };

      for (const entry of smsData) {
        const studentId = Number(entry?.studentId || 0);
        if (!Number.isFinite(studentId) || studentId <= 0 || !validStudentIdSet.has(studentId)) continue;

        const studentName = studentNameById.get(studentId) || `Student ${studentId}`;
        const phones = Array.isArray(entry?.phones) ? entry.phones.map((p) => String(p || "").trim()).filter(Boolean) : [];

        if (!phones.length) {
          failed.push({ studentId, studentName, phone: "", message: "No phone numbers provided." });
          appendDeliveryAuditRow({ studentId, studentName, status: "failed", notes: "No phone numbers provided for student." });
          continue;
        }

        const pdfUrl = pdfUrlByStudentId.get(studentId) || "";
        const pdfLink = pdfUrl ? await reportCardShortLink(req, organizationId, pdfUrl).catch(() => "") : "";
        const message = pdfLink
          ? `Hello, this is ${orgName}. ${studentName}'s report card for ${termName} (${className}) is ready. View/download: ${pdfLink}`
          : `Hello, this is ${orgName}. ${studentName}'s report card for ${termName} (${className}) is ready — please check the school portal or contact the office.`;

        for (const phone of phones) {
          try {
            const result = await sendSms(tenant, message, [phone]);
            sent.push({ studentId, studentName, phone, messageId: result.providerMessageId || null });
            appendDeliveryAuditRow({
              studentId,
              studentName,
              status: "sent",
              notes: `Report card sent by SMS to ${phone}.`,
              metadata: { channel: "sms", provider: activeProvider, className, termName, recipientPhone: phone, pdfUrl: pdfUrl || null },
            });
          } catch (error) {
            const reason = error?.message || "Failed to send SMS.";
            failed.push({ studentId, studentName, phone, message: reason });
            appendDeliveryAuditRow({
              studentId,
              studentName,
              status: "failed",
              notes: `SMS send failed for ${phone}.`,
              metadata: { channel: "sms", provider: activeProvider, className, termName, recipientPhone: phone, failureReason: reason },
            });
          }
        }
      }

      let auditWriteError = "";
      if (deliveryAuditRows.length) {
        try {
          await db.query(
            `INSERT INTO delivery_audit_history (
               organization_id, event_domain, event_name, class_id, term_id, student_id,
               student_name, actor_user_id, actor_name, recipient_emails, status, batch_id, pdf_url, notes, metadata
             )
             SELECT * FROM UNNEST(
               $1::int[], $2::text[], $3::text[], $4::int[], $5::int[], $6::int[],
               $7::text[], $8::int[], $9::text[], $10::text[][], $11::text[], $12::text[],
               $13::text[], $14::text[], $15::jsonb[]
             )`,
            [
              deliveryAuditRows.map((row) => row.organizationId),
              deliveryAuditRows.map((row) => row.eventDomain),
              deliveryAuditRows.map((row) => row.eventName),
              deliveryAuditRows.map((row) => row.classId),
              deliveryAuditRows.map((row) => row.termId),
              deliveryAuditRows.map((row) => row.studentId),
              deliveryAuditRows.map((row) => row.studentName),
              deliveryAuditRows.map((row) => row.actorUserId),
              deliveryAuditRows.map((row) => row.actorName),
              deliveryAuditRows.map((row) => row.recipientEmails),
              deliveryAuditRows.map((row) => row.status),
              deliveryAuditRows.map((row) => row.batchId),
              deliveryAuditRows.map((row) => row.pdfUrl),
              deliveryAuditRows.map((row) => row.notes),
              deliveryAuditRows.map((row) => row.metadata || {}),
            ]
          );
        } catch (auditError) {
          auditWriteError = String(auditError?.message || "").trim();
          console.error("[smsReports] Audit insert failed:", auditWriteError || auditError);
        }
      }

      return res.json({
        success: failed.length === 0,
        message: failed.length
          ? `SMS sent to ${sent.length} number(s) with ${failed.length} failure(s).`
          : `SMS sent successfully to ${sent.length} number(s).`,
        sentCount: sent.length,
        failedCount: failed.length,
        batchId: activityBatchId,
        trackedCount: deliveryAuditRows.length,
        trackingWarning: auditWriteError || null,
        sent,
        failed,
      });
    } catch (error) {
      console.error("[smsReports] Error:", error);
      const details = String(error?.message || "").trim();
      return res.status(500).json({
        success: false,
        message: details ? `Failed to send reports by SMS. ${details}` : "Failed to send reports by SMS.",
      });
    }
  },

  // Email reports to guardians (queued/background processing)
  emailReports: async (req, res) => {
    try {
      const organizationId = req.session.organizationId;
      const { classId, termId, password, emailData } = req.body;

      if (!organizationId || !password || !emailData || !classId || !termId) {
        return res.status(400).json({ success: false, message: "Missing required fields." });
      }

      // Verify password - try user first, then org
      let passwordMatch = false;
      const userId = req.session.userId || (req.session.user && req.session.user.user_id);
      
      if (userId) {
        const userResult = await db.query('SELECT password FROM users WHERE user_id = $1 AND organization_id = $2', [userId, organizationId]);
        if (userResult.rows.length > 0 && userResult.rows[0].password) {
          passwordMatch = await bcrypt.compare(password, userResult.rows[0].password);
        }
      }
      if (!passwordMatch) {
        const orgResult = await db.query('SELECT password FROM organizations WHERE organization_id = $1', [organizationId]);
        if (orgResult.rows.length > 0) {
          passwordMatch = await bcrypt.compare(password, orgResult.rows[0].password);
        }
      }
      if (!passwordMatch) {
        return res.status(401).json({ success: false, message: "Incorrect password." });
      }

      // Create batch ID
      const batchId = `batch_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;

      // Insert all email jobs into database
      for (const item of emailData) {
        const { studentId, emails } = item;
        if (!emails || emails.length === 0) continue;

        // Get student name
        const studentResult = await db.query(
          'SELECT first_name, last_name FROM students WHERE student_id = $1 AND organization_id = $2',
          [studentId, organizationId]
        );
        if (!studentResult.rows.length) continue;
        
        const student = studentResult.rows[0];
        const studentName = `${student.first_name} ${student.last_name}`;

        await db.query(
          `INSERT INTO email_history (organization_id, class_id, term_id, user_id, batch_id, student_id, student_name, recipient_emails, status)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'pending')`,
          [organizationId, classId, termId, userId, batchId, studentId, studentName, emails]
        );
      }

      // Start background processing (don't await)
      const { processEmailBatch } = require('../utils/emailQueueProcessor');
      setImmediate(() => {
        processEmailBatch(batchId, organizationId, classId, termId, req.protocol, req.get('host'), req.headers.cookie);
      });

      return res.json({ 
        success: true, 
        message: `Email batch queued successfully. Check history for status.`,
        batchId
      });
    } catch (error) {
      console.error('[emailReports] Error:', error);
      return res.status(500).json({ success: false, message: "Failed to queue reports." });
    }
  },

  /**
   * Delivery history endpoint - unified report/transcript audit events.
   */
  getEmailHistory: asyncHandler(async (req, res) => {
    try {
      const organizationId = req.session.organizationId;
      const {
        class_id,
        term_id,
        student_id,
        status,
        batch_id,
        date_from,
        date_to,
        q,
        delivery_domain,
      } = req.query;

      if (!organizationId) {
        return res.status(401).json({ success: false, message: 'Not authorized' });
      }

      await ensureDeliveryAuditTable(db);

      const filters = {
        classId: class_id ? Number(class_id) : null,
        termId: term_id ? Number(term_id) : null,
        studentId: student_id ? Number(student_id) : null,
        status: String(status || '').trim().toLowerCase(),
        batchId: String(batch_id || '').trim(),
        dateFrom: String(date_from || '').trim(),
        dateTo: String(date_to || '').trim(),
        query: String(q || '').trim().toLowerCase(),
        domain: String(delivery_domain || '').trim().toLowerCase(),
      };
      
      let emailQuery = `
        SELECT 
          eh.id,
          eh.batch_id,
          eh.class_id,
          eh.term_id,
          eh.student_id,
          eh.student_name,
          eh.user_id,
          eh.recipient_emails,
          eh.status,
          eh.error_message,
          eh.pdf_generated,
          eh.sent_at,
          eh.created_at,
          eh.updated_at,
          c.class_name,
          t.term_name,
          sy.year_label,
          prc.posted_at AS report_posted_at,
          prc.pdf_url AS report_pdf_url,
          COALESCE(NULLIF(TRIM(CONCAT(u.first_name, ' ', u.last_name)), ''), u.email, 'Unknown') AS queued_by_name,
          CARDINALITY(COALESCE(eh.recipient_emails, ARRAY[]::text[])) AS recipient_count,
          'report'::text AS delivery_domain,
          'report_email'::text AS activity_type,
          'email_history'::text AS source_type,
          eh.id AS source_id
        FROM email_history eh
        LEFT JOIN classes c
          ON c.class_id = eh.class_id
         AND c.organization_id = eh.organization_id
        LEFT JOIN terms t
          ON t.term_id = eh.term_id
         AND t.organization_id = eh.organization_id
        LEFT JOIN school_years sy
          ON sy.id = t.school_year_id
        LEFT JOIN posted_report_cards prc
          ON prc.organization_id = eh.organization_id
         AND prc.class_id = eh.class_id
         AND prc.term_id = eh.term_id
         AND prc.student_id = eh.student_id
        LEFT JOIN users u
          ON u.user_id = eh.user_id
         AND u.organization_id = eh.organization_id
        WHERE eh.organization_id = $1
      `;
      const emailParams = [organizationId];

      if (Number.isFinite(filters.classId) && filters.classId > 0) {
        emailParams.push(filters.classId);
        emailQuery += ` AND eh.class_id = $${emailParams.length}`;
      }
      if (Number.isFinite(filters.termId) && filters.termId > 0) {
        emailParams.push(filters.termId);
        emailQuery += ` AND eh.term_id = $${emailParams.length}`;
      }
      if (Number.isFinite(filters.studentId) && filters.studentId > 0) {
        emailParams.push(filters.studentId);
        emailQuery += ` AND eh.student_id = $${emailParams.length}`;
      }
      if (filters.status && ['pending', 'sending', 'sent', 'failed'].includes(filters.status)) {
        emailParams.push(filters.status);
        emailQuery += ` AND LOWER(eh.status) = $${emailParams.length}`;
      }
      if (filters.batchId) {
        emailParams.push(filters.batchId);
        emailQuery += ` AND eh.batch_id = $${emailParams.length}`;
      }
      if (filters.dateFrom) {
        emailParams.push(filters.dateFrom);
        emailQuery += ` AND eh.created_at >= $${emailParams.length}::date`;
      }
      if (filters.dateTo) {
        emailParams.push(filters.dateTo);
        emailQuery += ` AND eh.created_at < ($${emailParams.length}::date + INTERVAL '1 day')`;
      }
      if (filters.query) {
        const normalized = `%${filters.query}%`;
        emailParams.push(normalized);
        emailQuery += `
          AND (
            LOWER(COALESCE(eh.student_name, '')) LIKE $${emailParams.length}
            OR LOWER(COALESCE(eh.batch_id, '')) LIKE $${emailParams.length}
            OR LOWER(COALESCE(array_to_string(eh.recipient_emails, ','), '')) LIKE $${emailParams.length}
            OR LOWER(COALESCE(c.class_name, '')) LIKE $${emailParams.length}
            OR LOWER(COALESCE(t.term_name, '')) LIKE $${emailParams.length}
          )`;
      }

      emailQuery += ` ORDER BY eh.created_at DESC LIMIT 700`;

      let postedQuery = `
        SELECT
          prc.student_id,
          COALESCE(NULLIF(TRIM(CONCAT(s.first_name, ' ', s.last_name)), ''), CONCAT('Student ', prc.student_id)) AS student_name,
          prc.class_id,
          prc.term_id,
          prc.posted_by AS user_id,
          NULL::text[] AS recipient_emails,
          'posted'::text AS status,
          NULL::text AS error_message,
          true AS pdf_generated,
          prc.posted_at AS sent_at,
          prc.posted_at AS created_at,
          prc.updated_at,
          c.class_name,
          t.term_name,
          sy.year_label,
          prc.posted_at AS report_posted_at,
          prc.pdf_url AS report_pdf_url,
          COALESCE(NULLIF(TRIM(CONCAT(u.first_name, ' ', u.last_name)), ''), u.email, 'Unknown') AS queued_by_name,
          0::int AS recipient_count,
          'report'::text AS delivery_domain,
          'report_posted'::text AS activity_type,
          'posted_report_cards'::text AS source_type,
          prc.student_id AS source_id,
          NULL::text AS batch_id,
          NULL::int AS id
        FROM posted_report_cards prc
        LEFT JOIN students s ON s.student_id = prc.student_id AND s.organization_id = prc.organization_id
        LEFT JOIN classes c ON c.class_id = prc.class_id AND c.organization_id = prc.organization_id
        LEFT JOIN terms t ON t.term_id = prc.term_id AND t.organization_id = prc.organization_id
        LEFT JOIN school_years sy ON sy.id = t.school_year_id
        LEFT JOIN users u ON u.user_id = prc.posted_by AND u.organization_id = prc.organization_id
        WHERE prc.organization_id = $1
      `;
      const postedParams = [organizationId];
      if (Number.isFinite(filters.classId) && filters.classId > 0) {
        postedParams.push(filters.classId);
        postedQuery += ` AND prc.class_id = $${postedParams.length}`;
      }
      if (Number.isFinite(filters.termId) && filters.termId > 0) {
        postedParams.push(filters.termId);
        postedQuery += ` AND prc.term_id = $${postedParams.length}`;
      }
      if (Number.isFinite(filters.studentId) && filters.studentId > 0) {
        postedParams.push(filters.studentId);
        postedQuery += ` AND prc.student_id = $${postedParams.length}`;
      }
      if (filters.dateFrom) {
        postedParams.push(filters.dateFrom);
        postedQuery += ` AND prc.posted_at >= $${postedParams.length}::date`;
      }
      if (filters.dateTo) {
        postedParams.push(filters.dateTo);
        postedQuery += ` AND prc.posted_at < ($${postedParams.length}::date + INTERVAL '1 day')`;
      }
      if (filters.query) {
        const normalized = `%${filters.query}%`;
        postedParams.push(normalized);
        postedQuery += `
          AND (
            LOWER(COALESCE(CONCAT(s.first_name, ' ', s.last_name), '')) LIKE $${postedParams.length}
            OR LOWER(COALESCE(c.class_name, '')) LIKE $${postedParams.length}
            OR LOWER(COALESCE(t.term_name, '')) LIKE $${postedParams.length}
          )`;
      }
      postedQuery += ` ORDER BY prc.posted_at DESC LIMIT 700`;

      let auditQuery = `
        SELECT
          dah.id,
          dah.batch_id,
          dah.class_id,
          dah.term_id,
          dah.student_id,
          dah.student_name,
          dah.actor_user_id AS user_id,
          dah.recipient_emails,
          COALESCE(NULLIF(dah.status, ''), 'recorded') AS status,
          dah.notes AS error_message,
          CASE WHEN dah.pdf_url IS NULL THEN false ELSE true END AS pdf_generated,
          NULL::timestamp AS sent_at,
          dah.created_at,
          dah.created_at AS updated_at,
          c.class_name,
          t.term_name,
          sy.year_label,
          CASE WHEN dah.event_name = 'report_posted' THEN dah.created_at ELSE NULL::timestamp END AS report_posted_at,
          dah.pdf_url AS report_pdf_url,
          COALESCE(NULLIF(TRIM(dah.actor_name), ''), 'Unknown') AS queued_by_name,
          CARDINALITY(COALESCE(dah.recipient_emails, ARRAY[]::text[])) AS recipient_count,
          dah.event_domain AS delivery_domain,
          dah.event_name AS activity_type,
          'delivery_audit_history'::text AS source_type,
          dah.id AS source_id
        FROM delivery_audit_history dah
        LEFT JOIN classes c ON c.class_id = dah.class_id AND c.organization_id = dah.organization_id
        LEFT JOIN terms t ON t.term_id = dah.term_id AND t.organization_id = dah.organization_id
        LEFT JOIN school_years sy ON sy.id = t.school_year_id
        WHERE dah.organization_id = $1
      `;
      const auditParams = [organizationId];
      if (Number.isFinite(filters.classId) && filters.classId > 0) {
        auditParams.push(filters.classId);
        auditQuery += ` AND dah.class_id = $${auditParams.length}`;
      }
      if (Number.isFinite(filters.termId) && filters.termId > 0) {
        auditParams.push(filters.termId);
        auditQuery += ` AND dah.term_id = $${auditParams.length}`;
      }
      if (Number.isFinite(filters.studentId) && filters.studentId > 0) {
        auditParams.push(filters.studentId);
        auditQuery += ` AND dah.student_id = $${auditParams.length}`;
      }
      if (filters.batchId) {
        auditParams.push(filters.batchId);
        auditQuery += ` AND dah.batch_id = $${auditParams.length}`;
      }
      if (filters.dateFrom) {
        auditParams.push(filters.dateFrom);
        auditQuery += ` AND dah.created_at >= $${auditParams.length}::date`;
      }
      if (filters.dateTo) {
        auditParams.push(filters.dateTo);
        auditQuery += ` AND dah.created_at < ($${auditParams.length}::date + INTERVAL '1 day')`;
      }
      if (filters.query) {
        const normalized = `%${filters.query}%`;
        auditParams.push(normalized);
        auditQuery += `
          AND (
            LOWER(COALESCE(dah.student_name, '')) LIKE $${auditParams.length}
            OR LOWER(COALESCE(dah.event_name, '')) LIKE $${auditParams.length}
            OR LOWER(COALESCE(array_to_string(dah.recipient_emails, ','), '')) LIKE $${auditParams.length}
            OR LOWER(COALESCE(c.class_name, '')) LIKE $${auditParams.length}
            OR LOWER(COALESCE(t.term_name, '')) LIKE $${auditParams.length}
          )`;
      }
      auditQuery += ` ORDER BY dah.created_at DESC LIMIT 700`;

      const [emailResult, postedResult, auditResult] = await Promise.all([
        db.query(emailQuery, emailParams),
        db.query(postedQuery, postedParams),
        db.query(auditQuery, auditParams),
      ]);

      let rows = [
        ...(emailResult.rows || []),
        ...(postedResult.rows || []),
        ...(auditResult.rows || []),
      ];

      // Prefer richer audit rows when posted_report_cards and audit emit equivalent report_posted events.
      const dedupeMap = new Map();
      rows.forEach((row) => {
        const key = [
          String(row.delivery_domain || ''),
          String(row.activity_type || ''),
          String(row.class_id || ''),
          String(row.term_id || ''),
          String(row.student_id || ''),
          String(row.report_pdf_url || ''),
          String(new Date(row.created_at || 0).toISOString()).slice(0, 19),
        ].join('|');

        const existing = dedupeMap.get(key);
        if (!existing) {
          dedupeMap.set(key, row);
          return;
        }

        const currentScore = (String(row.source_type || '') === 'delivery_audit_history' ? 2 : 0)
          + (Number(row.recipient_count || 0) > 0 ? 1 : 0);
        const existingScore = (String(existing.source_type || '') === 'delivery_audit_history' ? 2 : 0)
          + (Number(existing.recipient_count || 0) > 0 ? 1 : 0);

        if (currentScore > existingScore) {
          dedupeMap.set(key, row);
        }
      });
      rows = Array.from(dedupeMap.values());

      if (filters.domain && ['report', 'transcript'].includes(filters.domain)) {
        rows = rows.filter((row) => String(row.delivery_domain || '').toLowerCase() === filters.domain);
      }

      if (filters.status) {
        rows = rows.filter((row) => String(row.status || '').toLowerCase() === filters.status);
      }

      rows.sort((a, b) => new Date(b.created_at || 0).getTime() - new Date(a.created_at || 0).getTime());
      rows = rows.slice(0, 1000);

      // A teacher sees only their own classes' history (utils/classScope.js), like their report cards.
      const teacherClasses = await require('../utils/classScope').listScope(db, req);
      if (teacherClasses) rows = rows.filter((row) => row.class_id && teacherClasses.has(Number(row.class_id)));

      // Storage is private: each PDF opens through a link that works for an hour (utils/storedFiles.js).
      const storedFiles = require('../utils/storedFiles');
      await Promise.all(rows.map(async (row) => {
        if (!row.report_pdf_url) return;
        row.report_pdf_url = (await storedFiles.signedUrl(row.report_pdf_url, { seconds: 3600 }).catch(() => null)) || null;
      }));

      return res.json({ success: true, data: rows });
    } catch (error) {
      console.error('[getEmailHistory] Error:', error);
      res.status(500).json({ success: false, message: 'Failed to fetch email history' });
    }
  }),

  /**
   * Retry failed email
   */
  retryFailedEmail: asyncHandler(async (req, res) => {
    try {
      const { emailIds } = req.body; // Array of email_history ids to retry
      const sessionOrganizationId = req.session.organizationId;

      if (!sessionOrganizationId) {
        return res.status(401).json({ success: false, message: 'Unauthorized' });
      }
      if (!emailIds || !Array.isArray(emailIds) || emailIds.length === 0) {
        return res.status(400).json({ success: false, message: 'No email IDs provided' });
      }

      // Tenant boundary: only consider email_history rows that belong to
      // the caller's organization. This filters out any foreign ids and
      // prevents mutating other tenants' email job state.
      const ownedResult = await db.query(
        `SELECT id, batch_id, organization_id, class_id, term_id
           FROM email_history
          WHERE id = ANY($1::int[]) AND organization_id = $2 AND LOWER(status) = 'failed'`,
        [emailIds.slice(0, 500).map(Number).filter((n) => Number.isInteger(n) && n > 0), sessionOrganizationId]
      );

      // A teacher retries only their own classes' emails.
      const teacherClasses = await require('../utils/classScope').listScope(db, req);
      if (teacherClasses) ownedResult.rows = ownedResult.rows.filter((r) => teacherClasses.has(Number(r.class_id)));

      if (ownedResult.rows.length === 0) {
        return res.status(404).json({ success: false, message: 'Email not found' });
      }

      const ownedIds = ownedResult.rows.map(r => r.id);
      const { batch_id, organization_id, class_id, term_id } = ownedResult.rows[0];

      // Reset status to pending (org-scoped)
      await db.query(
        `UPDATE email_history
            SET status = 'pending', error_message = NULL, updated_at = CURRENT_TIMESTAMP 
          WHERE id = ANY($1) AND organization_id = $2`,
        [ownedIds, sessionOrganizationId]
      );

      // Trigger background processing for these specific emails
      const { processEmailBatch } = require('../utils/emailQueueProcessor');
      const protocol = req.protocol;
      const host = req.get('host');
      const cookies = req.headers.cookie;

      setImmediate(() => {
        processEmailBatch(batch_id, organization_id, class_id, term_id, protocol, host, cookies, ownedIds);
      });

      res.json({ success: true, message: `Retrying ${ownedIds.length} email(s)...` });
    } catch (error) {
      console.error('[retryFailedEmail] Error:', error);
      res.status(500).json({ success: false, message: 'Failed to retry emails' });
    }
  }),

});

// GPA weights from Report Settings › Advanced (utils/gpa.js): JSON { honors, ap, levels, credits }.
printController.saveGpaSettings = async (req, res) => {
  try {
    const organizationId = Number(req.session.organizationId);
    const gpaUtil = require("../utils/gpa");
    if (!organizationId) return res.status(404).json({ success: false, error: "Not found." });
    const actor = [req.session.firstName, req.session.lastName].filter(Boolean).join(" ") || req.session.userEmail || "Someone";
    const body = { ...(req.body || {}) };
    // The bonuses are the whole school's: its managers and supervisors set them.
    const role = String(req.session.userRole || req.session.user?.account_type || "").toLowerCase();
    if (!(String(req.session.accountType || "").toLowerCase() === "organization" || require("../utils/sessionRole").lookingIn(req.session) || ["manager", "supervisor"].includes(role))) { delete body.honors; delete body.ap; }
    // A teacher sets the level and credits of the subjects they work on (the gradebook's own rule).
    const scope = await require("../utils/classScope").teacherScope(db, req);
    if (scope) {
      for (const field of ["levels", "credits"]) {
        if (!body[field] || typeof body[field] !== "object") continue;
        const ids = Object.keys(body[field]).map((id) => Number.parseInt(id, 10)).filter((id) => Number.isInteger(id) && id > 0);
        const { rows } = ids.length ? await db.query("SELECT subject_id, class_id FROM subjects WHERE organization_id = $1 AND subject_id = ANY($2::int[])", [organizationId, ids]) : { rows: [] };
        const allowed = new Set(rows.filter((r) => scope.subjects.has(Number(r.subject_id)) || scope.mainClasses.has(Number(r.class_id))).map((r) => String(r.subject_id)));
        body[field] = Object.fromEntries(Object.entries(body[field]).filter(([id]) => allowed.has(String(Number.parseInt(id, 10)))));
      }
    }
    const result = await gpaUtil.saveSettings(db, organizationId, body, actor);
    if (result.error) return res.status(400).json({ success: false, error: result.error });
    return res.json({ success: true, ...result });
  } catch (error) {
    console.error("[gpa] save:", error.message);
    return res.status(500).json({ success: false, error: "The GPA weights couldn't be saved. Try again." });
  }
};

module.exports = printController;
