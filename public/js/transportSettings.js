// Transportation › Settings (views/transportation/_settings.ejs): every switch saves at once and says "Saved" beside
// its own row. Parents' arrival check, units and the school's location use the routes they always had; the
// carpool rules use /carpool/admin/settings (one switch at a time, the rest of the rules are kept as they are).
(function () {
  "use strict";
  var root = document.querySelector("[data-ts]");
  if (!root || root.__tsReady) return;
  root.__tsReady = true;

  var statusLine = root.querySelector("[data-ts-status]");
  var timers = new WeakMap();

  function msgOf(node) {
    var row = node.closest(".cset-row, .ts-actions, form, .ts-fold");
    return row ? row.querySelector("[data-ts-msg]") : null;
  }
  function say(node, text, tone) {
    var out = msgOf(node);
    if (!out) { statusLine.textContent = text; statusLine.className = "cset-status" + (tone ? " is-" + tone : ""); return; }
    out.textContent = text;
    out.className = "cset-msg" + (tone ? " is-" + tone : "");
    clearTimeout(timers.get(out));
    if (tone === "saved") timers.set(out, setTimeout(function () { out.textContent = ""; out.className = "cset-msg"; }, 2500));
  }
  function readJson(res) {
    return res.json().catch(function () { return {}; }).then(function (json) {
      if (!res.ok || json.success === false || json.ok === false) throw new Error(json.message || "That didn’t save. Try again.");
      return json;
    });
  }
  function postForm(url, fields) {
    var body = new URLSearchParams();
    Object.keys(fields).forEach(function (key) { if (fields[key] !== null && fields[key] !== undefined) body.append(key, fields[key]); });
    return fetch(url, { method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8", Accept: "application/json", "X-Requested-With": "XMLHttpRequest" }, body: body.toString() }).then(readJson);
  }
  function postJson(url, body) {
    return fetch(url, { method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json", Accept: "application/json" }, body: JSON.stringify(body) }).then(readJson);
  }

  Array.prototype.forEach.call(root.querySelectorAll("select[data-ts-key]"), function (select) { select.setAttribute("data-was", select.value); });

  // ---- carpools: the master switch decides the mode, "School approves" picks which kind of on ----
  var master = root.querySelector('[data-ts-key="cp-on"]');
  var approval = root.querySelector('[data-ts-key="cp-approval"]');
  var sub = root.querySelector("[data-cp-sub]");
  function modeNow() { return !master || !master.checked ? "off" : (approval && approval.checked ? "approval" : "families"); }

  function saved(box, undo) {
    return function (error) {
      box.disabled = false;
      if (undo) undo();
      say(box, error && error.message ? error.message : "Not saved", "error");
    };
  }

  root.addEventListener("change", function (event) {
    var box = event.target.closest("[data-ts-key]");
    if (!box) return;
    var key = box.getAttribute("data-ts-key");
    var back = function () { if (box.type === "checkbox") box.checked = !box.checked; else box.value = box.getAttribute("data-was") || box.value; };
    box.disabled = true;
    say(box, "Saving…");
    var request;
    if (key === "arrival") request = postForm(root.getAttribute("data-arrival-url"), { parentConfirm: box.checked ? "1" : "0" });
    else if (key === "units") request = postForm(root.getAttribute("data-units-url"), { distanceUnit: box.value });
    else if (key === "cp-on" || key === "cp-approval") request = postJson(root.getAttribute("data-carpool-url"), { mode: modeNow() });
    else if (key === "cp-approved") request = postJson(root.getAttribute("data-carpool-url"), { approvedDriversOnly: box.checked });
    else if (key === "cp-location") request = postJson(root.getAttribute("data-carpool-url"), { allowLocation: box.checked });
    else if (key === "cp-class") request = postJson(root.getAttribute("data-carpool-url"), { finderScope: box.checked ? "class" : "school" });
    else { box.disabled = false; return; }
    request.then(function () {
      box.disabled = false;
      if (key === "units") box.setAttribute("data-was", box.value);
      if (key === "cp-on" && sub) sub.hidden = !box.checked;
      say(box, "Saved", "saved");
    }, saved(box, back));
  });

  // ---- the agreement text ----
  var text = root.querySelector("[data-cp-text]");
  var saveText = root.querySelector("[data-cp-save]");
  var useDefault = root.querySelector("[data-cp-default]");
  if (text && saveText) {
    useDefault.addEventListener("click", function () { text.value = useDefault.getAttribute("data-text") || text.value; });
    saveText.addEventListener("click", function () {
      saveText.disabled = true;
      say(saveText, "Saving…");
      postJson(root.getAttribute("data-carpool-url"), { consentText: text.value }).then(function (json) {
        saveText.disabled = false;
        if (json.settings) { text.value = json.settings.consentText; var v = root.querySelector("[data-cp-version]"); if (v) v.textContent = "Version " + json.settings.consentVersion; }
        say(saveText, "Saved", "saved");
      }, saved(saveText));
    });
  }

  // ---- approved drivers (searched when the fold opens, and as someone types) ----
  var fold = root.querySelector("[data-cp-agreement]");
  var find = root.querySelector("[data-cp-find]");
  var list = root.querySelector("[data-cp-drivers]");
  var loaded = false;
  function drivers() {
    fetch("/carpool/admin/drivers.json?q=" + encodeURIComponent(find.value.trim()), { credentials: "same-origin", headers: { Accept: "application/json" } }).then(readJson).then(function (json) {
      list.textContent = "";
      if (!json.parents.length) {
        var none = document.createElement("li"); none.className = "cset-row";
        var p = document.createElement("span"); p.className = "cset-row__help";
        p.textContent = find.value.trim().length >= 2 ? "No parent found." : "No parent is marked yet. Search above to mark one.";
        none.appendChild(p); list.appendChild(none); return;
      }
      json.parents.forEach(function (parent) {
        var li = document.createElement("li"); li.className = "cset-row";
        var name = document.createElement("span"); name.className = "cset-row__text";
        var strong = document.createElement("span"); strong.className = "cset-row__label"; strong.textContent = parent.name;
        var help = document.createElement("span"); help.className = "cset-row__help"; help.textContent = parent.children ? "Parent of " + parent.children : "";
        name.appendChild(strong); name.appendChild(help);
        var msg = document.createElement("span"); msg.className = "cset-msg"; msg.setAttribute("data-ts-msg", ""); msg.setAttribute("role", "status");
        var cells = document.createElement("span"); cells.className = "cset-cells cset-cells--one";
        var cell = document.createElement("span"); cell.className = "cset-cell";
        var sw = document.createElement("span"); sw.className = "cset-switch";
        var input = document.createElement("input"); input.type = "checkbox"; input.setAttribute("role", "switch"); input.checked = parent.approved; input.setAttribute("aria-label", "Approved driver: " + parent.name);
        var track = document.createElement("span"); track.className = "cset-switch__track"; track.setAttribute("aria-hidden", "true");
        sw.appendChild(input); sw.appendChild(track); cell.appendChild(sw); cells.appendChild(cell);
        var slot = document.createElement("span"); slot.className = "cset-lockslot";
        input.addEventListener("change", function () {
          input.disabled = true; say(input, "Saving…");
          postJson("/carpool/admin/drivers", { guardianId: parent.guardianId, on: input.checked }).then(function () { input.disabled = false; say(input, input.checked ? "Marked" : "Mark removed", "saved"); }, saved(input, function () { input.checked = !input.checked; }));
        });
        li.appendChild(name); li.appendChild(msg); li.appendChild(cells); li.appendChild(slot); list.appendChild(li);
      });
    }, function (error) { list.textContent = ""; var li = document.createElement("li"); li.className = "cset-row"; li.textContent = error.message; list.appendChild(li); });
  }
  if (fold && find) {
    fold.addEventListener("toggle", function () { if (fold.open && !loaded) { loaded = true; drivers(); } });
    var debounce = null;
    find.addEventListener("input", function () { clearTimeout(debounce); debounce = setTimeout(drivers, 250); });
  }

  // ---- the school's location ----
  var form = root.querySelector("[data-ts-school]");
  if (form) {
    form.addEventListener("submit", function (event) {
      event.preventDefault();
      var button = form.querySelector("button[type=submit]");
      button.disabled = true; say(button, "Saving…");
      postForm(root.getAttribute("data-school-url"), { schoolAddress: form.elements.schoolAddress.value, applyToSchoolRoutes: form.elements.applyToSchoolRoutes.checked ? "1" : "" }).then(function () {
        button.disabled = false;
        var hint = root.querySelector("[data-ts-address]"); if (hint) hint.textContent = form.elements.schoolAddress.value;
        say(button, "Saved", "saved");
      }, saved(button));
    });
  }
})();
