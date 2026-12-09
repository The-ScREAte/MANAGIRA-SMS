# Admin cleanup (2026-12-08)

What was removed from the Admin area as dead or duplicated, with the evidence that nothing used it, and what was kept on purpose.
Every group is one commit (`Admin cleanup: ...`), so each can be reverted alone. Method: every name was searched
across `views`, `public/js`, `public/css`, `routes`, `controllers`, `utils`, `jobs`, `middleware`, `server.js`, `tests` (the whole repo
except `node_modules`, `.git` and `docs`); ESLint `no-unused-vars` / `no-undef` ran over every admin controller, route,
admin-only util and every inline `<script>` of `views/admin/**` (temporary config, not added to the project).

## Removed

### 1. `public/css/admin.css` (whole file) and its nine `<link>` tags
- Held 21 `--admin-*` variables, the `.admin-btn*`, `.admin-card*`, `.admin-table`, `.admin-badge*`, `.admin-form-group/-label/-input/-select/-textarea`
  rules and the `admin-spin` keyframes. No variable is read by any file (`var(--admin-...)` appears nowhere), and no view, script or
  controller prints an `admin-btn`, `admin-card`, `admin-table`, `admin-badge`, `admin-input` ... class. The only other mentions were the
  shell's own alias rules (also removed, below).
- Links removed from: `adminAnnouncements`, `adminFeedback`, `dashboard`, `emailSuppressions`, `feedbackRequestForm`,
  `feedbackRequestResults`, `helpMessages`, `manageEmployment`, `superDashboard`.

### 2. Legacy rules in `adminHubs.css`, `adminPricing.css`, `adminShell.css`
Removed because the class is in no view, script, controller or other stylesheet (dynamic names such as `ah-pill--...`, `ap-sub-...`,
`sh-result--...`, `ahb-...` were checked by prefix and kept):
- adminHubs.css (115 selectors): `.ah-crumbs`, `.ah-head*`, `.ah-btn--soft/--danger/--block`, `.ah-kpis`, `.ah-kpi` (the box, label, value, note, `--green`),
  `.ah-card__bar/__title/__head`, `.ah-search`, `.ah-scroll`, `.ah-num`, `.ah-actions-cell`, `.ah-cap*`, `.ah-status*`, `.ah-empty*`, `.ah-hint`,
  `.ah--narrow`, `.ah-pad`, `.ah-section*`, `.ah-muted`, `.ah-subhead`, `.ah-sub--warn`, `.ah-form*`, `.ah-stack`, `.ah-bill*`, `.ah-alert*`,
  `.ah-layout*`, `.ah-more*`, `.ah-pop`, `.ah-addcharge`, `.ah-hold`, `.ah-terms`, `.ah-off`, `.ah-row--muted`, `.ah-foot-note`, `.ah-col-ints`
  and the media queries that only held those.
- adminPricing.css: `.ap-keys`, `.ap-tags`, `.ap-tag`, `.ap-card__head`, `a.ap-tab`, `.ap-card .ah-card__title .ah-bill`.
- adminShell.css (100 selectors): the aliases that mapped those same names (and `.admin-*`, `.ap-tabs/.ap-tab`) onto the shell, and the dead
  page wrappers `.announcements-shell`, `.feedback-admin-page`, `.donations-container`, `.oc-page`, `.profile-page`, `.sup-page`, `.stats-grid`,
  `.orgs-container`, `.dashboard-actions`.
- A header comment in adminHubs.css named `views/admin/hubs.ejs`, which does not exist; it now names the views that load the file.
- `docs/ADMIN_SHELL.md` and the Admin bullet in `AGENTS.md` list which legacy names are left.

### 3. Dead rules inside views
- `views/admin/superDashboard.ejs`: `.btn-action`, `.btn-restore`, `.btn-delete`, `.bulk-toolbar .btn-bulk-delete` (+ `[disabled]`): no markup uses these classes (the page uses `btn-inline`).
- `views/partials/adminHeader.ejs`: `.admin-header-link` (three rules): the menu is `admin-menu__link` now.
- `views/admin/adminAnnouncements.ejs`: `.announcement-form` (selector of a form that no longer exists; `.campaign-form-grid` kept).
- `public/js/mgActions.js`: `admin-createPromo.1` (both copies, the confirm text and the handler): `views/admin/createPromo.ejs` was removed with the promo move; no `data-on...="admin-createPromo.1"` exists.
- `views/admin/helpHistory.ejs`: unused `const sender` in `confirmReopen`.

### 4. Five copies of the shell's danger-submit rule
`body.admin-area button[type="submit"].ad-btn--danger { ... !important }` (+ `:hover`) is in `adminShell.css`; it was repeated in
`editAdminUser.ejs`, `manageDonations.ejs`, `manageEmployment.ejs`, `adminShards.css`, `adminPlatform.css`.

