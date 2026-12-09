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

// A Chrome that was still starting or died under load: one more try a moment later (a missing browser is
// fetched by utils/chromeSetup.js while we wait). Our own plain messages and timeouts are never retried.
async function retryOnce(run) {
  try {
    return await run();
  } catch (error) {
    const raw = String((error && error.message) || "");
    if (!error || error.userMessage || /timeout|timed out|session|not found/i.test(raw) || !/launch|browser|chrome|chromium|target closed|protocol|disconnected|spawn|connection closed|could not find/i.test(raw)) throw error;
    await require("./chromeSetup").ensure().catch(() => {});
    await new Promise((resolve) => setTimeout(resolve, 2500));
    return run();
  }
}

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
async function ensureReportPdfLink(dbClient, req, { studentId, classId, termId, studentName }, reasons) {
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
  if (!sessionCookie) {
    if (reasons) reasons[studentId] = "Your sign-in couldn't be used to make the PDF. Reload the page and try again.";
    return "";
  }

  try {
    const reportSnapshots = require("./reportSnapshots");
    const freeze = reportSnapshots.featureOn(organizationId) ? reportSnapshots.begin({ organizationId, classId, termId, studentIds: [studentId] }) : null;
    let buffer;
    try {
      ({ buffer } = await retryOnce(() => renderReportCardsPdf({
        baseUrl: `${String(req.protocol || "https").trim()}://${String(req.get("host") || "").trim()}`,
        sessionCookie,
        classId,
        termId,
        studentIds: [studentId],
        freeze,
      })));
    } catch (error) {
      if (freeze) reportSnapshots.finish(freeze);
      throw error;
    }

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
    if (freeze) {
      await reportSnapshots.save(dbClient, { organizationId, classId, termId, postedBy: req.session && (req.session.userId || (req.session.user && req.session.user.user_id)), captured: reportSnapshots.finish(freeze), studentIds: [studentId] }).catch(() => {});
    }

    return pdfUrl;
  } catch (error) {
    console.error("[ensureReportPdfLink] Could not generate report card PDF:", error.message);
    if (reasons) reasons[studentId] = plainPdfReason(error);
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
const BATCH_SIZE = Math.max(1, Number(process.env.REPORT_PDF_BATCH) || 8);

// What a person reads when a report card couldn't be made (never a stack, address or setting name).
function plainPdfReason(error) {
  // Our own sentences (userMessage) are already plain; anything else is turned into one.
  if (error && typeof error.userMessage === "string" && error.userMessage.trim()) return error.userMessage.trim();
  const raw = String((error && (error.userMessage || error.message)) || "");
  if (/session/i.test(raw)) return "Your sign-in couldn't be used to make the PDF. Reload the page and try again.";
  if (/timeout|timed out|navigation/i.test(raw)) return "The report card took too long to prepare.";
  if (/not found|no report cards/i.test(raw)) return "No report card was found for this student in this class and term.";
  if (/launch|browser|chrome|chromium|target closed|protocol error|disconnected|spawn|connection closed/i.test(raw)) return "The PDF maker was busy starting up.";
  if (/s3|bucket|storage|access ?denied|credentials|putobject/i.test(raw)) return "The PDF couldn't be saved. Please try again.";
  return "The report card couldn't be made.";
}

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
  const sendJobs = require("./sendJobs");
  const job = req && req._sendJob;
  sendJobs.setTotal(job, wanted.length);
  const stored = [];
  const baseUrl = `${String(req.protocol || "https").trim()}://${String(req.get("host") || "").trim()}`;

  // One page load draws every card it is asked for, so a whole class in one go is slow (and one slow
  // page failed everyone). Small batches keep each page quick, and a batch that fails is tried once
  // more on its own before its students are reported.
  const renderBatch = async (ids) => {
    const problems = new Map();
    const reportSnapshots = require("./reportSnapshots");
    const freeze = reportSnapshots.featureOn(organizationId) ? reportSnapshots.begin({ organizationId, classId, termId, studentIds: ids }) : null;
    const madeIds = [];
    try {
      await renderReportCardsPerStudent(
        { baseUrl, sessionCookie, classId, termId, studentIds: ids, freeze },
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
              madeIds.push(studentId);
              sendJobs.cardDone(job, studentId);
            } catch (error) {
              problems.set(studentId, error);
            }
          },
          onError: async (studentId, error) => { problems.set(Number(studentId), error); },
        }
      );
    } catch (error) {
      ids.forEach((id) => { if (!urls.has(id) && !problems.has(id)) problems.set(id, error); });
    }
    if (freeze) {
      await reportSnapshots.save(dbClient, { organizationId, classId, termId, postedBy: req.session && (req.session.userId || (req.session.user && req.session.user.user_id)), captured: reportSnapshots.finish(freeze), studentIds: madeIds }).catch(() => {});
    }
    return problems;
  };

  const ids = wanted.map((x) => Number(x.studentId));
  for (let at = 0; at < ids.length; at += BATCH_SIZE) {
    const slice = ids.slice(at, at + BATCH_SIZE);
    let problems = await renderBatch(slice);
    if (problems.size) {
      const retry = [...problems.keys()].filter((id) => !(problems.get(id) && problems.get(id).userMessage && /not found|session/i.test(problems.get(id).userMessage)));
      if (retry.length) {
        const again = await renderBatch(retry);
        retry.forEach((id) => { if (urls.has(id)) problems.delete(id); else if (again.has(id)) problems.set(id, again.get(id)); });
      }
    }
    problems.forEach((error, id) => {
      sendJobs.cardDone(job, id);
      // The real cause stays in the server log; the person reads a plain sentence.
      console.error(`[reportPdf] class ${classId} term ${termId} student ${id}:`, error && (error.stack || error.message || error));
      failed.set(id, plainPdfReason(error));
    });
  }
  await recordLayout(dbClient, { organizationId, classId, termId, studentIds: stored, layoutTitle });
  return { urls, failed };
}

module.exports = { ensureReportPdfLink, ensureReportPdfLinks, layoutTitleFor, recordLayout };
