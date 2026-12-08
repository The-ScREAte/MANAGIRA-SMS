"use strict";

// What a send tells the person who pressed it: a few short lines, one idea each, never raw provider
// text. The Send report dialog, Notify parents and the Mail Room read the same lines.
//
//   describeSend({ channels: [{ channel, results, noContact, unusable, alreadySent: [...] }], timeZone })
//   -> { lines: [{ channel, tone, text }], message }
//
// `results` are sendGuardianMessages' entries for the people it was really asked to reach: contacts
// that don't exist or can't receive a message are set aside BEFORE sending and only counted here.
// `alreadySent` entries are { studentName, guardianName, contact, at }: a contact the report already
// went to, left out so nobody gets it twice.

const { plainSendError } = require("./sendErrors");

const LABEL = { sms: "Text message", whatsapp: "WhatsApp", email: "Email" };
const BY = { sms: "by text", whatsapp: "by WhatsApp", email: "by email" };

function plural(n, one, many) {
  return `${n} ${n === 1 ? one : many}`;
}

// ••••8361 or j•••@school.org: enough to recognise a number, never the whole of it.
function maskContact(value) {
  const text = String(value || "").trim();
  if (!text) return "";
  if (text.includes("@")) {
    const [name, domain] = text.split("@");
    return `${name.slice(0, 1)}•••@${domain}`;
  }
  const digits = text.replace(/\D/g, "");
  return digits.length >= 4 ? `••••${digits.slice(-4)}` : "••••";
}

function dayText(at, timeZone) {
  if (!at) return "";
  const date = at instanceof Date ? at : new Date(at);
  if (Number.isNaN(date.getTime())) return "";
  try {
    return new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", ...(timeZone ? { timeZone } : {}) }).format(date);
  } catch (_) {
    return new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric" }).format(date);
  }
}

function describeSend({ channels, timeZone } = {}) {
  const lines = [];
  const list = Array.isArray(channels) ? channels : [];
  list.forEach((entry) => {
    const { channel } = entry;
    const results = Array.isArray(entry.results) ? entry.results : [];
    const sent = results.filter((r) => r && r.success && !r.skipped && !r.duplicate).length; // the same text to the same number counts once
    const optedOut = results.filter((r) => r && (r.code === "opted_out" || (r.skipped && r.code !== "already_sent"))).length;
    const failed = results.filter((r) => r && !r.success && !r.skipped && r.code !== "opted_out");
    const noun = channel === "email" ? "family" : "parent";
    const nouns = channel === "email" ? "families" : "parents";
    const already = Array.isArray(entry.alreadySent) ? entry.alreadySent : [];
    const noContact = Number(entry.noContact || 0);
    const unusable = Number(entry.unusable || 0);
    const add = (tone, text) => lines.push({ channel, tone, text });

    // Messages and people differ when a parent has several children in the send: say both, plainly.
    const reached = new Set(results.filter((r) => r && r.success && !r.skipped).map((r) => String(r.phone || r.email || "").toLowerCase()).filter(Boolean)).size || sent;
    if (sent && reached < sent) add("ok", `Sent ${plural(sent, "message", "messages")} to ${plural(reached, noun, nouns)} ${BY[channel]}.`);
    else if (sent) add("ok", `Sent to ${plural(sent, noun, nouns)} ${BY[channel]}.`);
    else if (!failed.length) add("note", `Nothing was sent ${BY[channel]}.`);

    const one = (n) => (n === 1 ? ["has", "was", "it"] : ["have", "were", "they"]);
    if (noContact) {
      const [has, was] = one(noContact);
      add("note", `${plural(noContact, "parent", "parents")} ${has} no ${channel === "email" ? "email address" : "phone number"} on file and ${was} left out.`);
    }
    if (unusable) {
      const [, was, it] = one(unusable);
      add("note", channel === "email"
        ? `${plural(unusable, "email address", "email addresses")} can't be used, so ${it} ${was} left out.`
        : `${plural(unusable, "number", "numbers")} can't receive messages, so ${it} ${was} left out.`);
    }
    if (optedOut) {
      const [, was] = one(optedOut);
      add("note", `${plural(optedOut, "family chose", "families chose")} not to receive these emails and ${was} left out.`);
    }

    if (already.length) {
      // One line per contact, however many children it was sent for.
      const byContact = new Map();
      already.forEach((a) => {
        const key = String(a.contact || "").toLowerCase();
        const row = byContact.get(key) || { contact: a.contact, students: [], at: a.at };
        if (a.studentName && !row.students.includes(a.studentName)) row.students.push(a.studentName);
        if (a.at && (!row.at || new Date(a.at) > new Date(row.at))) row.at = a.at;
        byContact.set(key, row);
      });
      const groups = [...byContact.values()];
      if (groups.length <= 3) {
        groups.forEach((g) => {
          const who = g.students.length ? ` for ${g.students[0]}${g.students.length > 1 ? ` and ${g.students.length - 1} more` : ""}` : "";
          const when = dayText(g.at, timeZone);
          add("skip", `Already sent to ${maskContact(g.contact)}${who}${when ? ` on ${when}` : ""}. Left out so it isn't sent twice. Use Edit contacts to send it again.`);
        });
      } else {
        add("skip", `${plural(groups.length, "contact", "contacts")} already received this earlier and ${groups.length === 1 ? "was" : "were"} left out so nothing is sent twice. Use Edit contacts to send again.`);
      }
    }

    if (failed.length) {
      const reasons = [...new Set(failed.map((r) => plainSendError(r.error)).filter(Boolean))];
      const why = reasons.length === 1 ? ` ${reasons[0]}` : "";
      add("fail", `${plural(failed.length, "message couldn't", "messages couldn't")} be sent.${why}`);
    }
  });

  const multi = new Set(lines.map((l) => l.channel)).size > 1;
  const message = lines.map((l) => (multi ? `${LABEL[l.channel] || l.channel}: ${l.text}` : l.text)).join(" ");
  return { lines, message };
}

module.exports = { describeSend, maskContact, dayText };
