"use strict";

// A carpool driver's live position, for the other families of that ride only. It lives in this
// server's memory and nowhere else: never written to the database, never kept as a trail, gone when
// the driver taps Done, after MAX_SHARE_MS, or when the parent leaves the carpool (same pattern as
// utils/liveBus.js, without its database copy). A browser page can't send its position while Maps
// is in front, so the taps are the main signal and the map is a bonus.
const { BoundedMap } = require("./boundedMap");

const MAX_SHARE_MS = 90 * 60 * 1000;
const STALE_MS = 2 * 60 * 1000;
const MIN_GAP_MS = 2000;

const shares = new BoundedMap(5000); // runId -> { organizationId, carpoolId, guardianId, startedAt, fix }

function begin(runId, { organizationId, carpoolId, guardianId }) {
  sweep();
  const known = shares.get(runId);
  if (known) return known;
  const entry = { organizationId, carpoolId, guardianId, startedAt: Date.now(), fix: null };
  shares.set(runId, entry);
  return entry;
}

function end(runId) {
  shares.delete(Number(runId));
}

// A parent who leaves takes their live share with them.
function endForGuardian(organizationId, guardianId) {
  for (const [runId, entry] of [...shares.entries()]) {
    if (entry.organizationId === Number(organizationId) && entry.guardianId === Number(guardianId)) shares.delete(runId);
  }
}

// The school pausing or suspending a carpool stops its live shares too.
function endForCarpool(organizationId, carpoolId) {
  for (const [runId, entry] of [...shares.entries()]) {
    if (entry.organizationId === Number(organizationId) && entry.carpoolId === Number(carpoolId)) shares.delete(runId);
  }
}

// A share older than MAX_SHARE_MS is over for good: its position is dropped, and the same ride never starts
// sharing again (a driver who keeps posting after 90 minutes does not bring it back). A new ride has a new run.
function live(entry) {
  if (!entry) return false;
  if (Date.now() - entry.startedAt < MAX_SHARE_MS) return true;
  entry.fix = null;
  entry.expired = true;
  return false;
}

// Old shares are dropped now and then, so a ride whose driver never tapped Done keeps nothing in memory.
let lastSweep = 0;
function sweep() {
  if (Date.now() - lastSweep < 60000) return;
  lastSweep = Date.now();
  for (const [runId, entry] of [...shares.entries()]) if (Date.now() - entry.startedAt >= MAX_SHARE_MS + 10 * 60000) shares.delete(runId);
}

// The driver's phone reports. Only for a run this driver started with sharing on.
function put(runId, guardianId, position) {
  sweep();
  const entry = shares.get(Number(runId));
  if (!live(entry)) return false;
  if (entry.guardianId !== Number(guardianId)) return false;
  const lat = Number(position && position.latitude);
  const lng = Number(position && position.longitude);
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) return false;
  if (entry.fix && Date.now() - entry.fix.at < MIN_GAP_MS) return true;
  const heading = Number(position.headingDeg);
  entry.fix = { lat, lng, heading: Number.isFinite(heading) ? heading : null, at: Date.now() };
  return true;
}

// What viewers get: the latest fix of a run, or null. A fix that went quiet shows as stale.
function get(runId, { organizationId, carpoolId } = {}) {
  const entry = shares.get(Number(runId));
  if (!live(entry)) return null;
  if (organizationId !== undefined && entry.organizationId !== Number(organizationId)) return null;
  if (carpoolId !== undefined && entry.carpoolId !== Number(carpoolId)) return null;
  if (!entry.fix) return { sharing: true, position: null };
  return { sharing: true, position: { latitude: entry.fix.lat, longitude: entry.fix.lng, headingDeg: entry.fix.heading, stale: Date.now() - entry.fix.at > STALE_MS, ageSeconds: Math.round((Date.now() - entry.fix.at) / 1000) } };
}

const has = (runId) => Boolean(live(shares.get(Number(runId))));
const size = () => shares.size;

module.exports = { begin, end, endForGuardian, endForCarpool, put, get, has, size, MAX_SHARE_MS };
