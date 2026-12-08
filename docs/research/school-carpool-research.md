# School carpool: how other products do it, and what Managira should build

Research date: 2026-12-05. Method: web search and page fetches of vendor pages, app store listings, help centers and a few articles. Nothing here was tested hands-on (no accounts, no demos). Most facts come from the vendors' own marketing, so they are claims, not audited facts. Every claim carries a source number [n] (list at the end). Items I could not verify are marked **UNVERIFIED**.

---

## 0. Summary in one page

1. "Carpool" means three different things in the market, and products mix them up:
   - **Family-organised carpool** (parents share driving): GoKid, Carpool Kids, Kid Hop, Carpool-Q, HiveDrive, CarpoolEzy, KidsPool, Frogtummy, Carpool.School (the matching half), a TeamSnap Assignments tab, shared Google Sheets.
   - **School car-line / dismissal** (the school releases each child to a verified adult at the curb): Pikmykid, SchoolPass (Raptor), PickUp Patrol, Bloomz Dismissal, Schoolhouse Driveline, ConciergePad, Singlewire / School Dismissal Manager. Here "carpool" is only a *label* for a pickup group, not a ride-sharing feature.
   - **Paid or school-run ride service** (vetted drivers, district contract): HopSkipDrive, Zum, Piggyback. A different product (a bus substitute).
2. **Frogtummy is real** [1][2][3][4]: a US charter-school software suite (website, lottery, messaging, attendance, payments, newsletters, sign-ups, carpool). Its carpool is a **neighbour directory on a Google map**: opt-in families drop a pin (an "approximate address is acceptable") and other opted-in families hover to see the contact details the family typed. No seats, schedules, notifications, school approval or safety text were found in its public pages [2][3]. Pricing not published [4].
3. **No SIS I could check has a native parent-carpool feature.** PowerSchool, Infinite Campus, Skyward, Blackbaud and FACTS schools get car-line/carpool dismissal through partners (SchoolPass, PickUp Patrol, Pikmykid) [22][25][21][43]. Alma, Sycamore, ClassReach, SchoolMint, Veracross, Gradelink: **UNVERIFIED** (searches found nothing about them having carpool or car-line modules). Bus-routing vendors (Transfinder, Tyler, Edulog, Bus Boss, Here Comes the Bus): nothing found about carpool or parent-driven rides [46].
4. The two gaps nobody fills well: **(a)** the carpool apps do not talk to the school (the teacher and the front office cannot see who is really picking a child up today), and **(b)** the dismissal systems do not help parents *organise* a carpool (they only record the result). A school information system that already has the roster, the authorised-pickup list, attendance, a bus module and a parent portal is the one place where both halves can meet. That is Managira's opening.
5. Recommended design (details in section 6): **parent-organised, school-enabled, school-visible**, with the school never "owning" the ride. A parent starts a carpool from the child's page, other families on the school roster request to join, the owner approves, the school can require approval or suspend. Exact home addresses are never shown: members share a **meeting point or neighbourhood**. One effective answer per child per ride ("bus / carpool / parent / walking"), so a child can never be on a bus and a carpool for the same ride.

---

## 1. Frogtummy

- **What it is.** Frogtummy Enterprises, Inc.; App Store tagline "Tech for US charter schools"; iOS app is free, lists Lottery, Inbox and Carpool; "not enough ratings to display" [1]. The website sells a subscription suite: website/CMS, lottery and enrollment, messaging, attendance, payments (fees, lunch, store, donations), newsletters, sign-ups, carpool; integrates with Aspire and Skyward Qmlativ; says it serves more than half of Utah charter schools (stated as 65%); price not published (monthly, annual or multi-year, "3 months free" banner) [4]. The domain `frogtummy.io` is just a login page [5]. I found no independent reviews.
- **Carpool feature (what the public pages say)** [2][3]:
  - "Families arrange their own rides online", on a **Google map** instead of "visiting the school for a map or spreadsheets or social media".
  - Only for **enrolled families who opt in** (needs at least one enrolled student); enrolled families are automatically invited.
  - Flow: Dashboard, **Create Carpool Account**, enter carpool information ("an approximate address is acceptable"), **Share Carpool Information: Yes**, Save; a pin appears. Hovering a pin shows the contact details that family typed. Opting out removes the pin and the details.
  - The map shows each family's distance and travel time to school by car, bike or on foot. Parents can add custom notes; the school can post links (bell schedule, pick-up/drop-off procedure). "Schools have low upkeep, since parents arrange their own carpools."
  - **Not described anywhere I could read**: seats, schedules, days, drivers, notifications, live tracking, safety guidance, disclaimers, a role for the school (approval, moderation), data retention. So in practice it is a **directory**, not a scheduler. Whether the real product has more behind the login: **UNVERIFIED** (the page says to request a demo).
  - Weak points visible from the public text: contact details are visible to all opted-in families by hovering a pin (no "accept first" step); the app store privacy label lists name, email and phone as collected [1].

## 2. Product-by-product findings

### 2.1 Family-organised carpool apps

