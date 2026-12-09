"use strict";
// What "everything a school saved with Managira" means, written down once (docs/SCHOOL_EXPORT.md).
//
// The table list is not kept here: it comes from utils/shards/schoolTables.js (the registry every table
// must be in, and the way each school-owned table reaches its school) and from the database's own
// catalog. This file holds only DECISIONS, so nothing can be left out by accident:
//   - a school-owned table is exported unless it is named in EXCLUDED_TABLES, with the reason;
//   - a column that is exported unless it is named in EXCLUDED_COLUMNS, with the reason (secrets);
//   - a column whose name looks like a credential (SECRET_PATTERN) must be decided in one of
//     EXCLUDED_COLUMNS or KEPT_LOOKALIKES (tests/schoolExport.test.js fails otherwise; at run time an
//     undecided one is left out and listed in the archive's manifest);
//   - every Managira-owned (platform) table matches a group in PLATFORM_GROUPS: not a school's data;
//   - each exported table belongs to an AREA (the checkboxes on the page) by AREA_RULES.
// A new table needs nothing here unless it holds a secret, a one-time value or Managira's own records.

const AREAS = [
  { id: "people", label: "People", help: "Students, parents and guardians, staff, their accounts (never passwords), notes and alerts." },
  { id: "academics", label: "Academics", help: "School years, terms, classes, subjects, enrollment, assessments and scores, attendance, report cards, transcripts, lesson plans, discussions." },
  { id: "money", label: "Money", help: "PayGira bills, payments, ledger, refunds, payouts, the school's saved payment methods (never card tokens)." },
  { id: "transport", label: "Transportation & carpools", help: "Buses, routes, stops, drivers, riders, trips, driver reports, carpools." },
  { id: "messages", label: "Messages, notices & calendar", help: "Announcements, events, notifications, parent messages, tasks and calendar settings." },
  { id: "forms", label: "Forms & custom editor answers", help: "Custom editor sections and every answer, form approvals, public form answers, saved reports." },
  { id: "admissions", label: "Admissions & applications", help: "Online applications, application answers and fields." },
  { id: "documents", label: "Documents & files", help: "Docs & Sheets, student files, portfolios, website pictures, signatures. The files themselves are an option." },
  { id: "settings", label: "Settings & configuration", help: "School profile, plan and billing records, class and report settings, roles, permissions, integrations (never keys), school website." },
  { id: "history", label: "History, audit & activity", help: "Activity log, sign-in events, delivery history, staff role history, Mira chats." },
];

// First match wins; nothing matching is "settings".
const AREA_RULES = [
  ["history", /^(organization_activity_logs|delivery_audit_history|email_history|email_delivery_failures|sms_delivery_logs|staff_role_changes|staff_role_history|term_staff_history|student_archive_events|api_usage|api_deleted_records|mira_.*|migration_events|notification_dispatches|notification_digest_runs|notification_quiet_streaks|birthday_notification_.*|transport_notification_events|carpool_events|alert_events|attendance_sends|sso_events|class_discussion_reads|class_discussion_reports|guardian_report_reads|staff_term_popup_views|promotion_schedule_audit|employee_access_acknowledgements|staff_access_seen|email_.*|billing_retry_attempts)$/],
  ["transport", /^(transport_.*|carpool.*)$/],
  ["money", /^(finance_.*|payments|billing_.*|org_payout.*|paystack_.*|flutterwave_.*|stored_cards|guardian_payment_methods|stripe_processed_intents|public_registration_payments|pending_student_payments|form_payment_bills|report_paygira_manual_overrides|organization_plan_change_events)$/],
  ["admissions", /^(pending_.*|application_field_values|record_extra_fields|organization_setup_skips)$/],
  ["forms", /^(custom_.*|public_form_answers|feedback_responses)$/],
  ["documents", /^(documents|document_.*|student_documents|student_document_settings|student_portfolio_items|organization_images|slideshows|obsolete_signatures|lesson_note_files|class_discussion_attachments|class_discussion_uploads|migration_documents|migration_archives)$/],
  ["messages", /^(announcement.*|broadcast_.*|notifications?|notification_(?!dispatches|digest|quiet).*|guardian_reports?|guardian_report_.*|guardian_message_log|user_feedback|website_contact_messages|school_events|school_event_tags|personal_events|personal_event_tags|org_tasks|org_task_.*|calendar_.*|admin_announcements|class_activities|email_.*)$/],
  ["people", /^(students|student_(accounts|alerts|contact_methods|notes|note_settings|field_values|form_fields)|archived_student_info|guardian.*|users|user_.*|admins|staff_about|school_roles|account_appearance|graduation_year_groups|contact_field.*|lunch_notes)$/],
  ["academics", /^(classes|subjects?|subject_.*|terms?|term_.*|school_years|enrollments|enrolled_.*|assessment.*|attendance_records|class_.*|score_remark.*|category_scores|student_(term_|subjects|reports|positions|course_history|source_gpas|attendance_totals|assessment).*|gpa_settings|report_.*|posted_.*|remarks|promotion_.*|lesson_notes|lesson_note_reviews|organization_attendance_calendar.*|status_settings|migration_(jobs|links|requests|roles|columns|loaded))$/],
];
const areaOf = (table) => (AREA_RULES.find(([, pattern]) => pattern.test(table)) || ["settings"])[0];

