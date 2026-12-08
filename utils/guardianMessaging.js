// Shared "send to guardians" logic used by every page that offers a
// Send by SMS / Send by WhatsApp button (report cards, announcements,
// transcripts, transportation updates). Keeping this in one place means
// every page checks readiness and sends the same way, instead of each
// page re-implementing its own provider plumbing.
const { getSmsIntegrationStatus, getTenantSmsCredentials, sendSms } = require("./smsIntegration");
const { getWhatsappIntegrationStatus, getWhatsappMessagingCredentials, sendWhatsappTextMessage, sendWhatsappDocumentMessage } = require("./whatsappIntegration");
const { toInternationalPhone, INVALID_PHONE_MESSAGE } = require("./phoneNumber");
const { sendEmailSafely, renderCleanEmail, escapeHtml } = require("./emailHelper");
const { isEmailEnabledForRecipient } = require("./emailPreferences");
const { plainSendError } = require("./sendErrors");
const { isSecretsUnavailable } = require("./secretsUnavailable");

function safeString(value) {
  return String(value == null ? "" : value).trim();
}

// Fills {{placeholders}} in a message template. Unknown placeholders are
// dropped rather than left in the text, so a typo never leaks "{{foo}}"
// into a message a parent actually reads.
function renderMessageTemplate(template, vars = {}) {
  return safeString(template).replace(/\{\{\s*(\w+)\s*\}\}/g, (match, key) => {
    const value = vars[key];
    return value == null ? "" : String(value);
  });
}

