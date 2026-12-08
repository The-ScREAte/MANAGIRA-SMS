const { normalizeWhatsappPhoneNumber } = require("./phoneNumber");
const db = require("../config/db");
const { ensureTransportationSchema, calculateDistanceKm } = require("./transportation");
const { sendEmailInBackground, renderCleanEmail, escapeHtml } = require("./emailHelper");
const { activeStudentSql } = require("./activeStudents");
const {
  getWhatsappMessagingCredentials,
  sendWhatsappTextMessage,
} = require("./whatsappIntegration");

const APPROACHING_ETA_MINUTES = 5;
const ARRIVED_DISTANCE_KM = 0.15; // ~150 meters

async function reserveNotificationEvent(database, { organizationId, tripId, studentId, eventType }) {
  const result = await database.query(
    `INSERT INTO transport_notification_events (organization_id, trip_id, student_id, event_type)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (trip_id, student_id, event_type) DO NOTHING
     RETURNING id`,
    [organizationId, tripId, studentId, eventType]
  );
  return result.rows.length > 0;
}

async function getGuardianContactsForStudent(database, organizationId, studentId) {
  const result = await database.query(
    `SELECT DISTINCT email, phone, guardian_id FROM (
       SELECT gp.email, gp.phone, gp.guardian_id
       FROM guardian_profiles gp
       JOIN guardian_students gs ON gs.guardian_id = gp.guardian_id
       WHERE gs.student_id = $1 AND gp.organization_id = $2
       UNION
       -- The older per-student rows only add email addresses (a parent is a guardian_profiles row).
       SELECT g.email, NULL::text AS phone, NULL::int AS guardian_id
       FROM guardians g
       WHERE g.student_id = $1 AND g.organization_id = $2
     ) guardian_contacts
     WHERE (email IS NOT NULL AND TRIM(email) <> '') OR (phone IS NOT NULL AND TRIM(phone) <> '')`,
    [studentId, organizationId]
  ).catch(() => ({ rows: [] }));
  return result.rows;
}

