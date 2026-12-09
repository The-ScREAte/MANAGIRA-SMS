# Integrations: how each one is set up

For the support team and whoever runs the servers. The public help center
(`utils/docs/articles/*.js`) names only United States providers (Twilio for texts), so the guides for
Arkesel and Africa's Talking live here, and the help center describes them as "a provider that uses an
API key" (guide `sms-provider-api-key`). Do not name them in the help center, the FAQ or the site chat.

Where schools set things up: **Management Tools › Products & integrations** (`/account/integrations`),
tab **Integrations** for outside services and tab **Products** for Managira's own (student portal,
parent portal, Mira, Transportation). Who: managers, and staff a manager gave the
*Products & integrations* permission (`settings_integrations`). Every switch asks for the person's own
password, and each change is in the activity log.

| Integration | Where | Server settings (environment) | Help center guide |
| --- | --- | --- | --- |
| Text messages: Twilio | Integrations › Twilio SMS | `SETTINGS_ENCRYPTION_KEY` | `sms-twilio` |
| Text messages: Arkesel | Integrations › Arkesel SMS | `SETTINGS_ENCRYPTION_KEY`, `SMS_WEBHOOK_SECRET` (receipts) | `sms-provider-api-key` (this file for the name) |
| Text messages: Africa's Talking | Integrations › Africa's Talking SMS | same | `sms-provider-api-key` (this file) |
| WhatsApp Business | Integrations › WhatsApp Business | `META_APP_ID`, `META_APP_SECRET`, `WHATSAPP_EMBEDDED_SIGNUP_CONFIG_ID`, `WHATSAPP_WEBHOOK_VERIFY_TOKEN`, `WHATSAPP_REGISTRATION_PIN`, `META_GRAPH_API_VERSION` | `connect-whatsapp-business-to-message-parents` |
| Google Classroom | Integrations › Google Classroom | `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REDIRECT_URI` | `google-classroom-integration` |
| Calendar sync (Google, Outlook) | a person's Calendar › Sync | Google keys above; `MICROSOFT_CLIENT_ID`, `MICROSOFT_CLIENT_SECRET`, `MICROSOFT_REDIRECT_URI` | `calendar-sync-google-outlook-apple` |
| Stripe (families pay the school; the school's plan) | PayGira › Settings › Receiving money; Settings › Billing & Plan | `STRIPE_*` (see below) | `paygira-payments-arrears-and-payouts` |
| Paystack (where offered) | PayGira › Settings › Receiving money | `PAYSTACK_*` | this file; `docs/PAYSTACK_INTEGRATION_GUIDE.md` for the code |
| Single sign-on | Settings › Tenant configuration › Single sign-on | none | `single-sign-on`, `single-sign-on-it-administrators` |
| Mira | Products › Mira; Management › Mira | `ANTHROPIC_API_KEY`, `MIRA_*` | `mira-turn-on-and-access` |
| API service accounts | Management › Service accounts | none | `service-accounts-and-access-tokens`, `managira-api` |
| Email | built in (Managira sends it) | `SMTP_*` or `MAIL_*` | `email-notifications-reference` |

Saved keys (text providers, single sign-on secrets, calendar and Classroom sign-ins, two-step
secrets) are locked with the server's `SETTINGS_ENCRYPTION_KEY` (`docs/SETTINGS_ENCRYPTION_KEY.md`).
If it is missing or changed, saving says "Saving integration keys isn't available right now" and a
saved key says it can't be read: restore the original key or have the school enter the key again.
Never print or commit the real value.

---------------------------------------------------------------------------------------------------

## Text messages: the common flow (all three providers)

1. Open **Products & integrations › Integrations**. Each provider offered in the school's country has a
   card with a country badge (green *Available*, red *Not available*). Twilio is refused for schools in
   African countries; Arkesel covers GH, NG, TZ, ZA; Africa's Talking covers KE, UG, TZ, RW, MW, ZM, NG,
   CI, ET, GH, ZA (`integrationCoverage` in `views/account/settings.ejs`).
2. On the card press **⋮ › Activate** and confirm with your password. The card says *Setup Required*.
3. Fill the fields the card shows (below) and press **Save and test**. Managira checks the details with
   the provider first (no message is sent, no credit is used) and only then saves them.
4. The card now says *Ready (not in use)* or *Sends your texts* and shows **Connected · checked <date>**.
   **Check connection** repeats the check at any time. the card's test button (**Send**) sends one real text to a number
   the person types.
5. Only one provider sends a school's texts at a time (`sms_active_provider`). Activating and saving a
   provider makes it the one that sends; turning it off stops it.
6. From then on the Mail Room, report cards, bus notices and alerts text through it. Every text is
   simplified to plain characters and counted in 160-character parts; one send is limited to 612
   characters (4 messages). Provider answers reach staff as plain sentences (no credit, refused sender,
   bad keys), and a failure of that kind stops the rest of the batch.

A card's status line: *Connected*, *Needs attention: <reason>* or *Not checked yet*. A saved failure, or
a check older than 7 days, is repeated quietly once when the page opens, so an old error never lingers.

## Arkesel (Ghana, Nigeria, Tanzania, South Africa)

What the school needs: an Arkesel account with credit in its wallet. Arkesel bills the school; Managira
never touches the credit.

1. Sign in at <https://sms.arkesel.com>.
2. Open **API** in the left menu, choose **Generate new key** and copy it.
3. In Managira: Integrations › Arkesel SMS › **⋮ › Activate** (password).
4. Paste the key into **API Key**.
5. **Sender ID** is optional (up to 11 characters, letters and numbers). Blank works at once and sends
   from a shared sender, "Managira". In Ghana, AirtelTigo may filter unregistered senders; MTN and
   Telecel are more lenient. For branded delivery on every network, request a Sender ID in the Arkesel
   dashboard (a Letter of Authorization; approval takes up to 72 hours), then type it here.
6. Press **Save and test**. A good key shows *Connected*; a wrong key says Arkesel refused it.
7. Use the card's test button, type the school's own number and check it arrives.

How it works in code (`utils/smsIntegration.js`): `POST https://sms.arkesel.com/api/v2/sms/send` with the
header `api-key`; the balance check is `GET .../clients/balance-details`. A reply whose `status` is not
`success` is a failure with Arkesel's own message.

Troubleshooting: *invalid key* (copy it again, no spaces); *insufficient balance* (top up the wallet;
the batch stops there); one network never delivers (Sender ID, above); numbers are read with the school's
country, so `0244…` becomes `+233244…`.

## Africa's Talking (Kenya, Uganda, Tanzania, Rwanda, Malawi, Zambia, Nigeria, Côte d'Ivoire, Ethiopia, Ghana, South Africa)

What the school needs: an Africa's Talking account and an app, with airtime or SMS credit.

1. Sign in at <https://account.africastalking.com> and open (or create) the app.
2. In the app's settings, open its API key page, generate the key and copy it (Africa's Talking's own
   dashboard words may change). Note the account's **username**, the API
   username, not the app's display name.
