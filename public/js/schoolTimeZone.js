// Settings > School details: the time zone follows the country. Choosing another country shows
// that country's zones (one zone: just shown; several: a list of only those), and saving a change
// of zone asks first. The server decides what is saved (utils/schoolTime.js applyCountry).
(function () {
  var box = document.getElementById("cz-tz");
  var country = document.getElementById("cz-org-country");
  if (!box || !country) return;
  var form = country.form;
  var line = document.getElementById("cz-tz-line");
  var hint = document.getElementById("cz-tz-hint");
  var confirmBox = document.getElementById("cz-tz-confirm");
  var confirmText = document.getElementById("cz-tz-confirm-text");
  var currentZone = box.getAttribute("data-current-zone") || "";
  var currentLabel = box.getAttribute("data-current-label") || currentZone;
  var chosen = { zone: currentZone, label: currentLabel };
  var confirmed = false;
  var sequence = 0;

  function select() { return document.getElementById("cz-tz-select"); }
  function setLine(text) { if (line) { line.hidden = false; line.querySelector("strong").textContent = text; } }

  function show(info) {
    var sel = select();
    confirmed = false;
    if (confirmBox) confirmBox.hidden = true;
    if (!info.known) {
      if (sel) sel.remove();
      setLine("UTC (GMT+0)");
      chosen = { zone: "UTC", label: "UTC (GMT+0)" };
      hint.textContent = "Choose your country to set your time zone. Until then your school uses UTC.";
      return;
    }
    if (info.single) {
      if (sel) sel.remove();
      setLine(info.label);
      chosen = { zone: info.zone, label: info.label };
      hint.textContent = "Set from your country. Dates and \"today\" follow it.";
      return;
    }
    if (!sel) {
      sel = document.createElement("select");
      sel.id = "cz-tz-select";
      sel.name = "timeZone";
      sel.className = "form-select";
      sel.setAttribute("aria-labelledby", "cz-tz-title");
      line.after(sel);
      sel.addEventListener("change", pick);
    }
    sel.innerHTML = "";
    info.zones.forEach(function (z) {
      var o = document.createElement("option");
      o.value = z.zone; o.textContent = z.label;
      if (z.zone === info.zone) o.selected = true;
      sel.appendChild(o);
    });
    if (line) line.hidden = true;
    chosen = { zone: info.zone, label: info.label };
    hint.textContent = "Pick the zone your school is in. Dates and \"today\" follow it.";
  }

  function pick() {
    var sel = select();
    if (!sel) return;
    chosen = { zone: sel.value, label: sel.options[sel.selectedIndex].textContent };
    confirmed = false;
    if (confirmBox) confirmBox.hidden = true;
  }
  var first = select();
  if (first) first.addEventListener("change", pick);

  country.addEventListener("change", function () {
    var mine = ++sequence;
    var code = country.value;
    if (!code) { show({ known: false }); return; }
    fetch("/account/time-zones.json?country=" + encodeURIComponent(code), { credentials: "same-origin", headers: { Accept: "application/json" } })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (info) {
        if (!info || mine !== sequence) return;
        // A school that already has one of the new country's zones keeps it.
        if (!info.single && info.zones.some(function (z) { return z.zone === currentZone; })) { info.zone = currentZone; info.label = (info.zones.filter(function (z) { return z.zone === currentZone; })[0] || {}).label || info.label; }
        show(info);
      })
      .catch(function () { /* the server still sets the zone from the country when saving */ });
  });

  // Saving a change of zone asks first. The card's "Save changes" bar sends its forms itself
  // (settings.ejs initSaveGroups), so the question is asked when that button is pressed (before its
  // own handler), and again for the form's own button where there is no bar.
  var group = box.closest('[data-save-group]');
  function pending() { return chosen.zone !== currentZone; }
  function ask() {
    confirmText.textContent = "This changes your school's time zone from " + currentLabel + " to " + chosen.label + ". Dates and \"today\" will follow it.";
    confirmBox.hidden = false;
  }
  function saveButton() { return group ? group.querySelector('.settings-save-bar__btn') : null; }
  document.addEventListener('click', function (event) {
    var button = event.target.closest && event.target.closest('.settings-save-bar__btn');
    if (!button || !group || !group.contains(button) || confirmed || !pending() || !confirmBox) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    ask();
  }, true);
  if (form) {
    form.addEventListener('submit', function (event) {
      if (confirmed || !pending() || !confirmBox) return;
      event.preventDefault();
      ask();
    });
  }
  var cancel = document.getElementById('cz-tz-cancel');
  if (cancel) cancel.addEventListener('click', function () { confirmBox.hidden = true; confirmed = false; });
  var go = document.getElementById('cz-tz-go');
  if (go) go.addEventListener('click', function () {
    confirmed = true;
    confirmBox.hidden = true;
    var button = saveButton();
    if (button) button.click();
    else if (form && form.requestSubmit) form.requestSubmit();
  });
})();
