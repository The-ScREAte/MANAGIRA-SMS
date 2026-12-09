// Admin › Export a school's data: checkbox helpers, a confirm before a delete, and progress for exports that are
// still running. Nothing is asked of the server while no export is open or while the tab is hidden.
(function () {
  "use strict";
  var form = document.querySelector("[data-sx-form]");
  if (form) {
    var areas = form.querySelectorAll("[data-sx-area]");
    form.querySelectorAll("[data-sx-all]").forEach(function (button) {
      button.addEventListener("click", function () {
        var on = button.getAttribute("data-sx-all") === "1";
        areas.forEach(function (box) { box.checked = on; });
      });
    });
    var bom = form.querySelector("[data-sx-bom]");
    var showBom = function () {
      var csv = form.querySelector("[data-sx-format]:checked");
      if (bom) bom.hidden = !(csv && csv.value === "csv");
    };
    form.querySelectorAll("[data-sx-format]").forEach(function (radio) { radio.addEventListener("change", showBom); });
    showBom();
    form.addEventListener("submit", function (event) {
      if (!form.querySelector("[data-sx-area]:checked")) {
        event.preventDefault();
        window.alert("Choose at least one area to include.");
        return;
      }
      var submit = form.querySelector("button[type=submit]");
      if (submit) { submit.disabled = true; submit.textContent = "Starting…"; }
    });
  }
  document.querySelectorAll("[data-sx-confirm]").forEach(function (f) {
    f.addEventListener("submit", function (event) {
      if (!window.confirm(f.getAttribute("data-sx-confirm"))) event.preventDefault();
    });
  });

  var open = Array.prototype.slice.call(document.querySelectorAll("[data-sx-open]"));
  if (!open.length) return;
  var timer = null;
  function paint(row, info) {
    var bar = row.querySelector("[data-sx-bar]");
    var words = row.querySelector("[data-sx-words]");
    if (bar) bar.style.width = info.percent + "%";
    if (words) words.textContent = info.cancelling ? "Cancelling…" : info.words;
  }
  function tick() {
    timer = null;
    if (document.hidden) return;
    var pending = open.length;
    var finished = false;
    open.forEach(function (row) {
      var id = row.getAttribute("data-sx-open");
      fetch("/admin/school-export/" + encodeURIComponent(id) + "/status.json", { credentials: "same-origin", headers: { Accept: "application/json", "X-Admin-Ajax": "1" } })
        .then(function (r) { return r.ok ? r.json() : null; })
        .then(function (data) {
          if (data && data.export) { if (!data.export.open) finished = true; else paint(row, data.export); }
        })
        .catch(function () {})
        .then(function () {
          pending -= 1;
          if (pending > 0) return;
          if (finished) { window.location.reload(); return; }
          timer = window.setTimeout(tick, 2500);
        });
    });
  }
  document.addEventListener("visibilitychange", function () { if (!document.hidden && !timer) timer = window.setTimeout(tick, 300); });
  timer = window.setTimeout(tick, 1500);
})();
