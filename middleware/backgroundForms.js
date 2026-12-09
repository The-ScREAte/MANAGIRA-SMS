"use strict";

// A form with a big file is sent by the activity tray in the background (public/js/activityTray.js), so the
// person isn't held on the page while it uploads. Such a request carries `X-Managira-Background: 1`, and the
// handler that was written to flash and redirect answers in a short JSON instead:
//   { success, message, redirect }
// The page the handler would have opened is `redirect`; the tray opens it only if the person is still on the
// page that sent the form. A success message stays in the session for that next page, exactly as before; an
// error message is not stored, it goes in the answer (the form stays as it was, so nothing typed is lost).
// Every other request is handled exactly as before.
module.exports = function backgroundForms(req, res, next) {
  if (req.get("x-managira-background") !== "1") return next();
  let failed = false;
  let message = "";
  const flash = req.flash;
  req.flash = function backgroundFlash(type, ...rest) {
    if (!rest.length) return typeof flash === "function" ? flash.call(req, type) : [];
    const text = String(Array.isArray(rest[0]) ? rest[0][0] : rest[0] == null ? "" : rest[0]);
    if (/error/i.test(String(type))) {
      failed = true;
      if (!message) message = text;
      return undefined;
    }
    if (!message) message = text;
    return typeof flash === "function" ? flash.call(req, type, ...rest) : undefined;
  };
  res.redirect = function backgroundRedirect(first, second) {
    let target = typeof first === "number" ? second : first;
    if (target === "back") target = req.get("referer") || "/";
    return res.status(failed ? 400 : 200).json({ success: !failed, message, redirect: String(target || "") });
  };
  // A page drawn in answer to a post (a form shown again with its problems) can't be shown to a background
  // request: say the form needs another look and leave the page as it is.
  res.render = function backgroundRender() {
    return res.status(422).json({ success: false, message: message || "Please check the form and try again.", rendered: true });
  };
  return next();
};
