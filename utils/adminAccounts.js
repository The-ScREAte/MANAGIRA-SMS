"use strict";

// Rules for Managira's own accounts (Admin, Mini Admin, Internal Worker): who they are, and the
// protections that keep the platform from locking itself out. Used by the Super Admin pages.

const PLATFORM_TYPES = ["Admin", "Mini Admin", "Internal Worker"];

const isPlatformType = (type) => PLATFORM_TYPES.includes(String(type || "").trim());

// A positive whole number from a form or an address, or null. "12abc", "0x9", "-3", "1e3" are not ids.
function idOf(value) {
  if (typeof value === "number") return Number.isSafeInteger(value) && value > 0 && value <= 2147483647 ? value : null;
  if (typeof value === "object" && value !== null) return null;
  const text = String(value == null ? "" : value);
  if (!/^[1-9]\d{0,9}$/.test(text)) return null;
  const id = Number(text);
  return id <= 2147483647 ? id : null;
}

// Ids from a form field that may come as one value or a list (a bulk action). Nothing else passes.
function idsOf(value, { max = 500 } = {}) {
  const list = Array.isArray(value) ? value : value === undefined || value === null || value === "" ? [] : [value];
  if (list.length > max) return null;
  const ids = list.map(idOf);
  return ids.every((id) => id !== null) ? [...new Set(ids)] : null;
}

// The account only if it is one of Managira's own (no school). Anyone else is "not an admin user":
// a school's staff are never changed through the admin-user pages.
async function platformUser(db, userId) {
  const id = idOf(userId);
  if (!id) return null;
  const { rows } = await db.query(
    `SELECT user_id, first_name, last_name, email, account_type::text AS account_type, COALESCE(on_hold, FALSE) AS on_hold, organization_id
       FROM users WHERE user_id = $1 AND organization_id IS NULL AND account_type::text = ANY($2::text[])`,
    [id, PLATFORM_TYPES]
  );
  return rows[0] || null;
}

// How many other full Admins can still sign in. Zero means this one is the last.
async function otherActiveAdmins(db, exceptUserId) {
  const { rows } = await db.query(
    `SELECT COUNT(*)::int AS n FROM users
      WHERE account_type::text = 'Admin' AND organization_id IS NULL AND COALESCE(on_hold, FALSE) = FALSE
        AND password IS NOT NULL AND user_id <> $1`,
    [Number(exceptUserId) || 0]
  );
  return rows[0].n;
}

// True when changing this account (hold, delete, demote) would leave nobody who can sign in as a
// full Admin. Only an active, full Admin counts as one to protect.
async function isLastAdmin(db, target) {
  if (!target || target.account_type !== "Admin" || target.organization_id) return false;
  if (target.on_hold) return false;
  return (await otherActiveAdmins(db, target.user_id)) === 0;
}

const normalizeEmail = (value) => String(value == null ? "" : value).trim().toLowerCase();
const validEmail = (value) => value.length <= 254 && /^[^\s@<>()[\]\\,;:"]+@[^\s@<>()[\]\\,;:"]+\.[^\s@<>()[\]\\,;:"]{2,}$/.test(value);

// A name typed in a form: trimmed, no control characters, at most `max` characters.
function cleanText(value, max = 120) {
  return String(value == null ? "" : value).replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
}

// Whether an address someone typed is a web link anyone can safely follow (https or http, nothing else).
function webLink(value, max = 500) {
  const text = String(value == null ? "" : value).trim();
  if (!text || text.length > max || /[\s<>"'`]/.test(text)) return null;
  try {
    const url = new URL(text);
    return /^https?:$/.test(url.protocol) && url.hostname ? url.toString() : null;
  } catch (_) {
    return null;
  }
}

// A file name for a download, safe in a header: plain letters, digits, dots, dashes and underscores.
function downloadName(base, extension) {
  const stem = String(base || "export").normalize("NFKD").replace(/[̀-ͯ]/g, "").replace(/[^A-Za-z0-9._-]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 80) || "export";
  return `${stem}${extension || ""}`;
}

// The address an emailed link starts with: the site's own, never the request's Host header.
function siteBase(req) {
  const configured = require("./emailLinks").BASE_URL;
  if (process.env.NODE_ENV === "production") return configured;
  return `${req.protocol}://${req.get("host")}`;
}

module.exports = { PLATFORM_TYPES, isPlatformType, idOf, idsOf, platformUser, otherActiveAdmins, isLastAdmin, normalizeEmail, validEmail, cleanText, webLink, downloadName, siteBase };