// ── School-owned tables that are NOT exported ───────────────────────────────────────────────────
// kind: secret (a credential or a link that opens something), one-time (lives for minutes), derived
// (can be made again from what is exported), staging (a copy of what the school itself uploaded).
const EXCLUDED_TABLES = {
  account_mfa: { kind: "secret", reason: "Two-step sign-in secrets and recovery codes. Never leave the server." },
  api_access_tokens: { kind: "secret", reason: "API access token hashes. The school's service accounts are exported; their tokens are not." },
  api_client_secrets: { kind: "secret", reason: "API client secret hashes." },
  api_personal_access_tokens: { kind: "secret", reason: "API personal access token hashes." },
  calendar_feed_tokens: { kind: "secret", reason: "Private calendar link tokens: whoever holds one can read a calendar." },
  family_calendar_feeds: { kind: "secret", reason: "Family calendar link tokens (hashed and locked)." },
  login_trusted_devices: { kind: "secret", reason: "Hashes of browsers remembered at sign-in." },
  report_link_codes: { kind: "secret", reason: "Report card link access codes (salted hashes) and their lock state." },
  short_links: { kind: "secret", reason: "Short links to student files: a link is a key to the file. The files are exported through the files list instead." },
  state_report_shares: { kind: "secret", reason: "Download links and codes for state reports (hashes)." },
  sso_login_requests: { kind: "one-time", reason: "Single sign-on requests in flight (browser hashes), kept for minutes." },
  mira_previews: { kind: "one-time", reason: "Previews of changes Mira offered, valid for 10 minutes and signed to one person." },
  mira_embeddings: { kind: "derived", reason: "Search vectors made from the school's own data; made again on demand." },
  calendar_push_map: { kind: "derived", reason: "Which calendar item was sent to which outside calendar (hashes). Made again by the next sync." },
  app_demo_capture_windows: { kind: "internal", reason: "Managira's own product-tour capture bookkeeping." },
  migration_files: { kind: "staging", reason: "Copies of the lists the school uploaded for its move into Managira (gzipped in the database). The school holds the originals; what went live is in the live tables." },
  migration_uploads: { kind: "staging", reason: "Raw uploaded files of a data migration, held gzipped. The school holds the originals." },
  migration_snapshots: { kind: "staging", reason: "Gzipped snapshot of an uploaded migration. The school holds the originals." },
  migration_records: { kind: "staging", reason: "Rows staged from the school's uploads in the migration sandbox. What went live is in the live tables; old-system archives are exported (migration_archives)." },
  migration_tasks: { kind: "internal", reason: "Managira's background job queue for migrations." },
};