3. In Managira: Integrations › Africa's Talking SMS › **⋮ › Activate** (password).
4. **Environment**: *Live* for real texts, *Sandbox* to try it (the username is then fixed to
   `sandbox` and nothing reaches a real phone; use Africa's Talking's simulator).
5. For *Live* type the **Live API username**.
6. Paste the key into **API Key**.
7. **Sender ID** is optional; Africa's Talking must have approved it for your country, otherwise leave it
   blank and it sends from its shared shortcode.
8. Press **Save and test**, then Send a test to a real number (Live).

How it works (`utils/smsIntegration.js`): `POST https://api.africastalking.com/version1/messaging`
(`api.sandbox.africastalking.com` for Sandbox) with the header `apiKey`, form fields `username`, `to`
(comma-separated), `message` and optionally `from`. A text counts as sent when any recipient answers
`Success`, `Sent`, `Queued` or `Buffered` (status code 100, 101 or 102).

Troubleshooting: *The supplied authentication is invalid* (wrong key or username, or the key belongs to
another app); *InsufficientBalance* (top up); a Sandbox text never arrives on a phone (expected).

## Twilio (United States and other countries outside Africa)

Full steps with pictures are in the help center guide `sms-twilio`. In short: a Twilio account; a Twilio
number that can send SMS, registered for business texting first (A2P 10DLC for a local number, or
toll-free verification), because US carriers block unregistered business texts; copy the **Account SID**
and **Auth Token**; Activate on the Twilio card, paste them with the number (with country code, e.g.
`+15551234567`), **Save and test**. Twilio signs its delivery receipts itself.

## Delivery receipts (Arkesel and Africa's Talking)

Providers post delivery status to `POST /account/sms/webhook/<provider>`. Arkesel and Africa's Talking
don't sign their posts, so the address carries a secret: set `SMS_WEBHOOK_SECRET` on the server (any
long random string) and add `https://managira.com/account/sms/webhook/arkesel?token=<secret>` (or
`.../africastalking?token=<secret>`) as the callback address in the provider's dashboard. Without the
secret the receipts are refused (403) and the log says so at start-up; sending never depends on it.

---------------------------------------------------------------------------------------------------

## WhatsApp Business

Help center guide: `connect-whatsapp-business-to-message-parents`. The school needs a phone number that
is not registered in the WhatsApp app, and a Facebook account to sign in to Meta. Steps: Integrations ›
WhatsApp Business › **⋮ › Activate** (password) › **Connect WhatsApp** and follow Meta's embedded sign-up
(business, number, verification, display name). The card then reads *Active & Connected*; **Send Test
Message** confirms a real message arrives. Server side: the Meta app
(`META_APP_ID`, `META_APP_SECRET`), the Embedded Sign-up configuration (`WHATSAPP_EMBEDDED_SIGNUP_CONFIG_ID`)
and the webhook (`GET/POST /account/whatsapp/webhook`, verified with `WHATSAPP_WEBHOOK_VERIFY_TOKEN`,
posts checked with `X-Hub-Signature-256`). Business-started messages need an approved message template: the guide has the steps (*Get a message
template approved*, *Get display name approved*).

