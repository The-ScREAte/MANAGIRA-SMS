# Admin map (audit of 2026-12-08)

Every page of Managira Admin: what it is for, whether it is about money, whether another page repeats it,
and what was done. Guards are the ones in `routes/adminRoute.js`: `ensureAdmin` is the Admin account type
only, `ensureAdminOrMiniAdmin` also Mini Admin, `ensureAdminOrInternal` also Internal Worker. Shards,
Migration queue and Backups are separate routers with their own guards and were not touched.

The menu is `views/partials/adminHeader.ejs`. Addresses listed as "moved" keep working: the old address
redirects to the new one (a GET redirect keeps `?tab=`).

## Money pages

| Page | Address | Guard | What it does | Duplicated by | Decision |
| --- | --- | --- | --- | --- | --- |
| Pricing, now **Billing rules** | `/admin/servicePricing`, now `/admin/billing-rules` | Admin | Plans, price lists by country, add-on prices (Products), billing cycles, free trial, hub add-on prices and extra products, payment settings (gateway, platform fee, Stripe and Paystack mode) | Hub add-on prices are also on each hub's Billing page (that is the hub's own, by design) | Renamed; the one place for standard money rules; old address redirects |
| Discounts (promo codes) | `/admin/create-promo` | Admin | Make and delete promo codes (`promo_codes`: code, percent off, expiry) | None; but it is a billing rule living on its own page with its own look | Moved into Billing rules as the **Discounts** tab; the page and its view are removed; the address redirects |
| API requests | `/admin/api-requests` | Admin | Approve or decline a school's request for a bigger API allowance; each grant sets a monthly price that goes on that school's bill (`api_allowances.monthly_price`, `jobs/recurringStripeBilling.js` through `apiAllowance.monthlyAddonUsd`) | Billing rules listed the product as a "set elsewhere" link row | Stays (approving is a task, not a rule); the **standard price** is now typed in Billing rules (Products) and pre-fills the grant; a grant can still differ per school |
| Organizations | `/admin/hubs` | Admin / Mini Admin | Single schools and hubs, open, hold, delete, licenses, a school's own price (panel), cancel subscription | Subscription Cancellation lists a slice of it | Stays; its "Price" panel is that school's own price (kept), now linking to Billing rules for the standard |
| A school's price | `/admin/organizations/:id/pricing` (panel) | Admin | One school's own monthly price, discount, add-on prices and free students | none | Kept (the owner wants to see and set pricing on each organization); standard wording |
| Hub billing | `/admin/hubs/:id/billing` (+ forms) | Admin | One hub's contract, bills, charges, hold, end, people | none | Kept untouched (payments); tab of the hub header |
| Subscription Cancellation | `/admin/scheduled-holds` | Admin | Schools whose subscription ends on a day, and schools on hold because it ended; undo | The cancel and undo actions are in Organizations' menu (same POSTs) | Kept, grouped under Billing in the menu. It is a work list (ending soon / ended), not a rule |
| Data export | `/admin/data-export` | Admin | CSV of schools | none | Kept, grouped under Platform |
| Hub extra products | `/admin/hubs/add-ons...` | Admin | New / edit / hide an extra product hubs can add | The Billing rules Hubs tab lists them | Kept (forms of the Hubs tab); `/admin/hubs/add-ons` still redirects to the Hubs tab |

Nothing here is a payment job. Jobs, webhooks, refunds, autopay and payouts live outside Admin and are
untouched. A school's bill is worked out only in `utils/orgPricing.js`, a hub's in `utils/hubBilling.js`.

## Everything else

| Page | Address | Guard | Money? | Decision |
| --- | --- | --- | --- | --- |
| Dashboard | `/admin` | signed in | no | Kept; its row of buttons repeated the menu (Manage orgs, Shards, Migration queue, Backups): removed, API requests keeps its waiting count |
| Super Admin | `/admin/superDashboard` | Admin | no | Kept (users, permissions, deleted items) |
| Super Admin settings | `/admin/superSettings` | Admin | no | Kept (creates admin credentials); reached from Super Admin |
| Team Org Chart | `/admin/org-chart` | org chart access | no | Kept |
| Employment, Donations | `/admin/employment`, `/admin/donations` | Admin | no | Kept |
| Announcements & Ads, composer, feedback requests | `/admin/announcements...`, `/admin/feedback-requests...` | Admin | no | Kept; the unused "New announcement" form handlers and view were removed |
| App Demo editor | `/admin/app-demo` | Admin | no | Kept |
| Email suppressions | `/admin/email-suppressions` | Admin | no | Kept |
| Help tickets, history, Feedback | `/admin/helpMessages`, `/helpHistory`, `/feedback` | Admin / Mini Admin | no | Kept |
| Profile | `/admin/profile` | Admin / Internal | no | Kept |
| Shards, Migration queue, Backups | `/admin/shards`, `/admin/migrations`, `/admin/backups` | super admin | no | On the shell (`.ad-*`); Shards use `public/css/adminShards.css`, the Migration queue and Backups `public/css/adminPlatform.css` (Admin only: the school-side migration pages keep `migration.css`). Forms, ids, data attributes and confirm steps are unchanged |
| Open a school / hub | `/admin/org/:id`, `/admin/hub/:id`, `/admin/confirm-password`, `/admin/exit-org`, `/admin/exit-hub` | see route | no | Not touched |

## Dead code found and removed

- `adminController.updateFeature` (no route, wrote `features.price_usd`).
- `adminController.newAdminAnnouncementForm`, `createAdminAnnouncement` and `views/admin/adminAnnouncementForm.ejs` (no route).
- `views/admin/createPromo.ejs` and the three promo handlers' redirects to it (now the Discounts tab).

## What changed (the result)

- **Billing rules** (`/admin/billing-rules`) has four tabs: Schools, Hubs, Terms & discounts, Payment settings. `/admin/servicePricing`
  and `/admin/create-promo` redirect to it (the tab is kept).
- Removed: `views/admin/createPromo.ejs`, `views/admin/adminAnnouncementForm.ejs`, `adminController.createPromoPage`,
  `updateFeature`, `newAdminAnnouncementForm`, `createAdminAnnouncement`, and the routes `POST /admin/pricing/cycles` and
  `POST /admin/updateFreeTrialSettings` (replaced by one `POST /admin/pricing/terms`). The dashboard's four buttons that
  repeated the menu are gone.
- Menu: Overview, Schools & billing (Organizations, Billing rules, API requests, Subscription Cancellation), Platform
  (Shards, Migration queue, Backups, Data Export), Communication, Team, Resources. Discounts and the separate "Pricing"
  item are gone; API requests now has a menu item. Guards of every kept route are unchanged (`tests/billingRules.test.js`).

## Findings left alone

- A school's price list is found by its country **code** (`organization_country`, `dynamicPricing.getRegionForCountry`).
  The Billing rules list counts schools by code or name. Every writer in the app saves a code, so they agree
  today; a school saved long ago with a country written out in full would count on the page but bill from the
  default list. Not changed (it would change a bill).
- Price lists have no currency: every figure is US dollars (`base_price_usd`, `per_student_rate_usd`). The
  per-country product prices use the same unit and say so.
- `Subscription Cancellation` could become a filter on Organizations. Left as a page: the cancel and undo
  posts return to it (`back=holds`).
