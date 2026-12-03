// Everything a report card template can print beyond the standard report data (utils/reportTemplate.js):
// a student's own details and profile fields, their parents and guardians (and the school's contact
// card fields), class teachers, the bus, shared files and the Custom editor's answers.
//
// Two halves, kept together so a field is listed exactly when it can be filled:
//   groupsFor(db, orgId)  the school's own items for the editor's Fields panel (read once per editor open)
//   load(db, orgId, ...)  the data for one report-card request, one query per kind for every student of
//                         the page, and only for a template that uses that kind (the standard card
//                         pays for none of it).
// Privacy: staff print report cards, but staff-only things are never offered: attendance notes,
// managers-only student files, protected Custom editor sections, codes / PINs / SSN, race and
// ethnicity, and the Programs & Indicators fields (IEP, 504, meals, homeless, foster, migrant).
// A guardian's phone and email come only from guardian_profiles linked by guardian_students.

const slug = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');
const text = (v) => (v === null || v === undefined ? '' : String(v).trim());
const fullName = (r) => [r.first_name, r.last_name].filter(Boolean).join(' ').trim();

// Student fields a template never offers, whatever section they are in.
const SENSITIVE = /race|ethnic|hispanic|latino|\bssn\b|social.?security|\bpin\b|passcode|\bcode\b|combination|locker|custody|immigra|citizen|iep|504|foster|homeless|migrant|mckinney/i;
const FORM_FIELD_SKIP = new Set(['file', 'signature', 'seat', 'instructions']);

const GUARDIANS = 4; // {{guardian[1]...}} to {{guardian[4]...}}

// ── The editor's Fields panel ───────────────────────────────────────────────────────────
function guardianFields(n, prefix) {
  const p = prefix;
  const ex = n === 1 ? ['Mary Smith', 'Mary', 'Smith', 'Mother', '555-0100', 'mary@example.com', '12 Oak Street'] : ['John Smith', 'John', 'Smith', 'Father', '555-0101', 'john@example.com', '12 Oak Street'];
  return [
    [p + '.name', 'Full name', ex[0]], [p + '.first_name', 'First name', ex[1]], [p + '.last_name', 'Last name', ex[2]],
    [p + '.relationship', 'Relationship to the student', ex[3]], [p + '.phone', 'Phone', ex[4]], [p + '.email', 'Email', ex[5]], [p + '.address', 'Address', ex[6]],
  ];
}

async function fieldsOf(db, organizationId) {
  const studentFields = db.query(
    `SELECT label, field_type, section FROM student_form_fields WHERE organization_id = $1 AND status = 'active' ORDER BY position, field_id`,
    [organizationId]
  ).then((r) => r.rows).catch(() => []);
  const contactFields = db.query(
    `SELECT f.label, COALESCE(s.name, 'More details') AS section
       FROM contact_fields f LEFT JOIN contact_field_sections s ON s.section_id = f.section_id
      WHERE f.organization_id = $1 AND f.status = 'active'
      ORDER BY COALESCE(s.position, 9999), f.position, f.field_id`,
    [organizationId]
  ).then((r) => r.rows).catch(() => []);
  const sections = require('./customForms').listSections(db, organizationId, { status: 'live' }).then((list) => list.filter((section) => section.filledBy !== 'website')).catch(() => []);
  const switches = require('./integrationSwitches').switchesFor(db, organizationId).catch(() => null);
  return Promise.all([studentFields, contactFields, sections, switches]);
}

