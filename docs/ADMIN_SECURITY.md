# Managira Admin: security review (2026-12-08)

A walk through everything under Managira's own admin area: `routes/adminRoute.js`, the Shards, Migration queue and
Backups routers, the admin controllers, hub administration, switching into a school or hub, admin sign-in and
sessions, uploads and exports. What was found, what was fixed, what is left for the owner to decide.

## How a request is checked now

Every request to `/admin` passes these locks in order. The list of addresses and what each needs is **one file**,
`utils/adminRouteMap.js`; `middleware/adminGate.js` reads it on every request.

1. `isAuthenticated` and `fetchUserInfo` (signed in; the account type is read again from the database on every request,
   so a demoted or held account loses access at once; a school account that somehow carries a Managira role is signed out).
2. **The gate** (`adminGate`), from the map:
   - **Same host.** A change (POST, PUT, DELETE) must come from this very host. Another site, a school's subdomain (which
     carries a school's own typed content) and `Origin: null` are refused.
   - **Who.** `admin` (full Admin), `mini` (Admin or Mini Admin), `staff` (any Managira account). Never a school's staff,
     a parent, a student, a hub person or the school's own account. A refused change attempt is audited.
   - **Quiet spell.** A platform sign-in ends after 2 hours without a request (`ADMIN_IDLE_MINUTES`; school sessions have
     their own 4 hours). Before this, a platform sign-in had no idle limit, only the 24-hour cookie.
   - **Password again** (`fresh: true`): the person's own password confirmed in the last 30 minutes, the same step as Shards
     (`/admin/shards/confirm`, which only ever sends someone back to a Super Admin page).
   - **Ids.** `ints` must be plain whole numbers (never `12abc`, `-3`, `0x9`, `1e3`, a list where one is expected),
     `lists` a list of at most 500 of them.
   - **Audit.** Every change, and every refused attempt at one, is written to `shard_audit` as `admin.<action>`: who
     (email and role), which school or hub, `done` or `not done`, never what was typed. Read at `/admin/audit-log.json`
     (full Admin, password confirmed). The shards overview still lists only shard actions.
3. The route's own guard (`ensureAdmin`, `ensureAdminOrMiniAdmin`, `ensureAdminOrInternal` and the narrower ones). Kept: two locks
   on one door. `tests/adminGating.test.js` runs both locks against every kind of account and fails if they disagree.
4. The handler: validation, parameters, and for Managira's own accounts `utils/adminAccounts.js`.

A route with no line in the map is treated as full Admin only, and the test fails until it has one.

Shards, the Migration queue and Backups are separate routers. Each starts with `requireSuperAdmin` (a full Admin, checked in
the database, never while looking in at a school), then the same-host / quiet-spell / audit gate, then `requireFreshPassword`,
then (Backups and the Migration queue) the authenticator code. `tests/adminGating.test.js` checks the order for every page.

## Role matrix

Y = the address opens. A teacher, supervisor, driver, school manager, the school's own account, a hub person, a parent, a
student and a signed-out visitor are refused every address under `/admin` (401 or 403 for a script, a redirect for a page).

