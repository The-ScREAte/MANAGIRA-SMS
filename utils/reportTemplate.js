// Report card templates: a school's own Sheet or Doc laid out like its paper
// report card, with {{fields}} filled from the report data for each student.
// A class uses its assigned template; classes without one use the standard card.

let schemaReady = null;
// Reads first: the tables are there on every database by now, and "ADD COLUMN IF NOT EXISTS" on
// documents took a lock on each new server (a dev server's every restart), holding up the page.
function ensureReportTemplateSchema(db) {
  if (!schemaReady) {
    schemaReady = require('./schemaHas').alreadyThere(db, { tables: ['report_template_classes'], columns: [['documents', 'report_template']] }).then((there) => there ? null : db.query(`
      ALTER TABLE documents ADD COLUMN IF NOT EXISTS report_template BOOLEAN NOT NULL DEFAULT FALSE;
      CREATE TABLE IF NOT EXISTS report_template_classes (
        class_id INTEGER PRIMARY KEY REFERENCES classes(class_id) ON DELETE CASCADE,
        organization_id INTEGER NOT NULL REFERENCES organizations(organization_id) ON DELETE CASCADE,
        document_id INTEGER NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE INDEX IF NOT EXISTS report_template_classes_doc_idx ON report_template_classes (document_id);
    `)).catch((err) => { schemaReady = null; throw err; });
  }
  return schemaReady;
}

// Fields a template can use, grouped for the field list in the editor.
// The same seven items for a first or later guardian ({{guardian.name}}, {{guardian[2].name}}).
const guardianFields = (n, p) => require('./reportFields').guardianFields(n, p);
const FIELD_GROUPS = [
  { group: 'School', fields: [
    ['school.name', 'School name'], ['school.motto', 'Motto'], ['school.address', 'Address'], ['school.phone', 'Phone'],
    ['school.email', 'Email'], ['school.website', 'Website'], ['school.region', 'Region / province'], ['school.country', 'Country'],
    ['school.currency', 'Currency code (e.g. GHS)', 'GHS'],
    ['school.logo', 'Logo (picture)'], ['school.logo:120', 'Logo, 120px tall'],
  ] },
  { group: 'Term', fields: [
    ['term.name', 'Term'], ['term.year', 'School year'], ['term.starts', 'Term starts'], ['term.ends', 'Term ends (vacation date)'], ['term.next_begins', 'Next term begins (school reopens)'], ['report.date', 'Date printed'],
  ] },
  { group: 'Student', fields: [
    ['student.name', 'Full name'], ['student.first_name', 'First name'], ['student.last_name', 'Last name'], ['student.id', 'Student ID'],
    ['student.class', 'Class', 'Grade 4 - Room 1'], ['student.class_size', 'Number on roll', '28'], ['student.photo', 'Photo (picture)'],
    ['student.date_of_birth', 'Date of birth', 'September 3, 2015'], ['student.age', 'Age', '9'], ['student.gender', 'Gender', 'Female'],
    ['student.hometown', 'Hometown'], ['student.address', 'Home address'], ['student.email', 'Student email'],
    ['student.files_count', 'Files shared with the family (number)', '3'],
  ] },
  { group: 'Teachers', note: 'From the class’s staff (Users / Employees). Drivers and staff on hold are never listed.', fields: [
    ['teacher.main', 'Main teacher of the class', 'Ms. Rivera'], ['teacher.main_phone', 'Main teacher’s phone (only when Class settings › Share with › Teacher’s phone is on for parents)', '555-0100'], ['teacher.assistants', 'Assistant teachers (comma between)', 'Mr. Chen, Ms. Okoye'], ['teacher.assistant_phones', 'Assistant teachers’ phones, in the same order (only when Class settings › Share with › Teacher’s phone is on for parents)', '555-0101, 555-0102'], ['teacher.all', 'Main and assistant teachers', 'Ms. Rivera, Mr. Chen'],
  ] },
  { group: 'Parents & guardians', note: 'The student’s parents and guardians (Parents & guardians), in the order they were added. Use guardian[2], guardian[3] … for the next ones.', fields: guardianFields(1, 'guardian').concat([
    ['guardians.all', 'Every parent and guardian’s name', 'Mary Smith, John Smith'],
  ]) },
  { group: 'Second parent or guardian', fields: guardianFields(2, 'guardian[2]') },
  { group: 'Results', fields: [
    ['student.position', 'Position (e.g. 3rd)'], ['student.position_of', 'Position out of class size'], ['student.position_in_class', 'Position in class (e.g. 12th / 18 students)'],
    ['student.overall', 'Overall % | score (e.g. 78.00 % | 624.00 / 800.00)'], ['student.total_score', 'Total score'],
    ['student.total_max', 'Total possible'], ['student.average', 'Average %'], ['student.grade_total', 'Grade total (aggregate)'],
    ['student.promotion', 'Promoted / Repeated'], ['student.promoted_to', 'Promoted to (class)'],
  ] },
  { group: 'Attendance', note: 'When Report settings › What prints › Attendance is set to “enter by hand”, “Days present” is a box you type in on the card.', fields: [['attendance.present', 'Days present'], ['attendance.total', 'Days school opened'], ['attendance.absent', 'Days absent'], ['attendance.percent', 'Attendance %', '96%']] },
  { group: 'Remarks', fields: [['remarks.teacher', "Teacher's remark"], ['remarks.conduct', 'Conduct'], ['remarks.attitude', 'Attitude'], ['remarks.interest', 'Interest']] },
  { group: 'Subjects (repeating row)', note: 'Put these in one row (or one line in a Doc). The row repeats for every subject.', fields: [
    ['subject.no', 'Row number'], ['subject.name', 'Subject'], ['subject.class_score', 'Class score'], ['subject.exam_score', 'Exam score'],
    ['subject.other_score', 'Other score'], ['subject.total', 'Total score'], ['subject.scaled', 'Scaled score'], ['subject.percentage', 'Percentage'],
    ['subject.grade', 'Grade'], ['subject.teacher', 'Subject teacher', 'Mr. Chen'], ['subject.position', 'Position in subject'], ['subject.remark', 'Remark (e.g. Excellent)'],
    ['subject.mark:Excellent', '✓ when the remark or grade is Excellent'],
    ['subject.mark:#1', '✓ when the subject has the class’s 1st grade word (#2, #3 … for the next)'],
  ] },
  { group: 'Choice results', note: 'Assessments recorded as a choice (Yes / No, Pass / Fail …). Use the assessment’s name after the colon.', fields: [
    ['subject.choice:Practical', 'In the subject row: the choice for “Practical”'],
    ['subject.choice:Final exams=Yes', 'In the subject row: ✓ when “Final exams” is Yes (=No for the No column). The row then lists the subjects that have it'],
    ['choice[PERSONAL DEVELOPMENT].title', 'A Yes / No row for one subject’s assessments only'],
    ['subject[Mathematics].choice:Practical', 'Mathematics: the choice for “Practical”'],
    ['choices.all', 'Every choice result (e.g. Science – Practical: Yes · …)'],
    ['forms.all', 'Custom editor sections shown on report cards (e.g. Effort: Good · …)'],
  ] },
  { group: 'Yes / No rows (repeating row)', note: 'Put these in one row. It repeats for every Yes / No (choice) assessment of the class, in the gradebook’s order, ticked from what the teacher chose.', fields: [
    ['choice.title', 'The assessment (e.g. I can recognize letters A-Z); a name several subjects use gets its subject in front (NUMERACY – Final exams)'], ['choice.assessment', 'The assessment’s name only'], ['choice.subject', 'Its subject'], ['choice.value', 'The answer (e.g. Yes)'],
    ['choice.mark:Yes', '✓ when the answer is Yes'], ['choice.mark:No', '✓ when the answer is No'],
  ] },
  { group: 'Custom editor answers', note: 'An answer from a Custom editor section shown on report cards: the section’s name in brackets, then the field.', fields: [
    ['form[Reading].Letters from', 'Section “Reading”, field “Letters from”'],
  ] },
  { group: 'One subject', note: 'Use the subject’s name in brackets, e.g. a fixed row for Mathematics.', fields: [
    ['subject[Mathematics].total', 'Mathematics total'], ['subject[Mathematics].grade', 'Mathematics grade'], ['subject[Mathematics].mark:Very Good', '✓ when Mathematics is Very Good'],
  ] },
  { group: 'Fees', note: 'Filled when “Paygira bills” is on in Report settings. A layout that places none of these still shows the payment summary under the card.', fields: [
    ['fees.total_billed', 'Total billed'], ['fees.total_paid', 'Total paid'], ['fees.outstanding', 'Balance owed'], ['fees.credit_balance', 'Credit'], ['fees.last_payment_date', 'Last payment date'],
    ['fees.total', 'Total of the fee rows below'],
    ['fees.summary', 'The whole payment summary as one clean box (the same Billing box the standard card ends with)'],
  ] },
  { group: 'Fee rows (repeating row)', note: 'Put these in one row. It repeats for every fee of the bill on the report card (Report settings › Advanced › Fees).', fields: [
    ['fee.name', 'Fee (e.g. Tuition)'], ['fee.amount', 'Amount (e.g. 450.00)'],
    ['fee[Canteen].amount', 'One fee placed by name (e.g. Canteen): shown here, and left out of the fee rows and the total'],
  ] },
  { group: 'Signature', note: 'The signature saved for the class in Report settings › Signatures. Put “Signature block” in the empty box above a signature line: it prints the picture, the name and the title together.', fields: [['signature.block', 'Signature block (picture, name and title together)'], ['signature.image', 'Signature (picture only)'], ['signature.name', 'Signed by'], ['signature.title', 'Title'], ['signature.image:80', 'Signature, 80px tall']] },
  { group: 'Grades', fields: [['grades.remark:1', 'The class’s 1st grade word, best first (e.g. Excellent; :2, :3 … for the next). A column whose word the class doesn’t have is left out.'], ['grades.key', 'Interpretation of grades (e.g. A (90 to 100) = Excellent · …)'], ['grades.gpa', 'GPA for the term (4.0 scale; turn GPA on in Advanced)'], ['grades.gpa_weighted', 'Weighted GPA for the term (Honors and AP bonus)']] },
  { group: 'Footer', note: 'Every printed card already ends with the school website (if any) and a Managira line.', fields: [['school.copyright', 'School name @year all rights reserved']] },
];

