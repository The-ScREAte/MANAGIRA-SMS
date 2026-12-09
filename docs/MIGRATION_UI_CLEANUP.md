# Data migration, the school's side: cleanup log

Scope: Management › Data migration for a school's managers (`views/migration/**`,
`public/js/migrationTask.js`, `public/css/migration.css`, the upload part of
`controllers/dataMigrationController.js`). Presentation, copy, accessibility and small bug fixes only:
no matching, loading, approval, rollback or authenticator rule changed.

## What was removed

Styles in `public/css/migration.css` that no page used (the Migration queue moved to the admin shell and
has its own `ad-*` classes, so its old rules stayed behind): `.mg-log`, `.mg-custom*`, `.mg-perms`,
`.mg-danger`, `.mg-btn--danger`, `.mg-req*`, `.mg-requests`, `.mg-request__help`, `.mg-table-wrap`,
`.mg-other`, `.mg-hint--small`, `.mg-app__lists`, and the old phone-only `.mg-stepcount` (replaced by the
step line `.mg-stepintro`, shown at every width).

Every inline `style="..."` in the migration views (about 25) became a class. The only ones left are the
progress bars' widths, which the script moves while a task runs.

A repeated `?` tip on Apply again (two tips, two different sentences) is now one.

`tests/migrationUi.test.js` guards all of this: a rule for a class nothing uses, or a new inline style,
fails it.

## What changed on the page

- Buttons: the app gives every `<button type="submit">` the main-button look with `!important`, so every
  plain submit button in the migration (Save, Invite the ones ticked, Same student, the second choice
  beside a main button) and every Approve tile looked like the main action. They now say their own look
  the way the hub pages do.
- Approve tiles: not approved = white with an empty box, approved = green with a tick and readable text
  (it was dark teal in both states with grey-on-teal text).
- One line under the steps says which step this is and what it is for. A step that is still locked is
  marked as the page you are on.
- Every step now leads on: Columns to explain and Check & import and Staff roles had no Next button.
- Review & sign starts with a line saying how many things are left before signing, with a link to the list.
- Check & import: the check report (what must be fixed) comes right after the totals, before the lists,
  documents and apps; the count chip says "things to check" and matches the report; "Kept read-only" is
  called "Other lists, kept read-only"; "gpa" is "GPA".
- The reading result was one long bold sentence of every file; it is one short line now (the tables below
  list each file).
- Messages (saved, refused) sit above the page's title, in the page's own colours, instead of floating
  over the title in translucent white.
- Sandbox off: says what the sandbox does in three short lines rather than in a hover tip.
- Request form: group titles read as titles; field names as quiet labels (it was the other way round).
- Tables that were wider than a phone (Review's totals, Go live's comparison, Columns to explain's decided
  list) scroll in their own box; nothing is sideways on 320 px.
- Summary cards say "Show" when shut and no longer stretch to the tallest card.

## Upload

- A file of a kind Managira doesn't read (a program, say) was silently dropped, and if it was the only one
  the page said "Choose the files to upload." Now it is named: "run.exe: Managira doesn't read this kind
  of file. Send CSV, text, Excel, .zip, PDF, Word or picture files."
- A file whose first bytes don't match its name said "The files couldn't be uploaded. Try again." Now it
  says which file and why ("garbage.csv: That file isn't text. Check that it is the file your old system exported.").
- A request over 200 MB is refused before it is read (the page sends 80 MB batches), and the upload route
  asks "is this a manager?" before reading any file: it was asked only after the files had been parsed into
  memory, so any signed-in member of staff could start a large upload (codes are off, so nothing else stood
  in the way).
- The archive page shows the first 1,000 rows (a list can hold hundreds of thousands); the CSV has all.

## Accessibility

- The step line takes focus when a step is opened from a link, so a screen reader says where it is.
- Upload errors are `role="alert"`; the upload's progress text and the save toast are polite live regions.
- A page link (`#...`) is left to the browser instead of being taken by the step switcher.
- A single failed look at a running task no longer reloads the page; four in a row do.

## Not changed on purpose (decisions for the owner)

See the report that came with this change.
