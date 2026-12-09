# Activity tray

One small panel at the bottom left of every signed-in page that shows uploads, downloads and long
background jobs, so people carry on working while they run. Feature `activity_tray` (starts on the
sandbox shard only; release it from `/admin/shards/features`).

## What a person sees
- A header: "Uploading 2 items", "1 task in progress", "1 failed" or "All finished". Click it to
  collapse or expand (remembered for the tab). Collapsed, a thin progress line stays under it.
- A row per task: name, status, progress bar, an × (cancel while it runs, dismiss when it ends).
  Finished rows go after 12 seconds; failed ones stay, in red, with a plain reason, until dismissed.
  "Clear all" removes finished rows.
- It keeps going while the person moves between pages. Closing a drawer does not stop a file going up.
- A real reload or closing the tab while a file goes up or comes down asks first.

## Files
| File | Job |
| --- | --- |
| `public/js/activityTray.js` | The tray, its API and the automatic pick-up of uploads, downloads and marked forms |
| `middleware/backgroundForms.js` | Turns a marked form's flash and redirect into JSON for a background request |
| `utils/sendJobs.js` | In-memory jobs for report sends (progress, result), one person and school each |
| `controllers/guardianMessagingController.js` | `broadcast` becomes a job after 4 s; `sendStatus` answers progress |
| `routes/accountRoute.js` | `GET /account/messaging/send-status` |
| `views/partials/head.ejs` | Loads the script (deferred) where `featureOn('activity_tray')` |
| `tests/backgroundForms.test.js` | The middleware and the job view |

## How things get in
1. **Automatic.** A fetch or XHR that carries a File shows after about a second (at once if it fails).
   A fetch answer with `Content-Disposition: attachment` shows its bytes. A call that has its own
   progress sends `X-Managira-Tray: off` (migration upload, report-card PDF download).
2. **File links.** `<a download href="/same-site/file">` is fetched by the tray with progress; errors
   show in the tray instead of an error page. If the browser can't read the file (a redirect to
   storage) it falls back to a normal browser download.
3. **Forms marked `data-bg-upload`.** Multipart POST, same site, no `data-human-check`, files of
   1 MB or more together. The tray sends the form in the TOP window with `X-Managira-Background: 1`.
   The handler must answer with a flash and a redirect (or a drawer's small save page). On success the
   tray opens the redirect only if the person is still on that page; on failure the form stays as it
   was and the page gets the `managira:bg-upload` event (`detail.phase`: started, failed, done).
   Marked today: Add student, Edit student, the student file form, website photo and video upload,
   school logo (Settings and Personalization) and the profile photo.
4. **Server jobs.** `ManagiraTray.watch({ kind: 'report-send', title, url })` polls a job URL every
   1.5 seconds while it runs and keeps it in `sessionStorage`, so a reload carries on. To add another
   kind, add an interpreter to `INTERPRET` in `activityTray.js` and a status route.

## API
```js
const h = ManagiraTray.add({ kind: 'upload' | 'download' | 'job', title, detail, progress, cancel, sticky });
h.update({ title, detail, progress });  // progress 0..1, or null for "working"
h.done('Uploaded', { lines: [{ text, tone: 'ok' | 'fail' }], sticky: true });
h.fail('Plain reason', { lines });
h.remove();
ManagiraTray.upload({ url, data: FormData, files: { count, bytes, name }, onSettled({ ok, redirect, html }) });
ManagiraTray.download({ url, method, body, headers, filename, title });
ManagiraTray.watch({ kind: 'report-send', title, url });
```
Uploads and downloads the tray runs itself go three at a time (`MAX_AT_ONCE`); the rest read
"Waiting…". Everything people or the server wrote is drawn with `textContent`.

## Rules
- Add `data-bg-upload` only to a form whose handler answers with a flash and a redirect. Never to one
  that draws a page (the tray reports "check the form") or answers JSON itself.
- A page with its own busy screen listens for `managira:bg-upload` (started: hide it; failed: reset it).
- Don't poll from the tray except for a running job; don't load it in print renders.

## Every send of messages
The Send report dialog, Notify parents and the Mail Room (email, text message, WhatsApp) all show in the
tray. `broadcast` runs every context as a job; a page that shows the tray sends `background: true` and the
server waits 1.5 seconds (`SEND_BACKGROUND_QUICK_MS`) only to hear an early refusal, which stays in the
dialog; otherwise the answer is a job id and the tray follows it. A send that finished at once is still
put in the tray as a finished row (`ManagiraTray.recordSend`). The Mail Room counts the rows of a send by
status (`GET /account/messaging/mailroomProgress?ids=` or `?batchId=`, tray kind `mailroom`), and the same
for a send again.

## Report sends
A send that isn't finished in 4 seconds (`REPORT_SEND_QUICK_MS`) becomes a job: the dialog gets an id,
hands it to the tray ("Making report cards 12 of 50", "Sending messages…", then the result lines;
a protected send's code is shown once) and closes. Jobs live in memory on one server; after a restart
the id is unknown and the tray points to Report history. Cards are made 8 per page load, one PDF after
another; messages go out one at a time so a number is never texted twice. Chrome is kept warm for
4 minutes and started when the Send dialog opens; `[pdfTiming]` in the log shows browser, page and PDF
milliseconds for each job.

## Not covered (on purpose)
- Forms that reload the page without `data-bg-upload` (a reload replaces the page, so they can't be
  tracked), and anything started by a real page navigation.
- The migration upload keeps its own progress bar.