## Stripe

Two separate uses, both with Managira's platform Stripe account:
- **The school's plan** (Settings › Billing & Plan): the school's saved card, charged by the renewal job.
- **Families paying the school** (PayGira › Settings › Receiving money): each school connects its own
  Stripe Express account through Stripe Connect inside Managira. Steps: PayGira › Settings › Receiving
  money › **Use Stripe** (or **Finish setting up**), enter the account password, complete Stripe's
  onboarding in the pop-up (business details, bank account, identity), then **Check it works**. The
  payout bank is changed only in Stripe's own account window (**Change**).
Server: `STRIPE_SECRET_KEY` / `STRIPE_PUBLISHABLE_KEY` (and the `_TEST_` / `_LIVE_` pairs), the Connect
keys `STRIPE_CONNECT_*`, and the webhook secrets `STRIPE_WEBHOOK_SECRET`, `STRIPE_CONNECT_WEBHOOK_SECRET`,
`STRIPE_FINANCE_WEBHOOK_SECRET`. Test or Live is one switch for every school (Admin › Billing rules ›
Payment settings). The webhook must be subscribed to payments, refunds (`charge.refunded`,
`charge.refund.updated`) and disputes (`charge.dispute.*`).

## Paystack (where offered)

For schools in countries Paystack supports. PayGira › Settings › Receiving money › **Use Paystack**, then
under **Cards and accounts** press **+ Add a Paystack account**: choose *Bank* or *Mobile money*, enter
the school or business name and the name on the account, then the bank and account number, or the wallet
provider (MTN, Telecel, AirtelTigo) and number. Managira creates the Paystack subaccount and the account
shows a **Main** switch (one only; families pay into the main one). Server: `PAYSTACK_ENABLED`,
`PAYSTACK_SECRET_KEY` / `PAYSTACK_PUBLIC_KEY` (and the `_LIVE_` pair), `PAYSTACK_WEBHOOK_SECRET`; the
code is described in `docs/PAYSTACK_INTEGRATION_GUIDE.md`.

## Google Classroom

Help center guide: `google-classroom-integration`. Steps for the school: Integrations › Google Classroom ›
**⋮ › Activate** (password) › **Connect** with a Google account that can create courses, choose
what is kept in step (courses per class or per subject, which assessments become assignments, grades each
way, parent invitations) and run the first sync. Each student needs their email address in Managira.
Server: a Google Cloud OAuth client (`GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REDIRECT_URI`)
with the Classroom scopes in `GOOGLE_CLASSROOM_SCOPES`, each also listed in Google Cloud › Data Access.

## Calendar sync (Google Calendar and Outlook)

Help center guide: `calendar-sync-google-outlook-apple`. A person opens Calendar › **Sync**, presses
**Connect** beside Google or Outlook, signs in, and Managira makes one calendar named "Managira ·
<school>" in their account. Only providers set up on the server are shown. Google needs only the
`calendar.app.created` scope. Outlook is the Microsoft app "Managira SIS": `MICROSOFT_CLIENT_ID`,
`MICROSOFT_CLIENT_SECRET` and `MICROSOFT_REDIRECT_URI`
(`https://managira.com/common/calendar/connect/outlook/callback`, the one address registered with
Microsoft).

## Single sign-on

Help center guides: `single-sign-on` (managers) and `single-sign-on-it-administrators` (the school's
IT). A manager (not any other role) opens Settings › Tenant configuration › Single sign-on, chooses SAML
or OpenID Connect, enters the provider's details, presses **Test**, confirms with their password and
turns it on; each member of staff then signs in one way (provider or password). The main manager always
keeps a password.

## Mira

Help center guide: `mira-turn-on-and-access`. Products › Mira › **Turn on** (password), then Management ›
Mira to give each member of staff *Use Mira*. Server: `ANTHROPIC_API_KEY` (and the model settings) in the
Mira service, `MIRA_INTERNAL_URL`, `MIRA_PREVIEW_SECRET`.

## API service accounts

Help center guides: `service-accounts-and-access-tokens`, `managira-api`. Management › Service accounts ›
create an account, choose the API areas it may read, copy the token once (it is shown only then).

## Email

Managira sends all email itself (`SMTP_*` or `MAIL_*` on the server, `reminders@managira.com` for codes
and reminders, `reports@managira.com` for report cards). A school does not set anything up.

---------------------------------------------------------------------------------------------------

## When something doesn't connect

1. Read the card's status line first: it has the provider's own reason in plain words.
2. **Check connection** (no credit used). If it passes but texts fail, look at the Mail Room history for
   that message: its row names the plain reason.
3. "Saving integration keys isn't available right now" or "A saved key can't be read" means the server's
   `SETTINGS_ENCRYPTION_KEY` is missing or different: see `docs/SETTINGS_ENCRYPTION_KEY.md`;
   `/health/detail` (server only) shows `settingsKey: ok | missing | invalid`.
4. A provider that works from its own website but not here: confirm the school's country (the card's
   badge), the key has no spaces, and (Africa's Talking) the environment and username match the key.
