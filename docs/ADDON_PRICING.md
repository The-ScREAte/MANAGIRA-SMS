# Pricing every product (audit of 2026-12-08; page renamed Billing rules the same week)

One list decides what can be priced: `hubBilling.INTEGRATIONS` (`utils/hubBilling.js`). Admin › Billing rules
(Schools and Hubs tabs), a school's own prices (Admin › Organizations › Pricing), a hub's contract, both
bills (`orgPricing.schoolBill`, `hubBilling.computeBill`, charged through `schoolChargeUsd`) and the
school's Billing card all read it. An entry says its `key`, `label`, how it is "on" (`columns` of
`organizations`, or `sql`), the `seat` it can be priced by, the default `unit` (`school` or `seat`), `where`
it is switched on and a one-line `help` (the admin's tooltip). The standard prices are the app setting
`addon_prices` (`schools` and `hubs`), a school's own are `organizations.custom_addon_prices`, a hub's are in
`hub_billing.integration_fees`. A product nobody has priced is free: it adds 0 to every bill
(`tests/addonCatalog.test.js` proves it, on a real school's renewal amount too).

Where a plan includes a product (`planCatalog` `addon`), schools on it pay nothing for it and Admin › Billing rules
says "Free in plans".

## What exists

| Product or capability | Where it is switched on | Priced today | Seat | Verdict |
| --- | --- | --- | --- | --- |
| Mira AI assistant | Products › Mira (`mira_activated`) | Yes, `mira` | each staff member given Use Mira | Add-on (free trial first) |
| Mira skills | Part of Mira (feature `mira_skills`) | With Mira | - | Part of Mira |
| Student portal | Products (`student_portal_activated`) | Yes, `student_portal` | student who can sign in | Add-on; included in every plan |
| Parent portal | Products (`parent_portal_activated`, else the plan) | Yes, `parent_portal` | parent who can sign in | Add-on; included in every plan |
| Transportation | Products (`transportation_activated`) | Yes, `transportation` | student on a bus route | Add-on |
| Text messages | Integrations: Twilio, Arkesel, Africa's Talking (`sms_*_activated`) | Yes, `sms` (one charge however many providers) | student enrolled | Add-on |
| WhatsApp | Integrations (`whatsapp_activated`) | Yes, `whatsapp` | student enrolled | Add-on |
| Google Classroom | Integrations (`google_classroom_activated`) | Yes, `google_classroom` | student enrolled | Add-on |
| Bigger API allowance | Granted per school in Admin › API requests (`api_allowances.monthly_price`) | Standard price in Billing rules › Products (`api_allowance_price`, optionally by country): where a grant starts. Each grant's own price is what the bill adds | - | Priced per grant; standard starting price on Billing rules |
| Hub: students, employees, users, base fee, extra schools, extra user licenses | The hub's contract | Yes, on the hub | - | Hub contract |
| Hub: extra products (training and the like) | Admin › Billing rules › Hubs › Extra products (`hub_billing_addons`) | Yes, manual charges for hubs | - | Hubs only |
| Online payments service fee (PayGira) | Finance › Settings | Its own setting | - | Left alone |
| Carpools | Transportation › Settings (`carpool_settings.mode`, feature `transport_carpools`) | No: part of Transportation today | - | Needs owner decision |
| Data migration sandbox | Granted by Managira (`migration_jobs.allowed`) | No | - | Needs owner decision |
| Single sign-on, sign-in rules, two-step sign-in | Settings (`sso_connections`, `tenant_settings`) | No | - | Core in `planCatalog` (free in every plan) |
| Calendar sync (Google, Outlook), iCal | The person's calendar (`calendar_connections`) | No | - | Core |
| Weekly briefing email, alerts, emails | Settings, Class settings | No | - | Core |
| Class discussions, lesson plans, class agenda, deadlines | Class settings | No | - | Core |
| Report cards, transcripts, templates, merit sheets, online tests, Testing Room, analytics, Report Builder (incl. state files), website and online admission, Docs and sheets, priority support, PayGira | The plan (`planCatalog.PLAN`, ticked per plan in Admin › Billing rules) | In the plan's price | - | Plan features, not add-ons |
| Driver's Google Maps, Apple Maps, Waze | Built into the driver's page | No | - | Free, built in |

Every card on Management › Products & integrations (Student portal, Parent portal, Mira, Transportation,
Google Classroom, Twilio, Arkesel, Africa's Talking, WhatsApp) is already in the list, so each can be priced
per school or per seat for schools and hubs. Nothing else in the app is a separately switched, separately
connected product that is outside the plan ladder and the core, so no new product was invented.

## Needs owner decision

1. Carpools. It is a switch of its own inside Transportation (families, or the school approves). Recommend
   keeping it inside the Transportation price (it needs Transportation on, and carpools take students off
   buses). If it should cost extra, add one entry to `INTEGRATIONS`:
   `{ key: 'carpools', label: 'Carpools', sql: (o) => "EXISTS (SELECT 1 FROM carpool_settings cs WHERE cs.organization_id = o.organization_id AND cs.mode <> 'off')", seat: 'enrolled', unit: 'school', where: 'Transportation › Settings', help: '...' }`.
   It appears at 0 on every page and bill until priced; read `carpool_settings` only after `schemaHas`.
2. Data migration. A service Managira runs for a school, normally a one-time fee, not a monthly add-on.
   Recommend a one-time charge (hubs already have "Extra products"; single schools have no equivalent).
3. Bigger API allowance: its standard price is now typed in Billing rules (Products, last row) and pre-fills the grant
   form; each grant still has its own monthly price, which is what is billed. Nothing about billing changed.
4. One-off or manual extra charges for a single school (training, setup) do not exist; hubs have Extra
   products. Recommend adding the same list for schools only if the owner wants to bill that way.

## Adding a product later

Add one entry to `INTEGRATIONS` (and, if a plan includes it, `addon` on its `planCatalog.PLAN` item). Admin
Pricing, the school and hub price pages, the bills and the Billing card pick it up; set its price in Admin ›
Pricing when decided. Nothing in a bill changes before that. A new column or table goes in a repeat-safe
migration, read through `to_jsonb` or `schemaHas` so the code runs before it, and a new table is classified in
`utils/shards/schoolTables.js`.

## Prices by country (Billing rules)

The United States is the main price. In Billing rules › Schools › Products the "Price a month (United States)"
input is the standard price (`addon_prices.schools`), and it is what every school pays unless its own country has
a price of its own: that includes a school in a country with a price list that has no price for the product, a
school in a country with no list at all (the default list is the United States, where `getRegionForCountry` falls),
and a school with no country. Opening a product shows "Price in each country": the United States first as a
read-only "Main" line that follows the input above, then the other price lists A to Z with how many countries they
cover and which ones. Their price is optional (`addon_prices_by_region`; see AGENTS.md): empty uses the United
States price (the placeholder shows it, "US $10.00"), 0 makes the product free there.

Precedence for a single school: its own price (Admin › Organizations › Pricing), then its country's list price,
then the United States (standard) price. A plan that includes the product still makes it free, and hubs are never
priced by country (a hub's price is its own contract, starting from the Hubs tab).

Currency and units: every price in the app is US dollars, a month (plan prices are per term or per month as the
list says, add-ons are always a month). There is no per-country currency field; a country's price list only
changes the dollar amount. How a product is charged (per school or per seat) is the standard row's.

The default list has no price input of its own. A price it carried for itself before the United States became the
main price still applies until the page is saved, when it becomes the main price and lists that were paying the
old standard price keep it, so no bill moves (`orgPricing.mainPrices`, `pinLegacyDefault`).

A single save writes the main prices, the other countries' prices and the API allowance price together or not at
all. Before `2027-03-09_app_settings_value_text.sql` has run, a setting holds 255 characters and a few country
prices overflow it (the page then says so and saves nothing).

Where else the standard price is read: the school's Billing card and its renewal charge (`schoolBill`,
`schoolChargeUsd`), the school price panel in Admin › Organizations (shows "Standard" with "(country list)" where a
list has its own price) and the starting price of an API allowance grant (`apiAllowanceStartingPrice`: its country's
price, else the main one) all go through the country-aware helpers; hubs read `loadIntegrationPrices` and never
a country.
