"use strict";
// What a Payment field in the Custom editor (feature form_payments) costs, worked out ONLY here,
// on the server, from the section's saved prices and what the family chose. An amount sent by the
// browser is never believed: a fixed price and a price per choice come from the section.
//
// A field's prices (`field.pay`):
//   { kind: "fixed",    price: 12.5, qty: true, maxQty: 10 }                price (x quantity)
//   { kind: "choices",  items: [{ label: "Medium", price: 18 }], qty: true } price of the chosen item (x quantity)
// Money is worked in whole cents so nothing drifts; the answer keeps the computed `amount`.

const MAX_AMOUNT = 1000000; // dollars, for one answer
const MAX_ITEMS = 30;
const MAX_QTY = 100;
const KINDS = ["fixed", "choices"];

const text = (value, max) => String(value == null ? "" : value).replace(/\s+/g, " ").trim().slice(0, max);
const cents = (dollars) => Math.round(Number(dollars) * 100 + 1e-9);

// A price a school typed: a finite number above zero, at most MAX_AMOUNT, in dollars and cents.
function priceOf(value) {
  if (value === null || value === undefined || value === "" || typeof value === "boolean") return null;
  const n = Number(String(value).replace(/[$,\s]/g, ""));
  if (!Number.isFinite(n) || n <= 0 || n > MAX_AMOUNT) return null;
  return cents(n) / 100;
}

// The prices as the editor sent them, made safe. Never throws; unknown or broken values are dropped.
function normalizePay(raw) {
  const given = raw && typeof raw === "object" ? raw : {};
  const kind = KINDS.includes(given.kind) ? given.kind : "fixed";
  const pay = { kind };
  {
    pay.qty = given.qty === true;
    const max = Number.parseInt(given.maxQty, 10);
    pay.maxQty = Number.isInteger(max) && max >= 1 ? Math.min(max, MAX_QTY) : 10;
  }
  if (kind === "fixed") {
    const price = priceOf(given.price);
    if (price !== null) pay.price = price;
  } else if (kind === "choices") {
    const seen = new Set();
    pay.items = (Array.isArray(given.items) ? given.items : []).map((item) => ({ label: text(item && item.label, 120), price: priceOf(item && item.price) }))
      .filter((item) => item.label && item.price !== null && !seen.has(item.label.toLowerCase()) && seen.add(item.label.toLowerCase()))
      .slice(0, MAX_ITEMS);
  }
  return pay;
}

// Whether the prices are complete enough to take a payment.
function isReady(pay) {
  if (!pay) return false;
  if (pay.kind === "fixed") return pay.price > 0;
  if (pay.kind === "choices") return Array.isArray(pay.items) && pay.items.length > 0;
  return false;
}

const asObject = (raw) => (raw && typeof raw === "object" && !Array.isArray(raw) ? raw : null);

// What a family chose, for one field: { value } (value null when they chose nothing), or { error }.
// `value` is what is saved: { amount, choice?, qty? } with the amount worked out here.
function compute(field, raw) {
  if (raw === undefined || raw === null || raw === "" || raw === false) return { value: null };
  const pay = field && field.pay;
  if (!isReady(pay)) return { error: "this payment isn't set up yet. Ask the school." };
  const given = asObject(raw);
  let unit = 0;
  let value;
  let qty = 1;
  if (pay.qty) {
    const asked = given && given.qty !== undefined && given.qty !== null && given.qty !== "" ? Number(given.qty) : 1;
    if (!Number.isInteger(asked) || asked < 1 || asked > pay.maxQty) return { error: `choose a quantity from 1 to ${pay.maxQty}.` };
    qty = asked;
  }
  if (pay.kind === "fixed") {
    if (given && given.qty === 0) return { value: null };
    unit = cents(pay.price);
    value = pay.qty ? { qty } : {};
  } else {
    const label = text(given ? given.choice : raw, 120);
    if (!label) return { value: null };
    const item = pay.items.find((entry) => entry.label === label);
    if (!item) return { error: "choose one of the options." };
    unit = cents(item.price);
    value = { choice: item.label, ...(pay.qty ? { qty } : {}) };
  }
  const total = unit * qty;
  if (!(total > 0) || total > MAX_AMOUNT * 100) return { error: "that comes to too much." };
  return { value: { ...value, amount: total / 100 }, cents: total };
}

// The total, in cents, of a section's payment fields in one answer (recomputed from the choices,
// never from a saved amount). Fields hidden or retired count nothing.
function totalOf(section, data) {
  let total = 0;
  const lines = [];
  for (const field of (section && section.fields) || []) {
    if (field.type !== "payment" || field.retired) continue;
    const raw = data ? data[field.id] : undefined;
    if (raw === undefined || raw === null) continue;
    const result = compute(field, raw);
    if (result.error || result.cents == null) continue;
    total += result.cents;
    lines.push({ field: field.id, label: field.label, cents: result.cents, value: result.value });
  }
  return { cents: Math.min(total, MAX_AMOUNT * 100), lines };
}

const hasPaymentField = (section) => ((section && section.fields) || []).some((field) => field.type === "payment" && !field.retired && isReady(field.pay));

const money = (c) => `$${(c / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

// An answer as words ("Medium x 2 - $36.00").
function words(field, value) {
  const v = asObject(value);
  if (!v) return "";
  const c = Number.isFinite(Number(v.amount)) ? cents(v.amount) : 0;
  const parts = [v.choice ? `${v.choice}${v.qty > 1 ? ` x ${v.qty}` : ""}` : v.qty > 1 ? `x ${v.qty}` : ""].filter(Boolean);
  return [...parts, money(c)].join(" - ");
}

module.exports = { MAX_AMOUNT, MAX_ITEMS, KINDS, priceOf, normalizePay, isReady, compute, totalOf, hasPaymentField, money, words, cents };