// ── Columns left out of exported tables ─────────────────────────────────────────────────────────
const EXCLUDED_COLUMNS = {
  users: { password: "Password hash.", reset_password_token: "One-time reset token.", reset_password_expires: "Belongs to the reset token." },
  guardian_accounts: { password_hash: "Password hash.", reset_password_token: "One-time reset token.", reset_password_expires: "Belongs to the reset token." },
  student_accounts: { password_hash: "Password hash." },
  organizations: {
    password: "Password hash of the school's own sign-in.", reset_password_token: "One-time reset token.", reset_password_expires: "Belongs to the reset token.",
    hub_invitation_token: "One-time invitation token.", paystack_card_auth_code: "Reusable card authorization (can charge the card).",
    google_classroom_access_token: "Google sign-in token.", google_classroom_refresh_token: "Google sign-in token.", whatsapp_access_token: "WhatsApp access token.",
    sms_arkesel_api_key_encrypted: "Locked text-message API key.", sms_africastalking_api_key_encrypted: "Locked text-message API key.", sms_twilio_auth_token_encrypted: "Locked text-message auth token.",
  },
  calendar_connections: { access_token: "Calendar sign-in token.", refresh_token: "Calendar sign-in token." },
  calendar_imports: { url: "A subscribed calendar's address is a private link (it often carries a secret)." },
  sso_connections: { oidc_client_secret_locked: "Single sign-on client secret (locked)." },
  stored_cards: { authorization_code: "Reusable card authorization (can charge the card).", signature: "Card signature from the payment provider." },
  state_report_files: { content_locked: "The file itself, locked with the server's key: it can be made again from the saved report." },
  public_form_answers: { ip_hash: "Salted hash of the visitor's network address." },
};

// Names that look like credentials but are not (decided, so the check stays honest).
const KEPT_LOOKALIKES = {
  "guardian_accounts.must_reset_password": "A yes/no flag, no secret.",
  "student_accounts.must_reset_password": "A yes/no flag, no secret.",
  "mira_usage_ledger.prompt_tokens": "A count of language-model tokens, not a credential.",
  "mira_usage_ledger.completion_tokens": "A count of language-model tokens, not a credential.",
  "api_personal_access_tokens.token_hint": "Excluded table.",
  "assessment_questions.answer_key": "The answers to a question, school content.",
  "tenant_settings.login_code_required": "A school rule.",
  "report_link_settings.include_code": "A school rule.",
  "report_settings.signature_image_path": "A picture of a signature the school uploaded: listed with the files.",
  "report_settings.signature_name": "The name printed under a signature.",
  "report_settings.signature_title": "The title printed under a signature.",
  "obsolete_signatures.signature_path": "A picture of a signature the school uploaded: listed with the files.",
  "tenant_settings.mfa_required": "A school rule.",
  "users.mfa_required": "A yes/no flag.",
  "finance_psp_settings.data": "The school's payment choices; no keys are kept here.",
  "api_service_accounts.permissions": "Which API areas the account may use.",
  "user_permissions.permission_key": "The name of a permission.",
  "class_discussion_uploads.pending_key": "A storage path of a file, listed with the files.",
  "sso_connections.saml_certificates": "The provider's public certificates (never private keys).",
  "public_form_answers.answers": "What a visitor typed into the school's form.",
  "student_accounts.closed_reason": "A note.",
  "guardian_accounts.closed_reason": "A note.",
  "guardian_accounts.email_proven": "When the email was proven, no secret.",
  "login_trusted_devices.device_family": "Excluded table.",
  "carpool_members.share_phone": "A choice.",
  "organizations.google_classroom_token_expiry": "When a Google sign-in ends: a date, no secret.",
  "organizations.whatsapp_token_expires_at": "When a WhatsApp sign-in ends: a date, no secret.",
};
// Credentials, links and codes by name. Words that are only *about* them (a count, a flag) are decided above.
const SECRET_PATTERN = /(pass(word|wd)|secret|token|hash|salt|credential|(api|access|secret|private|signing|encryption|auth)_?key|authorization_code|auth_code|(secret|token|key|content)_locked$|_encrypted$|^signature$|otp|recovery|bearer_token|jwt|webhook|certificate|private)/i;

// ── Tables owned by Managira, not by a school ───────────────────────────────────────────────────
const PLATFORM_GROUPS = [
  [/^(features|feature_routes|plans|plan_features|pricing_regions|pricing_region_countries|plan_region_prices|plan_region_prices_audit|plan_student_tiers|billing_periods|dynamic_billing_cycles|promo_codes|hub_billing_addons|hub_integration_prices|app_settings|permissions)$/,
    "Managira's own price lists, plans and settings: the same for every school. What this school pays is in its own billing records, which are exported."],
  [/^(documentation_articles|documentation_article_feedback|app_demo_.*|login_ads|login_ad_receipts|feedback_requests|donations|employment|employment_applications|search_index_state)$/,
    "Managira's public content and company records (help center, product tour, sign-in banners, surveys, jobs, donations, search pings)."],
  [/^(admin_email_campaigns|admin_users|internal_contacts|internal_contact_note_contributors|birthday_email_log|email_suppression_list|email_opt_outs)$/,
    "Managira's own team, sales contacts and mailbox lists. The mailbox choices are kept by address across every school, not by school."],
  [/^(help_messages|help_responses|help_threads)$/,
    "Support correspondence with Managira, kept by the person's school name rather than the school's id. Given by request, not part of the school's records."],
  [/^(user_sessions|hub_sessions|password_reset_tokens)$/,
    "Sign-in sessions and one-time reset links: secrets that last hours."],
  [/^(managira_hubs|hub_.*)$/,
    "A hub's own records (hub accounts, billing, invitations). A hub is not a school: its schools are exported one by one."],
  [/^(schema_migrations|shards|shard_.*|backup_runs|school_exports)$/,
    "Managira's own infrastructure: the database update log, shard registry, nightly backups and these export jobs."],
  [/_backup(_|$)/, "A one-time repair backup made by Managira (a *_backup table)."],
];
const platformReason = (table) => (PLATFORM_GROUPS.find(([pattern]) => pattern.test(table)) || [])[1] || null;