// The school's own groups, appended to the fixed ones. `transport` says whether transportation is on.
async function groupsFor(db, organizationId) {
  const [studentFields, contactFields, sections, switches] = await fieldsOf(db, organizationId);
  const groups = [];

  const profile = studentFields.filter((f) => f.section !== 'programs' && !SENSITIVE.test(f.label));
  if (profile.length) {
    groups.push({ group: 'Student profile (this school’s own fields)', note: 'The fields added in Admissions › Admission Settings › Student fields. Use the field’s name in brackets.', fields:
      profile.map((f) => ['student.field[' + f.label + ']', f.label, f.field_type === 'yes_no' ? 'Yes' : f.field_type === 'date' ? 'September 3, 2015' : '']) });
  }

  const bySection = new Map();
  contactFields.filter((f) => !SENSITIVE.test(f.label)).forEach((f) => { if (!bySection.has(f.section)) bySection.set(f.section, []); bySection.get(f.section).push(f.label); });
  bySection.forEach((labels, name) => {
    groups.push({ group: 'Contact card: ' + name, note: 'From the school’s contact card (Management › Parents & guardians). The first guardian; write guardian[2] for the second.', fields:
      labels.map((label) => ['guardian.field[' + label + ']', label, '']) });
  });

  const forms = (sections || []).filter((s) => !s.multiple && !s.protected && s.repeat !== 'day' && s.repeat !== 'week' && (s.fields || []).some((f) => !f.retired && !FORM_FIELD_SKIP.has(f.type)));
  forms.forEach((s) => {
    groups.push({ group: 'Custom editor: ' + s.name, note: s.reportCard ? 'Printed on the standard report card too.' : 'This term’s answer, or the school year’s where the section repeats yearly.', fields:
      s.fields.filter((f) => !f.retired && !FORM_FIELD_SKIP.has(f.type)).map((f) => ['form[' + s.name + '].' + f.label, f.label, '']) });
  });

  if (switches && switches.transportation) {
    groups.push({ group: 'Bus', note: 'Filled for students riding a bus.', fields: [
      ['transport.bus', 'Bus', 'Bus 4'], ['transport.route', 'Route', 'North loop'], ['transport.stop', 'Stop', 'Maple & 3rd'],
      ['transport.pickup_time', 'Pick-up time', '7:20'], ['transport.dropoff_time', 'Drop-off time', '15:40'],
    ] });
  }
  return groups;
}