// Overall lunch: listed only for schools that take lunch, and filled
// when "Overall lunch" is on in Report Settings › Advanced.
const LUNCH_FIELDS = [
  ['attendance.lunch', 'Lunch (e.g. 42 of 58 days; turn Overall lunch on in Advanced)'],
  ['attendance.lunch_days', 'Days with lunch'],
  ['attendance.lunch_taken', 'Days lunch was taken'],
];

// The field list for a school: the fixed fields plus its own remark types (and lunch where it's on).
// `extra`: the school's own groups (utils/reportFields.js groupsFor): profile fields, contact card,
// Custom editor sections, the bus. Each field is [token, label, example].
function fieldGroupsFor(customRemarkTypes, { lunch = false, extra = [] } = {}) {
  const custom = (customRemarkTypes || []).map((t) => [
    'remarks.' + String(t.type_key || '').replace(/^custom:/, '').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, ''),
    t.label || 'Custom remark',
  ]).filter((f) => f[0] !== 'remarks.');
  const out = FIELD_GROUPS.map((g) => {
    if (g.group === 'Remarks') return Object.assign({}, g, { fields: g.fields.concat(custom) });
    if (g.group === 'Attendance' && lunch) return Object.assign({}, g, { fields: g.fields.concat(LUNCH_FIELDS) });
    return g;
  });
  return out.concat(extra || []);
}