| Product | What it is, how a carpool is made and joined | Notes from sources |
|---|---|---|
| **Carpool.School** (Carpool School Inc.) [6][7][8][9] | Parent-led or school-"verified" communities. Join by invite link from the school or another parent (some open enrollment); phone verified; family profile. After posting a request, nearby families appear on a map and a table sorted by distance. **Nothing is auto-assigned**; connections are mutual; "only connected families can build a schedule together"; then families assign each other as drivers. Messaging (direct, activity groups, private carpool groups). Maps show a **neighbourhood pin, exact address never shown**. Schools can add **Dismissal Management** (one-tap arrival, live queue, digital pickup check, audit trail). | Free for parents; schools pay (organisation community $400 per year, 30-day trial; under 100 families flexible; dismissal is an add-on) [7]. "Not a background-check or driver-vetting service"; blog says it is "a technology platform, not a transportation service" and users accept terms placing responsibility on parents [7][9]. App Store: age 18+ / 17+, collects precise and coarse location; a rating of 3.0 appears in one search snippet while the listing fetched shows none (conflict, UNVERIFIED) [6]. Vendor admits the hard part is getting parents to use it [20]. Seat capacity: not described [8]. |
| **GoKid / GoKid Connect** [10][11][12][13] | Schools (or districts) license GoKid Connect from a roster (CSV or SIS); families get an invitation email and **opt in**; they see nearby opted-in families, message them, send/receive carpool invites, and build recurring or one-off rides with reminders, GPS and live trip tracking, in-app chat. **GoKid does not assign or match** [11]. Used in 14 US states and Canada; Hawaii DOE pilot at 14 schools for 2025-26 supplements bus service [11][12]. | Names, student name and grade visible to opted-in same-school families; emails, phones and addresses "only shared if two families carpool together and create a carpool" [11][13]. Pro app $4.99/month or $49.99/year, free for Connect schools [10]. School fee not published. Reviews (611 ratings, 4.3): setup cumbersome, scrolling schedule with no calendar view, duplicate/incorrect adult and child entries, **recurring changes apply to the whole series**, notes repeat every day, limited support for families not connected through a school [10]. A parent review says an **exact pickup address is required** with no generic option, a privacy problem [20]. Privacy label says no data collected while the website policy describes personal data (inconsistent) [20]. Liability: pilot pages do not address it [11][12]. |
| **Carpool Kids: Family Calendar** (New Wave Coding) [15] | Any number of drivers and riders; scheduling with push/email updates; open routes in Maps; Pro: stats, calendar sync, TeamSnap import. | 4.8 from 9.2K ratings; Pro $2.99 to $24.99. Old reviews (2016, 2018): **one driver per event** is hard when cars and seats vary; one reviewer went back to Google Docs [15]. Not school-integrated. |
| **Kid Hop** (Kidplay Technologies) [14] | Recurring and one-off rides, driving rotation and stats, real-time GPS, notifications, route optimisation, calendar sync, family profiles, chat; "families you trust". | 4.0 from 7 ratings; Premium $4.99/month or $29.99/year. A reviewer could not edit a single instance of a recurring ride (developer says mostly fixed). Location is on only during scheduled rides per a roundup [see 48]. |
| **KidsPool** [16] | US phone sign-up, verified groups, ride matching "based on routine", live route tracking. | $9.99/month or $99.99/year. No ratings. Safety checks behind "verified": UNVERIFIED. |
| **HiveDrive** [17] | "Hives" (groups); parents set up a household, request/accept rides, chat, contact sharing for all members, ride-end notifies parents. | Free, 5.0 from 25 ratings (tiny sample). Collects physical address and photos. |
| **CarpoolEzy** [18] | Organisers form a community and activities with pickup/drop-off schedules; **system assigns members automatically**; handles more than one vehicle's worth of kids; exceptions (holidays, snow days); **dynamic trip passcodes so students are picked up only by the designated driver**; trip workflow (start, board, de-board, complete); live driver location if the driver allows it. | $3.99 to $4.99/month. No reviews. A rare example of a "ride code" idea. |
| **Carpool-Q** [19] | Plain shared schedule: weekly pattern, driver per day, shortage alerts when a day has no driver (10am and 6pm the day before), one-button add or cancel, change whole schedule with 7-day undo, family sharing (children view-only). Invite code reveals only name, days, times; **no home address, no location, no directory, no background checks.** | $1.99 per household per month. The simplest design found, and it deliberately collects the least data. |
| **TeamSnap Assignments tab** [29] | No separate carpool feature (blog posts 2017-2020, may be outdated): a driver creates an assignment for an event with seats and the players they will take; passengers look for open seats and contact the driver; managers can edit anything. | Shows name, players, open seats. No schedule rotation, no approval, no safety. |
| **Google Sheet / Form / SignUpGenius** [20] | Used by many PTA groups. Sheet: gaps visible, anyone with access can edit. Form: two parents can pick the same drive. SignUpGenius: one driver cap per slot. | Article warns a broadly shared sheet is a poor place for children's addresses; calendar sync lags up to a day; same-day changes still need a message [20]. |
| **Scoop** [44] | Commuter carpool (co-workers and neighbours), not a school product; a parent reviewer asked for a 3 pm window to use it for school pickups. | Not relevant beyond "commuter apps do not fit school hours". |
| **Waze Carpool** [30] | Matched drivers and riders on similar routes; **retired by 31 Oct 2022**, announced 25 Aug 2022, because commuting patterns shifted after COVID and Waze wanted to focus on drivers. | The post does not say how the feature was designed. Lesson: a standalone carpool app needs constant demand; a school roster is a built-in audience. |
| **Go Together, My School Carpool** (PTA roundup, snippet only) [48] | Go Together requires each user to complete a background screening in line with the school's standards before booking; My School Carpool lets parents enter a child's schedule and choose families. | Seen only in a search snippet. UNVERIFIED. |

### 2.2 School car-line and dismissal products (carpool as a pickup group)

| Product | Carpool-related behaviour | Notes |
|---|---|---|
| **Pikmykid** [21] | Parents change how/with whom the child goes home, **schedule future carpools**, announce arrival; staff verify the right adult for the right child. Integrates with PowerSchool, Skyward, FACTS, Gradelink, Blackbaud etc. | Price listings disagree (about $750 to $4,000 per year; $3,750 on some listings; free version unclear). Capterra reviews: lag and late notifications at peak, a parent can still be manually added to the car line with no pop-up that the child was not scheduled, limit on how many children can be dismissed at once. Vendor claim: parents spend 33-50% less time in line (unaudited). |
| **SchoolPass (Raptor)** [22] | Identifies drivers by licence plate, RFID or GPS; parents set pickup schedules by weekday; **carpool management: "drivers are matched to students by dismissal session; by default all students in the carpool are scheduled for dismissal when any carpool driver arrives"**; kiosk checks the adult is authorised. | Price on request (listings conflict). Integrates with Blackbaud, PowerSchool, Veracross, Senior Systems, FACTS [22][43]. |
| **PickUp Patrol** [25] | Office dashboard, ZipLane car line tool, free parent app for plan changes; school pays annual subscription; PowerSchool partner; lists many SIS integrations. | No independent reviews found. |
| **Bloomz Dismissal** (add-on, off by default; rollout from Aug 2026) [23] | Weekly plan per child (car line, bus, walker, after-school), single-day override without changing the week, **delegated adults** authorised in advance, one-tap "I'm here", four stages (Announced, Called, Released, Departed), staff console, adult verified by QR on car tag / family code / visual check, departure notice, **parent location never sent**, printable tags for no-smartphone families, CSV at end of day. | **No carpool feature described** on the page; delegated adults is the closest. Good model of simple stages and no location tracking. |
| **Schoolhouse Driveline Family** [24] | Parent app: absence swipe, "I'm here", update who may pick up, **weekly carpool scheduling in advance**, phone-less path (call school). | Short description only. |
| **ConciergePad** [28] | A parent creates a carpool from the child's dismissal plan: pick the day (one day or repeating) and the family; "you must send the request to the family that will be driving". | Approval by the other family not stated. |
| **Singlewire Dismissal Manager, School Dismissal Manager (FastLane)** [26][27] | Default dismissal type per student (bus, car line...) overridable by staff; approved-contact list check; QR/app check-in. | Dismissal only, no carpool organisation. |
| **Safe Arrival, Rollcall (Rollcall Systems), Pickup Patrol variants** | "Safe Arrival" and "Rollcall" as school carpool products: **not found**; "Safe Arrival" appears only as a generic phrase (Bloomz describes a "safe arrival pattern") [23]. Do not treat either as a verified product. |