// ── One report-card request ─────────────────────────────────────────────────────────────
// Which kinds of data a template uses, read from its own text.
function needs(templateContent) {
  const c = String(templateContent || '');
  const has = (re) => re.test(c);
  return {
    details: has(/student\.(date_of_birth|birthday|age|gender|hometown|address|email)\b/),
    profile: has(/student\.field\[/),
    guardians: has(/guardians?(\[\d+\])?\./),
    contacts: has(/guardian(\[\d+\])?\.field\[/),
    teachers: has(/teacher\.(main|assistant|all)|class\.teacher/),
    phone: has(/teacher\.(main|assistant)_phones?/),
    currency: has(/school\.currency/),
    subjectTeachers: has(/subject(\[[^\]]+\]|\.\d+)?\.teacher/),
    transport: has(/transport\./),
    files: has(/student\.files_count/),
    forms: has(/form\[/),
  };
}

async function load(db, organizationId, { students, classId, termId, template, subjectIds = [], formVisibility = null }) {
  const need = needs(template && template.content);
  if (!Object.values(need).some(Boolean) || !students.length) return;
  const ids = students.map((s) => Number(s.student_id));
  const byId = new Map(students.map((s) => [Number(s.student_id), s]));
  const tasks = [];

  if (need.details) tasks.push(db.query(
    `SELECT student_id, to_char(date_of_birth, 'YYYY-MM-DD') AS dob, date_of_birth_unknown, gender, hometown, address, email
       FROM students WHERE organization_id = $1 AND student_id = ANY($2::int[])`, [organizationId, ids]
  ).then(({ rows }) => rows.forEach((r) => {
    const s = byId.get(Number(r.student_id)); if (!s) return;
    s.details = { dob: r.date_of_birth_unknown ? '' : r.dob || '', gender: text(r.gender), hometown: text(r.hometown), address: text(r.address), email: text(r.email) };
  })));

  if (need.profile) tasks.push((async () => {
    const [{ rows: defs }, { rows: vals }] = await Promise.all([
      db.query(`SELECT field_id, label, field_type, section FROM student_form_fields WHERE organization_id = $1`, [organizationId]),
      db.query(`SELECT student_id, field_id, value FROM student_field_values WHERE organization_id = $1 AND student_id = ANY($2::int[])`, [organizationId, ids]),
    ]);
    const def = new Map(defs.filter((f) => f.section !== 'programs' && !SENSITIVE.test(f.label)).map((f) => [Number(f.field_id), f]));
    const { displayValueOf } = module.exports;
    vals.forEach((v) => {
      const f = def.get(Number(v.field_id)); const s = byId.get(Number(v.student_id));
      if (!f || !s) return;
      (s.profileFields = s.profileFields || {})[slug(f.label)] = displayValueOf(f.field_type, v.value);
    });
  })());

  if (need.guardians) tasks.push((async () => {
    const { rows } = await db.query(
      `SELECT gs.student_id, gs.guardian_id, gs.relationship, gp.first_name, gp.last_name, gp.phone, gp.email, gp.address
         FROM guardian_students gs
         JOIN guardian_profiles gp ON gp.guardian_id = gs.guardian_id AND gp.organization_id = $1
        WHERE gs.student_id = ANY($2::int[])
        ORDER BY gs.student_id, gs.created_at, gs.guardian_id`, [organizationId, ids]
    );
    rows.forEach((r) => {
      const s = byId.get(Number(r.student_id)); if (!s) return;
      const list = s.guardians = s.guardians || [];
      if (list.some((g) => g.id === Number(r.guardian_id))) return;
      // "Parent/Guardian" is only the default: show a real relationship (Mother, Aunt …).
      const relationship = /^\s*parent\s*\/\s*guardian\s*$/i.test(r.relationship || '') ? '' : text(r.relationship);
      list.push({ id: Number(r.guardian_id), name: fullName(r), first_name: text(r.first_name), last_name: text(r.last_name), relationship, phone: text(r.phone), email: text(r.email), address: text(r.address), fields: {} });
    });
    if (!need.contacts) return;
    const guardianIds = [...new Set(rows.map((r) => Number(r.guardian_id)))];
    if (!guardianIds.length) return;
    const [{ rows: defs }, { rows: vals }] = await Promise.all([
      db.query(`SELECT field_id, label, field_type FROM contact_fields WHERE organization_id = $1`, [organizationId]),
      db.query(`SELECT field_id, contact_key, value FROM contact_field_values WHERE organization_id = $1 AND contact_key = ANY($2::text[])`, [organizationId, guardianIds.map((g) => 'profile:' + g)]),
    ]);
    const def = new Map(defs.filter((f) => !SENSITIVE.test(f.label)).map((f) => [Number(f.field_id), f]));
    const byGuardian = new Map();
    students.forEach((s) => (s.guardians || []).forEach((g) => byGuardian.set(g.id, (byGuardian.get(g.id) || []).concat(g))));
    vals.forEach((v) => {
      const f = def.get(Number(v.field_id)); if (!f) return;
      const value = f.field_type === 'yes_no' ? (v.value === 'yes' ? 'Yes' : v.value === 'no' ? 'No' : '') : text(v.value);
      (byGuardian.get(Number(String(v.contact_key).slice(8))) || []).forEach((g) => { g.fields[slug(f.label)] = value; });
    });
  })());

  if (need.teachers) tasks.push((async () => {
    const mainTeacher = require('./mainTeacher');
    const assistant = await mainTeacher.assistantReady(db);
    const { rows } = await db.query(
      `SELECT u.first_name, u.last_name, u.phone_number, uc.main${assistant ? ', COALESCE(uc.assistant, FALSE) AS assistant' : ', FALSE AS assistant'}
         FROM user_classes uc JOIN users u ON u.user_id = uc.user_id AND u.organization_id = $1
        WHERE uc.class_id = $2 AND LOWER(u.account_type::text) <> 'driver' AND COALESCE(u.on_hold, FALSE) = FALSE
        ORDER BY u.first_name, u.last_name, u.user_id`, [organizationId, classId]
    );
    const lead = rows.filter((r) => r.main)[0];
    const assistantRows = rows.filter((r) => r.assistant && !r.main);
    const teachers = { main: lead ? fullName(lead) : '', assistants: assistantRows.map(fullName), mainPhone: lead ? text(lead.phone_number) : '', assistantPhones: assistantRows.map((r) => text(r.phone_number)) };
    // A printed card goes to families, so teachers' phones follow Class settings › Share with › Teacher's phone for parents.
    const anyPhone = teachers.mainPhone || teachers.assistantPhones.some(Boolean);
    const shares = need.phone && anyPhone ? await require('./classSettings').sharedFor(db, organizationId, ids, 'parents').catch(() => new Map()) : new Map();
    students.forEach((s) => {
      const share = shares.get(Number(s.student_id));
      const phonesOn = Boolean(share && share.teacherPhone === true);
      s.classTeachers = Object.assign({}, teachers, { mainPhone: phonesOn ? teachers.mainPhone : '', assistantPhones: phonesOn ? teachers.assistantPhones : [] });
    });
  })());

  // The school's currency code (its own choice in the profile, else its country's), for {{school.currency}}.
  if (need.currency) tasks.push(db.query(
    `SELECT organization_currency, organization_country FROM organizations WHERE organization_id = $1`, [organizationId]
  ).then(({ rows }) => {
    const loc = require('./currencyLocalization'); const countries = require('./countries').COUNTRY_NAME_LOOKUP;
    const r = rows[0] || {}; const country = text(r.organization_country);
    const code = Object.keys(countries).find((k) => k === country.toUpperCase() || countries[k].toLowerCase() === country.toLowerCase()) || '';
    const currency = loc.normalizeCurrencyCode(r.organization_currency) || loc.normalizeCurrencyCode(loc.getCurrencyForCountry(code)) || '';
    students.forEach((s) => { s.schoolCurrency = currency || ''; });
  }).catch(() => {}));

  if (need.subjectTeachers && subjectIds.length) tasks.push(db.query(
    `SELECT us.subject_id, u.first_name, u.last_name
       FROM user_subjects us JOIN users u ON u.user_id = us.user_id AND u.organization_id = $1
      WHERE us.subject_id = ANY($2::int[]) AND LOWER(u.account_type::text) <> 'driver' AND COALESCE(u.on_hold, FALSE) = FALSE
      ORDER BY u.first_name, u.last_name, u.user_id`, [organizationId, subjectIds.map(Number)]
  ).then(({ rows }) => {
    const names = new Map();
    rows.forEach((r) => names.set(Number(r.subject_id), (names.get(Number(r.subject_id)) || []).concat(fullName(r))));
    students.forEach((s) => (s.subjects || []).forEach((sub) => { sub.teacherName = (names.get(Number(sub.subject_id)) || []).join(', '); }));
  }));

  if (need.transport) tasks.push((async () => {
    const switches = await require('./integrationSwitches').switchesFor(db, organizationId);
    if (!switches || !switches.transportation) return;
    const { rows } = await db.query(
      `SELECT a.student_id, b.bus_name, b.bus_number, r.route_name, st.stop_name,
              COALESCE(a.pickup_time, st.pickup_time)::text AS pickup, COALESCE(a.dropoff_time, st.dropoff_time)::text AS dropoff
         FROM transport_student_assignments a
         LEFT JOIN transport_buses b ON b.bus_id = a.bus_id AND b.organization_id = $1
         LEFT JOIN transport_routes r ON r.route_id = a.route_id AND r.organization_id = $1
         LEFT JOIN transport_stops st ON st.stop_id = a.stop_id AND st.organization_id = $1
        WHERE a.organization_id = $1 AND a.active = TRUE AND a.student_id = ANY($2::int[])`, [organizationId, ids]
    );
    const hm = (t) => (t ? String(t).slice(0, 5) : '');
    rows.forEach((r) => {
      const s = byId.get(Number(r.student_id)); if (!s) return;
      s.bus = { bus: text(r.bus_name) || text(r.bus_number), route: text(r.route_name), stop: text(r.stop_name), pickup: hm(r.pickup), dropoff: hm(r.dropoff) };
    });
  })());

  // Only files shared with the family: managers-only files (custody, IEP / 504) never count.
  if (need.files) tasks.push(db.query(
    `SELECT student_id, COUNT(*)::int AS n FROM student_documents
      WHERE organization_id = $1 AND student_id = ANY($2::int[]) AND shared_with = 'family' GROUP BY student_id`, [organizationId, ids]
  ).then(({ rows }) => { const n = new Map(rows.map((r) => [Number(r.student_id), r.n])); students.forEach((s) => { s.familyFiles = n.get(Number(s.student_id)) || 0; }); }).catch(() => {}));

  if (need.forms) tasks.push(require('./customForms').reportCard(db, organizationId, { classId, termId, studentIds: ids, every: true, visibility: formVisibility })
    .then(({ sections }) => students.forEach((s) => { s.formAnswers = sections.get(Number(s.student_id)) || []; })).catch(() => {}));

  await Promise.all(tasks);
}

// ── Filling one field ───────────────────────────────────────────────────────────────────
const ageOf = (dob) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dob || ''); if (!m) return '';
  const now = new Date(); let a = now.getFullYear() - Number(m[1]);
  if (now.getMonth() + 1 < Number(m[2]) || (now.getMonth() + 1 === Number(m[2]) && now.getDate() < Number(m[3]))) a -= 1;
  return a >= 0 && a < 120 ? String(a) : '';
};