// Cost trap #1: a single em-dash, curly quote, or emoji anywhere in an SMS
// body forces the whole message into UCS-2 encoding, dropping the segment
// size from 160 chars to 70 — roughly doubling the SMS cost for a message
// that otherwise would've fit in one segment. Providers bill per segment,
// not per message, so this matters. Applied to SMS bodies only — WhatsApp
// has no such penalty and can keep full Unicode.
function sanitizeForSms(text) {
  return safeString(text)
    .replace(/[—–]/g, "-")        // em dash, en dash
    .replace(/[‘’ʼ`´]/g, "'") // curly single quotes, backtick
    .replace(/[“”]/g, '"')        // curly double quotes
    .replace(/…/g, "...")              // ellipsis
    .replace(/[→←↔]/g, "->") // arrows
    // Accented letters keep their letter ("José" -> "Jose") instead of vanishing.
    .normalize("NFD").replace(/[\u0300-\u036f]/g, "")
    .replace(/[^\x00-\x7F]/g, "")           // anything else non-ASCII (emoji, etc.)
    .replace(/[ \t]+/g, " ")
    .trim();
}

// A message as email paragraphs: escaped (staff typed it), line breaks kept, web addresses as links.
function messageParagraphs(text) {
  const linkify = (html) => html.replace(/\bhttps?:\/\/[^\s<]+/g, (match) => {
    // Punctuation or an escaped quote right after an address isn't part of it.
    const url = match.replace(/(?:&(?:quot|#39|gt|lt);|[.,;:!?)\]])+$/, "");
    return `<a href="${url}">${url}</a>${match.slice(url.length)}`;
  });
  return safeString(text)
    .split(/\r?\n\s*\r?\n/)
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => linkify(escapeHtml(part)).replace(/\r?\n/g, "<br>"));
}

// "Hi Jordan Diaz," unless the message greets them itself or no real name is known.
function emailGreeting(guardianName, message) {
  if (/^\s*(hi|hello|hey|dear|greetings|good (morning|afternoon|evening))\b/i.test(safeString(message))) return "";
  const name = safeString(guardianName);
  if (!name || /^(parent|guardian|parents?\s*\/\s*guardians?)$/i.test(name)) return "Hello,";
  return `Hi ${escapeHtml(name)},`;
}

function isValidEmailAddress(value) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(safeString(value));
}

// GSM-7 (plain ASCII, the common case after sanitizeForSms) fits 160 chars
// in one segment, 153/part after that (7 chars reserved per part for the
// concatenation header). Any remaining non-GSM-7 character forces UCS-2:
// 70 chars single, 67/part. Mirrors the same math the live counter in
// guardianBroadcast.js uses, so server-side validation agrees with what
// the admin saw before hitting Send.
function countSmsSegments(text) {
  const value = safeString(text);
  const isGsm7 = /^[\x00-\x7F]*$/.test(value);
  const singleLimit = isGsm7 ? 160 : 70;
  const partLimit = isGsm7 ? 153 : 67;
  // [ ] { } \ ^ ~ | and the euro sign take two places in a text message.
  const length = isGsm7 ? value.length + (value.match(/[\[\]{}\\^~|]/g) || []).length : value.length;
  if (length === 0) return { length: 0, segments: 0, encoding: isGsm7 ? "GSM-7" : "UCS-2", limit: singleLimit };
  const segments = length <= singleLimit ? 1 : Math.ceil(length / partLimit);
  return { length, segments, encoding: isGsm7 ? "GSM-7" : "UCS-2", limit: singleLimit };
}

// A one-off text (alert, bus notice) made safe to send: simple characters, and cut at a word
// before `max` characters rather than in the middle of one.
function clipForSms(text, max = 300) {
  const clean = sanitizeForSms(text);
  if (clean.length <= max) return clean;
  const cut = clean.slice(0, max - 3);
  const at = cut.lastIndexOf(" ");
  return `${(at > max * 0.6 ? cut.slice(0, at) : cut).trim()}...`;
}

// The longest text Managira sends: 4 messages' worth (612 characters). Longer ones are refused
// before anything is sent, so no parent gets half a message and no school is billed for six parts.
const MAX_SMS_SEGMENTS = 4;
const MAX_SMS_CHARS = MAX_SMS_SEGMENTS * 153;
// A sentence for staff, or "" when the text is fine to send: used by every screen that sends a text.
function textTooLongMessage(text) {
  const info = countSmsSegments(sanitizeForSms(text));
  return info.segments > MAX_SMS_SEGMENTS
    ? `This text is too long (${info.length} characters, about ${info.segments} text messages). Keep it under ${MAX_SMS_CHARS} characters.`
    : "";
}

// "Sent to 42 parents. 3 have no phone number." / "... 2 couldn't be sent." One sentence for
// every text screen. `results` are sendGuardianMessages' entries.
function summarizeSend(results, { noun = "parent", channelLabel = "" } = {}) {
  const list = Array.isArray(results) ? results : [];
  const sent = list.filter((r) => r && r.success && !r.skipped).length;
  const noPhone = list.filter((r) => r && r.code === "no_phone").length;
  const badNumber = list.filter((r) => r && r.code === "bad_number").length;
  const skipped = list.filter((r) => r && (r.skipped || r.code === "opted_out")).length;
  const other = list.filter((r) => r && !r.success && !r.skipped && !["no_phone", "bad_number", "opted_out"].includes(r.code)).length;
  const plural = (n, word) => `${n} ${n === 1 ? word : `${word.replace(/y$/, "ie")}s`}`;
  const parts = [`Sent to ${plural(sent, noun)}${channelLabel ? ` by ${channelLabel}` : ""}.`];
  if (noPhone) parts.push(`${noPhone} ${noPhone === 1 ? "has" : "have"} no phone number.`);
  if (badNumber) parts.push(`${badNumber} ${badNumber === 1 ? "has a number that can't" : "have numbers that can't"} receive texts.`);
  if (skipped) parts.push(`${skipped} skipped (already sent or opted out).`);
  if (other) {
    const reason = (list.find((r) => r && !r.success && !r.skipped && !["no_phone", "bad_number", "opted_out"].includes(r.code)) || {}).error;
    parts.push(`${other} couldn't be sent${reason ? `: ${reason}` : "."}`);
  }
  return parts.join(" ");
}

// What a page should show/hide its Send buttons based on — call once per
// page load, not per recipient.
async function getMessagingChannelStatus(dbClient, organizationId) {
  if (!organizationId) {
    return { sms: { ready: false }, whatsapp: { ready: false } };
  }

  const [smsStatus, whatsappStatus] = await Promise.all([
    getSmsIntegrationStatus(dbClient, organizationId).catch(() => null),
    getWhatsappIntegrationStatus(dbClient, organizationId).catch(() => null),
  ]);

  const activeProvider = smsStatus?.activeProvider || "";
  const activeProviderInfo = activeProvider ? smsStatus.providers[activeProvider] : null;

  // A provider counts only when it is switched on, saved and its keys can still be read: otherwise
  // the screens would offer a text that fails on the first send.
  const smsReady = Boolean(activeProvider && activeProviderInfo?.configured && activeProviderInfo?.activated !== false
    && activeProviderInfo?.credentialsReadable !== false);
  return {
    sms: {
      ready: smsReady,
      needsSenderId: Boolean(smsReady && activeProvider !== "twilio" && !activeProviderInfo?.senderId),
      provider: activeProvider || null,
      providerLabel: activeProvider
        ? { arkesel: "Arkesel", africastalking: "Africa's Talking", twilio: "Twilio" }[activeProvider] || activeProvider
        : null,
    },
    whatsapp: {
      ready: Boolean(whatsappStatus?.shouldShowFeatures),
    },
    // Email goes through Managira's own transactional mail sender (not a
    // per-tenant provider), so it's always available — no activation gate.
    email: {
      ready: true,
    },
  };
}

// recipients: [{ phone, guardianName, studentName, ...extra template vars }]
// Returns [{ phone, guardianName, success, error }] — one entry per recipient,
// so the caller can show "sent to 8 of 10 guardians" style summaries.
// onResult(result, index), if given, fires right after EACH recipient's own
// send attempt resolves (not after the whole batch) — lets a caller that
// isn't awaiting this whole call persist per-recipient status as it happens.
async function sendGuardianMessages(dbClient, organizationId, options) {
  const {
    channel,
    recipients,
    messageTemplate,
    schoolName,
    documentUrl,
    documentCaption,
    emailSubject,
    // Email only: the kind of optional email a parent can turn off. A message staff write to
    // families is the school reaching them and carries none; a caller sending report cards
    // passes "report_card_email", and a parent who turned those off is skipped (and told so).
    emailCategory = null,
    onResult,
  } = options;

  const normalizedChannel = safeString(channel).toLowerCase();
  const list = Array.isArray(recipients) ? recipients : [];
  if (!normalizedChannel || !["sms", "whatsapp", "email"].includes(normalizedChannel)) {
    throw new Error("Unsupported channel.");
  }
  if (!list.length) {
    throw new Error("No recipients were found for this channel.");
  }
  if (!safeString(messageTemplate)) {
    throw new Error("Message is required.");
  }

  const results = [];
  function push(result) {
    results.push(result);
    if (typeof onResult === "function") onResult(result, results.length - 1);
  }

  if (normalizedChannel === "sms") {
    const tenant = await getTenantSmsCredentials(dbClient, organizationId);
    const tooLong = textTooLongMessage(messageTemplate);
    if (tooLong) throw new Error(tooLong);
    // The same number gets the same text once: two parents sharing a phone, or a double click.
    const sentKeys = new Set();
    let stopped = null; // a provider answer that would repeat for everyone (no credit, bad keys)
    for (const recipient of list) {
      const phone = safeString(recipient.phone);
      const guardianName = recipient.guardianName || "";
      const message = sanitizeForSms(renderMessageTemplate(messageTemplate, { ...recipient, schoolName }));
      if (!phone) {
        push({ phone: "", guardianName, success: false, code: "no_phone", error: "No phone number on file." });
        continue;
      }
      const international = toInternationalPhone(phone, tenant.countryCode);
      if (!international) {
        push({ phone, guardianName, success: false, code: "bad_number", error: INVALID_PHONE_MESSAGE });
        continue;
      }
      if (stopped) {
        push({ phone, guardianName, success: false, code: stopped.code, error: `Not sent. ${stopped.message}` });
        continue;
      }
      const key = `${international}|${message}`;
      if (sentKeys.has(key)) {
        push({ phone, guardianName, success: true, duplicate: true });
        continue;
      }
      try {
        // eslint-disable-next-line no-await-in-loop
        await sendSms(tenant, message, [phone]);
        sentKeys.add(key);
        push({ phone, guardianName, success: true });
      } catch (error) {
        const reason = plainSendError(error?.message);
        // A server that can't open the school's saved keys fails every text the same way: stop the batch there.
        if (error && (error.fatal || isSecretsUnavailable(error) || /SETTINGS_ENCRYPTION_KEY/.test(String(error.message || "")))) stopped = { code: error.code || "unavailable", message: reason };
        push({ phone, guardianName, success: false, code: error?.code || "failed", error: reason });
      }
    }
    return results;
  }

  if (normalizedChannel === "email") {
    for (const recipient of list) {
      const email = safeString(recipient.email);
      const message = renderMessageTemplate(messageTemplate, { ...recipient, schoolName });
      if (!email) {
        push({ email: "", guardianName: recipient.guardianName || "", success: false, error: "Missing email address." });
        continue;
      }
      if (!isValidEmailAddress(email)) {
        push({ email, guardianName: recipient.guardianName || "", success: false, error: "Invalid email address." });
        continue;
      }
      try {
        // The school's own message, in its name: the subject staff gave it, or "Message from <school>".
        const subjectText = safeString(emailSubject).replace(/\s+/g, " ");
        const subject = subjectText || (safeString(schoolName) ? `Message from ${safeString(schoolName)}` : "Message from your school");
        const html = renderCleanEmail({
          title: subject,
          showTitle: Boolean(subjectText),
          greeting: emailGreeting(recipient.guardianName, message),
          paragraphs: messageParagraphs(message),
          security: /\bCode:\s*\S+/.test(message)
            ? "This message includes the code for its link. Use it only on the page the link opens, and don't share it."
            : /You will need a code to open it/i.test(message)
            ? `The link in this message needs a code. ${safeString(schoolName) || "Your school"} will share it with you separately. Never give the code to anyone else.`
            : "This message is from your school, sent through Managira. We never ask for your password or card number by email.",
          schoolName: safeString(schoolName),
          organizationId,
        });
        // A parent who turned this kind of email off isn't sent it, and the history says so
        // (never "sent").
        // eslint-disable-next-line no-await-in-loop
        if (emailCategory && !(await isEmailEnabledForRecipient(dbClient, email, emailCategory))) {
          push({ email, guardianName: recipient.guardianName || "", success: false, skipped: true, error: "This parent turned off these emails." });
          continue;
        }
        // eslint-disable-next-line no-await-in-loop
        const sent = await sendEmailSafely(
          {
            to: email,
            subject,
            html,
            ...(emailCategory ? { category: emailCategory, optOutChecked: true } : {}),
            onBehalfOf: organizationId,
          },
          "Guardian Notification Email"
        );
        push({ email, guardianName: recipient.guardianName || "", success: Boolean(sent), error: sent ? undefined : "Send failed." });
      } catch (error) {
        push({ email, guardianName: recipient.guardianName || "", success: false, error: plainSendError(error?.message) });
      }
    }
    return results;
  }

  // WhatsApp
  const credentials = await getWhatsappMessagingCredentials(dbClient, organizationId);
  if (!credentials.configured || !credentials.phoneNumberId || !credentials.accessToken) {
    throw new Error("WhatsApp is not connected for this school yet. A manager can connect it in Management Tools > Products & integrations.");
  }

  for (const recipient of list) {
    const rawPhone = safeString(recipient.phone);
    const message = renderMessageTemplate(messageTemplate, { ...recipient, schoolName });
    if (!rawPhone) {
      push({ phone: "", guardianName: recipient.guardianName || "", success: false, code: "no_phone", error: "No phone number on file." });
      continue;
    }
    const international = toInternationalPhone(rawPhone, credentials.countryCode);
    if (!international) {
      push({ phone: rawPhone, guardianName: recipient.guardianName || "", success: false, code: "bad_number", error: INVALID_PHONE_MESSAGE });
      continue;
    }
    const phone = international.slice(1);
    try {
      if (documentUrl) {
        // eslint-disable-next-line no-await-in-loop
        await sendWhatsappDocumentMessage(credentials.accessToken, credentials.phoneNumberId, {
          to: phone,
          documentLink: documentUrl,
          caption: message,
          filename: documentCaption || "Document.pdf",
        });
      } else {
        // eslint-disable-next-line no-await-in-loop
        await sendWhatsappTextMessage(credentials.accessToken, credentials.phoneNumberId, { to: phone, text: message });
      }
      push({ phone, guardianName: recipient.guardianName || "", success: true });
    } catch (error) {
      const reason = plainSendError(error?.response?.data?.error?.message || error?.message);
      push({ phone, guardianName: recipient.guardianName || "", success: false, error: reason });
    }
  }
  return results;
}

module.exports = {
  renderMessageTemplate,
  sanitizeForSms,
  countSmsSegments,
  MAX_SMS_CHARS,
  MAX_SMS_SEGMENTS,
  textTooLongMessage,
  clipForSms,
  summarizeSend,
  isValidEmailAddress,
  getMessagingChannelStatus,
  sendGuardianMessages,
};
