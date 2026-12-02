"use strict";

// Terms a student can be pre-enrolled in ("Future Term" on Add student): terms that haven't started.
// A term is future when it starts after the current term starts (after today when the school has no
// current term) and isn't the current term itself. Past terms and the current one are never offered.

const FUTURE_SQL = `
  WITH cur AS (
    SELECT start_date FROM terms WHERE organization_id = $1 AND current = TRUE ORDER BY start_date DESC NULLS LAST LIMIT 1
  )
  SELECT t.term_id, t.school_year_id, t.term_name, t.start_date, t.end_date, sy.year_label
    FROM terms t
    JOIN school_years sy ON sy.id = t.school_year_id AND sy.organization_id = t.organization_id
   WHERE t.organization_id = $1
     AND NOT COALESCE(t.current, FALSE)
     AND t.start_date > COALESCE((SELECT start_date FROM cur), CURRENT_DATE)`;

// { schoolYears: [{ school_year_id, year_label, terms: [{ term_id, term_name, start_date }] }], nextTerm }
async function futureTermsFor(db, organizationId) {
  const { rows } = await db.query(`${FUTURE_SQL} ORDER BY t.start_date, t.term_id`, [organizationId]);
  const years = new Map();
  for (const row of rows) {
    if (!years.has(row.school_year_id)) years.set(row.school_year_id, { school_year_id: row.school_year_id, year_label: row.year_label, terms: [] });
    years.get(row.school_year_id).terms.push({ term_id: row.term_id, school_year_id: row.school_year_id, term_name: row.term_name, start_date: row.start_date });
  }
  return { schoolYears: Array.from(years.values()), nextTerm: rows[0] || null };
}

// The term (with its school year) when `termId` is a future term of this school in `schoolYearId`, else null.
async function futureTerm(db, organizationId, schoolYearId, termId) {
  const term = Number(termId), year = Number(schoolYearId);
  if (!Number.isInteger(term) || term <= 0 || !Number.isInteger(year) || year <= 0) return null;
  const { rows } = await db.query(`${FUTURE_SQL} AND t.term_id = $2 AND t.school_year_id = $3`, [organizationId, term, year]);
  return rows[0] || null;
}

module.exports = { futureTermsFor, futureTerm };