// The value of one of this module's fields, or undefined when the token isn't one of them.
function resolve(t, ctx, student, subject) {
  let m;
  if ((m = /^student\.(date_of_birth|birthday|age|gender|hometown|address|email)$/i.exec(t))) {
    const d = student.details; if (!d) return '';
    const k = m[1].toLowerCase();
    if (k === 'age') return ageOf(d.dob);
    if (k === 'date_of_birth' || k === 'birthday') {
      const p = /^(\d{4})-(\d{2})-(\d{2})$/.exec(d.dob || '');
      return p ? ctx.date(new Date(Number(p[1]), Number(p[2]) - 1, Number(p[3]))) : '';
    }
    return d[k];
  }
  if ((m = /^student\.field\[(.+)\]$/i.exec(t))) return (student.profileFields || {})[slug(m[1])] || '';
  if (t === 'student.files_count') return student.familyFiles ? String(student.familyFiles) : '';
  if ((m = /^guardian(?:\[(\d+)\])?\.(.+)$/i.exec(t))) {
    const g = (student.guardians || [])[(Number(m[1]) || 1) - 1];
    const key = m[2].trim();
    if (!g) return '';
    const f = /^field\[(.+)\]$/i.exec(key);
    if (f) return g.fields[slug(f[1])] || '';
    return ({ name: g.name, first_name: g.first_name, last_name: g.last_name, relationship: g.relationship, phone: g.phone, email: g.email, address: g.address })[key.toLowerCase()] || '';
  }
  if (t === 'guardians.all') return (student.guardians || []).map((g) => g.name).filter(Boolean).join(', ');
  if (t === 'school.currency') return student.schoolCurrency || '';
  if (t === 'teacher.main_phone') return (student.classTeachers || {}).mainPhone || '';
  if (t === 'teacher.assistant_phones' || t === 'teacher.assistant_phone') return ((student.classTeachers || {}).assistantPhones || []).filter(Boolean).join(', ');
  if ((m = /^(?:teacher|class)\.(main|assistants|all|teacher)$/i.exec(t))) {
    const c = student.classTeachers; if (!c) return '';
    const k = m[1].toLowerCase();
    return k === 'assistants' ? c.assistants.join(', ') : k === 'all' ? [c.main].concat(c.assistants).filter(Boolean).join(', ') : c.main;
  }
  if ((m = /^transport\.(bus|route|stop|pickup_time|dropoff_time)$/i.exec(t))) {
    const b = student.bus; if (!b) return '';
    return ({ bus: b.bus, route: b.route, stop: b.stop, pickup_time: b.pickup, dropoff_time: b.dropoff })[m[1].toLowerCase()] || '';
  }
  return undefined;
}

// A student's own field value as people read it (the same words as the student page).
function displayValueOf(type, value) {
  if (!value) return '';
  if (type === 'yes_no') return value === 'yes' ? 'Yes' : 'No';
  if (type === 'date') {
    const d = new Date(`${value}T00:00:00`);
    return Number.isNaN(d.getTime()) ? String(value) : d.toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' });
  }
  return String(value);
}

module.exports = { guardianFields, groupsFor, load, needs, resolve, displayValueOf, SENSITIVE, slug };