// ── Files ───────────────────────────────────────────────────────────────────────────────────────
// Where stored files are named in the database. `kind: "text"` is a column holding a key or an address
// of our storage; `"json"` is a JSON column in which keys under the prefixes below are found.
const FILE_SOURCES = [
  { table: "users", id: "user_id", column: "profile_image_s3_key", area: "people", what: "Staff photo" },
  { table: "users", id: "user_id", column: "profile_image_url", area: "people", what: "Staff photo" },
  { table: "users", id: "user_id", column: "image_url", area: "people", what: "Staff photo" },
  { table: "students", id: "student_id", column: "image_url", area: "people", what: "Student photo" },
  { table: "guardian_profiles", id: "guardian_id", column: "image_url", area: "people", what: "Parent photo" },
  { table: "guardians", id: "guardian_id", column: "image_url", area: "people", what: "Guardian photo" },
  { table: "transport_drivers", id: "driver_id", column: "image_url", area: "transport", what: "Driver photo" },
  { table: "pending_students", id: "pending_id", column: "image_url", area: "admissions", what: "Applicant photo" },
  { table: "pending_guardians", id: "id", column: "image_url", area: "admissions", what: "Applicant parent photo" },
  { table: "organizations", id: "organization_id", column: "logo", area: "settings", what: "School logo" },
  { table: "organizations", id: "organization_id", column: "logo_path", area: "settings", what: "School logo" },
  { table: "organizations", id: "organization_id", column: "image_url", area: "settings", what: "School picture" },
  { table: "organizations", id: "organization_id", column: "proof_of_existence_1", area: "settings", what: "Sign-up document" },
  { table: "organizations", id: "organization_id", column: "proof_of_existence_2", area: "settings", what: "Sign-up document" },
  { table: "organization_images", id: "image_id", column: "image_url", area: "documents", what: "Website picture or video" },
  { table: "organization_images", id: "image_id", column: "poster_url", area: "documents", what: "Website video poster" },
  { table: "broadcast_announcements", id: "id", column: "image_url", area: "messages", what: "Announcement picture" },
  { table: "report_settings", id: "setting_id", column: "signature_image_path", area: "academics", what: "Report card signature" },
  { table: "obsolete_signatures", id: "kind", column: "signature_path", area: "documents", what: "Signature" },
  { table: "student_documents", id: "document_id", column: "storage_key", area: "documents", what: "Student file", name: "file_name" },
  { table: "student_portfolio_items", id: "item_id", column: "file_key", area: "documents", what: "Portfolio file", name: "file_name" },
  { table: "student_portfolio_items", id: "item_id", column: "file_url", area: "documents", what: "Portfolio file", name: "file_name" },
  { table: "posted_report_cards", id: "posted_report_card_id", column: "pdf_s3_key", area: "academics", what: "Posted report card PDF" },
  { table: "posted_report_cards", id: "posted_report_card_id", column: "pdf_url", area: "academics", what: "Posted report card PDF" },
  { table: "posted_transcripts", id: "student_id", column: "pdf_url", area: "academics", what: "Posted transcript PDF" },
  { table: "delivery_audit_history", id: "id", column: "pdf_url", area: "history", what: "Sent report PDF" },
  { table: "assessment_set_resources", id: "resource_id", column: "file_key", area: "academics", what: "Test resource", name: "file_name" },
  { table: "assessment_set_resources", id: "resource_id", column: "file_url", area: "academics", what: "Test resource", name: "file_name" },
  { table: "lesson_note_files", id: "id", column: "storage_key", area: "academics", what: "Lesson plan file", name: "file_name" },
  { table: "class_discussion_attachments", id: "attachment_id", column: "storage_key", area: "academics", what: "Discussion file", name: "file_name" },
  { table: "class_discussion_attachments", id: "attachment_id", column: "thumb_key", area: "academics", what: "Discussion thumbnail" },
  { table: "class_discussion_uploads", id: "upload_id", column: "storage_key", area: "academics", what: "Discussion upload", name: "file_name" },
  { table: "migration_documents", id: "document_id", column: "storage_key", area: "documents", what: "Document from an old system", name: "file_name" },
  { table: "custom_section_entries", id: "entry_id", column: "data", area: "forms", what: "File in a form answer", kind: "json" },
  { table: "assessment_questions", id: "question_id", column: "media_json", area: "academics", what: "Question picture", kind: "json" },
  { table: "assessment_questions", id: "question_id", column: "help_json", area: "academics", what: "Question help file", kind: "json" },
  { table: "staff_about", id: "user_id", column: "photos", area: "people", what: "Staff About me photo", kind: "json" },
];
// Folders whose keys are searched for inside JSON columns.
const JSON_FILE_PREFIXES = ["custom-forms", "question-help", "parent-resources", "staff-about", "images/questions", "images/studentimages", "student-documents", "discussions", "lesson-notes"];

