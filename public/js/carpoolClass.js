// Carpools on the class page (a quiet chip beside each student and a "Carpools today" section on the
// Transportation tab, names and status only) and the student's own read-only card. Needs carpoolCore.js.
(function () {
  "use strict";
  var CP = window.CP;
  if (!CP) return;
  var el = CP.el;

  var STATUS_WORD = { planned: "Planned", on_my_way: "On the way", arrived: "Arrived", done: "Done", cancelled: "Cancelled", open: "No driver", asked: "Asked a substitute" };
  var STATUS_TONE = { on_my_way: "live", arrived: "ok", done: "ok", cancelled: "warn", open: "warn", asked: "warn" };

  // ---------- the class ----------
  var box = document.querySelector("[data-carpool-class]");
  var timer = null;
  if (box) {
    var classId = box.getAttribute("data-carpool-class");
    var load = function () {
      CP.api("GET", "/carpool/class/" + encodeURIComponent(classId) + "/today.json").then(function (data) {
        if (!data.enabled) { if (box.parentNode) box.parentNode.removeChild(box); clearInterval(timer); removeChips(); return; }
        // With the Transportation tab's Carpool tab (data-chips-only) the rides live there: only the chips are drawn.
        if (!box.hasAttribute("data-chips-only")) drawSection(data);
        drawChips(data);
      }).catch(function () { /* the next look tries again */ });
    };
    var drawSection = function (data) {
      CP.clear(box);
      box.className = "cp cp-classbox";
      box.appendChild(el("h3", { text: "Carpools today" }));
      if (!data.rides.length) { box.appendChild(el("p", { class: "cp-sub", text: "No carpool rides with students of this class today." })); return; }
      data.rides.forEach(function (r) {
        var who = r.riders.map(function (x) { return x.name; }).join(", ") + (r.otherRiders ? (r.riders.length ? " and " : "") + r.otherRiders + " from other classes" : "");
        box.appendChild(el("div", { class: "cp-line" },
          el("div", { class: "cp-line__text" }, el("strong", { text: (r.direction === "am" ? "To school" : "Home") + (r.time ? " · " + CP.fmtTime(r.time) : "") + " · " + r.name }), el("span", { text: "Driver: " + (r.driver || "none") + (who ? " · " + who : "") })),
          el("span", { class: "cp-badge cp-badge--" + (r.warning ? "warn" : STATUS_TONE[r.status] || ""), text: r.warning === "late" ? "Late" : r.warning === "no_driver" ? "No driver" : STATUS_WORD[r.status] || r.status })));
      });
      box.appendChild(el("p", { class: "cp-sub", style: "margin:8px 0 0", text: "A carpool driver can pick a child up only on the days they drive. The Pickup list shows today’s driver." }));
    };
    var removeChips = function () { document.querySelectorAll(".cp-chip[data-cp]").forEach(function (n) { n.remove(); }); };
    var drawChips = function (data) {
      var direction = data.direction;
      document.querySelectorAll("#classDashboardStudentsList li[data-student-id]").forEach(function (li) {
        var entry = data.students[li.getAttribute("data-student-id")];
        var host = li.querySelector(".student-row .student-name");
        var old = li.querySelector(".cp-chip[data-cp]");
        if (old) old.remove();
        if (!entry || !host) return;
        var ride = entry[direction];
        // A bus rider already has the bus button beside the name, so the "Bus" chip would only say it twice.
        if (!ride || ride.mode === "none" || ride.mode === "bus") return;
        var word = ride.mode === "carpool" ? (ride.detail || "Carpool") : ride.mode === "parent" ? "Parent" : ride.mode === "walking" ? "Walks" : "Bus";
        var chip = el("span", { class: "cp-chip" + (ride.mode === "carpool" ? " is-carpool" : "") + (ride.mode === "carpool" && ride.detail === "no driver" ? " is-warn" : ""), "data-cp": "1", title: (direction === "am" ? "To school" : "Home") + " today: " + CP.MODE_WORD[ride.mode] }, CP.icon(ride.mode), word);
        host.parentNode.insertBefore(chip, host.nextSibling);
      });
    };
    load();
    timer = setInterval(function () { if (!document.hidden && document.body.contains(box)) load(); }, 30000);
  }

  // ---------- the student ----------
  var card = document.querySelector("[data-carpool-student]");
  if (card) {
    CP.api("GET", "/carpool/student/today.json").then(function (data) {
      if (!data.enabled || !data.items.length) return;
      card.hidden = false;
      card.className = "cp cp-student";
      card.appendChild(el("h2", { text: "Today" }));
      data.items.forEach(function (item) {
        card.appendChild(el("div", { class: "cp-srow" + (item.mode === "carpool" ? " is-carpool" : "") }, CP.icon(item.mode),
          el("div", null, el("small", { text: item.label }), el("strong", { text: item.word }), item.detail ? el("span", { class: "cp-d", text: item.detail }) : null)));
      });
    }).catch(function () { /* nothing to show */ });
  }
})();