| What | Admin | Mini Admin | Internal Worker |
| --- | --- | --- | --- |
| Dashboard, own profile, referral contacts (own, assigned, granted) | Y | Y | Y |
| Team org chart (read) | Y | Y | only if the flag is given |
| Open a school (password step, then once per school) | any school | any school | only a school an Admin granted |
| Help tickets, help history, feedback inbox | Y | Y | no |
| Organizations list, a school's details panel and its sign-up documents | Y | Y | no |
| Billing rules, prices, payment settings, promo codes, API requests, a school's own price, cancellation, hub billing | Y | no | no |
| Hold, resume, delete, restore schools and hubs; delete for good | Y (password again) | no | no |
| Admin accounts: create, edit, hold, delete, invite; access grants | Y (password again; never yourself, never a school's staff, the last Admin stays) | no | no |
| Data export, employment, donations, announcements and ads, feedback requests, product tour | Y | no | no |
| Shards, Migration queue, Backups | Y (password and authenticator code) | no | no |
| The audit trail | Y | no | no |

What Mini Admin and Internal Worker reach is pinned in `tests/adminGating.test.js`; changing it is a decision made there.

## Findings

Severity is what could happen if an Admin account, or a page an Admin was tricked into using, were misused. "Fixed" means fixed in
this change.

### High, fixed

1. **Permanent delete removed live schools, hubs and tickets.** `POST /permanentlyDelete`, its bulk form, `/hubs/permanently-delete`
   (and bulk) and `/permanentDeleteMessage` deleted whatever id was sent, deleted or not (a school with its files). Now only
   something already deleted (in the Super Admin list) can be removed for good; a hub's billing is cancelled only after that
   check; ids are strict whole numbers; a password step and an audit line were added.
2. **The "admin user" pages acted on any user.** `deleteAdminUser`, `toggleAdminHoldStatus`, `editAdminUser`, `resendAdminInvite`
   worked on any `user_id`: delete a school's manager, hold anyone, rewrite a school staff member into an Admin, email a school
   user an "admin" password link; and an Admin could delete, hold or demote themselves or the last full Admin. Now: Managira's own
   accounts only (`platformUser`), never yourself, never the last full Admin who can sign in (`isLastAdmin`, also in the Super
   Admin delete), names and emails checked, addresses compared without capital letters (a second account differing only in
   case made sign-in ambiguous).
3. **Deleting a donation could delete any file in storage.** `POST /donations/delete/:id?imageKey=` removed the storage key from the
   address, which could be a student's file. The key now comes from the donation's own row.
4. **No audit trail for Admin.** Only shard actions were recorded. Hold, delete, export, price and payment changes, account
   creation, school switching were not. Now every change and refused attempt is recorded (above).

### Medium, fixed

5. Platform sign-ins never timed out when idle (only the 24-hour cookie). Now 2 hours (`ADMIN_IDLE_MINUTES`).
6. Admin POSTs accepted a request from any `*.managira.com` host (a school's own website). Now this very host only.
7. Money and account actions needed no second proof. Data export, payment settings (Stripe live/test, Paystack, gateway, platform
   fee), admin accounts and access grants, hub password, deletes and permanent deletes now need the password again (30 min).
8. `POST /confirm-password` (the step before opening a school) had no limit and was open to any signed-in account; it now
   takes only Managira accounts, and wrong tries wait their turn (the sign-in rule: nobody is refused).
9. Opening a school with a grant: any account with a grant row, a school teacher included, went through. Now only an Internal
   Worker (Admin and Mini Admin never needed one).
10. Switching into a school or hub (and the exits, and the job-analysis link) are GETs that change the session: another site can't
    start them with a link or image any more (`GET_ACTIONS_THAT_CHANGE_DATA`).
11. A donation or job link was stored as typed and shown on public pages as a link: `javascript:` and `data:` links were possible
    (stored script on the public site). Now only http(s).
12. The data export started cells with `=`, `+`, `-`, `@` as typed (a student named `=cmd|...` runs in a spreadsheet) and put the
    school's name in the file name header as typed (an accent or quote broke the download). Cells are made plain text; the name
    is made safe.
13. `GET /admin/profile` wrote the person's session id to the server log on every visit. Removed.
14. Scheduled emails to staff had no limit on size, recipients or count. At most 200 recipients, 200-character subject, 20,000 characters.
15. Help-ticket delete from Help History (Mini Admin too) removed any ticket for good, even an open one. Now only a resolved one in
    history; the Super Admin list's permanent delete only a ticket already moved to review.
16. Bulk and single ids (`orgId`, `hubId`, `userId`, `threadId`, their lists) were `parseInt`ed or passed raw (a missing id threw
    inside a handler, a `12abc` meant 12). Now strict, 400 otherwise; hold and resume of a missing or deleted school says so.

### Low, fixed

17. Invite and reset links for Admin accounts took their address from the request's Host header; in production they use the site address.
18. Hub nickname (becomes the hub's web address) had only a browser pattern; now enforced on the server.
19. A shard's server address accepted `http://` for any host; now https (http only for this computer).
20. Raw database error text could reach a flash message through the "cannot delete" helpers and the permanent school delete.
21. Contact name, organization and notes had no length limit.
22. **Announcement buttons** (`cta_links`, shown on every school's dashboard banners and pop-ups, created by Admin or by any school
    member holding Publish Events & Announcements) were stored as typed, so a `javascript:` or `data:` address could be saved; the
    page's CSP stops it running today, but it is now refused when saved (web links and this site's own pages only). The
    platform-wide announcement (`POST /announcements/global`, outside `/admin`, reaches every school) now goes through the same gate:
    full Admin, same host, quiet spell, audited (`admin.announcement.global`).

### Checked, nothing to fix

- SQL: every value in the admin controllers is a parameter; the two queries built from catalog names (`"schema"."table"`) quote their identifiers.
- Uploads (profile and org chart pictures, donations, ads, product tour, applications): size caps, a safe-kind allow-list, first-byte sniffing,
  random storage names, temporary files removed; resumes and sign-up documents open through signed links (`redirectToFile`).
- Pages: values are escaped (`<%= %>` or `escapeHtml`), script data goes through `safeJson`; no inline script without a nonce, no inline handler, on the admin pages checked.
- Secrets: no admin page or JSON returned a key, a hash, a stored database address or a stack (an automated scan of every admin page is in the tests).
- Sign-in: Admin passwords go through the emailed code (`holdForCode`), never "Keep me logged in", `regenerate` on sign-in, a held or removed
  account is signed out within 30 seconds, `ensureAdmin` compares the type read again from the database every request.
- `/internal/api` (service token, constant-time compare, refuses everything when the token isn't set) and `/internal/shard` (signed calls with a
  timestamp) are not browser routes; not changed.
- Stripe and Paystack keys, the settings key and the database address are only ever read from the environment or stored encrypted.

### Open: decisions for the owner

A. **Two-step sign-in for Managira's own accounts.** The authenticator step covers schools (`utils/signInMfa.js` skips accounts without a school). An Admin account
   is the most powerful sign-in in the product: it opens every school. Recommend requiring an authenticator app for every Admin and Mini Admin (the Migration queue and
   Backups already ask for one).
B. **Mini Admin opens any school** (with the password step) and can read each school's sign-up documents. Recommend the same grant rule as the Internal Worker, or
   at least keeping an audit line (this change now writes one: `admin.school.open`, `admin.school.open_document`).
C. **Setting a hub owner's password directly** (`POST /hubs/:hubId/set-password`) is still there, now behind the password step and audited. Recommend retiring it for
   the emailed reset link (`send-reset`).
D. **Idle time for Admin.** 2 hours here; `ADMIN_IDLE_MINUTES=30` is the usual console setting.
E. **Who can delete a ticket for good.** Mini Admin can delete a resolved ticket from Help History. Recommend moving it to review (a soft delete) for everyone below Admin.
F. **A page for the audit trail.** The trail is stored and readable as JSON at `/admin/audit-log.json`; a page (and a weekly digest of refused attempts to the owner) is not built because
   admin page markup belongs to another change.
G. **Retention.** `shard_audit` is never trimmed. A year is typical.
H. **Login CSRF and logout GET.** `GET /account/logout` still logs out on a GET (the app asks first in the page); not an Admin matter.

## Standalone routers

| Router | Locks, in order | Open before the lock |
| --- | --- | --- |
| `/admin/shards` | `requireSuperAdmin`, gate, `requireFreshPassword` | `/confirm` |
| `/admin/backups` | `requireSuperAdmin`, gate, `requireFreshPassword`, `adminCodeGate` | none |
| `/admin/migrations` | `requireSuperAdmin`, gate, `requireFreshPassword`, `adminCodeGate` | `/code` (after the password step) |

## Route table

Generated from `utils/adminRouteMap.js` and `routes/adminRoute.js` (guard names as registered). "auto" is the audit line made from the
address; GET lines carry none unless named. The Shards, Backups and Migration queue pages are in the table above.

| Method | Address (under /admin) | Who | Route's own guard | Password again | Audit | What it does |
| --- | --- | --- | --- | --- | --- | --- |
| GET | `/confirm-password` | Admin, Mini Admin, Internal Worker | (map only) |  |  | Password step before opening a school or hub |
| POST | `/confirm-password` | Admin, Mini Admin, Internal Worker | theirOwnAccount |  | admin.confirm_password | Password step before opening a school or hub |
| GET | `/org/:organization_id` | Admin, Mini Admin, Internal Worker | ensureAdminOrGrantedOrg, ensureOrgSwitchPasswordVerified |  | school.open | Opens a school as its manager (session switch) |
| GET | `/exit-org` | Admin, Mini Admin, Internal Worker | ensureAdminOrExitingOrg |  | school.exit | Leaves the school view |
| GET | `/` | Admin, Mini Admin, Internal Worker | (map only) |  |  | Admin dashboard |
| POST | `/contacts` | Admin, Mini Admin, Internal Worker | ensureAdminOrInternal |  | auto | Referral contacts (add, follow up, assign, note, delete) |
| GET | `/contacts/assignees/options` | Admin, Mini Admin, Internal Worker | ensureAdminOrInternal |  |  | Referral contacts (add, follow up, assign, note, delete) |
| POST | `/contacts/:id/follow-up` | Admin, Mini Admin, Internal Worker | ensureAdminOrInternal |  | auto | Referral contacts (add, follow up, assign, note, delete) |
| POST | `/contacts/:id/joined` | Admin, Mini Admin, Internal Worker | ensureAdminOrInternal |  | auto | Referral contacts (add, follow up, assign, note, delete) |
| POST | `/contacts/:id/assignee` | Admin, Mini Admin, Internal Worker | ensureAdminOrInternal |  | auto | Referral contacts (add, follow up, assign, note, delete) |
| POST | `/contacts/:id/note` | Admin, Mini Admin, Internal Worker | ensureAdminOrInternal |  | auto | Referral contacts (add, follow up, assign, note, delete) |
| POST | `/contacts/:id/delete` | Admin, Mini Admin, Internal Worker | ensureAdminOrInternal |  | auto | Referral contacts (add, follow up, assign, note, delete) |
| GET | `/org-chart` | Admin, Mini Admin, Internal Worker | ensureOrgChartAccess |  |  | Team org chart |
| POST | `/org-chart/:id` | Admin | ensureAdmin |  | auto | Edits a team member's chart entry and picture |
| GET | `/profile` | Admin, Mini Admin, Internal Worker | ensureAdminOrInternal |  |  | The person's own profile and notification choices |
| POST | `/profile` | Admin, Mini Admin, Internal Worker | ensureAdminOrInternal |  | auto | The person's own profile and notification choices |
| POST | `/profile/notifications` | Admin, Mini Admin, Internal Worker | ensureAdminOrInternal |  | auto | The person's own profile and notification choices |
| POST | `/hold` | Admin | ensureAdmin |  | school.hold | Puts a school on hold / resumes it (emails the school) |
| POST | `/resume` | Admin | ensureAdmin |  | school.resume | Puts a school on hold / resumes it (emails the school) |
| POST | `/delete` | Admin | ensureAdmin | yes | school.delete | Deletes a school (reversible; emails the school) |
| GET | `/superDashboard` | Admin | ensureAdmin | yes |  | Super Admin dashboard (deleted items, users) |
| GET | `/superDashboard/users/ajax` | Admin | ensureAdmin |  |  | Lists every account across schools |
| POST | `/superDashboard/users/:userId/status` | Admin | ensureAdmin | yes | user.hold_or_resume | Holds or resumes any account |
| POST | `/superDashboard/users/:userId/delete` | Admin | ensureAdmin | yes | user.delete | Deletes an account that nothing is attached to |
| GET | `/superDashboard/users/:userId/permissions` | Admin | ensureAdmin | yes |  | Reads / sets a worker's access grants (schools, contacts, org chart) |
| POST | `/superDashboard/users/:userId/permissions` | Admin | ensureAdmin | yes | admin_user.access_grants | Reads / sets a worker's access grants (schools, contacts, org chart) |
| GET | `/superDashboard/workers/search` | Admin | ensureAdmin |  |  | Search boxes for the grants form |
| GET | `/superDashboard/organizations/search` | Admin | ensureAdmin |  |  | Search boxes for the grants form |
| POST | `/contacts/restore` | Admin | ensureAdmin |  | contact.restore | Restores / permanently deletes a referral contact |
| POST | `/contacts/permanent-delete` | Admin | ensureAdmin | yes | contact.permanent_delete | Restores / permanently deletes a referral contact |
| GET | `/superSettings` | Admin | ensureAdmin | yes |  | Lists Managira's own accounts |
| GET | `/create-promo` | Admin | ensureAdmin |  |  | Promo codes |
| GET | `/employment` | Admin | ensureAdmin |  |  | Job posts and applications (review, interview invites, hire) |
| GET | `/employment/applications/overview` | Admin | ensureAdmin |  |  | Job posts and applications (review, interview invites, hire) |
| GET | `/employment/applications/:id/analyze` | Admin | ensureAdmin |  |  | Job posts and applications (review, interview invites, hire) |
| GET | `/employment/applications/:id(\d+)/:doc(resume\|cover-letter)` | Admin | ensureAdmin |  | employment.open_document | Opens an applicant's resume or cover letter (signed link) |
| POST | `/employment/applications/analyze-all` | Admin | ensureAdmin |  | auto | Job posts and applications (review, interview invites, hire) |
| POST | `/employment` | Admin | ensureAdmin |  | auto | Job posts and applications (review, interview invites, hire) |
| POST | `/employment/update/:id` | Admin | ensureAdmin |  | auto | Job posts and applications (review, interview invites, hire) |
| POST | `/employment/toggle-status/:id` | Admin | ensureAdmin |  | auto | Job posts and applications (review, interview invites, hire) |
| POST | `/employment/delete/:id` | Admin | ensureAdmin |  | auto | Job posts and applications (review, interview invites, hire) |
| POST | `/employment/applications/:id/approve` | Admin | ensureAdmin |  | auto | Job posts and applications (review, interview invites, hire) |
| POST | `/employment/applications/:id/reject` | Admin | ensureAdmin |  | auto | Job posts and applications (review, interview invites, hire) |
| POST | `/employment/applications/:id/reverse-rejection` | Admin | ensureAdmin |  | auto | Job posts and applications (review, interview invites, hire) |
| POST | `/employment/applications/:id/delete` | Admin | ensureAdmin |  | auto | Job posts and applications (review, interview invites, hire) |
| POST | `/employment/applications/:id/second-interview` | Admin | ensureAdmin |  | auto | Job posts and applications (review, interview invites, hire) |
| POST | `/employment/applications/:id/final-interview` | Admin | ensureAdmin |  | auto | Job posts and applications (review, interview invites, hire) |
| POST | `/employment/applications/:id/hire` | Admin | ensureAdmin |  | auto | Job posts and applications (review, interview invites, hire) |
| POST | `/employment/applications/:id/stage-reject` | Admin | ensureAdmin |  | auto | Job posts and applications (review, interview invites, hire) |
| GET | `/donations` | Admin | ensureAdmin |  |  | Donation cards on the public page |
| POST | `/donations` | Admin | ensureAdmin |  | auto | Donation cards on the public page |
| POST | `/donations/delete/:id` | Admin | ensureAdmin |  | auto | Donation cards on the public page |
| POST | `/create-promo` | Admin | ensureAdmin |  | auto | Promo codes |
| POST | `/delete-promo/:id` | Admin | ensureAdmin |  | auto | Promo codes |
| POST | `/createAdmin` | Admin | ensureAdmin | yes | admin_user.create | Creates an Admin, Mini Admin or Internal Worker and emails the invite |
| POST | `/toggleAdminHoldStatus` | Admin | ensureAdmin | yes | admin_user.toggle_hold | Holds or resumes a Managira account |
| GET | `/editAdminUser/:userId` | Admin | ensureAdmin | yes |  | Edits a Managira account (name, email, role) |
| POST | `/editAdminUser/:userId` | Admin | ensureAdmin | yes | admin_user.edit | Edits a Managira account (name, email, role) |
| POST | `/resendAdminInvite/:userId` | Admin | ensureAdmin | yes | admin_user.resend_invite | Emails a Managira account a new password link |
| POST | `/deleteAdminUser/:userId` | Admin | ensureAdmin | yes | admin_user.delete | Deletes a Managira account |
| POST | `/permanentlyDelete` | Admin | ensureAdmin | yes | school.permanent_delete | Removes already-deleted schools for good, with their files |
| POST | `/restore` | Admin | ensureAdmin |  | school.restore | Restores a deleted school |
| GET | `/scheduled-holds` | Admin | ensureAdmin |  |  | Subscription cancellations list |
| GET | `/announcements` | Admin | ensureAdmin |  |  | Announcements page and composer |
| GET | `/feedback-requests/new` | Admin | ensureAdmin |  |  | Feedback requests to chosen roles and schools (and their CSV) |
| GET | `/feedback-requests/estimate` | Admin | ensureAdmin |  |  | Feedback requests to chosen roles and schools (and their CSV) |
| POST | `/feedback-requests` | Admin | ensureAdmin |  | auto | Feedback requests to chosen roles and schools (and their CSV) |
| GET | `/feedback-requests/:id(\d+)` | Admin | ensureAdmin |  |  | Feedback requests to chosen roles and schools (and their CSV) |
| GET | `/feedback-requests/:id(\d+)/edit` | Admin | ensureAdmin |  |  | Feedback requests to chosen roles and schools (and their CSV) |
| GET | `/feedback-requests/:id(\d+)/export.csv` | Admin | ensureAdmin |  | feedback_request.export | Feedback requests to chosen roles and schools (and their CSV) |
| POST | `/feedback-requests/:id(\d+)` | Admin | ensureAdmin |  | auto | Feedback requests to chosen roles and schools (and their CSV) |
| POST | `/feedback-requests/:id(\d+)/status` | Admin | ensureAdmin |  | auto | Feedback requests to chosen roles and schools (and their CSV) |
| POST | `/feedback-requests/:id(\d+)/delete` | Admin | ensureAdmin |  | auto | Feedback requests to chosen roles and schools (and their CSV) |
| POST | `/broadcasts/:id(\d+)/active` | Admin | ensureAdmin |  | auto | Turns a banner announcement on / off, deletes it |
| POST | `/broadcasts/:id(\d+)/delete` | Admin | ensureAdmin |  | auto | Turns a banner announcement on / off, deletes it |
| GET | `/announcements/compose` | Admin | ensureAdmin |  |  | Announcements page and composer |
| POST | `/announcements/ads` | Admin | ensureAdmin |  | auto | Sign-in page ads |
| POST | `/announcements/ads/reorder` | Admin | ensureAdmin |  | auto | Sign-in page ads |
| POST | `/announcements/ads/:id(\d+)` | Admin | ensureAdmin |  | auto | Sign-in page ads |
| POST | `/announcements/ads/:id(\d+)/delete` | Admin | ensureAdmin |  | auto | Sign-in page ads |
| GET | `/app-demo` | Admin | ensureAdmin |  |  | The public product tour: sections, features, screens, media, capture |
| POST | `/app-demo/sections` | Admin | ensureAdmin |  | auto | The public product tour: sections, features, screens, media, capture |
| POST | `/app-demo/sections/reorder` | Admin | ensureAdmin |  | auto | The public product tour: sections, features, screens, media, capture |
| POST | `/app-demo/sections/:id(\d+)` | Admin | ensureAdmin |  | auto | The public product tour: sections, features, screens, media, capture |
| POST | `/app-demo/sections/:id(\d+)/delete` | Admin | ensureAdmin |  | auto | The public product tour: sections, features, screens, media, capture |
| POST | `/app-demo/features` | Admin | ensureAdmin |  | auto | The public product tour: sections, features, screens, media, capture |
| POST | `/app-demo/features/reorder` | Admin | ensureAdmin |  | auto | The public product tour: sections, features, screens, media, capture |
| POST | `/app-demo/features/:id(\d+)` | Admin | ensureAdmin |  | auto | The public product tour: sections, features, screens, media, capture |
| POST | `/app-demo/features/:id(\d+)/delete` | Admin | ensureAdmin |  | auto | The public product tour: sections, features, screens, media, capture |
| POST | `/app-demo/features/:id(\d+)/screens` | Admin | ensureAdmin |  | auto | The public product tour: sections, features, screens, media, capture |
| POST | `/app-demo/features/:id(\d+)/screens/reorder` | Admin | ensureAdmin |  | auto | The public product tour: sections, features, screens, media, capture |
| POST | `/app-demo/screens/:id(\d+)` | Admin | ensureAdmin |  | auto | The public product tour: sections, features, screens, media, capture |
| POST | `/app-demo/screens/:id(\d+)/delete` | Admin | ensureAdmin |  | auto | The public product tour: sections, features, screens, media, capture |
| POST | `/app-demo/screens/:id(\d+)/move` | Admin | ensureAdmin |  | auto | The public product tour: sections, features, screens, media, capture |
| POST | `/app-demo/screens/:id(\d+)/media` | Admin | ensureAdmin |  | auto | The public product tour: sections, features, screens, media, capture |
| POST | `/app-demo/screens/:id(\d+)/media/reorder` | Admin | ensureAdmin |  | auto | The public product tour: sections, features, screens, media, capture |
| POST | `/app-demo/media/:id(\d+)` | Admin | ensureAdmin |  | auto | The public product tour: sections, features, screens, media, capture |
| POST | `/app-demo/media/:id(\d+)/delete` | Admin | ensureAdmin |  | auto | The public product tour: sections, features, screens, media, capture |
| POST | `/app-demo/media/:id(\d+)/guide` | Admin | ensureAdmin |  | auto | The public product tour: sections, features, screens, media, capture |
| POST | `/app-demo/capture` | Admin | ensureAdmin |  | auto | The public product tour: sections, features, screens, media, capture |
| POST | `/app-demo/capture/stop` | Admin | ensureAdmin |  | auto | The public product tour: sections, features, screens, media, capture |
| POST | `/announcements` | Admin | ensureAdmin |  | auto | Announcements page and composer |
| GET | `/email-suppressions` | Admin | ensureAdmin |  |  | Addresses emails are never sent to |
| POST | `/email-suppressions/remove` | Admin | ensureAdmin |  | auto | Addresses emails are never sent to |
| GET | `/announcements/email-campaigns` | Admin | ensureAdmin |  |  | Scheduled emails to staff or addresses |
| GET | `/announcements/email-recipients` | Admin | ensureAdmin |  |  | Scheduled emails to staff or addresses |
| POST | `/announcements/email-campaigns` | Admin | ensureAdmin |  | email_campaign.create | Scheduled emails to staff or addresses |
| PUT | `/announcements/email-campaigns/:id` | Admin | ensureAdmin |  | email_campaign.update | Scheduled emails to staff or addresses |
| POST | `/announcements/email-campaigns/:id/toggle` | Admin | ensureAdmin |  | email_campaign.toggle | Scheduled emails to staff or addresses |
| DELETE | `/announcements/email-campaigns/:id` | Admin | ensureAdmin |  | email_campaign.delete | Scheduled emails to staff or addresses |
| GET | `/helpMessages` | Admin, Mini Admin | ensureAdminOrMiniAdmin |  |  | Help tickets (read, reply by email, resolve, delete) |
| GET | `/feedback` | Admin, Mini Admin | ensureAdminOrMiniAdmin |  |  | Feedback inbox |
| POST | `/feedback/:id/status` | Admin, Mini Admin | ensureAdminOrMiniAdmin |  | auto | Feedback inbox |
| POST | `/respondMessage` | Admin, Mini Admin | ensureAdminOrMiniAdmin |  | auto | Help tickets (read, reply by email, resolve, delete) |
| POST | `/resolveMessage` | Admin, Mini Admin | ensureAdminOrMiniAdmin |  | auto | Help tickets (read, reply by email, resolve, delete) |
| GET | `/helpHistory` | Admin, Mini Admin | ensureAdminOrMiniAdmin |  |  | Help tickets (read, reply by email, resolve, delete) |
| POST | `/reopenThread` | Admin, Mini Admin | ensureAdminOrMiniAdmin |  | auto | Help tickets (read, reply by email, resolve, delete) |
| POST | `/deleteThread` | Admin, Mini Admin | ensureAdminOrMiniAdmin |  | auto | Help tickets (read, reply by email, resolve, delete) |
| POST | `/tempDeleteMessage` | Admin, Mini Admin | ensureAdminOrMiniAdmin |  | auto | Help tickets (read, reply by email, resolve, delete) |
| POST | `/bulkDeleteMessages` | Admin, Mini Admin | ensureAdminOrMiniAdmin |  | auto | Help tickets (read, reply by email, resolve, delete) |
| POST | `/restoreMessage` | Admin | ensureAdmin |  | auto | Help tickets (read, reply by email, resolve, delete) |
| POST | `/permanentDeleteMessage` | Admin | ensureAdmin | yes | ticket.permanent_delete | Help tickets (read, reply by email, resolve, delete) |
| GET | `/billing-rules` | Admin | ensureAdmin |  |  | Billing rules: plans, prices by country, add-ons, cycles, free trial |
| GET | `/servicePricing` | Admin | ensureAdmin |  |  | Billing rules: plans, prices by country, add-ons, cycles, free trial |
| POST | `/pricing/addons` | Admin | ensureAdmin |  | auto | Billing rules: plans, prices by country, add-ons, cycles, free trial |
| POST | `/pricing/terms` | Admin | ensureAdmin |  | auto | Billing rules: plans, prices by country, add-ons, cycles, free trial |
| GET | `/pricing/plans/:planId(\d+)/edit` | Admin | ensureAdmin |  |  | Billing rules: plans, prices by country, add-ons, cycles, free trial |
| POST | `/pricing/plans/:planId(\d+)` | Admin | ensureAdmin |  | auto | Billing rules: plans, prices by country, add-ons, cycles, free trial |
| GET | `/pricing/regions/new` | Admin | ensureAdmin |  |  | Billing rules: plans, prices by country, add-ons, cycles, free trial |
| GET | `/pricing/regions/:regionId(\d+)/edit` | Admin | ensureAdmin |  |  | Billing rules: plans, prices by country, add-ons, cycles, free trial |
| POST | `/pricing/regions` | Admin | ensureAdmin |  | auto | Billing rules: plans, prices by country, add-ons, cycles, free trial |
| POST | `/pricing/regions/:regionId(\d+)` | Admin | ensureAdmin |  | auto | Billing rules: plans, prices by country, add-ons, cycles, free trial |
| POST | `/pricing/regions/:regionId(\d+)/delete` | Admin | ensureAdmin |  | auto | Billing rules: plans, prices by country, add-ons, cycles, free trial |
| POST | `/updatePlatformFeeSettings` | Admin | ensureAdmin | yes | payments.platform_fee | Payment settings: platform fee, gateway, Paystack / Stripe live or test |
| POST | `/updatePaymentProviderSettings` | Admin | ensureAdmin | yes | payments.provider | Payment settings: platform fee, gateway, Paystack / Stripe live or test |
| POST | `/updatePaystackSettings` | Admin | ensureAdmin | yes | payments.paystack_mode | Payment settings: platform fee, gateway, Paystack / Stripe live or test |
| POST | `/updateStripeSettings` | Admin | ensureAdmin | yes | payments.stripe_mode | Payment settings: platform fee, gateway, Paystack / Stripe live or test |
| GET | `/data-export` | Admin | ensureAdmin |  |  | The old Data Export address: lands on Export a school's data |
| GET | `/school-export` | Admin | ensureAdmin | yes |  | Export a school's data: the page |
| POST | `/school-export` | Admin | ensureAdmin | yes | school_export.start | Starts one school's export (background job) |
| POST | `/school-export/hub` | Admin | ensureAdmin | yes | school_export.start_hub | One export per school of a hub |
| GET | `/school-export/:id(\d+)/status.json` | Admin | ensureAdmin | yes |  | Progress of an export |
| POST | `/school-export/:id(\d+)/cancel` | Admin | ensureAdmin | yes | school_export.cancel | Cancels a queued or running export |
| POST | `/school-export/:id(\d+)/delete` | Admin | ensureAdmin | yes | school_export.delete | Deletes a finished export and its stored file |
| GET | `/school-export/:id(\d+)/download` | Admin | ensureAdmin | yes | school_export.download | A five-minute link to the archive, for the admin who started it only |
| GET | `/hubs` | Admin, Mini Admin | ensureAdminOrMiniAdmin |  |  | Organizations list (schools and hubs) |
| GET | `/organizations/:organizationId(\d+)` | Admin, Mini Admin | ensureAdminOrMiniAdmin |  |  | A school's details panel |
| GET | `/organizations/:organizationId(\d+)/documents/:n([12])` | Admin, Mini Admin | ensureAdminOrMiniAdmin |  | school.open_document | Opens a school's sign-up document (signed link) |
| GET | `/organizations/:organizationId(\d+)/pricing` | Admin | ensureAdmin |  |  | One school's own price, cancellation, user licenses |
| POST | `/organizations/:organizationId(\d+)/pricing` | Admin | ensureAdmin |  | school.price | One school's own price, cancellation, user licenses |
| POST | `/organizations/:organizationId(\d+)/cancel-subscription` | Admin | ensureAdmin |  | school.cancel_subscription | One school's own price, cancellation, user licenses |
| POST | `/organizations/:organizationId(\d+)/undo-cancellation` | Admin | ensureAdmin |  | school.undo_cancellation | One school's own price, cancellation, user licenses |
| GET | `/api-requests` | Admin | ensureAdmin |  |  | API allowance requests: approve with a monthly price, decline, reset |
| GET | `/api-requests/count.json` | Admin | ensureAdmin |  |  | API allowance requests: approve with a monthly price, decline, reset |
| GET | `/api-requests/:id(\d+)/grant` | Admin | ensureAdmin |  |  | API allowance requests: approve with a monthly price, decline, reset |
| GET | `/api-requests/:id(\d+)/decline` | Admin | ensureAdmin |  |  | API allowance requests: approve with a monthly price, decline, reset |
| POST | `/api-requests/:id(\d+)/grant` | Admin | ensureAdmin |  | api.grant | API allowance requests: approve with a monthly price, decline, reset |
| POST | `/api-requests/:id(\d+)/decline` | Admin | ensureAdmin |  | api.decline | API allowance requests: approve with a monthly price, decline, reset |
| POST | `/api-requests/allowances/:orgId(\d+)/reset` | Admin | ensureAdmin |  | api.reset | API allowance requests: approve with a monthly price, decline, reset |
| GET | `/hubs/create` | Admin | ensureAdmin |  |  | Hub create / edit / schools list |
| POST | `/hubs/create` | Admin | ensureAdmin |  | auto | Hub create / edit / schools list |
| GET | `/hubs/:hubId(\d+)/edit` | Admin | ensureAdmin |  |  | Hub create / edit / schools list |
| GET | `/hubs/:hubId(\d+)/password` | Admin | ensureAdmin |  |  | Hub create / edit / schools list |
| GET | `/hubs/:hubId(\d+)/organizations/:organizationId(\d+)/licenses` | Admin | ensureAdmin |  |  | Hub billing: contract, card link, charges, holds, people, add-on catalog, school plans |
| GET | `/hubs/:hubId(\d+)/organizations/:organizationId(\d+)/plan` | Admin | ensureAdmin |  |  | Hub billing: contract, card link, charges, holds, people, add-on catalog, school plans |
| POST | `/hubs/:hubId(\d+)/organizations/:organizationId(\d+)/plan` | Admin | ensureAdmin |  | auto | Hub billing: contract, card link, charges, holds, people, add-on catalog, school plans |
| POST | `/hubs/:hubId/edit` | Admin | ensureAdmin |  | auto | Hub create / edit / schools list |
| POST | `/hubs/hold` | Admin | ensureAdmin |  | hub.hold | Hub hold / resume / delete / restore / remove for good |
| POST | `/hubs/resume` | Admin | ensureAdmin |  | hub.resume | Hub hold / resume / delete / restore / remove for good |
| POST | `/hubs/delete` | Admin | ensureAdmin | yes | hub.delete | Hub hold / resume / delete / restore / remove for good |
| POST | `/hubs/restore` | Admin | ensureAdmin |  | hub.restore | Hub hold / resume / delete / restore / remove for good |
| POST | `/hubs/permanently-delete` | Admin | ensureAdmin | yes | hub.permanent_delete | Hub hold / resume / delete / restore / remove for good |
| POST | `/permanentlyDelete/bulk` | Admin | ensureAdmin | yes | school.permanent_delete_bulk | Removes already-deleted schools for good, with their files |
| POST | `/hubs/permanently-delete/bulk` | Admin | ensureAdmin | yes | hub.permanent_delete_bulk | Hub hold / resume / delete / restore / remove for good |
| POST | `/permanentDeleteMessage/bulk` | Admin | ensureAdmin | yes | ticket.permanent_delete_bulk | Help tickets (read, reply by email, resolve, delete) |
| GET | `/hubs/:hubId/organizations` | Admin | ensureAdmin |  |  | Hub create / edit / schools list |
| GET | `/hubs/add-ons` | Admin | ensureAdmin |  |  | Hub billing: contract, card link, charges, holds, people, add-on catalog, school plans |
| GET | `/hubs/add-ons/new` | Admin | ensureAdmin |  |  | Hub billing: contract, card link, charges, holds, people, add-on catalog, school plans |
| GET | `/hubs/add-ons/:addonId(\d+)/edit` | Admin | ensureAdmin |  |  | Hub billing: contract, card link, charges, holds, people, add-on catalog, school plans |
| POST | `/hubs/add-ons` | Admin | ensureAdmin |  | auto | Hub billing: contract, card link, charges, holds, people, add-on catalog, school plans |
| POST | `/hubs/add-ons/:addonId(\d+)` | Admin | ensureAdmin |  | auto | Hub billing: contract, card link, charges, holds, people, add-on catalog, school plans |
| POST | `/hubs/add-ons/:addonId(\d+)/toggle` | Admin | ensureAdmin |  | auto | Hub billing: contract, card link, charges, holds, people, add-on catalog, school plans |
| GET | `/hubs/:hubId(\d+)/billing` | Admin | ensureAdmin |  |  | Hub billing: contract, card link, charges, holds, people, add-on catalog, school plans |
| POST | `/hubs/:hubId(\d+)/billing` | Admin | ensureAdmin |  | auto | Hub billing: contract, card link, charges, holds, people, add-on catalog, school plans |
| GET | `/hubs/:hubId(\d+)/billing/plan` | Admin | ensureAdmin |  |  | Hub billing: contract, card link, charges, holds, people, add-on catalog, school plans |
| GET | `/hubs/:hubId(\d+)/billing/invoices/:invoiceId([A-Za-z0-9_]+)/pdf` | Admin | ensureAdmin |  | hub.invoice_pdf | Hub billing: contract, card link, charges, holds, people, add-on catalog, school plans |
| GET | `/hubs/:hubId(\d+)/billing/charges/new` | Admin | ensureAdmin |  |  | Hub billing: contract, card link, charges, holds, people, add-on catalog, school plans |
| GET | `/hubs/:hubId(\d+)/billing/hold` | Admin | ensureAdmin |  |  | Hub billing: contract, card link, charges, holds, people, add-on catalog, school plans |
| GET | `/hubs/:hubId(\d+)/billing/end` | Admin | ensureAdmin |  |  | Hub billing: contract, card link, charges, holds, people, add-on catalog, school plans |
| GET | `/hubs/:hubId(\d+)/people/new` | Admin | ensureAdmin |  |  | Hub billing: contract, card link, charges, holds, people, add-on catalog, school plans |
| POST | `/hubs/:hubId(\d+)/billing/send-link` | Admin | ensureAdmin |  | auto | Hub billing: contract, card link, charges, holds, people, add-on catalog, school plans |
| POST | `/hubs/:hubId(\d+)/billing/new-link` | Admin | ensureAdmin |  | auto | Hub billing: contract, card link, charges, holds, people, add-on catalog, school plans |
| POST | `/hubs/:hubId(\d+)/billing/sync` | Admin | ensureAdmin |  | auto | Hub billing: contract, card link, charges, holds, people, add-on catalog, school plans |
| POST | `/hubs/:hubId(\d+)/billing/charges` | Admin | ensureAdmin |  | auto | Hub billing: contract, card link, charges, holds, people, add-on catalog, school plans |
| POST | `/hubs/:hubId(\d+)/billing/charges/:chargeId(\d+)/remove` | Admin | ensureAdmin |  | auto | Hub billing: contract, card link, charges, holds, people, add-on catalog, school plans |
| POST | `/hubs/:hubId(\d+)/billing/hold` | Admin | ensureAdmin |  | auto | Hub billing: contract, card link, charges, holds, people, add-on catalog, school plans |
| POST | `/hubs/:hubId(\d+)/billing/resume` | Admin | ensureAdmin |  | auto | Hub billing: contract, card link, charges, holds, people, add-on catalog, school plans |
| POST | `/hubs/:hubId(\d+)/billing/cancel-hold` | Admin | ensureAdmin |  | auto | Hub billing: contract, card link, charges, holds, people, add-on catalog, school plans |
| POST | `/hubs/:hubId(\d+)/billing/end` | Admin | ensureAdmin |  | auto | Hub billing: contract, card link, charges, holds, people, add-on catalog, school plans |
| POST | `/hubs/:hubId(\d+)/billing/restart` | Admin | ensureAdmin |  | auto | Hub billing: contract, card link, charges, holds, people, add-on catalog, school plans |
| POST | `/hubs/:hubId(\d+)/people` | Admin | ensureAdmin |  | auto | Hub billing: contract, card link, charges, holds, people, add-on catalog, school plans |
| POST | `/hubs/:hubId(\d+)/people/:hubUserId(\d+)/invite` | Admin | ensureAdmin |  | auto | Hub billing: contract, card link, charges, holds, people, add-on catalog, school plans |
| POST | `/hubs/:hubId/send-reset` | Admin | ensureAdmin |  | hub.send_reset | Sets a hub owner's password / emails a reset link |
| POST | `/organizations/:organizationId(\d+)/licenses` | Admin | ensureAdmin |  | school.licenses | One school's own price, cancellation, user licenses |
| POST | `/hubs/:hubId/set-password` | Admin | ensureAdmin | yes | hub.set_password | Sets a hub owner's password / emails a reset link |
| GET | `/hub/:hubId` | Admin | ensureAdmin, ensureHubSwitchPasswordVerified |  | hub.open | Opens a hub as its owner (session switch) |
| GET | `/exit-hub` | Admin, Mini Admin, Internal Worker | (map only) |  |  | Leaves the hub view |
| GET | `/audit-log.json` | Admin | ensureAdmin | yes |  | The admin audit trail (JSON) |

## Tests

- `tests/adminGating.test.js` (no server): every address has a map line and the reverse; money, accounts, deletes and exports are Admin only; Mini Admin and
  Internal Worker reach exactly the pinned list; the route's own guard and the map agree for Admin, Mini Admin, Internal Worker, Manager, Teacher, the
  school's own account, a hub person and a visitor; the gate sits after sign-in and before every route; the three standalone routers keep their locks in
  order; nothing else mounts under `/admin`; same-host, ids, links and download names.
- `tests/adminSecurity.test.js` (needs the local copy, `ADMIN_SEC_BASE`): every kind of account against 30 sensitive addresses; forged requests (other site,
  subdomain, null origin, no origin); bad ids and lists; the password step and where it returns; school switching and grants; admin-account protections
  (self, school staff, last Admin); the quiet-spell sign-out; typed text and links; SQL probes; a scan of every admin page for secrets and stacks; the audit trail;
  permanent deletes; the donation picture; Mini Admin and Internal Worker limits; Shards, Backups and the Migration queue.