### 5. Dead code in controllers and routes
- `adminController.ensureAdmin` (route file uses `middleware/authMiddleware`'s; `adminController.ensureAdmin` is referenced nowhere).
- `adminController.computeTierMonthlyPrice`, `STANDARD_CYCLE_MONTHS`, unused `require("nodemailer")` and `require("fs")`, and the empty "Dynamic Pricing v2 (Beta)" banner comments (no code under them).
- `routes/adminRoute.js`: six "// ...removed error log for clean background operation..." placeholders; the second `require('../controllers/hubBillingController')` (`hubForms` and `hubBilling` were the same module).
- Render values no view reads: `nodeEnv`, `baseDomain` (dashboard), `adminsById` (superSettings; the map was built for nothing), `currentUserId`, `currentAccountType` (orgChart), `extrasTotal`, `hasSub` and `addons` (hubBilling page; `listAddons` is no longer queried for it), `loginUrl` (hubPassword form), `standardPrice` (api requests page: one query less), `renderReady` (shards index).
  The same keys are still passed to `hubPlan.ejs` (it needs `extrasTotal` and `hasSub`).

### 6. Duplicated helper
`panelOnly`, `panelMissing` and the "signed-in admin's name" were written three or four times. They are now `utils/adminPanel.js` and used by
`hubBillingController`, `apiAllowanceAdminController` and `adminController`.

## Kept on purpose

- **Redirect-only routes** `/admin/servicePricing`, `/admin/create-promo` (GET), `/admin/hubs/add-ons`: the owner asked to keep them for bookmarks. Checked in the browser (302 to Billing rules with `?tab=` kept).
- **Every other admin route**: each of the 200 routes in `adminRoute.js` (and the shards, backups, migration routers) has a link, form, script or redirect that reaches it; none is a duplicate path. Webhook, job and payment code was not touched.
- **`ad-*` shell classes with no markup today** (`ad-menu*`, `ad-loading`, `ad-spinner`, `ad-skeleton`, `ad-toast*`, `ad-grid--3`, `ad-form-grid--2`, `ad-table-wrap--sticky`): they are the documented vocabulary of the shell (`docs/ADMIN_SHELL.md`) and other admin pages are being moved onto it in parallel branches.
- **Per-view one-line formatters** (`_date`, `_num`, `_m`, `_time` ...): same names but different outputs (UTC or not, `''` or `—`, with or without seconds). Merging them would change what is printed.
- **`escapeHtml`/`esc`/`formatDate` in the inline scripts of several views** and `money`/`num` in `adminHubs.js` / `adminPricing.js`: each copy lives in its own closure with slightly different rules; sharing them needs a new script include on every page.
- **Unused exports in billing modules** (`utils/hubBilling.js`: `MIRA_SEATS_SQL`, `CHARGE_KINDS`, `loadUsage`, `loadCharges`, `recordInvoice`, `emailBilling`; `utils/orgPricing.js`: `normalizeFreeStudents`, `saveStandardAddonPrices`, `API_ALLOWANCE`, `productKeys`, `schoolUsage`; `utils/apiAllowance.js`: `ensureApiAllowanceSchema`, `getAllowance`): money code, left alone. Each is also used inside its own file or has no caller; deleting an export removes nothing that runs.
- **Rest destructuring that drops a field on purpose** (`const { hub_password, reset_password_token, ...hub }` in `adminController` and `hubBillingController`; `view_count`, `last_seen_at`, `dismissed_at` in `utils/loginAds.js`): ESLint reports them as unused, they keep secrets out of the page.
- **`views/admin/helpHistory.ejs` and `helpMessages.ejs`** repeat about 20 lines of ticket CSS and a `toggleDetails` function (also in `superDashboard.ejs`). Left: one shared file would add a stylesheet and a script to three pages for a few lines.
- **`docs/routes-without-*.md|txt`** (four snapshots of 372 routes dated 2026-10-23, one a UTF-16 copy of the other): no script in `scripts/` generates them and nothing reads them, so they were neither regenerated nor deleted. They are out of date (the app has more routes and some listed admin addresses are redirects now); the owner can delete them.

## Not done (needs a file another agent owns, or a product decision)

- `adminPricingController.js` still has its own `panelOnly`, `panelMissing` and `actorOf`; swap them for `utils/adminPanel.js` (`panelOnly`, `panelMissing`, `adminName`). Also unused there: `round2` (line 36) and the render values `features`, `catalog`, `countriesByContinent`, `stripeKeys` (billingRules) and `unitOf` (schoolPricing).
- **Subscription Cancellation as a filter of Organizations**: the page is the same list as Organizations restricted to schools with `scheduled_hold_date` or `hold_by` in `CANCELLED_HOLDS`, and its two Undo forms post the same routes as the Organizations menu. Merging it means a filter in `organizationsGet` (adminPricingController) and changing `back=holds` in `schoolUndoCancelPost`, plus the menu item and page-finder/SPA lists; left for the agent that owns that file.
- The drawer forms (`?drawer=1`) are rendered without the shell, so `/admin/pricing/regions/new?drawer=1` opened by itself at 390px scrolls sideways (544px). It does the same on the code before this cleanup, and nobody opens it outside the side panel.

## Tests

Before and after each group: `billingRules`, `adminEmailCampaignSchedules`, `orgPricing`, `hubBilling`, `shards`, `sandboxShard`, `security`, `securityHardening`,
`a11yBasics`, `spaCoverage`, `phoneScale`, `roleMenuAccess`, `embeddedForms`, `workspaceAccess`, `addonCatalog`, `apiAccess`, `paymentMethodSecurity`, `sessionRole`
(170 tests, all passing before and after; no test needed changing and the route guard fixture `tests/fixtures/adminRouteGuards.json` is unchanged because no route was removed). A wider run (plus `familyBilling`, `recurringPaystackBilling`, `emailQuality`, `scaleOut`, `memorySafety`: 279 tests) has 3 failures, all in `familyBilling` (automatic payments), which fail identically on the code before this cleanup.
Browser check on a local copy at 1440 and 390 px: all 49 admin addresses (menu pages, drawer forms, shards, backups, migrations): 200, no console errors, no sideways scroll, plus the four redirects. The only exceptions are the same before and after: `hubs/:id/billing/charges/new?drawer=1` answers 404 while a hub's billing is not live, and the standalone drawer form `pricing/regions/new?drawer=1` scrolls sideways at 390px. Computed styles of every element on 32 pages at both widths were compared with the code before the cleanup: no difference.