async function sendArrivalNotification(database, { organizationId, organizationName, student, eventType, busNumber, orgCountry, whatsappCreds, whatsappActivated }) {
  const contacts = await getGuardianContactsForStudent(database, organizationId, student.student_id);
  if (!contacts.length) return;

  const studentName = [student.first_name, student.last_name].filter(Boolean).join(" ").trim() || "your child";
  const isApproaching = eventType === "approaching";
  const title = isApproaching
    ? `Bus arriving soon for ${studentName}`
    : `Bus has arrived for ${studentName}`;
  const message = isApproaching
    ? `The school bus${busNumber ? ` (${busNumber})` : ""} is about ${APPROACHING_ETA_MINUTES} minutes away from ${studentName}'s stop.`
    : `The school bus${busNumber ? ` (${busNumber})` : ""} has arrived at ${studentName}'s stop.`;
  // One short email in the school's name; a parent can turn these off (bus_arrival).
  const html = renderCleanEmail({
    title,
    paragraphs: [escapeHtml(message)],
    schoolName: organizationName || "",
    organizationId,
  });

  // A parent who chose how to hear about the bus (Settings › Notifications, feature alert_rules)
  // gets it that way; everyone else gets what the school has always sent.
  const alertRules = require("./alertRules");
  const choices = await alertRules.choicesFor(database, organizationId, isApproaching ? "bus_near" : "bus_arrived",
    contacts.filter((c) => c.guardian_id).map((c) => ({ id: Number(c.guardian_id), studentId: Number(student.student_id) })));
  // The student, if they chose to hear about the bus too (Settings › Notifications).
  require("./alertRules").onBus(database, organizationId, student.student_id, isApproaching ? "bus_near" : "bus_arrived", title, message);
  // What each parent was told, and how it ended, goes in the student's Messages log (it only notes what happened).
  const messageLog = require("./studentMessageLog");
  const logBase = { organizationId, studentId: Number(student.student_id), kind: "bus", title };
  const logFor = (contact) => ({ ...logBase, guardianId: contact.guardian_id || null });
  // A parent listed twice (two phone numbers, or on both parent lists) hears once on each channel.
  const emailed = new Set();
  const texted = new Set();
  for (const contact of contacts) {
    const choice = contact.guardian_id ? choices.get(`${contact.guardian_id}:${student.student_id}`) : null;
    if (choice && !choice.enabled) continue;
    if (choice && choice.channels.includes("bell")) {
      require("./notificationService").createNotifications(database, [{
        orgId: organizationId, recipientType: "guardian", recipientId: Number(contact.guardian_id), type: "alert", title, body: message,
        link: `/guardian/child?studentId=${student.student_id}`, refId: Number(student.student_id),
      }]).then(() => messageLog.record(database, { ...logFor(contact), channel: "portal", status: "sent" }))
        .catch(() => messageLog.record(database, { ...logFor(contact), channel: "portal", status: "failed", reason: "The notice couldn't be added to Managira." }));
    }
    const wantsEmail = !choice || choice.channels.includes("email");
    const wantsText = !choice || choice.channels.includes("sms");
    // Email is the default, always-sent channel.
    const email = String(contact.email || "").trim().toLowerCase();
    if (wantsEmail && email && !emailed.has(email)) {
      emailed.add(email);
      sendEmailInBackground({
        to: email,
        subject: title,
        html,
        sender: "reminders",
        category: "bus_arrival",
        onBehalfOf: organizationId,
        onOutcome: messageLog.emailOutcome(database, logFor(contact)),
      }, "TransportArrival").catch(() => {});
    }

    // WhatsApp is sent additionally, only when the organization has it active.
    if (wantsText && whatsappActivated && whatsappCreds && whatsappCreds.configured && contact.phone) {
      const { normalized, valid } = normalizeWhatsappPhoneNumber(contact.phone, orgCountry);
      if (valid && !texted.has(normalized)) {
        texted.add(normalized);
        sendWhatsappTextMessage(whatsappCreds.accessToken, whatsappCreds.phoneNumberId, {
          to: normalized,
          text: message,
        }).then(() => messageLog.record(database, { ...logFor(contact), channel: "whatsapp", recipient: normalized, status: "sent" }))
          .catch((err) => {
            console.error("[TransportArrival] WhatsApp send failed", {
              organizationId,
              studentId: student.student_id,
              eventType,
              error: err?.message || err,
            });
            messageLog.record(database, { ...logFor(contact), channel: "whatsapp", recipient: normalized, status: "failed", reason: err?.message });
          });
      }
    }

    // A parent who asked for a text message and the school texts by SMS (not WhatsApp).
    if (choice && wantsText && contact.phone && !(whatsappActivated && whatsappCreds && whatsappCreds.configured) && !texted.has(`sms:${contact.phone}`)) {
      texted.add(`sms:${contact.phone}`);
      try {
        const sms = require("./smsIntegration");
        await sms.sendSms(await sms.getTenantSmsCredentials(database, organizationId), require("./guardianMessaging").clipForSms(`${organizationName ? `${organizationName}: ` : ""}${message}`), [contact.phone]);
        messageLog.record(database, { ...logFor(contact), channel: "sms", recipient: contact.phone, status: "sent" });
      } catch (error) {
        console.warn(`[TransportArrival] text not sent (school ${organizationId}):`, error.message);
        messageLog.record(database, { ...logFor(contact), channel: "sms", recipient: contact.phone, status: "failed", reason: error.message });
      }
    }
  }
}