// ── Words for the data dictionary ───────────────────────────────────────────────────────────────
const DESCRIPTIONS = {
  organizations: "The school itself: profile, plan, branding, integrations switches (never keys or passwords).",
  users: "Staff accounts of the school (name, role, contact, status). Password hashes are never exported.",
  students: "Students: identity, class, contact and status.",
  guardian_profiles: "Parents and guardians.",
  guardian_students: "Which parent or guardian is linked to which student.",
  guardian_accounts: "Parent sign-in accounts (no passwords).",
  student_accounts: "Student portal sign-in accounts (no passwords).",
  classes: "Classes.",
  subjects: "Subjects of each class.",
  school_years: "School years.",
  terms: "Terms of each school year.",
  enrollments: "A class list for a term.",
  enrolled_students: "Students in an enrollment.",
  enrolled_classes: "Classes in an enrollment.",
  assessments: "Assessments (tests, assignments, discussions) with weights and dates.",
  assessment_results: "Every score and its approval state.",
  attendance_records: "Attendance, lateness and notes per student and day.",
  class_lunch: "Lunch taken per student and day.",
  student_reports: "Report card remarks and entered values per student and term.",
  posted_report_cards: "Report cards posted to families.",
  report_card_snapshots: "The numbers printed on a posted report card.",
  student_term_positions: "Class positions per term.",
  student_course_history: "Course history from earlier systems and terms (transcripts).",
  finance_bills: "PayGira bills.",
  finance_bill_assignments: "Each student's share of a bill.",
  finance_payments: "Payments, refunds (negative rows) and credits.",
  finance_refunds: "Refunds and money taken back.",
  finance_student_credits: "A student's credit balance.",
  organization_activity_logs: "The school's activity log: who did what, when.",
  custom_sections: "Custom editor sections and their fields.",
  custom_section_entries: "Answers to custom editor sections.",
  transport_buses: "Buses.",
  transport_routes: "Routes.",
  transport_stops: "Stops.",
  transport_student_assignments: "Which student rides which bus, route and stop.",
  carpools: "Carpools organised by families.",
  announcements: "Announcements.",
  school_events: "School events.",
  notifications: "Bell notifications.",
  user_permissions: "The permissions saved for each member of staff.",
  student_documents: "Student files (metadata; the files are listed in files/manifest).",
  documents: "Docs & Sheets documents.",
  class_discussions: "Class discussions.",
  class_discussion_posts: "Posts and replies in class discussions.",
  lesson_notes: "Lesson plans.",
  mira_chats: "Mira conversations of the school's staff.",
};

module.exports = {
  AREAS, AREA_RULES, areaOf, EXCLUDED_TABLES, EXCLUDED_COLUMNS, KEPT_LOOKALIKES, SECRET_PATTERN,
  PLATFORM_GROUPS, platformReason, FILE_SOURCES, JSON_FILE_PREFIXES, DESCRIPTIONS,
};
