"use strict";

// How a payment was made, in words a secretary or a parent reads. One list for every PayGira page and
// document, so a method Stripe names (us_bank_account, apple_pay, link) never reaches a screen as code.
const NAMES = {
  card: "Card", stripe: "Card", paystack: "Card", apple_pay: "Apple Pay", google_pay: "Google Pay", link: "Link",
  us_bank_account: "Bank account (ACH)", ach: "Bank account (ACH)", cashapp: "Cash App Pay", affirm: "Affirm",
  afterpay_clearpay: "Afterpay", klarna: "Klarna", autopay: "Automatic payment",
  momo: "Mobile money", mobile_money: "Mobile money",
  cash: "Cash", cheque: "Check", check: "Check", bank_transfer: "Bank transfer", transfer: "Bank transfer",
  credit: "Credit", balance: "Credit", other: "Other",
};
// Paid by the family on their own, through the website.
const ONLINE = ["card", "stripe", "paystack", "apple_pay", "google_pay", "link", "us_bank_account", "ach", "cashapp", "affirm", "afterpay_clearpay", "klarna", "autopay", "momo", "mobile_money"];
// Handed to the school or sent to it.
const OFFICE = ["cash", "cheque", "check", "bank_transfer", "transfer", "other"];

function label(method) {
  const key = String(method || "").trim().toLowerCase().replace(/[\s-]+/g, "_");
  if (!key) return "Other";
  return NAMES[key] || key.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase());
}

module.exports = { NAMES, ONLINE, OFFICE, label };
