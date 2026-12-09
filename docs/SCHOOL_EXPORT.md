# Export a school's data (Admin › Platform › Export a school's data)

The reverse of the data migration: a platform **Admin** hands a school everything it saved with Managira, as CSV or
JSON files in one ZIP. For a school that is leaving, a request, or a district. `/admin/school-export` (the old
`/admin/data-export` redirects there). Mini Admin and Internal Worker are refused.

## How it runs

1. The page (`views/admin/schoolExport.ejs`, `controllers/schoolExportController.js`): choose a school (search by name,
   address, email or number; removed schools can be found) or a hub (one export per school, run one after another);
   choose the format (CSV, JSON, NDJSON), the areas, whether to include the files; a required reason and the tick that the
   export goes only to the school's authorised contact.
2. `utils/schoolExport/jobs.js` queues a row in `school_exports` (migration `2027-03-10_school_exports.sql`). It is the
   migration task pattern: claimed `FOR UPDATE SKIP LOCKED`, `EXPORT_TASKS_AT_ONCE` (1) per server, advisory lock,
   heartbeat, a job whose server stopped (90 s quiet) goes back once, a deploy's work is picked up 100 s after start.
   One open export per school (unique index), `EXPORT_STARTS_PER_HOUR` (6) per admin. Cancel stops a running one within
   seconds and removes what it wrote. The page polls only while an export is open and the tab is visible.
3. `utils/schoolExport/exporter.js` reads **one read-only REPEATABLE READ snapshot** (so the tables agree), each table
   through a server-side cursor 1,000 rows at a time, and streams it into a ZIP (`zipStream.js`, our own streaming
   writer: data descriptors, zip64 for table data and big archives) that flows into private storage while it is made
   (`storage.js`: S3 under `school-exports/<school>/`, SSE-S3, multipart; or a folder with `SCHOOL_EXPORT_STORAGE=local:/path`
   for tests). No file on the server's disk, memory flat (measured: heap peak 24 MB for 444,000 rows).
4. The result is `school-exports/<school>/<id>-<random>.zip`, kept **7 days**; the nightly `school-export-purge` job
   removes the file and marks it Expired. Deleting an export removes the file and the row. A permanently deleted school's
   exports go with it (`schoolFiles.prefixesFor`).

## What is in the archive

`README.txt`, `_manifest.json` (every table: file, area, rows, columns with type and how written, primary and foreign
keys so the data can be re-imported, columns left out and why; every table not exported and why; the school's time zone),
`data/<table>.csv|json|ndjson`, `files/manifest.*` (every stored file the records point to: table, record, column, key,
name, status, size, sha256) and, with "Include the files", the files under `files/<area>/<table>/<id>/`. Over the size
cap (`EXPORT_FILES_CAP_MB`, 2048) the rest are listed in `files/links.*` with links that work for 7 days.

Values: timestamps ISO 8601 UTC with a Z (columns stored without a zone are written as stored); dates `YYYY-MM-DD`;
smallint/integer/float are numbers; bigint and numeric are exact decimal **strings**; booleans true/false; null (empty CSV
cell); json and array columns are JSON. CSV: RFC 4180, optional BOM, and text cells starting with `= + - @` tab or return
get a leading apostrophe (never in JSON).

## Completeness: where the table list comes from

Not from this folder. `utils/shards/schoolTables.js` (the registry every table must be in, and how each school-owned table
reaches its school, `via(...)`) classifies every table; `plan.js` uses the same filter a move between shards uses, so a
row is reached only through its own school id or through a parent that has one, never a bare column. `manifest.js` holds only
decisions: `EXCLUDED_TABLES` (secrets, one-time values, derived caches, staging copies of the school's own uploads),
`EXCLUDED_COLUMNS` (password hashes, tokens, locked keys), `KEPT_LOOKALIKES` (names that look like credentials but aren't),
`PLATFORM_GROUPS` (Managira's own tables, with a reason), `AREA_RULES` (the checkboxes), `FILE_SOURCES`. A column whose name
matches `SECRET_PATTERN` and has no decision is left out at run time and reported in the manifest.
`tests/schoolExport.test.js` fails when a table in the catalog has no decision, when a credential-looking column has none,
and also leak-tests a second school with look-alike ids and greps archives for hashes and keys.

**Never exported:** password hashes and reset tokens, two-step secrets, API client secrets and tokens, calendar and Google /
WhatsApp tokens, text-message API keys, SSO client secrets, card authorization codes, private calendar links, report-link
codes, short links, trusted-device hashes, one-time previews and requests. Managira's own price lists, hubs, shards, admin
accounts and support tickets (kept by school name) are not a school's data.

## Failure policy and security

- A table that can't be read **fails the export cleanly**: the partial archive is removed and the job says which table in
  plain words. An export quietly missing a table would be handed over as complete. A file that is missing or unreadable in
  storage does not stop the export: it is marked `missing` / `error` in `files/manifest`.
- Every address is in `utils/adminRouteMap.js`: Admin only, password confirmed again, numeric ids, audited
  (`admin.school_export.*`: started, finished, failed, cancelled, deleted, download_issued; who, school, areas, rows, bytes,
  never data). A download is only for the admin who started that export, only while Ready, `Content-Disposition: attachment`,
  `no-store`, `nosniff`, a five-minute link. Archive entry names are built from cleaned parts and refused if they escape.
  Nothing is emailed.
- Decision for the owner: the archive is protected by private storage, SSE-S3, a 7-day life and the password gate, not by an
  extra key of our own. Add an AES-GCM envelope (as `utils/backups.js`) if districts require it.

## Adding a table

Nothing to do unless it holds a secret, a one-time value or Managira's own records: then add it to `EXCLUDED_TABLES` /
`EXCLUDED_COLUMNS` (or a `PLATFORM_GROUPS` pattern), and add a description to `DESCRIPTIONS` if it helps. A new place that
stores a file adds its column to `FILE_SOURCES`. A new area-less table lands in "Settings & configuration".