### 2.3 Ride-share and school-run services

| Product | What it does | Notes |
|---|---|---|
| **HopSkipDrive** [32] | Paid rides for kids by "CareDrivers"; fingerprint-based FBI background check, other agency checks, ongoing monitoring, 15-point certification, 5 years caregiving experience (FAQ elsewhere says 3: sources differ), annual vehicle inspection; some districts add their own rules. | Company-written; an ABC7 investigation left some parents unconvinced. A bus replacement, not a parent carpool. |
| **Zum** [33] | District-contracted rides: driver profiles, notifications for driver assigned/changed, on the way, picked up, dropped off; live tracking only if the district enables it and for the primary guardian; "SafeGuard" training; no independent audit of vetting found. | Rider app only through partner districts. |
| **Piggyback Network** [34] | Parent-developed shared rides for districts (about 80 cents a mile; drivers earn credits for their own children's rides); reported use in Chicago. | Some districts can reimburse parent mileage, with rules (New York: district or IRS rate; Missouri: structured as mileage, not hourly) [45]. |
| **Ride Amigos / Commute Hub** [31] | Commute platform for planning agencies; "schoolpools" matching, partnership with GoKid (May 2024) to report miles saved. | Aimed at transportation agencies, not schools. |

### 2.4 SIS and bus-software vendors (do they have carpool?)

| Vendor | Finding |
|---|---|
| PowerSchool | No native carline/carpool module found; PickUp Patrol is an official partner with API integration [25]. |
| Infinite Campus | No native module found. Portal has permanent and as-needed transportation changes (district guide) [49]. Third-party car-line tools work with it [25]. |
| Skyward Family Access | Transportation forms and bus schedules in Family Access [42]; car line via partners. |
| Blackbaud SIS | "Dismissal and pre-excuse management" in its own marketing; SchoolPass and Pikmykid integrate [43]. Community threads: schools using SchoolPass to handle "change in plans" (child going home with another family) [43]. |
| FACTS | Listed as an SIS that car-line tools read; SchoolPass uses the FACTS primary parent [42]. No FACTS-branded carline docs found. |
| Gradelink | Parent portal for enrollment and communication; Pikmykid integrates; nothing native found. |
| Alma, Sycamore, ClassReach, SchoolMint, Veracross | **UNVERIFIED**: nothing found about carpool/carline modules (Veracross appears only as a SchoolPass integration) [43]. |
| Transfinder, Tyler (Traversa), Edulog, Bus Boss (SafeBus), Here Comes the Bus | Routing and bus tracking only; Here Comes the Bus is a parent app add-on; Edulog's parent-facing tool is described as emergency; **no carpool or parent-driven module found** [46]. |

## 3. Comparison table (compact)

| Product | Type | Created / joined | Matching | Safety and privacy | Notifications / tracking | Pricing | Strength | Weakness |
|---|---|---|---|---|---|---|---|---|
| Frogtummy | School suite, carpool directory | Family opts in, drops a pin; others contact them | Map by distance | Opt-in, enrolled only; contacts visible on hover; approximate address allowed | None described | Not published | Free inside the school's suite; zero school work | Directory only; contact exposed before consent; no schedule or seats described |
| Carpool.School | Carpool + dismissal add-on | Invite link or verified community; mutual connect | Map and table by distance, no auto-assign | Neighbourhood pin; no vetting; terms put responsibility on parents | Messaging; dismissal queue | Parents free; school $400/yr | Mutual connection; dismissal and carpool in one | Adoption; school cannot see rides (carpool side) |
| GoKid / Connect | Carpool for schools | Roster upload, invitation, opt-in, invite then create carpool | None (explicitly) | Details hidden until carpool created; same-school only | Reminders, GPS, live trip | Parents $4.99/mo or free via school; school fee unpublished | Largest school footprint (14 states) | Exact address, whole-series edits, cumbersome setup |
| Carpool Kids | Family scheduler | Create and invite | None | Minimal | Push/email | Free + Pro | Simple, 9.2K ratings | One driver per event; no school link |
| Kid Hop | Family scheduler | Create and invite | None | Location during rides only | GPS, auto notices | Free + $4.99/mo | Rotation stats, tracking | Single-instance edits; few ratings |
| Carpool-Q | Shared schedule | Code or email invite | None | No address, no location, no directory | Reminders, shortage alerts | $1.99/household/mo | Least data, shortage alerts, undo | No school integration |
| CarpoolEzy | Organiser-run community | Organiser assigns automatically | Automatic | Trip passcodes; location opt-in | Trip events, threaded notices | $3.99-$4.99/mo | Passcode idea, exceptions | Brand new, no reviews |
| TeamSnap | Team tool | Driver creates assignment | None | Team members only | Team messaging | Team plans | Zero new tool for teams | Not school wide |
| Pikmykid / SchoolPass / PickUp Patrol / Bloomz / Driveline | Dismissal | Parent sets plan or carpool days | By dismissal session | Staff verify adult; Bloomz never sees location | Arrival, release, departure | School subscription ($750-$4,000+/yr; others on request) | School sees who picks up; audit | Do not help parents form carpools; lag at peak (Pikmykid) |
| HopSkipDrive / Zum / Piggyback | Paid/contracted rides | District contract | Dispatch | Fingerprint checks (HSD); training (Zum) | Live track, driver alerts | District pays | Vetting | A bus replacement, costly |
| Waze Carpool | Commuter | Match on routes | Automatic | n/a | n/a | Free | Was well known | Retired Oct 2022 |
| Google Sheet / Form | DIY | Share link | None | Sheet shows names and addresses to everyone with access | None | Free | Zero cost | Privacy, double booking |

## 4. What the best ones share

1. **Opt-in and a closed community.** Only families of one school or one invited group see each other (GoKid, Carpool.School, Frogtummy, Carpool-Q) [7][11][2][19].
2. **Mutual consent before contact details appear.** GoKid and Carpool.School reveal addresses, phones and emails only after both families agree [11][13][8].
3. **Neighbourhood pin, not an address** (Carpool.School; Carpool-Q collects no address at all) [7][19].
4. **Nothing is auto-assigned**; parents choose each other (GoKid, Carpool.School). The school does not "arrange" the carpool, a deliberate liability posture [11][8][9].
5. **A weekly pattern plus one-off changes**, with reminders and a **shortage alert when a day has no driver** (Carpool-Q) [19]; exceptions for snow days and holidays (CarpoolEzy) [18].
6. **Plain disclaimer**: "we are a platform, not a transport service; no background checks; parents decide" (Carpool.School, GoKid, Frogtummy-style school forms) [9][36].
7. **School-side dismissal tools all converge on the same safe pattern**: a plan per child per day, a one-day override that does not change the week, named authorised adults, one-tap arrival, an audit trail (Bloomz, Pikmykid, SchoolPass) [23][21][22].
8. **No continuous location by default.** Bloomz never receives parent location; Kid Hop location only during scheduled rides; CarpoolEzy only if the driver allows it [23][14][18].

## 5. What they get wrong (or leave open)

1. **Carpool apps are islands.** The school, the teacher and the dismissal desk do not know the carpool exists. A child can be on the bus list *and* in a carpool, or a driver can arrive at the curb who is not an authorised pickup. Only the school suite (Frogtummy) is close to the school, but it is a directory.
2. **Dismissal tools do not organise carpools** (they only record "goes home with Family B on Tuesdays") and some let anyone be added manually with no warning that the child was not scheduled (Pikmykid review) [21].
3. **Address handling is inconsistent.** Frogtummy shows contact details on hover [3]; GoKid asks for an exact address [20]; Carpool.School and Carpool-Q do better [7][19]. Privacy labels contradict policies (GoKid) [20].
4. **Edits apply to the whole series** (GoKid, Kid Hop reviews) and **one driver per event** (Carpool Kids) [10][14][15]. Real families need "not tomorrow", "Sam drives Thursday", two cars on one day.
5. **Adoption.** "When it is used, it works; the struggle is getting parents to use it" [20]. Standalone apps need every family to install and sign up. Waze's own retirement shows demand-driven matching is fragile [30].
6. **Cost sits on parents or on a separate school contract** ($400 a year for Carpool.School communities; GoKid school fee unpublished; Pikmykid thousands) [7][21].
7. **Safety is outsourced to the parent** and often not even described in the listing (Frogtummy pages, Hawaii GoKid pilot pages: "does not explain how drivers are vetted") [3][12].
8. **No view of the failure cases**: late, no show, driver sick, student absent, bus and carpool at the same time. Only Carpool-Q's shortage alert and CarpoolEzy's trip workflow touch these [19][18].

## 6. Legal and safety considerations (US; this is research, not legal advice)

- **School liability rises with control.** A risk-management article lists four levels of school involvement; staying out or merely connecting parents is the lowest risk, "the school owns the process" the highest [35]. If the school organises, it advises background checks, proof of licence, inspection, motor-vehicle record and insurance for every driver, plus a code of conduct, rotation and backup drivers [35]. Typical school wording: families arrange their own carpools, the school only shares contact information, and is not responsible [36 (snippet; the form itself could not be fetched)]. A waiver does not necessarily bar claims if negligence caused the injury [36 (FindLaw snippet)]. **Have counsel review any disclaimer; enforceability varies by state.**
- **Therefore design for "connect, record, and be able to suspend", not "run".** The school switches the feature on, sets the rules, sees every carpool and can suspend one. It does not pick drivers or drive.
- **FERPA.** Home addresses and parent phone numbers are not automatically directory information; each school defines directory information and offers an annual opt-out, with partial opt-outs possible [37]. No source I found addresses whether a school-hosted parent-to-parent carpool list is a FERPA disclosure (GoKid claims FERPA and COPPA "do not apply" to its app [13], which is a vendor opinion). Safest design: **explicit opt-in per family**, the school discloses nothing by default, and sharing is limited to what the family chooses, only with members of the same carpool.
- **Child restraints.** All states have child passenger laws that vary by age, weight and height; coverage and who is responsible varies (some laws put responsibility on a parent who is not in the car) [38]. The feature should only carry a **"needs a car seat or booster" flag**, a seat count, and links to the state rules, never compute legality.
- **Paying drivers changes the legal picture** (licensing, mileage rules, insurance); districts that reimburse parents follow strict mileage-only rules [45]. Leave money out.
- **Authorised pickup.** The most important school-side rule: whoever picks a child up at school must be on the child's authorised pickup list. Dismissal vendors all verify the adult at the curb [22][23].

---

## 7. What Managira already has (read from AGENTS.md and a skim of the code; not exhaustive)

- Tables created in `utils/transportation.js`: `transport_buses`, `transport_drivers`, `transport_routes`, `transport_stops`, `transport_student_assignments`, `transport_bus_schedules`, `transport_trip_sessions`, `transport_live_locations`, `transport_notification_events`; migrations add `transport_student_requests` (parent/staff bus requests with address, lat/long, nearest route/stop, distance, decision), `transport_boardings` and `transport_not_riding` (per student **per date**, `set_by` parent or staff; **no direction column**).
- Routes in `routes/transportationRoute.js`: parent `/riding/mine`, `/arrivals/mine`, `/requests/*`, `/reports/mine`; class `/class/:classId/riding`; driver `/driver/trips/*`, `/driver/live-location`; `/live/student/:studentId`; road routing `/road-route`.
- `utils/liveBus.js`: in-memory latest fix per trip (`BoundedMap`), one database write per 15 s per trip, viewers share one read every few seconds, estimated movement while a phone is silent (a browser page cannot send GPS while Maps is in front).
- `utils/transportBoarding.js`: shared read of who rides today, boarding at stops, "not riding today".
- Permissions in `PERMISSION_OPTIONS`: `MANAGE_TRANSPORTATION` with children (Buses, Manage Drivers, Routes & Stops, Schedules, Rider List, Student Stops & Routes, Driver Reports, Transportation Settings), `TRANSPORT_CLASS_REPORTS`, `DRIVER_LEAD`.
- Parent side: child page tiles, Requests tab, bus menu (Track the bus, Not coming today), `alert_rules` with bus alert kinds, Class settings "Share with: bus & transport" per audience, `guardian_students` as the only parent-child link, emergency and pickup details with `shared_with`.
- Rules that apply to any new feature (from AGENTS.md): feature in `utils/shards/features.js` with `access: "selected"` and wrapped with `isOn`; migration in `database/migrations/*.sql` written to repeat safely; every table classified in `utils/shards/schoolTables.js`; menu item decided in `utils/workspaceAccess.js` and page finder `PAGES`; `middleware/workspaceOnly.js` line for any panel page; changes are POST; parent pages use `isGuardianAuthenticated`; teachers keep to their classes (`classScope`); optional emails carry a `category`; texts go through `sendGuardianMessages`; activity log lines; integration switch (`integrationOf`: transportation off removes the permissions); Mira tool rules (`TOOL_ACCESS`) if Mira ever reads it.

I did not read the full controller (3,188 lines); wiring details below are proposals to be checked against the code.

---

## 8. Recommendation: Managira Carpools (inside Transportation)

### 8.1 Principles

1. **Parent-organised, school-enabled, school-visible.** The school never arranges rides, but it sees them and can suspend them. This is the lowest-liability posture that still gives the school the one thing standalone apps cannot: the rides appear on the class list and the pickup list [35].
2. **One answer per child per ride.** For each student, day and direction (morning, afternoon), exactly one of: bus, carpool, parent pickup, walking, other. Bus and carpool can never both be true for the same ride.
3. **Addresses stay home.** Members share a **meeting point or neighbourhood** (a pin the parent drops and rounds, or a named place). Phone numbers are shared only among members of the same carpool after acceptance. Nobody outside a carpool sees a family.
4. **Nothing is auto-assigned**, like GoKid and Carpool.School [11][8]. Managira only **suggests** nearby families and, first, a nearby bus stop (reuse the bus request's distance logic).
5. **Few screens, few taps**: no chat, no payments, no map unless driving.

### 8.2 Who creates a carpool and how families join

School setting, one choice (Transportation › Carpools › Settings):
- **Off** (default).
- **Families organise, school can see** (recommended default when turned on): any parent with a child at the school can start a carpool; the owner approves join requests; the school can view and suspend.
- **Families organise, school approves each carpool**: a new carpool and each new member waits for staff approval (Transportation staff with the Carpools permission). For schools with stricter policies.
Optional switches: "Only parents the school has marked **Approved driver** may drive" (manager marks parents; Managira does not run background checks, like Carpool.School and Carpool-Q [7][19]); "Only families in the same grade band or class may join"; "Allow live location while driving" (default off).

Join flow: a parent opens a child's **Carpool** tile, sees (a) carpools at the school that are open and near their meeting point (neighbourhood label and distance band only), (b) "Start a carpool". They tap **Ask to join**; the owner gets a bell notification and approves or declines; on approval the family appears with first name and (if they chose) phone.

### 8.3 Minimum data model (new tables, all with `organization_id`)

| Table | Columns (essential) | Purpose |
|---|---|---|
| `transport_carpool_settings` | organization_id, mode (`off`/`families`/`school_approves`), approved_drivers_only, same_grade_only, allow_location, consent_version | School rules. |
| `transport_carpools` | carpool_id, organization_id, name, owner_guardian_id, status (`pending`/`active`/`paused`/`suspended`/`ended`), suspended_by, suspended_reason, destination_kind (`school`/`activity`/`event`), activity_id/event_id nullable, direction_mask (AM, PM), seats_default, notes (500 chars) | A carpool. |
| `transport_carpool_points` | point_id, carpool_id, label, lat, lng (rounded to about 3 decimals, around 100 m), kind (`meeting`/`neighbourhood`/`school`), position | Pickup points; never a home address field. |
| `transport_carpool_members` | member_id, carpool_id, guardian_id, role (`owner`/`member`), can_drive bool, seats, vehicle_note (colour and type, optional), share_phone bool, status (`requested`/`active`/`left`/`removed`/`declined`), consent_at, decided_by | Parents (only `guardian_students` links). |
| `transport_carpool_children` | carpool_id, student_id, member_id (their parent), point_id, needs_booster bool, status | A child in a carpool, at which point; one student can be in several carpools but only one per ride (see 8.7). |
| `transport_carpool_plan` | carpool_id, weekday 1-7, direction (`am`/`pm`), default_driver_member_id, time_label | The weekly pattern. |
| `transport_carpool_days` | day_id, carpool_id, ride_date, direction, driver_member_id, status (`planned`/`confirmed`/`cancelled`/`no_driver`), substitute_for_member_id, reason, set_by_guardian_id | One row per exception and one-off ride (field trips and after-school activities, `event_id`/`activity_id` link). Only rows that differ from the plan are stored. |
| `transport_carpool_runs` | run_id, day_id, started_at, ended_at, status (`on_way`/`arrived`/`done`/`cancelled`) | Driver taps; feeds notifications and the audit. No position history. |
| `transport_carpool_events` | id, carpool_id, actor, kind, detail, at | Audit trail (also written to the activity log). |

Why this shape: weekly pattern plus sparse exceptions solves "edit one day not the whole series" and "two drivers or a substitute", the top complaints in reviews [10][14][15]. Dates are school-timezone dates (`utils/schoolTime.js`).

### 8.4 Screens (text sketches)

**Parent portal: child page › Carpool tile** (only where the school turned it on and Class settings share transport)
```
Carpools                                   [ + Start a carpool ]
-----------------------------------------------------------------
Today  (Thu 5 Dec)
  Morning   Bus 12 (Maple stop 7:25)
  Afternoon Carpool "Maple Hill pool": Ms. Ruiz drives, 3:20 at Library corner
            [ I'm driving today ]  [ Can't today ]  [ Navigate ]

My carpools
  Maple Hill pool  (Mon Wed Fri PM, 4 kids, 5 seats)  Active   [ Open ]
  Soccer Sat pool  (one-off Dec 14)                    Pending  [ Open ]

Nearby families    (neighbourhood only)
  "Maple Hill", about 1 km, 2 families, Mon-Fri afternoons   [ Ask to join ]
```
**Carpool page**: name; members (first name, phone if shared, seats, "needs booster" icons); weekly grid (rows Mon to Fri, columns AM and PM, each cell shows the driver); next 14 days list with **Swap / Can't / Add a day**; points list; Leave. Owner sees Requests (Approve / Decline) and Invite (families on the school roster by child name search limited to opted-in; never an open email list).

**"I'm driving today"** sheet: confirms the day, shows children in order with their meeting points, **Open in Google Maps / Apple Maps / Waze** buttons, **I'm on my way**, **Arrived**, **Done**, and "Share my location with this carpool until I finish" (only if the school allows it and the parent chooses it).

**Student portal** (read-only): a "Going home today" card: "Carpool with Ms. Ruiz, 3:20, Library corner" (first name, photo if on file; no phone, no address). No actions (children cannot create or join).

**Class dashboard / class workspace**: Students list gets a small ride chip beside each name for today: Bus, Carpool (driver's first name), Parent, Walker, Not riding. The class **Pickup list** shows a carpool driver as "authorised today, via carpool" only for the days they drive. Teachers see only their own classes (`classScope`), never addresses or phone numbers.

**Transportation admin (Management › Transportation › Carpools tab)**
```
Carpools        Overview | All carpools | Requests (3) | Today | Settings
Overview: 14 active, 3 waiting for approval, 41 children, 9 runs today, 2 days with no driver
All carpools: name, owner, children, days, status, last ride   [View] [Pause] [Suspend]
Today: each ride, driver, status (planned, on way, arrived), problems highlighted
Settings: mode, approved-drivers-only, same-grade-only, location sharing, consent text and version
```
Permission: new `TRANSPORT_CARPOOLS` child of `MANAGE_TRANSPORTATION`; "Approved driver" mark on the parent's card sits with Manage Guardians view-only for teachers.

**Driver page (staff buses)**: no carpool function in v1. If a school runs a staff-driven van, it is a bus. The driver page only learns one thing: a child riding a carpool today is **not on the bus list** for that ride.

### 8.5 Notifications (reuse `alert_rules`, group Bus)

New kinds: `carpool_on_way`, `carpool_arrived`, `carpool_driver_changed`, `carpool_no_driver` (alert at 6 pm the evening before and 7 am, copying Carpool-Q [19]), `carpool_cancelled`, `carpool_request` (owner), `carpool_decision`. Channels: bell, email, text (where the school has a provider); defaults: driver change, no driver and cancellation on; arrived and on-way on in the bell. A class that keeps Bus & transport from parents hides them (`allowedKinds`). Emails use a `category`; texts go through `sendGuardianMessages`. Staff alert (Transportation staff): "Carpool suspended", "Day with no driver at 7 am".

### 8.6 Live tracking: reuse, but narrower than the bus

- A carpool **run** is a small cousin of a bus trip. Reuse the **in-memory fix store** pattern of `utils/liveBus.js` (BoundedMap keyed by run id), **never writing positions to the database** (the bus writes one every 15 s; a parent's car should leave no trail).
- **Opt-in at three levels**: the school allows location, the driver turns it on per run ("Share my location with this carpool until I finish"), and it ends at "Done" or after 90 minutes. Viewers: members of that carpool only (never the school's general viewers).
- Show "about N minutes away" using the same `roadRoute` helper only if easy; otherwise show only On the way / Arrived taps. The browser limitation noted for bus drivers applies too: GPS stops while Google/Apple Maps is in front; so the **taps are the primary signal, the map is a bonus**. Bloomz built its whole dismissal without location [23], so this is safe to ship first without tracking.
- Navigation: generate deep links in the browser: Google `https://www.google.com/maps/dir/?api=1&destination=LAT,LNG&waypoints=...&travelmode=driving&dir_action=navigate` (up to 3 waypoints on mobile browsers) [39]; Waze `https://waze.com/ul?ll=LAT,LNG&navigate=yes` [40]; Apple `https://maps.apple.com/?daddr=LAT,LNG&dirflg=d` (parameters confirmed from general knowledge, the Apple page text could not be fully read) [41]. With more than three stops, link to the next stop only.

### 8.7 Safety rules

1. **Only guardians linked through `guardian_students`** may create, join or drive (no strangers, no open invite codes). A driver who is not a parent must be on the child's authorised-pickup details and approved by the school: **not in v1** (v1 drivers are parents; a non-parent substitute means the child's own parent picks up that day).
2. **Consent step** when starting or joining (versioned text): I hold a valid licence and insurance; seat belts and the right car seat/booster for each child; no phone use; Managira and the school do not screen drivers, assign rides or supervise; the school may suspend a carpool; I agree to share my first name and (if ticked) phone with this carpool. Stored with date and version (`consent_at`). Have counsel write the final text [36][35].
3. **Address privacy**: store points rounded; show neighbourhood label and distance band outside the carpool; show the exact meeting point only to members of that carpool; no home-address field exists. Contact details appear only after acceptance (GoKid's rule [11][13]).
4. **Authorised pickup at school**: a carpool driver counts as authorised for exactly the dates of their carpool days; outside those days they are not (the dismissal check stays with the school).
5. **Capacity**: sum of children in a carpool's day cannot exceed the driver's `seats`; a `needs_booster` flag is shown to the driver (Managira does not decide legality; link to NHTSA/GHSA state pages [38]).
6. **School can suspend** any carpool or remove any member with a reason; members are told neutrally. All joins, leaves, suspensions are in `transport_carpool_events` and the activity log.
7. **Child absent**: when attendance marks a child absent for the day, the carpool run shows the child as "not riding today" (no reason shown to other parents). The reverse check is the school's own: a child dropped by a carpool in the morning who is not marked present is already handled by the school's normal attendance process.
8. **Retention**: when a carpool ends or a child leaves the school, members and points are removed after a set time (suggest 90 days) and the school keeps only the audit lines.

### 8.8 Edge cases

- **Substitute driver**: the driver taps **Can't today**, picks another member who can drive, or leaves it open; open days send "No driver" alerts. The substitute must accept (one tap) so a ride is never silently reassigned.
- **Cancel a day**: any member cancels *their child's* ride that day (like `transport_not_riding`); the driver is told "N children today".
- **Late or no-show**: driver taps On the way / Arrived; if no tap by a configurable time, parents get "Not started yet". A child not there when the driver arrives: driver taps **Child not there**; the owner and the child's parent are told (no phone calling required).
- **Bus versus carpool conflict**: before saving, Managira checks the effective plan for the day and direction. Choosing carpool for that ride sets the bus as "not riding" for that direction (needs a `direction` on the not-riding record, or a new table, since today's `transport_not_riding` is per day only). Choosing bus when a carpool exists for that ride asks "Replace the carpool for that day?". The resolver order is: one-off override, carpool day, carpool weekly plan, bus assignment, default parent pickup.
- **Two cars one day**: allowed: a `transport_carpool_days` row has one driver, but a carpool may have a second driver row per day ("Car B") to avoid the one-driver-per-event complaint [15].
- **Field trips and after-school activities**: a carpool can point at an event or activity (`event_id`/`activity_id`), generating days only for that date; the activity page can show "Ask for a carpool to this activity" for parents.
- **Snow days and holidays**: days off from the school calendar are skipped automatically (CarpoolEzy-style exceptions [18]).
- **Parent loses access / child leaves school**: carpool membership ends; others are notified generically.

### 8.9 Reports and audit

- Activity log line for every create, join, leave, approve, suspend, driver change and run end (who, carpool, child count).
- Report Builder: a "Carpools" report (carpool, owner, members, children, days, status, last ride) and "Carpool days with no driver", with `RECORD_LINKS` to the carpool page; permission follows the Carpools permission.
- A school-wide "how children get home" count per day (bus, carpool, parent, walking) as a small card on Transportation Overview, useful for dismissal planning and for the school's traffic argument that vendors make [31].

### 8.10 What to deliberately leave out (v1 and likely v2)

Payments, gas splitting and mileage; Managira-run background checks or driver verification (offer only the school's own "Approved driver" mark); in-app chat (use phone sharing among members); automatic assignment or matching algorithms (GoKid explicitly avoids it [11]); public or cross-school carpools; child-created carpools; full turn-by-turn maps inside Managira; position history or trip replay; ratings and badges; non-parent drivers; staff-run carpools (that is a bus); star ratings or social features; open invite links to non-roster adults.

### 8.11 Ordered build plan (small steps)

1. **Design decisions to confirm**: modes, consent text (counsel), retention, whether carpools are allowed when Transportation has no buses (probably yes, with Transportation switched on and no buses), the effective-ride rule (needs a direction on "not riding").
2. Feature flag `carpools` in `utils/shards/features.js` (`access: "selected"`), `isOn` / `featureOn` wrapping; migration `database/migrations/<date>_carpools.sql` (settings, carpools, points, members, children, plan, days, events); classify every table in `utils/shards/schoolTables.js`.
3. `utils/carpools.js`: pure functions first (`effectiveRide`, `daysForRange`, seat check, conflict check, address rounding), with tests.
4. Permission `TRANSPORT_CARPOOLS` (child of `MANAGE_TRANSPORTATION`), mirrored in `utils/workspaceAccess.js` and page finder.
5. Admin tab (Settings, All carpools, Requests, Today) inside the existing Transportation page; suspend / pause actions with audit.
6. Parent portal: child **Carpool tile**, start a carpool, ask to join, owner approval, members list, weekly plan, 14-day list with Can't / Swap / Add a day. `isGuardianAuthenticated`, children from `guardian_students` only, class-setting gate.
7. Resolver and class surfaces: ride chip on the class students list, class Pickup list ("authorised today via carpool"), student portal "Going home today" card.
8. Bus and carpool conflict handling (direction on "not riding" or new table), absent-child propagation.
9. Notifications through `alert_rules` kinds; "No driver" scheduled check (a small job: in production only, respects `RUN_SCHEDULED_JOBS`).
10. Driver-parent "I'm driving today" sheet with On the way / Arrived / Done and navigation deep links (no location yet).
11. Optional live location for runs (memory only, opt-in, ends at Done) and "about N min away" with the existing road routing.
12. Report Builder reports, help-center article (US wording), privacy-policy section (what is shared with whom; the policy must remain true) and district security overview update, Mira read tool with `TOOL_ACCESS` rule only if wanted.
13. Pilot on the sandbox shard with one school, review with counsel, then release.

### 8.12 Open questions for the owner

- Should a school be able to run carpools with **no buses at all** (Transportation switched on only for carpools)? Pricing/add-on seat for carpool is not decided (the transportation seat is per student on a bus route; riders of carpools are not counted today; confirm in `hubBilling.INTEGRATIONS`).
- Do you want non-parent drivers (grandparent, nanny) in v1? Safer to wait.
- Counsel review of the consent text and of the school's suspend powers.
- Whether to show the carpool listing to families in other grades by default.

---

## 9. Sources

[1] Frogtummy, App Store listing (Canada): https://apps.apple.com/ca/app/frogtummy/id6741403512
[2] Frogtummy, Carpool page: https://www.frogtummy.com/mycarpool
[3] Frogtummy, parent and staff portal documentation: https://www.frogtummy.com/user-documentation-parent-staff-portal
[4] Frogtummy home page (suite, customers, pricing model): https://www.frogtummy.com/
[5] frogtummy.io (login page only): https://frogtummy.io
[6] Carpool.School, App Store listing: https://apps.apple.com/dk/app/carpool-school/id6443997462
[7] Carpool.School site (verified communities, pricing, privacy): https://carpool.school
[8] Carpool.School for families: https://carpool.school/families/
[9] Carpool.School, school liability post: https://carpool.school/blog/posts/addressing-school-liability-concerns/index.html
[10] GoKid Carpool Organizer, App Store: https://apps.apple.com/app/id1050331956
[11] Hawaii DOE, GoKid pilot FAQ: https://hawaiipublicschools.org/2025-hidoe-partners-with-gokid-to-pilot-carpooling-option-for-school-families/
[12] School Bus Fleet, Hawaii pilot: https://www.schoolbusfleet.com/news/hawaii-pilots-carpooling-platform-to-ease-driver-shortage-strain
[13] GoKid, data security post: https://gokid.mobi/how-does-your-schools-carpooling-app-keep-parent-and-student-data-secure/
[14] Kid Hop, App Store: https://apps.apple.com/us/app/-/id6740247787
[15] Carpool Kids, App Store: https://apps.apple.com/us/app/carpool-kids-family-calendar/id835273420
[16] KidsPool, App Store: https://apps.apple.com/ca/app/kidspool-carpool-planner/id6475396887
[17] HiveDrive, App Store: https://apps.apple.com/us/app/hivedrive/id6459023731
[18] CarpoolEzy, App Store: https://apps.apple.com/us/app/carpoolezy/id6467878243
[19] Carpool-Q: https://carpoolq.com/
[20] "Best carpool app for parents: apps or a shared sign-up?": https://www.hellobabs.ai/blog/best-carpool-app-for-parents (also the GoKid exact-address review, via search result)
[21] Pikmykid: https://www.pikmykid.com/parent-registration/ ; reviews and pricing listings: https://www.capterra.ca/reviews/165709/pikmykid , https://www.getapp.com/communication-software/a/pikmykid/ , https://sourceforge.net/software/product/PikMyKid
[22] SchoolPass carline management: https://schoolpass.com/?p=7066
[23] Bloomz, Dismissal Management: https://www.bloomz.com/blog/the-car-line-comes-to-bloomz
[24] Schoolhouse Driveline Family: https://schoolhousedriveline.com/?p=2391
[25] PickUp Patrol: https://pickuppatrol.net/faq-schools
[26] Singlewire Dismissal Manager: https://www.singlewire.com/dismissal-manager (search snippet)
[27] School Dismissal Manager: https://schooldismissalmanager.com/taming_the_carline.asp (search snippet)
[28] ConciergePad, creating a carpool: https://intercom.help/conciergepad/en/articles/11770077-making-changes-to-a-student-s-dismissal-plan-or-creating-a-new-carpool
[29] TeamSnap, carpools with Assignments: https://helpme.teamsnap.com/article/672-coordinate-carpools-using-the-assignments-tab
[30] Waze, retiring Carpool: https://www.waze.com/discuss/t/retiring-the-waze-carpool-service/330261 ; https://techcrunch.com/2022/08/26/googles-waze-shutting-down-its-carpool-service/
[31] RideAmigos and GoKid: https://www.prweb.com/releases/rideamigos-and-gokid-join-forces-to-enhance-school-carpooling-and-reduce-congestion-302157571.html ; https://rideamigos.com/transportation-solutions/k-12-school
[32] HopSkipDrive background checks: https://help.hopskipdrive.com/hc/en-us/articles/44647719246996-What-Background-Checks-Does-HopSkipDrive-Require ; https://abc7chicago.com/post/childrens-ride-share-i-team-probes-background-checks/1000681/
[33] Zum, how it works: https://www.ridezum.com/parents/how-zum-works/ ; https://apps.apple.com/us/app/id1076430968
[34] Piggyback: https://nextcity.org/urbanist-news/these-ride-share-networks-are-helping-get-kids-to-school ; https://fortune.com/2024/12/16/parents-rideshare-apps/
[35] ISM, "Offering school carpool? Consider these tips": https://www.isminc.com/advisory/publications/the-source/offering-school-carpool-consider-these-tips
[36] Sample school carpool wording (search snippets; the Atlanta form link returned 404): https://www.atlantapublicschools.us//cms/lib/GA01000924/Centricity/Domain/15058/Carpool-Permission-Form.pdf ; waiver caveat: https://www.findlaw.com/?p=40430 ; school ride-share policy advice: https://www.lcwlegal.com/news/risk-and-liability-in-the-era-of-ride-sharing/
[37] FERPA directory information: https://nces.ed.gov/pubs2004/privacy/section_6b.asp ; https://www.nysed.gov/sites/default/files/programs/data-privacy-security/faq-directory-information.pdf
[38] Child passenger safety laws: https://www.nhtsa.gov/document/protecting-children-guide-child-traffic-safety-laws ; https://www.ghsa.org/state-laws-issues/child-passengers
[39] Google Maps URLs: https://developers.google.com/maps/documentation/urls/get-started
[40] Waze deep links: https://developers.google.com/waze/deeplinks
[41] Apple Maps URL scheme: https://developer.apple.com/library/archive/featuredarticles/iPhoneURLScheme_Reference/MapLinks/MapLinks.html (page text only partly readable; parameters from general knowledge)
[42] Skyward Family Access transportation (a district guide): https://www.sbac.edu/Page/30641 ; FACTS primary parent rule seen in SchoolPass school guides via search
[43] Blackbaud community, SchoolPass and "change in plans": https://community.blackbaud.com/discussion/58116/students-signing-in-or-out-and-or-schools-that-use-schoolpass ; https://community.blackbaud.com/discussion/comment/246581
[44] Scoop, App Store: https://apps.apple.com/us/app/scoop-flexible-shared-commuting/id997978145
[45] Parent reimbursement rules: https://dese.mo.gov/can-school-district-contract-parent-provide-student-transportation ; https://www.p12.nysed.gov/schoolbus/documents/Instructions%20Parent%20Contracts.pdf
[46] Bus software roundups: https://www.tylertech.com/products/student-transportation ; https://www.schoolbusfleet.com/articles/software-systems-offer-diverse-features ; https://www.calamp.com/wp-content/uploads/2022/08/CAL_2022-07_CalAmp-K-12-Solution-Guide_V1.pdf
[47] Raptor DismissalSafe: https://raptortech.com/resources/news/raptor-technologies-launches-dismissalsafe-a-comprehensive-solution-for-safer-more-efficient-school-car-lines-and-bus-ridership/ (search snippet)
[48] PTA roundup of carpool apps (Go Together, My School Carpool; snippet only): https://ptaourchildren.org/the-best-carpool-apps-for-parents/
[49] Infinite Campus district transportation guide (search snippet, UNVERIFIED which district): https://www.saydel.k12.ia.us/article/2673282

Not found or not verifiable: Rollcall Systems (no product page found), "Safe Arrival" as a product, Carpool Wizard, Carpool Link, ParentSquare / Remind carpool features (none found), SignUpGenius carpool details, native carpool modules in Alma, Sycamore, ClassReach, SchoolMint, Veracross, Gradelink, PowerSchool, Infinite Campus, Skyward, FACTS.
