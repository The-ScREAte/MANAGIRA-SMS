"use strict";

// Management Tools › Products & integrations (/account/integrations): two tabs on one page.
// Products are Managira's own (the student and parent portals, Mira, Transportation); everything
// else the school connects is an Integration. Only the grouping is decided here: each card keeps
// its own switch, password step, route and permission (views/account/settings.ejs).
// The tab is in the address (?tab=products|integrations) so a link, a reload and the Management
// hub's own address all open the same tab; ?focus=<card> opens the tab that holds the card.

const PRODUCTS = ["student-portal", "parent-portal", "mira", "transportation"];
const INTEGRATIONS = ["google-classroom", "sms-twilio", "sms-arkesel", "sms-africastalking", "whatsapp"];
const DEFAULT_TAB = "products";
// Google Maps, Apple Maps and Waze are built into the driver's page (no card, no switch). An old link
// that still names them (?focus=google_maps) opens the Integrations tab, where they used to be.
const RETIRED_CARDS = ["maps", "google-maps", "apple-maps", "google-maps-nav", "apple-maps-nav", "waze"];

const first = (value) => String(Array.isArray(value) ? value[0] : value == null ? "" : value).trim().toLowerCase();

// A card's key from what a link may carry: "mira", "student_portal", "int-whatsapp", "sms-twilio", "twilio".
function cardKey(value) {
  const raw = first(value).replace(/^int-/, "").replace(/_/g, "-");
  if (!raw) return "";
  if (PRODUCTS.includes(raw) || INTEGRATIONS.includes(raw)) return raw;
  if (["twilio", "arkesel", "africastalking"].includes(raw)) return `sms-${raw}`;
  if (raw === "sms") return "sms-twilio";
  return "";
}

// Which tab a request opens: the card a link points at (?focus=) opens its own tab, else an explicit
// ?tab, else the WhatsApp connect flow's, else Products.
function tabFor(query = {}) {
  const key = cardKey(query.focus);
  if (!key && RETIRED_CARDS.includes(first(query.focus).replace(/^int-/, "").replace(/_/g, "-"))) return "integrations";
  if (key) return PRODUCTS.includes(key) ? "products" : "integrations";
  const asked = first(query.tab);
  if (asked === "products" || asked === "integrations") return asked;
  if (first(query.whatsappConnected) || first(query.waConnect)) return "integrations";
  return DEFAULT_TAB;
}

module.exports = { PRODUCTS, INTEGRATIONS, DEFAULT_TAB, cardKey, tabFor };