async function runTransportArrivalSweep(database = db) {
  await ensureTransportationSchema(database);

  const summary = { tripsChecked: 0, approachingSent: 0, arrivedSent: 0 };

  const activeTrips = await database.query(
    `SELECT trip_id, organization_id, bus_id, route_id
       FROM transport_trip_sessions
      WHERE status = 'active'`
  );

  for (const trip of activeTrips.rows) {
    summary.tripsChecked += 1;

    const [pingResult, orgResult, busResult] = await Promise.all([
      database.query(
        `SELECT latitude, longitude, speed_kmh, recorded_at
           FROM transport_live_locations
          WHERE trip_id = $1
          ORDER BY recorded_at DESC
          LIMIT 1`,
        [trip.trip_id]
      ),
      database.query(
        `SELECT organization_name, whatsapp_activated, organization_country FROM organizations WHERE organization_id = $1`,
        [trip.organization_id]
      ),
      trip.bus_id
        ? database.query(`SELECT bus_number FROM transport_buses WHERE bus_id = $1`, [trip.bus_id])
        : Promise.resolve({ rows: [] }),
    ]);

    const ping = pingResult.rows[0];
    if (!ping) continue;

    const organizationName = orgResult.rows[0]?.organization_name || "";
    const whatsappActivated = Boolean(orgResult.rows[0]?.whatsapp_activated);
    const orgCountry = orgResult.rows[0]?.organization_country || "";
    const busNumber = busResult.rows[0]?.bus_number || null;
    const whatsappCreds = whatsappActivated
      ? await getWhatsappMessagingCredentials(database, trip.organization_id).catch(() => null)
      : null;

    if (!trip.bus_id) continue;

    const assignments = await database.query(
      `SELECT tsa.student_id, s.first_name, s.last_name,
              tsa.home_latitude, tsa.home_longitude,
              st.latitude AS stop_latitude, st.longitude AS stop_longitude
         FROM transport_student_assignments tsa
         JOIN students s ON s.student_id = tsa.student_id AND s.organization_id = tsa.organization_id
         LEFT JOIN transport_stops st ON st.stop_id = tsa.stop_id AND st.organization_id = tsa.organization_id
        WHERE tsa.organization_id = $1 AND tsa.bus_id = $2 AND tsa.active = TRUE
          AND ${activeStudentSql("s")}`,
      [trip.organization_id, trip.bus_id]
    );

    // A class can stop sharing the bus with its parents (Class settings): their families then hear
    // nothing about it, here as everywhere else.
    const seen = await require("./classSettings").parentsSeeFor(database, trip.organization_id, assignments.rows.map((r) => r.student_id))
      .catch(() => new Map());
    for (const student of assignments.rows) {
      const shared = seen.get(Number(student.student_id));
      if (shared && shared.transport === false) continue;
      // The bus comes to the stop, so that's what it's measured to (the home only when the rider
      // has no stop: a door-to-door pickup).
      const targetLat = student.stop_latitude ?? student.home_latitude;
      const targetLng = student.stop_longitude ?? student.home_longitude;
      if (targetLat === null || targetLat === undefined || targetLng === null || targetLng === undefined) continue;

      const distanceKm = calculateDistanceKm(ping.latitude, ping.longitude, targetLat, targetLng);
      if (distanceKm === null) continue;

      const speedKmh = ping.speed_kmh !== null ? Number(ping.speed_kmh) : null;
      const etaMinutes = speedKmh && speedKmh > 1 ? (distanceKm / speedKmh) * 60 : null;

      const isArrived = distanceKm <= ARRIVED_DISTANCE_KM;
      const isApproaching = !isArrived && etaMinutes !== null && etaMinutes <= APPROACHING_ETA_MINUTES;

      if (!isArrived && !isApproaching) continue;

      const eventType = isArrived ? "arrived" : "approaching";
      // Once the bus has arrived, "about to arrive" is never sent (a bus pulling away is close too).
      if (eventType === "approaching") {
        const already = await database.query(
          "SELECT 1 FROM transport_notification_events WHERE trip_id = $1 AND student_id = $2 AND event_type = 'arrived' LIMIT 1",
          [trip.trip_id, student.student_id]
        ).catch(() => ({ rows: [] }));
        if (already.rows.length) continue;
      }
      const claimed = await reserveNotificationEvent(database, {
        organizationId: trip.organization_id,
        tripId: trip.trip_id,
        studentId: student.student_id,
        eventType,
      });
      if (!claimed) continue;

      await sendArrivalNotification(database, {
        organizationId: trip.organization_id,
        organizationName,
        student,
        eventType,
        busNumber,
        orgCountry,
        whatsappCreds,
        whatsappActivated,
      });

      if (eventType === "arrived") summary.arrivedSent += 1;
      else summary.approachingSent += 1;
    }
  }

  return summary;
}

module.exports = {
  runTransportArrivalSweep,
};
