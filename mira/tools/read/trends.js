// School statistics over the years (utils/miraRead/trends.js on the main app): how enrollment, attendance, scores, staffing
// and (with PayGira Overview) billed and collected money changed from one school year to the next. The page's own figures:
// the main app checks Manage Records, the school's plan and that the feature is on, keeps teachers to their classes, and
// leaves money out for anyone without PayGira Overview. Changes between years come worked out: quote them.
const { readTool } = require("./_factory");

const ENVELOPE = "Totals and changes are worked out on the server: use them as given, never subtract or count yourself.";

module.exports = {
  tools: [
    readTool({
      name: "get_school_trends",
      description:
        "How the school compares from one school year to the next (Reports › School stats › Over the years): students enrolled, attendance rate (by year and by month), average score and pass rate, students per staff member, " +
        "and, only for people with PayGira Overview, billed and collected money by year and month and overdue balances by age. Use it for \"how has attendance changed over three years\", \"is enrollment growing\", \"are scores up on last year\". " +
        "years: a number (the latest N school years with data, default 4) or school year labels as the school writes them (\"2023-2024, 2024-2025\"). by: grade (grade level) or class for a breakdown. " +
        "measures: any of students, attendance, scores, staff, money (default: students, attendance, scores, staff). Past years come from totals kept each night. Read-only. " + ENVELOPE,
      parameters: {
        type: "object",
        properties: {
          years: { type: "string", description: "A number of years (\"3\") or school year labels, comma-separated (\"2023-2024, 2024-2025\"). Omit for the latest 4 with data." },
          measures: { type: "string", description: "Comma-separated: students, attendance, scores, staff, money. Omit for students, attendance, scores and staff." },
          by: { type: "string", enum: ["grade", "class"], description: "Add a breakdown by grade level or by class for each year." },
        },
        required: [],
      },
      query: (args) => ({ years: args.years === undefined || args.years === null ? undefined : String(Array.isArray(args.years) ? args.years.join(",") : args.years), measures: Array.isArray(args.measures) ? args.measures.join(",") : args.measures, by: args.by }),
      access: { anyOf: ["manage_records"], feature: "school_trends", notDrivers: true },
      areas: ["statistics"],
      coverage: "statistics",
    }),
  ],
};
