// Guarantees a report card has a real, persistent PDF link before a
// "Notify Guardians" message goes out. Checks posted_report_cards first (the class-wide "Post
// Report" action may have already generated one); if missing, generates
// this one student's PDF through utils/pdfService and caches it the same way.
const {
  renderReportCardsPdf,
  renderReportCardsPerStudent,
  storePdf,
  safeFileSegment,
  sessionCookieFromHeader,
} = require("./pdfService");

let schemaReady = false;
async function ensurePostedReportCardsTable(dbClient) {
  if (schemaReady) return;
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
  schemaReady = true;
}

// Returns a stable S3 URL for this student's report card (class/term
// scoped), generating and caching one if it doesn't exist yet. Returns ""
// if generation isn't possible right now (e.g. no session cookie) —
// callers should fall back to "check the portal" wording in that case.
async function ensureReportPdfLink(dbClient, req, { studentId, classId, termId, studentName }) {
  const organizationId = Number(req.session.organizationId || 0);
  if (!organizationId || !studentId || !classId || !termId) return "";

  await ensurePostedReportCardsTable(dbClient);

  const cached = await dbClient.query(
    `SELECT pdf_url FROM posted_report_cards
     WHERE organization_id = $1 AND class_id = $2 AND term_id = $3 AND student_id = $4 LIMIT 1`,
    [organizationId, classId, termId, studentId]
  );
  const existingUrl = cached.rows[0]?.pdf_url;
  if (existingUrl) return existingUrl;

  const sessionCookie = sessionCookieFromHeader(req.headers.cookie);
  if (!sessionCookie) return "";

  try {
    const { buffer } = await renderReportCardsPdf({
      baseUrl: `${String(req.protocol || "https").trim()}://${String(req.get("host") || "").trim()}`,
      sessionCookie,
      classId,
      termId,
      studentIds: [studentId],
    });

    const safeStudentName = safeFileSegment(studentName, `student_${studentId}`);
    const pdfKey = `report-cards/org_${organizationId}/term_${termId}/class_${classId}/student_${studentId}_${Date.now()}_${safeStudentName}.pdf`;
    const pdfUrl = await storePdf(pdfKey, buffer);

    await dbClient.query(
      `INSERT INTO posted_report_cards (organization_id, class_id, term_id, student_id, pdf_s3_key, pdf_url, posted_at)
       VALUES ($1, $2, $3, $4, $5, $6, NOW())
       ON CONFLICT (organization_id, class_id, term_id, student_id)
       DO UPDATE SET pdf_s3_key = EXCLUDED.pdf_s3_key, pdf_url = EXCLUDED.pdf_url, posted_at = NOW()`,
      [organizationId, classId, termId, studentId, pdfKey, pdfUrl]
    ).catch(() => {});
    await recordLayout(dbClient, { organizationId, classId, termId, studentIds: [studentId], layoutTitle: await layoutTitleFor(dbClient, organizationId, classId) });

    return pdfUrl;
  } catch (error) {
    console.error("[ensureReportPdfLink] Could not generate report card PDF:", error.message);
    return "";
  }
}

// The layout a class's cards are made from: its template's name, or "" for the standard card.
async function layoutTitleFor(dbClient, organizationId, classId) {
  try {
    const t = await require("./reportTemplate").templateForClass(dbClient, organizationId, classId);
    return (t && t.title) || "";
  } catch (_) {
    return "";
  }
}

// Remembers the layout on the posted rows. Quietly does nothing until the column exists
// (2027-02-02_report_card_layout.sql), and never fails a post.
async function recordLayout(dbClient, { organizationId, classId, termId, studentIds, layoutTitle }) {
  const ids = (studentIds || []).map(Number).filter((n) => n > 0);
  if (!ids.length) return;
  try {
    await dbClient.query(
      `UPDATE posted_report_cards SET layout_title = $5
        WHERE organization_id = $1 AND class_id = $2 AND term_id = $3 AND student_id = ANY($4::int[])`,
      [organizationId, classId, termId, ids, layoutTitle || ""]
    );
  } catch (_) { /* column not there yet */ }
}

// Many students at once for a send: ONE page load for the class, one PDF after another (memory stays
// small), each stored and recorded like a post. One student failing never stops the rest: returns
// { urls: Map(studentId -> url), failed: Map(studentId -> plain reason) }.
async function ensureReportPdfLinks(dbClient, req, { classId, termId, students }) {
  const organizationId = Number(req.session.organizationId || 0);
  const urls = new Map();
  const failed = new Map();
  const wanted = (students || []).filter((x) => Number(x.studentId) > 0);
  if (!organizationId || !wanted.length) return { urls, failed };
  await ensurePostedReportCardsTable(dbClient);
  const nameOf = new Map(wanted.map((x) => [Number(x.studentId), x.studentName]));
  const sessionCookie = sessionCookieFromHeader(req.headers.cookie);
  if (!sessionCookie) {
    wanted.forEach((x) => failed.set(Number(x.studentId), "Your session couldn't be used to make the PDF. Reload the page and try again."));
    return { urls, failed };
  }
  const layoutTitle = await layoutTitleFor(dbClient, organizationId, classId);
  const stored = [];
  try {
    await renderReportCardsPerStudent(
      {
        baseUrl: `${String(req.protocol || "https").trim()}://${String(req.get("host") || "").trim()}`,
        sessionCookie, classId, termId, studentIds: wanted.map((x) => Number(x.studentId)),
      },
      {
        onReport: async (studentId, buffer) => {
          try {
            const safe = safeFileSegment(nameOf.get(studentId), `student_${studentId}`);
            const pdfKey = `report-cards/org_${organizationId}/term_${termId}/class_${classId}/student_${studentId}_${Date.now()}_${safe}.pdf`;
            const pdfUrl = await storePdf(pdfKey, buffer);
            await dbClient.query(
              `INSERT INTO posted_report_cards (organization_id, class_id, term_id, student_id, pdf_s3_key, pdf_url, posted_at)
               VALUES ($1, $2, $3, $4, $5, $6, NOW())
               ON CONFLICT (organization_id, class_id, term_id, student_id)
               DO UPDATE SET pdf_s3_key = EXCLUDED.pdf_s3_key, pdf_url = EXCLUDED.pdf_url, posted_at = NOW()`,
              [organizationId, classId, termId, studentId, pdfKey, pdfUrl]
            );
            urls.set(studentId, pdfUrl);
            stored.push(studentId);
          } catch (error) {
            failed.set(studentId, error?.message || "The PDF couldn't be saved.");
          }
        },
        onError: async (studentId, error) => { failed.set(Number(studentId), error?.userMessage || error?.message || "The report card couldn't be made."); },
      }
    );
  } catch (error) {
    wanted.forEach((x) => { if (!urls.has(Number(x.studentId)) && !failed.has(Number(x.studentId))) failed.set(Number(x.studentId), error?.userMessage || error?.message || "The report cards couldn't be made."); });
  }
  await recordLayout(dbClient, { organizationId, classId, termId, studentIds: stored, layoutTitle });
  return { urls, failed };
}

module.exports = { ensureReportPdfLink, ensureReportPdfLinks, layoutTitleFor, recordLayout };