const TOKEN = /\{\{\s*([^{}]+?)\s*\}\}/g;
const SUBJECT_ROW = /\{\{\s*subject\.(?!\d)/;
const CHOICE_ROW = /\{\{\s*choice(?:\[[^\]]*\])?\./;
const FEE_ROW = /\{\{\s*fee\./;
// A row (or a Doc line) that repeats: for each subject, each Yes / No assessment, or each fee.
const rowKindOf = (text) => (SUBJECT_ROW.test(text) ? 'subject' : CHOICE_ROW.test(text) ? 'choice' : FEE_ROW.test(text) ? 'fee' : null);
// The class's grade scale, best first (Report settings › Grade scale): its words head rating columns.
const scaleOf = (ctx) => ((ctx.locals || {}).scoreRemarks || []).slice().sort((a, b) => Number(b.toPercentage ?? b.to_percentage ?? 0) - Number(a.toPercentage ?? a.to_percentage ?? 0)).map((x) => clean(x.remark).trim()).filter(Boolean);
const money = (v) => { const n = Number(String(v === null || v === undefined ? '' : v).replace(/,/g, '')); return String(v).trim() !== '' && Number.isFinite(n) ? n.toFixed(2) : clean(v); };
// The fees on this student's card: the typed-in fees, or the PayGira lines, as Report settings › Fees shows them.
// `all`: also the fees the template places by name ({{fee[Canteen].amount}}), which the rows and the total leave out.
function feeRowsOf(ctx, student, all) {
  const bills = (((ctx.locals || {}).displaySettings || {}).sections || {}).paygiraBills || {};
  if (!bills.enabled) return [];
  const rows = bills.mode === 'manual'
    ? (student.paygiraManualResolvedFields || []).filter((f) => f && String(f.label || '').trim()).map((f) => ({ name: f.label, amount: money(f.value) }))
    : futureBill(bills) ? futureBillRows(bills) : (student.paygiraAutoRows || []).map((row) => ({ name: row.label, amount: row.value }));
  const placed = ctx.namedFees;
  return all || !placed || !placed.size ? rows : rows.filter((f) => !placed.has(String(f.name || '').trim().toLowerCase()));
}
// Billing set to a bill still to come (Report Settings › Fees): the card shows only that bill's name, never past figures.
const futureBill = (bills) => !!(bills && bills.mode !== 'manual' && bills.auto && bills.auto.scope === 'future');
const futureBillRows = (bills) => (bills.auto.future && bills.auto.future.action === 'custom' && bills.auto.future.billName ? [{ name: 'Future Bill', amount: bills.auto.future.billName }] : []);
// The fees a template places by name, {{fee[Canteen].amount}} (lower case).
const namedFeesOf = (content) => new Set([...JSON.stringify(content || '').matchAll(/\{\{\s*fee\[([^\]]+)\]\./g)].map((m) => m[1].trim().toLowerCase()));
// The Yes / No assessments a subject row names ({{subject.choice:Final exams=Yes}}): such a row lists only the
// subjects that have them, choice-only subjects included.
const namedChoices = (text) => [...String(text || '').matchAll(/\{\{\s*subject\.choice:([^}=]+?)\s*(?:=[^}]*)?\}\}/g)].map((m) => m[1].trim().toLowerCase());
function itemsFor(kind, ctx, student, rowText) {
  if (kind === 'subject') {
    const named = namedChoices(rowText);
    const list = student.templateSubjects || student.subjects || [];
    if (!named.length) return student.subjects || [];
    return list.filter((sub) => named.every((n) => (sub.choiceTitles || Object.keys(sub.choices || {})).some((t) => String(t).trim().toLowerCase() === n)));
  }
  if (kind === 'choice') {
    // {{choice[PERSONAL DEVELOPMENT].title}}: only that subject's Yes / No assessments.
    const only = (String(rowText || '').match(/\{\{\s*choice\[([^\]]+)\]\./) || [])[1];
    // A name used by more than one subject ("Final exams" in each) reads "NUMERACY – Final exams", so every row says what it is.
    const rows = (student.choiceRows || student.choiceResults || []).filter((c) => !only || slug(c.subject) === slug(only));
    const count = new Map();
    rows.forEach((c) => { const k = clean(c.title).trim().toLowerCase(); count.set(k, (count.get(k) || 0) + 1); });
    return rows.map((c) => ({ __choice: Object.assign({}, c, { shown: count.get(clean(c.title).trim().toLowerCase()) > 1 && clean(c.subject) ? clean(c.subject) + ' – ' + clean(c.title) : clean(c.title) }) }));
  }
  if (kind === 'fee') return feeRowsOf(ctx, student).map((f) => ({ __fee: f }));
  return [];
}
const esc = (v) => String(v === null || v === undefined ? '' : v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const clean = (v) => (v === null || v === undefined || v === '-' ? '' : String(v));
const slug = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');
const ordinal = (n) => { const v = n % 100; return n + (['th', 'st', 'nd', 'rd'][(v - 20) % 10] || ['th', 'st', 'nd', 'rd'][v] || 'th'); };

let ctxNow = {};
function subjectValue(subject, key, no) {
  if (!subject) return '';
  if (key.startsWith('choice:')) {
    // {{subject.choice:Final exams}} is the answer; {{subject.choice:Final exams=Yes}} a ✓ when it is Yes.
    const [name, mark] = key.slice(7).split('=');
    const want = name.trim().toLowerCase();
    const choices = subject.choices || {};
    const k = Object.keys(choices).find((title) => title.trim().toLowerCase() === want);
    const value = k ? clean(choices[k]) : '';
    if (mark !== undefined) return value && value.trim().toLowerCase() === mark.trim().toLowerCase() ? '✓' : '';
    return value;
  }
  if (key.startsWith('mark:#')) {
    const want = (scaleOf(ctxNow) [Number(key.slice(6)) - 1] || '').toLowerCase();
    const have = [subject.remarks, subject.grade, subject.gradeRaw].map((x) => clean(x).trim().toLowerCase());
    return want && have.includes(want) ? '✓' : '';
  }
  if (key.startsWith('mark:')) {
    const want = key.slice(5).trim().toLowerCase();
    const have = [subject.remarks, subject.grade, subject.gradeRaw].map((x) => clean(x).trim().toLowerCase());
    return want && have.includes(want) ? '✓' : '';
  }
  // A column turned off in Report Settings › What prints prints nothing in the layout's cell either.
  const cols = ((((ctxNow || {}).locals || {}).displaySettings || {}).columns) || {};
  const on = (column) => cols[column] !== false;
  switch (key) {
    case 'no': return no;
    case 'name': return subject.subject_name;
    case 'class_score': return on('classScore') ? clean(subject.classAssessmentScore) : '';
    case 'exam_score': return on('examsScore') ? clean(subject.examsAssessmentScore) : '';
    case 'other_score': return on('otherScore') ? clean(subject.otherAssessmentScore) : '';
    case 'total': return on('totalScore') ? clean(subject.totalScore) : '';
    case 'scaled': return on('scaledScore') ? clean(subject.scaledScore) : '';
    case 'percentage': return on('totalPercentage') ? clean(subject.totalPercentage) : '';
    case 'grade': return on('grade') ? clean(subject.grade) : '';
    case 'position': return on('position') ? clean(subject.position) : '';
    case 'teacher': return clean(subject.teacherName);
    case 'remark': case 'remarks': return on('remarksCol') ? clean(subject.remarks) : '';
    default: return '';
  }
}

// One field's value: text, or { img, size } for pictures.
function resolveField(token, ctx, student, subject, subjectNo) {
  ctxNow = ctx;
  const t = token.trim();
  const [path, arg] = (() => { const i = t.indexOf(':'); return i === -1 ? [t, ''] : [t.slice(0, i), t.slice(i + 1)]; })();
  const named = t.match(/^subject\[(.+?)\]\.(.+)$/i);
  if (named) {
    const want = named[1].trim().toLowerCase();
    const sub = (student.subjects || []).find((s) => String(s.subject_name || '').trim().toLowerCase() === want);
    return subjectValue(sub, named[2].trim(), '');
  }
  const indexed = t.match(/^subject\.(\d+)\.(.+)$/i);
  if (indexed) {
    const i = Number(indexed[1]);
    return subjectValue((student.subjects || [])[i - 1], indexed[2].trim(), i);
  }
  if (/^choice(\[[^\]]*\])?\./.test(path) && t !== 'choices.all') {
    const c = subject && subject.__choice;
    if (!c) return '';
    const key = t.replace(/^choice(\[[^\]]*\])?\./, '');
    if (key.startsWith('mark:')) return clean(c.choice).trim().toLowerCase() === key.slice(5).trim().toLowerCase() && clean(c.choice) ? '✓' : '';
    return key === 'title' ? clean(c.shown !== undefined ? c.shown : c.title) : key === 'assessment' ? clean(c.title) : key === 'subject' ? clean(c.subject) : key === 'value' ? clean(c.choice) : '';
  }
  const placedFee = t.match(/^fee\[(.+?)\]\.(name|amount)$/i);
  if (placedFee) {
    const f = feeRowsOf(ctx, student, true).find((x) => String(x.name || '').trim().toLowerCase() === placedFee[1].trim().toLowerCase());
    return f ? clean(f[placedFee[2].toLowerCase()]) : '';
  }
  if (path.startsWith('fee.')) {
    const f = subject && subject.__fee;
    if (!f) return '';
    return t === 'fee.name' ? clean(f.name) : t === 'fee.amount' ? clean(f.amount) : '';
  }
  const form = t.match(/^form\[(.+?)\]\.(.+)$/i);
  if (form) {
    if ((((ctx.locals || {}).displaySettings || {}).sections || {}).customSections === false) return '';
    for (const list of [student.customSections, student.formAnswers]) {
      const sec = (list || []).find((x) => slug(x.name) === slug(form[1]));
      const row = sec && (sec.rows || []).find((x) => slug(x.label) === slug(form[2]));
      if (row) return clean(row.value);
    }
    return '';
  }
  if (path.startsWith('subject.')) return subjectValue(subject, t.slice(8), subjectNo);

  const r = ctx.locals;
  const att = student.attendance || {};
  // What Report Settings › What prints says, read the way the standard card reads it: a layout places
  // its own cells, but the figures follow the school's choices (see "Custom report card templates").
  const sec = (((ctx.locals || {}).displaySettings || {}).sections) || {};
  const byHand = !!sec.turnOffAutoAttendance;
  const attendanceOn = sec.attendance !== false;
  const handOutOf = Number.isFinite(Number(sec.manualAttendanceOutOf)) && Number(sec.manualAttendanceOutOf) > 0 ? Number(sec.manualAttendanceOutOf) : null;
  // By hand: the number typed for the student out of the class's "School days" (nothing is counted for them).
  const present = !attendanceOn ? '' : byHand ? (student.manualAttendancePresentDays === null || student.manualAttendancePresentDays === undefined ? '' : student.manualAttendancePresentDays) : att.presentDays;
  const total = !attendanceOn ? '' : byHand ? (handOutOf === null ? '' : handOutOf) : att.totalDays;
  const promotionOn = !!r.activatePromotion && sec.promotion !== false;
  const counted = (v) => v !== '' && v !== null && v !== undefined && Number.isFinite(Number(v));
  const overallOn = sec.overall !== false;
  const scoreOn = overallOn && sec.overallScore !== false;
  const remarkFrom = (key) => {
    const custom = student.customRemarks || {};
    const k = Object.keys(custom).find((x) => slug(x) === slug(key));
    return k ? clean(custom[k]) : '';
  };
  if (/^(student\.(date_of_birth|birthday|age|gender|hometown|address|email|field\[|files_count)|guardians?[.[]|teacher\.|class\.teacher|transport\.|school\.currency$)/i.test(t)) {
    const x = require('./reportFields').resolve(t, ctx, student, subject);
    if (x !== undefined) return x;
  }
  switch (path) {
    case 'school.name': return r.orgName;
    case 'school.motto': return ctx.motto;
    case 'school.address': return r.orgAddress;
    case 'school.phone': return r.orgPhone;
    case 'school.email': return r.email;
    case 'school.website': return r.schoolWebsiteHost;
    case 'school.region': return r.orgProvince;
    case 'school.country': return r.orgCountry;
    case 'school.logo': { const logo = ctx.logo || r.logoUrl; return logo ? { img: ctx.image ? ctx.image(logo) : logo, size: Number(arg) || 80 } : ''; }
    case 'school.copyright': return (r.orgName || '') + ' @' + (r.reportYear || new Date().getFullYear()) + ' all rights reserved';
    case 'term.name': return r.term && r.term.term_name;
    case 'term.year': return r.schoolYearLabel;
    case 'term.starts': return ctx.date(r.term && r.term.start_date ? new Date(r.term.start_date) : null);
    case 'term.ends': return ctx.date(r.termEndDate);
    case 'term.next_begins': return ctx.date(r.schoolReopenDate);
    case 'report.date': return ctx.date(new Date());
    case 'student.name': return student.display_name || [student.first_name, student.last_name].filter(Boolean).join(' ');
    case 'student.first_name': return student.first_name;
    case 'student.last_name': return student.last_name;
    case 'student.id': return student.display_student_id || student.custom_student_id;
    case 'student.class': return student.class_name || ctx.className;
    case 'student.class_size': return ctx.classSize;
    case 'student.photo': return { img: student.image_url && student.image_url !== 'profilePlaceholder.png' ? (ctx.image ? ctx.image(student.image_url) : student.image_url) : '/images/profilePlaceholder.png', size: Number(arg) || 90 };
    case 'student.position_in_class': return clean(student.positionInClass);
    case 'student.overall': {
      if (!overallOn) return '';
      const pct = student.overallPercentage && (sec.overallPercent !== false || !Number(student.totalScoreSum || 0)) ? student.overallPercentage + ' %' : '';
      const sc = scoreOn && Number(student.totalScoreSum || 0) ? Number(student.totalScoreSum).toFixed(2) + (student.totalMaxScoreSum ? ' / ' + Number(student.totalMaxScoreSum).toFixed(2) : '') : '';
      return [pct, sc].filter(Boolean).join(' | ');
    }
    case 'student.position': return student.class_position ? ordinal(student.class_position) : '';
    case 'student.position_of': return student.class_position ? ordinal(student.class_position) + ' out of ' + ctx.classSize : '';
    case 'student.total_score': return scoreOn && Number(student.totalScoreSum || 0) ? Number(student.totalScoreSum).toFixed(2) : '';
    case 'student.total_max': return scoreOn ? clean(student.totalMaxScoreSum) : '';
    case 'student.average': return overallOn && sec.overallPercent !== false && student.overallPercentage ? student.overallPercentage + '%' : '';
    case 'student.grade_total': return sec.gradePresentation && sec.gradePresentation.showNumberTotalOnReport && Number.isFinite(Number(student.totalGradeNumericScore)) ? Number(student.totalGradeNumericScore) : '';
    case 'student.promotion': return promotionOn ? clean(student.promotionStatus) : '';
    case 'student.promoted_to': return promotionOn ? clean(student.promotionClass) : '';
    case 'attendance.present': {
      // By hand, the number is typed on the card itself (one box per card, saved with Save Changes).
      const box = byHand && attendanceOn && ctx.attendanceField ? ctx.attendanceField(student) : null;
      return box ? { html: box } : clean(present);
    }
    case 'attendance.total': return clean(total);
    case 'attendance.percent': return counted(present) && Number(total) > 0 ? Math.round((Number(present) / Number(total)) * 100) + '%' : '';
    case 'attendance.absent': return counted(present) && counted(total) && Number(total) > 0 ? Number(total) - Number(present) : '';
    // Overall lunch: student.lunch is set only while it's on (null when none was taken this term).
    case 'attendance.lunch': {
      if (student.lunch === undefined) return '';
      const l = student.lunch;
      return l && l.taken ? l.days + ' of ' + l.taken + (l.taken === 1 ? ' day' : ' days') : '—';
    }
    case 'attendance.lunch_days': return student.lunch && student.lunch.taken ? student.lunch.days : '';
    case 'attendance.lunch_taken': return student.lunch && student.lunch.taken ? student.lunch.taken : '';
    case 'remarks.teacher': case 'remarks.conduct': case 'remarks.attitude': case 'remarks.interest':
      if (ctx.remarkField) return { html: ctx.remarkField(path.slice(8), student) };
      return student[path.slice(8) + 'Remarks'];
    case 'signature.image': return r.signatureImageUrl ? { img: ctx.image ? ctx.image(r.signatureImageUrl) : r.signatureImageUrl, size: Number(arg) || 50 } : '';
    case 'grades.key': {
      if (sec.gradeKey === false) return '';
      const list = (r.scoreRemarks || []).slice().sort((a, b) => Number(b.toPercentage || b.to_percentage || 0) - Number(a.toPercentage || a.to_percentage || 0));
      return list.map((x) => (x.gradeLabel || '-') + ' (' + (x.fromPercentage ?? x.from_percentage) + ' to ' + (x.toPercentage ?? x.to_percentage) + ') = ' + (x.remark || '-')).join('  ·  ');
    }
    case 'grades.remark': return scaleOf(ctx)[Number(arg) - 1] || '';
    case 'grades.gpa': return sec.gpa !== true || student.gpa === undefined || student.gpa === null ? '' : Number(student.gpa).toFixed(2);
    case 'grades.gpa_weighted': return sec.gpa !== true || student.gpaWeighted === undefined || student.gpaWeighted === null ? '' : Number(student.gpaWeighted).toFixed(2);
    case 'forms.all':
      return (student.customSections || []).map((x) => x.name + ' – ' + x.rows.map((row) => row.label + ': ' + row.value).join(', ')).join('  ·  ');
    case 'choices.all':
      if (sec.choiceResults === false) return '';
      return (student.choiceResults || []).map((x) => x.subject + ' – ' + x.title + ': ' + x.choice).join('  ·  ');
    case 'signature.block': {
      // The picture, then the name and the title, as one centred stack: the easy way to fill a signature box.
      const img = r.signatureImageUrl ? imgHtml({ img: ctx.image ? ctx.image(r.signatureImageUrl) : r.signatureImageUrl, size: Number(arg) || 55 }) : '';
      const name = r.signatureName ? '<div style="font-weight:700">' + esc(r.signatureName) + '</div>' : '';
      const title = r.signatureTitle ? '<div>' + esc(r.signatureTitle) + '</div>' : '';
      return img || name || title ? { html: '<div style="text-align:center">' + img + name + title + '</div>' } : '';
    }
    case 'signature.name': return r.signatureName;
    case 'signature.title': return r.signatureTitle;
    default:
      if (path.startsWith('remarks.')) return ctx.remarkField ? { html: ctx.remarkField(path.slice(8), student) } : remarkFrom(path.slice(8));
      if (path.startsWith('fees.')) {
        const want = slug(path.slice(5));
        if (want === 'summary') return ctx.billingBlock ? { html: ctx.billingBlock(student) } : '';
        if (want === 'total') {
          const rows = feeRowsOf(ctx, student);
          const bills = (((ctx.locals || {}).displaySettings || {}).sections || {}).paygiraBills || {};
          if (bills.mode !== 'manual') { const billed = rows.find((x) => slug(x.name) === 'total_billed'); return billed ? billed.amount : ''; }
          const nums = rows.map((x) => Number(String(x.amount).replace(/,/g, ''))).filter(Number.isFinite);
          return nums.length ? nums.reduce((a, b) => a + b, 0).toFixed(2) : '';
        }
        // Each field also answers to the line's earlier name (Outstanding, Credit Balance …), so older templates keep working.
        const ALIASES = { outstanding: ['balance_owed', 'outstanding'], credit_balance: ['credit', 'credit_balance'], default_arrears: ['arrears', 'default_arrears'], arrears: ['arrears', 'default_arrears'], late_payments: ['overdue_bills', 'late_overdue_bills'], overdue_bills: ['overdue_bills', 'late_overdue_bills'], status: ['status', 'paygira_status'] };
        const names = ALIASES[want] || [want];
        const feeSettings = (((ctx.locals || {}).displaySettings || {}).sections || {}).paygiraBills || {};
        if (!feeSettings.enabled || feeSettings.mode === 'manual' || futureBill(feeSettings)) return '';
        const row = (student.paygiraAutoRows || []).find((x) => names.includes(slug(x.label)));
        return row ? row.value : '';
      }
      return '';
  }
}

const objHtml = (v) => (v.html !== undefined ? v.html : imgHtml(v));
const imgHtml = (v) => '<img src="' + esc(v.img) + '" alt="" data-onerror="misc.remove" style="max-height:' + v.size + 'px;max-width:100%;object-fit:contain;vertical-align:middle">';

// Replace every {{field}} in plain text (sheet cells): returns HTML.
function fillText(text, ctx, student, subject, no) {
  const raw = String(text || '');
  const only = raw.trim().match(/^\{\{\s*([^{}]+?)\s*\}\}$/);
  if (only) {
    const v = resolveField(only[1], ctx, student, subject, no);
    return v && typeof v === 'object' ? objHtml(v) : esc(v);
  }
  let out = '', last = 0;
  raw.replace(TOKEN, (m, key, at) => {
    out += esc(raw.slice(last, at));
    const v = resolveField(key, ctx, student, subject, no);
    out += v && typeof v === 'object' ? objHtml(v) : esc(v);
    last = at + m.length;
    return m;
  });
  return out + esc(raw.slice(last));
}

// Replace {{fields}} inside Doc HTML (text there is already HTML-escaped).
function fillHtml(html, ctx, student, subject, no) {
  return String(html || '').replace(TOKEN, (m, key) => {
    const v = resolveField(key.replace(/&amp;/g, '&').replace(/<[^>]+>/g, ''), ctx, student, subject, no);
    return v && typeof v === 'object' ? objHtml(v) : esc(v);
  });
}

function parseCell(id) {
  const m = String(id).match(/^([A-Z]+)(\d+)$/);
  if (!m) return null;
  let c = 0;
  for (const ch of m[1]) c = c * 26 + (ch.charCodeAt(0) - 64);
  return { r: Number(m[2]) - 1, c: c - 1 };
}
const colLabel = (n) => { let s = ''; while (n >= 0) { s = String.fromCharCode(65 + (n % 26)) + s; n = Math.floor(n / 26) - 1; } return s; };

function cellCss(st) {
  const s = st || {};
  const line = '1px solid currentColor';
  const bd = s.bd || '';
  const light = (hex) => { const m = /^#?([0-9a-f]{6})$/i.exec(hex || ''); if (!m) return false; const n = parseInt(m[1], 16); return (0.299 * (n >> 16) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255)) > 170; };
  return [
    s.bg && !s.color && light(s.bg) ? 'color:#111827' : '',
    s.b ? 'font-weight:700' : '', s.i ? 'font-style:italic' : '', s.u ? 'text-decoration:underline' : '',
    s.color ? 'color:' + s.color : '', s.bg ? 'background:' + s.bg : '', s.align ? 'text-align:' + s.align : '',
    s.fs ? 'font-size:' + Number(s.fs) + 'px' : '',
    bd.includes('t') ? 'border-top:' + line : '', bd.includes('b') ? 'border-bottom:' + line : '',
    bd.includes('l') ? 'border-left:' + line : '', bd.includes('r') ? 'border-right:' + line : '',
  ].filter(Boolean).join(';');
}

// Sheet template -> one student's report card as an HTML table.
function renderSheet(sheet, ctx, student) {
  const cells = sheet.cells || {}, styles = sheet.styles || {}, merges = sheet.merges || [];
  const hiddenRows = new Set(sheet.hiddenRows || []), hiddenCols = new Set(sheet.hiddenCols || []);
  let rows = 0, cols = 0;
  const grow = (id) => { const p = parseCell(id); if (p) { rows = Math.max(rows, p.r + 1); cols = Math.max(cols, p.c + 1); } };
  Object.keys(cells).forEach((k) => { if (cells[k] !== '' && cells[k] != null) grow(k); });
  Object.keys(styles).forEach((k) => { if (styles[k] && (styles[k].bg || styles[k].bd)) grow(k); });
  merges.forEach((m) => { rows = Math.max(rows, m.r + m.rs); cols = Math.max(cols, m.c + m.cs); });
  if (!rows || !cols) return '<p style="padding:24px;color:#64748b">This template is empty.</p>';

  // Rating cells ({{grades.remark:N}} / {{subject.mark:#N}}) past the end of this class's grade scale
  // aren't printed; in those rows the first cell (the subject) widens by as many columns, so the table
  // stays square: a KG class with four grade words shows four rating columns, one with six shows six.
  const scaleLen = scaleOf(ctx).length;
  const INDEXED = /\{\{\s*(?:grades\.remark:|subject\.mark:#|subject\[[^\]]+\]\.mark:#)(\d+)\s*\}\}/g;
  const beyondScale = (text) => {
    const t = String(text || '').trim();
    if (!t || !scaleLen) return false;
    let beyond = false;
    const left = t.replace(INDEXED, (m, n) => { if (Number(n) > scaleLen) beyond = true; return ''; }).trim();
    return beyond && !left;
  };
  const visibleCols = [];
  for (let c = 0; c < cols; c++) if (!hiddenCols.has(c)) visibleCols.push(c);
  const widthOf = (c) => (sheet.colWidths && sheet.colWidths[c]) || Number((sheet.settings || {}).colWidth) || 120;
  const totalW = visibleCols.reduce((a, c) => a + widthOf(c), 0);
  // A merge spans only its columns that print; it starts at the first of them.
  const covered = new Set(), anchor = new Map();
  merges.forEach((m) => {
    const shown = [];
    for (let j = m.c; j < m.c + m.cs; j++) if (!hiddenCols.has(j)) shown.push(j);
    if (!shown.length) return;
    const first = shown[0];
    anchor.set(m.r + ':' + first, { r: m.r, c: first, rs: m.rs, cs: shown.length, from: m.c });
    for (let i = m.r; i < m.r + m.rs; i++) for (let j = m.c; j < m.c + m.cs; j++) if (i !== m.r || j !== first) covered.add(i + ':' + j);
  });

  // settings.fontSize (8 to 18): the sheet's text size, so a long card still fits one A4 page.
  const textSize = Number((sheet.settings || {}).fontSize);
  // settings.padding (0 to 8): the space above and below each row's text, 4 by default.
  const padSetting = (sheet.settings || {}).padding;
  const rowPad = padSetting === undefined || padSetting === null || padSetting === '' ? NaN : Number(padSetting);
  const padCss = rowPad >= 0 && rowPad <= 8 ? 'padding-top:' + rowPad + 'px;padding-bottom:' + rowPad + 'px;' : '';
  let html = '<table class="rt-sheet"' + (textSize >= 8 && textSize <= 18 ? ' style="font-size:' + textSize + 'px"' : '') + '><colgroup>' + visibleCols.map((c) => '<col style="width:' + (100 * widthOf(c) / totalW).toFixed(3) + '%">').join('') + '</colgroup><tbody>';
  // A block with nothing to list (a pupil without Yes / No rows, a class without fees) leaves out its heading too:
  // the rows directly above the repeating row that hold plain, bordered text and no fields. `heads` keeps those
  // rows' markup until the next row says whether they belong to a block that printed.
  let heads = [];
  const hasBorder = (r) => visibleCols.some((c) => (styles[colLabel(c) + (r + 1)] || {}).bd);
  for (let r = 0; r < rows; r++) {
    if (hiddenRows.has(r)) continue;
    let rowText = '';
    for (let c = 0; c < cols; c++) rowText += String(cells[colLabel(c) + (r + 1)] || '');
    const kind = rowKindOf(rowText);
    const repeat = !!kind;
    const copies = repeat ? itemsFor(kind, ctx, student, rowText).map((s, i) => [s, i + 1]) : [[null, '']];
    const before = html.length;
    // A heading row: plain text, a border, no fields. It waits in `heads` (its markup is cut from `html`).
    const heading = !repeat && rowText.trim() !== '' && !/\{\{/.test(rowText) && hasBorder(r);
    if (repeat && !copies.length) { heads = []; continue; }
    if (!repeat && !heading && heads.length) { html += heads.join(''); heads = []; }
    if (repeat && heads.length) { html += heads.join(''); heads = []; }
    // Cells of this row past the class's grade scale, and the columns they free for the row's first cell.
    const dropped = new Set();
    let freed = 0;
    visibleCols.forEach((c) => {
      if (covered.has(r + ':' + c)) return;
      const m = anchor.get(r + ':' + c);
      if (m && m.rs > 1) return;
      if (beyondScale(cells[colLabel(m ? m.from : c) + (r + 1)])) { dropped.add(c); freed += m ? m.cs : 1; }
    });
    const firstCol = visibleCols.find((c) => !covered.has(r + ':' + c) && !dropped.has(c));
    copies.forEach(([subject, no]) => {
      html += '<tr>';
      visibleCols.forEach((c) => {
        if (covered.has(r + ':' + c) || dropped.has(c)) return;
        const m = anchor.get(r + ':' + c);
        const id = colLabel(m ? m.from : c) + (r + 1);
        const cs = (m ? m.cs : 1) + (c === firstCol ? freed : 0);
        const span = (cs > 1 ? ' colspan="' + cs + '"' : '') + (m && m.rs > 1 && !repeat ? ' rowspan="' + m.rs + '"' : '');
        const raw = cells[id];
        const text = typeof raw === 'string' && raw.startsWith('=') ? '' : raw;
        html += '<td' + span + ' style="' + padCss + cellCss(styles[id]) + '">' + fillText(text, ctx, student, subject, no) + '</td>';
      });
      html += '</tr>';
    });
    if (heading) { heads.push(html.slice(before)); html = html.slice(0, before); }
  }
  return html + heads.join('') + '</tbody></table>';
}

// Doc template -> HTML. Lines with subject fields repeat for every subject.
// A Doc's body is what someone typed in the editor: its formatting, tables and pictures are kept,
// but never a script, an event handler or a javascript: link (the page and the PDF run it signed in).
const DOC_HTML = {
  allowedTags: ["p", "br", "div", "span", "strong", "b", "em", "i", "u", "s", "sub", "sup", "small", "ol", "ul", "li", "a",
    "h1", "h2", "h3", "h4", "h5", "h6", "blockquote", "pre", "code", "hr", "img",
    "table", "colgroup", "col", "thead", "tbody", "tfoot", "tr", "th", "td", "caption", "figure", "figcaption"],
  allowedAttributes: {
    "*": ["class", "style", "align"],
    a: ["href", "target", "rel"],
    img: ["src", "alt", "width", "height"],
    td: ["colspan", "rowspan", "width"], th: ["colspan", "rowspan", "width"], col: ["span", "width"],
  },
  allowedSchemes: ["http", "https", "mailto", "tel", "data"],
  allowedSchemesByTag: { img: ["http", "https", "data"], a: ["http", "https", "mailto", "tel"] },
  allowedSchemesAppliedToAttributes: ["href", "src"],
};
const cleanDocHtml = (html) => require('./sanitizeHtml')(String(html || ''), DOC_HTML);

function renderDoc(doc, ctx, student) {
  let html = doc.html ? cleanDocHtml(doc.html) : doc.html;
  if (!html) {
    const text = (doc.ops || []).map((op) => (typeof op.insert === 'string' ? op.insert : '')).join('');
    html = text.split('\n').map((line) => '<p>' + esc(line) + '</p>').join('');
  }
  html = html.replace(/<(p|li|h[1-6]|blockquote|pre)(\s[^>]*)?>[\s\S]*?<\/\1>/g, (block) => {
    const kind = rowKindOf(block.replace(/<[^>]+>/g, ''));
    if (!kind) return block;
    return itemsFor(kind, ctx, student, block.replace(/<[^>]+>/g, '')).map((s, i) => fillHtml(block, ctx, student, s, i + 1)).join('');
  });
  const settings = doc.settings || {};
  return '<div class="rt-doc ql-editor" style="line-height:' + (Number(settings.spacing) || 1.6) + ';font-size:' + (Number(settings.size) || 15) + 'px">' + fillHtml(html, ctx, student, null, '') + '</div>';
}

function renderTemplate(document, ctx, student) {
  let content = {};
  try { content = JSON.parse(document.content || '{}') || {}; } catch (e) { content = { html: String(document.content || '') }; }
  ctx.namedFees = namedFeesOf(document.content);
  return document.doc_type === 'spreadsheet' ? renderSheet(content, ctx, student) : renderDoc(content, ctx, student);
}

async function templateForClass(db, orgId, classId) {
  await ensureReportTemplateSchema(db);
  const { rows } = await db.query(`
    SELECT d.id, d.title, d.doc_type, d.content
    FROM report_template_classes rtc
    JOIN documents d ON d.id = rtc.document_id AND d.organization_id = rtc.organization_id
    WHERE rtc.organization_id = $1 AND rtc.class_id = $2 AND d.is_deleted = FALSE AND d.report_template = TRUE
  `, [orgId, classId]);
  return rows[0] || null;
}

// Any of the school's Docs / Sheets, for previewing it as a report card.
// A document that isn't a report template is previewed only by its author or someone it was shared with
// (a private Doc's text must not reach another member of staff through ?template=).
async function templateById(db, orgId, documentId, actorId = null) {
  await ensureReportTemplateSchema(db);
  const { rows } = await db.query(
    `SELECT d.id, d.title, d.doc_type, d.content FROM documents d
      WHERE d.id = $1 AND d.organization_id = $2 AND d.is_deleted = FALSE
        AND (d.report_template = TRUE OR ($3::int IS NOT NULL AND (d.created_by = $3::int
             OR EXISTS (SELECT 1 FROM document_permissions dp WHERE dp.document_id = d.id AND dp.user_id = $3::int))))`,
    [documentId, orgId, Number(actorId) || null]
  );
  return rows[0] || null;
}

// ---- Excel (.xlsx) import: values, merges, fonts, fills, borders, widths ----
// Read on a worker thread (utils/cpuPool.js; the work itself is utils/spreadsheetTasks.js), so a big
// workbook doesn't hold up the server.
async function importXlsx(buffer) {
  return require('./cpuPool').run('importSheet', { buffer });
}

// Does the layout place any fee field itself? If not, the card shows the payment summary under it.
// Which of the things a class's settings fill does this layout place? (Report Settings tells the person what is missing.)
const placesOf = (content) => {
  const text = JSON.stringify(content || '');
  return { signature: /\{\{\s*signature\./.test(text), attendance: /\{\{\s*attendance\.present/.test(text), fees: placesFees(content) };
};
const placesFees = (content) => /\{\{\s*fees?[.\[]/.test(JSON.stringify(content || ''));

// The Billing block of the standard card (views/partials/reportBillingBlock.ejs) as HTML, for {{fees.summary}}.
let billingTemplate = null;
function billingBlockHtml(locals, student) {
  try {
    const path = require('path');
    if (!billingTemplate) billingTemplate = { file: path.join(__dirname, '..', 'views', 'partials', 'reportBillingBlock.ejs') };
    return require('ejs').render(require('fs').readFileSync(billingTemplate.file, 'utf8'), { student, displaySettings: (locals && locals.displaySettings) || { sections: {} } }, { filename: billingTemplate.file });
  } catch (error) {
    console.error('[reportTemplate] Payment summary could not be drawn:', error && error.message);
    return '';
  }
}

module.exports = { placesFees, placesOf, billingBlockHtml, __resolve: resolveField, __itemsFor: itemsFor, ensureReportTemplateSchema, FIELD_GROUPS, fieldGroupsFor, renderTemplate, templateForClass, templateById, importXlsx };
