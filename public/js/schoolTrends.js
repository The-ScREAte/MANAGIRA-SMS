/* Reports › School stats › Over the years (feature school_trends; figures from utils/schoolTrends.js through
   GET /stats/trends.json, each chart's file from GET /stats/trends/export). Bound once per mounted page.
   Names and labels go in with textContent, never innerHTML. Chart.js is loaded by the page. */
(function () {
  "use strict";
  var root = document.getElementById("osYears");
  var page = document.querySelector(".os-page");
  if (!root || !page || root.getAttribute("data-bound") === "1") return;
  root.setAttribute("data-bound", "1");

  var URL_DATA = root.getAttribute("data-url");
  var URL_EXPORT = root.getAttribute("data-export");
  var body = document.getElementById("otBody");
  var chipsHost = document.getElementById("otYearChips");
  var statusEl = document.getElementById("otStatus");
  var tabTerm = document.getElementById("osTabTerm");
  var tabYears = document.getElementById("osTabYears");
  var termView = document.getElementById("osTermView");
  var MAX_YEARS = 8;

  var css = getComputedStyle(page);
  var accent = (css.getPropertyValue("--os-accent") || "").trim() || "#2a78d6";
  var ink2 = (css.getPropertyValue("--os-ink-2") || "").trim() || "#475569";
  var muted = (css.getPropertyValue("--os-muted") || "").trim() || "#64748b";
  var grid = (css.getPropertyValue("--os-grid") || "").trim() || "#e7e5df";
  // One fixed palette for school years (colour-blind safe, each clearly different from the others on white). A school
  // year keeps its colour in every chart on the page: the current year takes the school's colour, every other year the
  // next colour in this list by its place among the school's years, oldest first (so a year never changes colour when
  // other years are ticked or unticked). Lines also differ by marker and dash, so colour is never the only cue.
  var YEAR_COLORS = ["#E69F00", "#56B4E9", "#009E73", "#CC79A7", "#D55E00", "#0072B2", "#6A51A3", "#7A7A7A"];
  var MARKERS = ["circle", "rect", "triangle", "rectRot", "star", "cross", "crossRot", "rectRounded"];
  var DASHES = [[], [7, 4], [2, 3], [9, 3, 2, 3], [], [7, 4], [2, 3], [9, 3, 2, 3]];
  var PALETTE = [accent, "#eb6834", "#1baf7a", "#eda100", "#4a3aa7", "#e87ba4", "#008300", "#e34948"];
  // Two neutral colours for charts that put two measures side by side (never a school year's colour).
  var MEAS = ["#334155", "#94a3b8"];
  var GREEN = MEAS[1];
  var ORDINAL = ["#f3c98b", "#eda100", "#eb6834", "#e34948"];
  var MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  var chartsOk = typeof Chart !== "undefined";

  var state = { data: null, selected: null, by: "grade", moneyYear: null, request: 0, timer: null, loaded: false };
  var charts = [];

  // ── Small helpers ───────────────────────────────────────────────────────────────
  function el(tag, attrs, kids) {
    var node = document.createElement(tag);
    Object.keys(attrs || {}).forEach(function (key) {
      var v = attrs[key];
      if (v === null || v === undefined || v === false) return;
      if (key === "text") node.textContent = v;
      else if (key === "class") node.className = v;
      else node.setAttribute(key, v === true ? "" : v);
    });
    (kids || []).forEach(function (kid) { if (kid) node.appendChild(typeof kid === "string" ? document.createTextNode(kid) : kid); });
    return node;
  }
  var svgNS = "http://www.w3.org/2000/svg";
  function icon(pathD) {
    var svg = document.createElementNS(svgNS, "svg");
    ["viewBox:0 0 24 24", "width:14", "height:14", "fill:none", "stroke:currentColor", "stroke-width:2", "stroke-linecap:round", "stroke-linejoin:round", "aria-hidden:true"].forEach(function (pair) {
      var i = pair.indexOf(":");
      svg.setAttribute(pair.slice(0, i), pair.slice(i + 1));
    });
    var path = document.createElementNS(svgNS, "path");
    path.setAttribute("d", pathD);
    svg.appendChild(path);
    return svg;
  }
  var DOWNLOAD = "M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4M7 10l5 5 5-5M12 15V3";
  function listWords(items) {
    if (items.length <= 1) return items.join("");
    return items.slice(0, -1).join(", ") + " and " + items[items.length - 1];
  }
  function num(v) { return v === null || v === undefined ? "—" : Number(v).toLocaleString(); }
  function pct(v) { return v === null || v === undefined ? "—" : v + "%"; }
  function setStatus(text) { statusEl.textContent = text || ""; }
  function destroyCharts() { charts.forEach(function (c) { try { c.destroy(); } catch (_) {} }); charts = []; }
  function money(value) {
    var cur = (state.data && state.data.money && state.data.money.currency) || "USD";
    try { return new Intl.NumberFormat("en-US", { style: "currency", currency: cur }).format(value); } catch (_) { return "$" + Number(value).toFixed(2); }
  }
  function moneyShort(value) {
    var cur = (state.data && state.data.money && state.data.money.currency) || "USD";
    try { return new Intl.NumberFormat("en-US", { style: "currency", currency: cur, notation: "compact", maximumFractionDigits: 1 }).format(value); } catch (_) { return String(value); }
  }
  function monthLabel(key) {
    var parts = String(key).split("-");
    return MONTHS[Number(parts[1]) - 1] + " " + parts[0];
  }

  // ── Which view is showing ───────────────────────────────────────────────────────
  function setView(view, focus) {
    var years = view === "years";
    page.setAttribute("data-view", years ? "years" : "term");
    root.hidden = !years;
    if (termView) termView.hidden = false;
    [[tabTerm, !years], [tabYears, years]].forEach(function (pair) {
      if (!pair[0]) return;
      pair[0].setAttribute("aria-selected", pair[1] ? "true" : "false");
      pair[0].setAttribute("tabindex", pair[1] ? "0" : "-1");
    });
    if (focus) (years ? tabYears : tabTerm).focus();
    if (years && !state.loaded) { state.loaded = true; load(null); }
    else setTimeout(function () { charts.forEach(function (c) { try { c.resize(); } catch (_) {} }); window.dispatchEvent(new Event("resize")); }, 30);
  }
  [tabTerm, tabYears].forEach(function (tab) {
    if (!tab) return;
    tab.addEventListener("click", function () { setView(tab === tabYears ? "years" : "term"); });
    tab.addEventListener("keydown", function (event) {
      var go = { ArrowRight: "years", End: "years", ArrowLeft: "term", Home: "term" }[event.key];
      if (!go) return;
      event.preventDefault();
      setView(go, true);
    });
  });

  // ── Loading ─────────────────────────────────────────────────────────────────────
  function skeleton() {
    body.replaceChildren();
    body.setAttribute("aria-busy", "true");
    var wrap = el("div", { class: "os-grid" });
    for (var i = 0; i < 4; i += 1) wrap.appendChild(el("div", { class: "os-card ot-skel", "aria-hidden": "true" }));
    body.appendChild(wrap);
  }
  function load(ids) {
    var mine = ++state.request;
    destroyCharts();
    skeleton();
    setStatus("Loading the comparison…");
    var url = URL_DATA + (ids && ids.length ? "?years=" + encodeURIComponent(ids.join(",")) : "");
    fetch(url, { credentials: "same-origin", headers: { Accept: "application/json" } })
      .then(function (response) { return response.json().catch(function () { return {}; }).then(function (json) { return { ok: response.ok, json: json }; }); })
      .then(function (result) {
        if (mine !== state.request) return;
        body.removeAttribute("aria-busy");
        if (!result.ok || !result.json || !result.json.ok) throw new Error((result.json && result.json.error) || "The comparison could not be loaded. Please try again.");
        state.data = result.json;
        state.selected = result.json.years.map(function (y) { return y.year_id; });
        styleYears();
        if (!state.moneyYear || state.selected.indexOf(state.moneyYear) < 0) state.moneyYear = result.json.moneyYearId;
        setStatus("");
        renderChips();
        render();
      })
      .catch(function (error) {
        if (mine !== state.request) return;
        body.removeAttribute("aria-busy");
        setStatus("");
        body.replaceChildren(el("div", { class: "ot-error", role: "alert" }, [
          el("span", { text: error.message || "The comparison could not be loaded." }),
          el("button", { type: "button", text: "Try again", "data-retry": "1" }),
        ]));
        var retry = body.querySelector("[data-retry]");
        if (retry) retry.addEventListener("click", function () { load(state.selected); });
      });
  }

  // ── Which years ─────────────────────────────────────────────────────────────────
  function rgbOf(hex) { var h = String(hex).trim(); if (h.charAt(0) === "#") h = h.slice(1); if (h.length === 3) h = h.replace(/(.)/g, "$1$1"); var n = parseInt(h, 16); return isNaN(n) || h.length !== 6 ? null : [(n >> 16) & 255, (n >> 8) & 255, n & 255]; }
  // Colours, markers and dashes of the school's years, fixed by each year's place among all of the school's years.
  function styleYears() {
    var list = (state.data && state.data.available) || [];
    var ranked = list.filter(function (y) { return !y.current; });
    var a = rgbOf(accent);
    // a palette colour too close to the school's own colour would read as the current year: skip it
    var usable = YEAR_COLORS.filter(function (c) { var b = rgbOf(c); return !a || !b || Math.sqrt(Math.pow(a[0] - b[0], 2) + Math.pow(a[1] - b[1], 2) + Math.pow(a[2] - b[2], 2)) > 110; });
    var map = {};
    ranked.forEach(function (y, i) { map[y.id] = { color: usable[i % usable.length], rank: i + 1 }; });
    list.filter(function (y) { return y.current; }).forEach(function (y) { map[y.id] = { color: accent, rank: 0 }; });
    state.styles = map;
  }
  function styleOf(yearId) { return (state.styles && state.styles[yearId]) || { color: "#7A7A7A", rank: 7 }; }
  function colorOfYear(year) { return styleOf(year.year_id !== undefined ? year.year_id : year.id).color; }
  function renderChips() {
    var data = state.data;
    var available = (data.available || []).filter(function (y) { return y.hasData || y.current; });
    var chosen = state.selected;
    var active = document.activeElement;
    var keep = active && chipsHost.contains(active) ? active.value : null;
    chipsHost.replaceChildren();
    if (!available.length) { chipsHost.appendChild(el("span", { class: "os-card-note", text: "No school year has saved data yet." })); return; }
    available.forEach(function (year) {
      var index = chosen.indexOf(year.id);
      var input = el("input", { type: "checkbox", value: String(year.id), "aria-label": year.label + (year.current ? " (current)" : "") });
      input.checked = index >= 0;
      input.disabled = (index >= 0 && chosen.length === 1) || (index < 0 && chosen.length >= MAX_YEARS);
      var dot = el("span", { class: "ot-dot", "aria-hidden": "true" });
      var label = el("label", { class: "ot-chip" }, [input, dot, el("span", { text: year.label + (year.current ? " · current" : "") })]);
      label.style.setProperty("--dot", index >= 0 ? styleOf(year.id).color : "#94a3b8");
      input.addEventListener("change", function () {
        clearTimeout(state.timer);
        var ids = Array.prototype.map.call(chipsHost.querySelectorAll("input:checked"), function (i) { return Number(i.value); });
        // keep the chips honest right away; the figures follow after a short pause
        state.selected = ids;
        renderChips();
        state.timer = setTimeout(function () { load(ids); }, 350);
      });
      chipsHost.appendChild(label);
    });
    if (keep) { var again = chipsHost.querySelector('input[value="' + keep + '"]'); if (again) again.focus(); }
  }
  Array.prototype.forEach.call(root.querySelectorAll('input[name="otBy"]'), function (radio) {
    radio.addEventListener("change", function () {
      if (!radio.checked) return;
      state.by = radio.value;
      if (state.data) render();
    });
  });

  // ── Cards ───────────────────────────────────────────────────────────────────────
  function csvUrl(measure, extra) {
    var q = "measure=" + encodeURIComponent(measure) + "&years=" + encodeURIComponent((state.selected || []).join(",")) + "&by=" + state.by;
    Object.keys(extra || {}).forEach(function (k) { q += "&" + k + "=" + encodeURIComponent(extra[k]); });
    return URL_EXPORT + "?" + q;
  }
  function tableOf(head, rows) {
    var table = el("table", { class: "os-table" });
    table.appendChild(el("thead", {}, [el("tr", {}, head.map(function (h, i) { return el("th", { class: i ? "num" : "", scope: "col", text: h }); }))]));
    table.appendChild(el("tbody", {}, rows.map(function (r) { return el("tr", {}, r.map(function (c, i) { return el(i ? "td" : "th", { class: i ? "num" : "", scope: i ? null : "row", text: String(c) }); })); })));
    return el("div", { class: "ot-table-wrap" }, [table]);
  }
  // spec: { title, note, measure, extra, series (for the aria text), table: {head, rows}, build(canvas) -> chart config, height, empty (text) }
  function card(spec) {
    var head = el("div", { class: "ot-head" }, [el("h3", { text: spec.title })]);
    if (spec.measure && !spec.empty) {
      head.appendChild(el("a", { class: "ot-csv", href: csvUrl(spec.measure, spec.extra), download: "", "aria-label": "Download CSV: " + spec.title }, [icon(DOWNLOAD), el("span", { text: "Download CSV" })]));
    }
    var node = el("div", { class: "os-card", style: "--series:" + (spec.color || accent) }, [head]);
    if (spec.pick) node.appendChild(spec.pick);
    if (spec.headline) node.appendChild(spec.headline);
    if (spec.empty) {
      node.appendChild(el("div", { class: "os-empty", role: "status", text: spec.empty }));
    } else {
      var host = el("div", { class: "os-chart", style: "height:" + (spec.height || 260) + "px" });
      var canvas = el("canvas", { role: "img", "aria-label": spec.title + ". " + (spec.summary || "") });
      host.appendChild(canvas);
      if (chartsOk) {
        node.appendChild(host);
        var config = spec.build();
        config.options = config.options || {};
        charts.push(new Chart(canvas, config));
      }
    }
    if (spec.note) node.appendChild(el("p", { class: "os-card-note", text: spec.note }));
    if (spec.gap) node.appendChild(el("p", { class: "os-card-note ot-gap", text: spec.gap }));
    if (spec.table && !spec.empty) {
      var details = el("details", { class: "os-table-toggle" }, [el("summary", { text: "View as table" }), tableOf(spec.table.head, spec.table.rows)]);
      if (!chartsOk) details.open = true;
      node.appendChild(el("div", { class: "os-card-foot" }, [details]));
    }
    return node;
  }
  function section(title, meta, cards) {
    var head = el("div", { class: "os-section-head" }, [el("h2", { class: "os-section-title", text: title })]);
    if (meta) head.appendChild(el("span", { class: "os-section-meta", text: meta }));
    return el("section", { class: "os-section" }, [head, el("div", { class: "os-grid" }, cards)]);
  }

  // ── Chart building blocks ───────────────────────────────────────────────────────
  function axis(extra) {
    return Object.assign({ grid: { color: grid, drawTicks: false }, border: { color: grid }, ticks: { color: muted, padding: 6 } }, extra || {});
  }
  function baseOptions(horizontal, legend) {
    return {
      maintainAspectRatio: false,
      indexAxis: horizontal ? "y" : "x",
      interaction: { mode: "index", intersect: false },
      plugins: { legend: { display: !!legend, position: "bottom", labels: { boxWidth: 12, boxHeight: 12, color: ink2, usePointStyle: false } } },
    };
  }
  function rateScale(horizontal, suffix, max) {
    var value = axis({ beginAtZero: true, suggestedMax: max || 100, ticks: { color: muted, callback: function (v) { return v + (suffix || ""); } } });
    var cat = axis({ grid: { display: false }, ticks: { color: muted, autoSkip: false } });
    return horizontal ? { x: value, y: cat } : { x: cat, y: value };
  }
  function countScale(horizontal) {
    var value = axis({ beginAtZero: true, ticks: { color: muted, precision: 0 } });
    var cat = axis({ grid: { display: false }, ticks: { color: muted, autoSkip: false } });
    return horizontal ? { x: value, y: cat } : { x: cat, y: value };
  }
  function wrapLabel(label) {
    var text = String(label);
    if (text.length <= 12) return text;
    var words = text.split(" ");
    if (words.length < 2) return text;
    var half = Math.ceil(words.length / 2);
    return [words.slice(0, half).join(" "), words.slice(half).join(" ")];
  }

  // The years that have (or lack) a kind of figure, as a sentence.
  function missingNote(kind, test) {
    var gone = state.data.years.filter(function (y) { return !test(y); }).map(function (y) { return y.label; });
    if (!gone.length) return "";
    if (kind === "attendance") return "No attendance has been taken in " + listWords(gone) + " yet.";
    if (kind === "scores") return "No scores have been saved in " + listWords(gone) + " yet.";
    if (kind === "students") return "No students are enrolled in " + listWords(gone) + ".";
    if (kind === "staff") return "Staff isn't recorded for " + listWords(gone) + ".";
    return "";
  }
  function noneText(kind) {
    var labels = listWords(state.data.years.map(function (y) { return y.label; }));
    if (kind === "attendance") return "No attendance has been taken in " + labels + " yet.";
    if (kind === "scores") return "No scores have been saved in " + labels + " yet.";
    if (kind === "students") return "No students are enrolled in " + labels + ".";
    if (kind === "staff") return "Staff isn't recorded for " + labels + ".";
    return "Nothing has been saved for " + labels + " yet.";
  }

  // Rows of the grade-level or class breakdown, indexed by year and group.
  function groupModel(field, has) {
    var d = state.data;
    var byClass = state.by === "class";
    var rows = byClass ? d.byClass : d.byGrade;
    var items = byClass ? d.classes.map(function (c) { return { key: c.class_id, label: c.name }; }) : d.groups.map(function (g) { return { key: g, label: g }; });
    var index = {};
    rows.forEach(function (r) { index[r.year_id + "|" + (byClass ? r.class_id : r.group)] = r; });
    items = items.filter(function (item) {
      return d.years.some(function (y) { var r = index[y.year_id + "|" + item.key]; return r && has(r); });
    });
    return {
      items: items,
      value: function (year, item) { var r = index[year.year_id + "|" + item.key]; return r && has(r) ? r[field] : null; },
      raw: function (year, item) { return index[year.year_id + "|" + item.key]; },
    };
  }
  function groupChart(model, years, opts) {
    var horizontal = model.items.length > 8;
    var n = years.length;
    var height = horizontal ? Math.min(1400, Math.max(260, model.items.length * (n * 13 + 14) + 70)) : 280;
    var datasets = years.map(function (year, i) {
      return { label: year.label, data: model.items.map(function (item) { return model.value(year, item); }), backgroundColor: colorOfYear(year), borderRadius: 3, maxBarThickness: horizontal ? 14 : 22 };
    });
    var options = baseOptions(horizontal, n > 1);
    options.scales = opts.integer ? countScale(horizontal) : rateScale(horizontal, opts.suffix, 100);
    options.plugins.tooltip = { callbacks: { label: function (ctx) { var v = horizontal ? ctx.parsed.x : ctx.parsed.y; return " " + ctx.dataset.label + ": " + (v === null ? "no data" : Number(v).toLocaleString() + (opts.suffix || "")); } } };
    if (!horizontal) options.scales.x.ticks.callback = function (value) { return wrapLabel(model.items[value] ? model.items[value].label : ""); };
    return { height: height, config: { type: "bar", data: { labels: model.items.map(function (i) { return i.label; }), datasets: datasets }, options: options } };
  }
  function groupTable(model, years, field, suffix) {
    var head = [state.by === "class" ? "Class" : "Grade level"].concat(years.map(function (y) { return y.label; }));
    var rows = model.items.map(function (item) {
      return [item.label].concat(years.map(function (y) { var v = model.value(y, item); return v === null ? "—" : Number(v).toLocaleString() + (suffix || ""); }));
    });
    return { head: head, rows: rows };
  }
  function summaryOf(years, pick, suffix) {
    return years.map(function (y) { var v = pick(y); return y.label + ": " + (v === null || v === undefined ? "no data" : Number(v).toLocaleString() + (suffix || "")); }).join("; ") + ".";
  }

  // ── The page ────────────────────────────────────────────────────────────────────
  function glance() {
    var d = state.data;
    var latest = d.years[d.years.length - 1];
    if (!latest) return null;
    function changeOf(measure) {
      var c = (d.changes || []).filter(function (x) { return x.measure === measure && x.to === latest.label; })[0];
      if (!c) return null;
      return c;
    }
    function tile(label, value, measure, color, extraNote, hasData) {
      var c = changeOf(measure);
      var note = el("div", { class: "os-kpi-note" });
      if (c && c.change !== 0) {
        note.appendChild(el("span", { class: c.change > 0 ? "os-delta-up" : "os-delta-down", text: (c.change > 0 ? "▲ " : "▼ ") + Math.abs(c.change) + (measure === "Students enrolled" ? "" : " pts") }));
        note.appendChild(document.createTextNode(" vs " + c.from));
      } else if (c) note.textContent = "No change from " + c.from;
      else note.textContent = hasData ? latest.label : extraNote;
      return el("div", { class: "os-kpi", style: "--chip:" + color }, [
        el("div", { class: "os-kpi-top" }, [el("span", { class: "os-kpi-label", text: label })]),
        el("div", { class: "os-kpi-value", text: value }),
        note,
      ]);
    }
    var tiles = [tile("Students enrolled · " + latest.label, latest.has.enrollment ? num(latest.students) : "—", "Students enrolled", PALETTE[0], "No students enrolled", latest.has.enrollment)];
    if (d.attendanceOn) tiles.push(tile("Attendance rate", latest.has.attendance ? pct(latest.attendance_rate) : "—", "Attendance rate", PALETTE[3], "No attendance taken", latest.has.attendance));
    tiles.push(tile("Average score", latest.has.scores ? pct(latest.average) : "—", "Average score", PALETTE[1], "No scores saved", latest.has.scores));
    tiles.push(tile("Pass rate", latest.has.scores ? pct(latest.pass_rate) : "—", "Pass rate", PALETTE[2], "No scores saved", latest.has.scores));
    return el("div", { class: "os-kpis", role: "group", "aria-label": "Latest school year compared with the one before" }, tiles);
  }

  function render() {
    destroyCharts();
    var d = state.data;
    var years = d.years;
    body.replaceChildren();
    if (!years.length) {
      body.appendChild(el("div", { class: "os-card" }, [el("div", { class: "os-empty", text: "Nothing to compare yet. Once students are enrolled, attendance is taken or scores are saved, school years appear here." })]));
      return;
    }
    var n = years.length;
    var g = glance();
    if (g) body.appendChild(g);
    var sections = el("div", { class: "os-sections" });
    body.appendChild(sections);
    var groupWord = state.by === "class" ? "class" : "grade level";

    // Students
    var withStudents = years.filter(function (y) { return y.has.enrollment; });
    var yStudents = card({
      title: "Students enrolled each year", measure: "enrollment_year", color: accent,
      empty: withStudents.length ? "" : noneText("students"),
      summary: summaryOf(years, function (y) { return y.has.enrollment ? y.students : null; }),
      note: "Students enrolled at any time in each school year, counted once even if they changed class.",
      gap: withStudents.length && withStudents.length < n ? missingNote("students", function (y) { return y.has.enrollment; }) : "",
      table: { head: ["School year", "Students enrolled"], rows: years.map(function (y) { return [y.label, y.has.enrollment ? num(y.students) : "—"]; }) },
      height: 240,
      build: function () {
        var options = baseOptions(false, false);
        options.scales = countScale(false);
        options.plugins.tooltip = { callbacks: { label: function (ctx) { return " " + num(ctx.parsed.y) + " students"; } } };
        return { type: "bar", data: { labels: years.map(function (y) { return y.label; }), datasets: [{ data: years.map(function (y) { return y.has.enrollment ? y.students : null; }), backgroundColor: years.map(function (y) { return colorOfYear(y); }), borderRadius: 4, maxBarThickness: 56 }] }, options: options };
      },
    });
    var sModel = groupModel("students", function (r) { return r.students > 0; });
    var sCard = card(sModel.items.length ? Object.assign({
      title: "Students by " + groupWord, measure: "enrollment_group", color: accent,
      note: "Students in each " + groupWord + ", one bar for each school year. A student who changed class counts in each class they were in.",
      summary: "Compares " + sModel.items.length + " " + groupWord + (sModel.items.length === 1 ? "" : "s") + " across " + listWords(years.map(function (y) { return y.label; })) + ".",
      table: groupTable(sModel, years, "students"),
    }, (function () { var b = groupChart(sModel, years, { integer: true }); return { height: b.height, build: function () { return b.config; } }; })()) : { title: "Students by " + groupWord, empty: noneText("students") });
    sections.appendChild(section("Students", "", [yStudents, sCard]));

    // Attendance
    if (d.attendanceOn) {
      var withAtt = years.filter(function (y) { return y.has.attendance; });
      var startMonth = (function () {
        var counts = {};
        years.forEach(function (y) { if (y.start) { var m = Number(y.start.slice(5, 7)); counts[m] = (counts[m] || 0) + 1; } });
        var best = 8, top = 0;
        Object.keys(counts).forEach(function (m) { if (counts[m] > top) { top = counts[m]; best = Number(m); } });
        return best;
      })();
      var slots = [];
      for (var k = 0; k < 12; k += 1) slots.push(((startMonth - 1 + k) % 12) + 1);
      var monthIndex = {};
      d.attendanceMonths.forEach(function (m) { monthIndex[m.year_id + "|" + Number(m.month.slice(5, 7))] = m; });
      var usedSlots = slots.filter(function (s) { return withAtt.some(function (y) { return monthIndex[y.year_id + "|" + s]; }); });
      var monthCard = card({
        title: "Attendance rate by month", measure: "attendance_month", color: accent,
        empty: withAtt.length && usedSlots.length ? "" : noneText("attendance"),
        summary: summaryOf(years, function (y) { return y.has.attendance ? y.attendance_rate : null; }, "%").replace(/^/, "Over the whole year, "),
        note: "Share of attendance marks that were Present in each month. Each line is a school year, so the same month lines up across years.",
        gap: withAtt.length && withAtt.length < n ? missingNote("attendance", function (y) { return y.has.attendance; }) : "",
        table: { head: ["Month"].concat(withAtt.map(function (y) { return y.label; })), rows: usedSlots.map(function (s) { return [MONTHS[s - 1]].concat(withAtt.map(function (y) { var m = monthIndex[y.year_id + "|" + s]; return m ? pct(m.attendance_rate) : "—"; })); }) },
        height: 280,
        build: function () {
          var lowest = 100;
          withAtt.forEach(function (y) { usedSlots.forEach(function (s) { var m = monthIndex[y.year_id + "|" + s]; if (m && m.attendance_rate !== null && m.attendance_rate < lowest) lowest = m.attendance_rate; }); });
          var options = baseOptions(false, withAtt.length > 1);
          options.plugins.legend.labels.usePointStyle = true;
          options.plugins.legend.labels.boxWidth = 22;
          options.scales = { x: axis({ grid: { display: false } }), y: axis({ min: Math.max(0, Math.floor((lowest - 5) / 5) * 5), max: 100, ticks: { color: muted, callback: function (v) { return v + "%"; } } }) };
          options.plugins.tooltip = { callbacks: { label: function (ctx) { var m = monthIndex[withAtt[ctx.datasetIndex].year_id + "|" + usedSlots[ctx.dataIndex]]; return " " + ctx.dataset.label + ": " + (m ? m.attendance_rate + "% (" + num(m.present) + " of " + num(m.marked) + " marks)" : "no data"); } } };
          return {
            type: "line",
            data: { labels: usedSlots.map(function (s) { return MONTHS[s - 1]; }), datasets: withAtt.map(function (y, i) {
              var st = styleOf(y.year_id);
              var color = st.color;
              return { label: y.label, data: usedSlots.map(function (s) { var m = monthIndex[y.year_id + "|" + s]; return m ? m.attendance_rate : null; }), borderColor: color, backgroundColor: color, borderWidth: 2, borderDash: DASHES[st.rank % 8], pointRadius: 4, pointHoverRadius: 6, pointStyle: MARKERS[st.rank % 8], spanGaps: true, tension: 0 };
            }) },
            options: options,
          };
        },
      });
      var aModel = groupModel("attendance_rate", function (r) { return r.marked > 0; });
      var aCard = card(aModel.items.length && withAtt.length ? Object.assign({
        title: "Attendance by " + groupWord, measure: "attendance_group", color: accent,
        note: "Present marks as a share of all marks over the whole school year, in each " + groupWord + ".",
        summary: "Compares " + aModel.items.length + " " + groupWord + (aModel.items.length === 1 ? "" : "s") + ".",
        gap: withAtt.length < n ? missingNote("attendance", function (y) { return y.has.attendance; }) : "",
        table: groupTable(aModel, years, "attendance_rate", "%"),
      }, (function () { var b = groupChart(aModel, years, { suffix: "%" }); return { height: b.height, build: function () { return b.config; } }; })()) : { title: "Attendance by " + groupWord, empty: noneText("attendance") });
      sections.appendChild(section("Attendance", "", [monthCard, aCard]));
    }

    // Academic results
    var withScores = years.filter(function (y) { return y.has.scores; });
    var yScores = card({
      title: "Average score and pass rate by year", measure: "scores_year", color: accent,
      empty: withScores.length ? "" : noneText("scores"),
      summary: summaryOf(years, function (y) { return y.has.scores ? y.average : null; }, "% average"),
      note: "Each student's percentage in each subject, averaged. Pass rate is the share of those results at " + d.passMark + "% or above.",
      gap: withScores.length && withScores.length < n ? missingNote("scores", function (y) { return y.has.scores; }) : "",
      table: { head: ["School year", "Subject results", "Average score", "Pass rate"], rows: years.map(function (y) { return [y.label, y.has.scores ? num(y.results) : "—", y.has.scores ? pct(y.average) : "—", y.has.scores ? pct(y.pass_rate) : "—"]; }) },
      height: 260,
      build: function () {
        var options = baseOptions(false, true);
        options.scales = rateScale(false, "%", 100);
        options.plugins.tooltip = { callbacks: { label: function (ctx) { return " " + ctx.dataset.label + ": " + pct(ctx.parsed.y); } } };
        return { type: "bar", data: { labels: years.map(function (y) { return y.label; }), datasets: [
          { label: "Average score", data: years.map(function (y) { return y.has.scores ? y.average : null; }), backgroundColor: MEAS[0], borderRadius: 4, maxBarThickness: 36 },
          { label: "Pass rate", data: years.map(function (y) { return y.has.scores ? y.pass_rate : null; }), backgroundColor: GREEN, borderRadius: 4, maxBarThickness: 36 },
        ] }, options: options };
      },
    });
    var avModel = groupModel("average", function (r) { return r.results > 0; });
    var avCard = card(avModel.items.length ? Object.assign({
      title: "Average score by " + groupWord, measure: "scores_group", color: accent,
      note: "Average of each student's subject percentages in each " + groupWord + ", one bar for each school year.",
      summary: "Compares " + avModel.items.length + " " + groupWord + (avModel.items.length === 1 ? "" : "s") + ".",
      table: groupTable(avModel, years, "average", "%"),
    }, (function () { var b = groupChart(avModel, years, { suffix: "%" }); return { height: b.height, build: function () { return b.config; } }; })()) : { title: "Average score by " + groupWord, empty: noneText("scores") });
    var psModel = groupModel("pass_rate", function (r) { return r.results > 0; });
    var psCard = card(psModel.items.length ? Object.assign({
      title: "Pass rate by " + groupWord, color: accent,
      note: "Share of subject results at " + d.passMark + "% or above in each " + groupWord + ".",
      summary: "Compares " + psModel.items.length + " " + groupWord + (psModel.items.length === 1 ? "" : "s") + ".",
      table: groupTable(psModel, years, "pass_rate", "%"),
    }, (function () { var b = groupChart(psModel, years, { suffix: "%" }); return { height: b.height, build: function () { return b.config; } }; })()) : { title: "Pass rate by " + groupWord, empty: noneText("scores") });
    sections.appendChild(section("Academic results", "Pass mark " + d.passMark + "%", [yScores, avCard, psCard]));

    // Staffing (not for a teacher's narrowed view)
    if (d.staff && d.staff.length) {
      var withStaff = d.staff.filter(function (s) { return s.students_per_staff !== null; });
      var staffOf = {};
      d.staff.forEach(function (s) { staffOf[s.year_id] = s; });
      var sourceText = { current: "today's staff", recorded: "recorded each night", history: "teaching staff from class assignments" };
      var staffCard = card({
        title: "Students per staff member", measure: "staff_year", color: PALETTE[4],
        empty: withStaff.length ? "" : "Staff counts are kept from the first night this view runs, so past years fill in over time. Today's count appears for the current year as soon as it has students.",
        summary: summaryOf(years, function (y) { var s = staffOf[y.year_id]; return s && s.students_per_staff !== null ? s.students_per_staff : null; }, " students per staff member"),
        note: "Students enrolled divided by active staff who aren't drivers. Past years use the staff recorded each night, or the teachers on class assignments that year.",
        gap: withStaff.length && withStaff.length < n ? "Staff isn't recorded for " + listWords(years.filter(function (y) { return !staffOf[y.year_id] || staffOf[y.year_id].students_per_staff === null; }).map(function (y) { return y.label; })) + "." : "",
        table: { head: ["School year", "Staff", "Students", "Students per staff member", "Source"], rows: years.map(function (y) { var s = staffOf[y.year_id] || {}; return [y.label, s.staff === null || s.staff === undefined ? "—" : num(s.staff), num(s.students), s.students_per_staff === null || s.students_per_staff === undefined ? "—" : s.students_per_staff, sourceText[s.source] || "not recorded"]; }) },
        height: 240,
        build: function () {
          var options = baseOptions(false, false);
          options.scales = { x: axis({ grid: { display: false } }), y: axis({ beginAtZero: true, ticks: { color: muted } }) };
          options.plugins.tooltip = { callbacks: { label: function (ctx) { var s = staffOf[years[ctx.dataIndex].year_id]; return s && s.students_per_staff !== null ? " " + s.students_per_staff + " students per staff member (" + num(s.students) + " students, " + num(s.staff) + " staff)" : " not recorded"; } } };
          return { type: "bar", data: { labels: years.map(function (y) { return y.label; }), datasets: [{ data: years.map(function (y) { var s = staffOf[y.year_id]; return s && s.students_per_staff !== null ? s.students_per_staff : null; }), backgroundColor: years.map(function (y) { return colorOfYear(y); }), borderRadius: 4, maxBarThickness: 56 }] }, options: options };
        },
      });
      sections.appendChild(section("Staffing", "", [staffCard]));
    }

    // Money (only with PayGira Overview)
    if (d.money) sections.appendChild(moneySection(d, years));
  }

  function moneySection(d, years) {
    var m = d.money;
    var byYear = {};
    m.years.forEach(function (y) { byYear[y.year_id] = y; });
    var billedYears = years.filter(function (y) { return byYear[y.year_id] && (byYear[y.year_id].billed || byYear[y.year_id].collected); });
    var gapText = billedYears.length && billedYears.length < years.length ? "Nothing was billed in " + listWords(years.filter(function (y) { return billedYears.indexOf(y) < 0; }).map(function (y) { return y.label; })) + "." : "";
    var emptyYears = "Nothing has been billed in " + listWords(years.map(function (y) { return y.label; })) + " yet.";

    // billed and collected by month, for one year
    var pickYear = billedYears.filter(function (y) { return y.year_id === state.moneyYear; })[0] || billedYears[billedYears.length - 1] || null;
    var pick = null;
    if (billedYears.length) {
      var select = el("select", { id: "otMoneyYear", "aria-label": "School year", disabled: billedYears.length === 1 }, billedYears.map(function (y) { var o = el("option", { value: String(y.year_id), text: y.label }); if (pickYear && y.year_id === pickYear.year_id) o.selected = true; return o; }));
      select.addEventListener("change", function () { state.moneyYear = Number(select.value); render(); var again = document.getElementById("otMoneyYear"); if (again) again.focus(); });
      pick = el("div", { class: "ot-pick" }, [el("label", { for: "otMoneyYear", text: "School year" }), select]);
    }
    var months = pickYear ? byYear[pickYear.year_id].months : [];
    var monthCard = card({
      title: "Billed and collected by month", measure: "money_month", extra: pickYear ? { moneyYear: pickYear.year_id } : {}, color: accent,
      pick: pick,
      empty: months.length ? "" : emptyYears,
      summary: pickYear ? "Billed " + money(byYear[pickYear.year_id].billed) + ", collected " + money(byYear[pickYear.year_id].collected) + "." : "",
      note: "Billed counts each bill in the month it is due (a repeating bill on each of its dates). Collected is money received that month, less refunds.",
      table: { head: ["Month", "Billed", "Collected"], rows: months.map(function (x) { return [monthLabel(x.month), money(x.billed), money(x.collected)]; }) },
      height: 280,
      build: function () {
        var options = baseOptions(false, true);
        options.scales = { x: axis({ grid: { display: false }, ticks: { color: muted, maxRotation: 0, autoSkip: true } }), y: axis({ beginAtZero: true, ticks: { color: muted, callback: function (v) { return moneyShort(v); } } }) };
        options.plugins.tooltip = { callbacks: { label: function (ctx) { return " " + ctx.dataset.label + ": " + money(ctx.parsed.y); } } };
        return { type: "bar", data: { labels: months.map(function (x) { return monthLabel(x.month); }), datasets: [
          { label: "Billed", data: months.map(function (x) { return x.billed; }), backgroundColor: MEAS[0], borderRadius: 3, maxBarThickness: 24 },
          { label: "Collected", data: months.map(function (x) { return x.collected; }), backgroundColor: GREEN, borderRadius: 3, maxBarThickness: 24 },
        ] }, options: options };
      },
    });

    var yearCard = card({
      title: "Billed and collected by year", measure: "money_year", color: accent,
      empty: billedYears.length ? "" : emptyYears,
      gap: gapText,
      summary: years.map(function (y) { var b = byYear[y.year_id]; return y.label + ": billed " + money(b ? b.billed : 0) + ", collected " + money(b ? b.collected : 0); }).join("; ") + ".",
      note: "The same totals as Finance › Families for each school year. Still owed is what billed bills have not yet had paid.",
      table: { head: ["School year", "Billed", "Collected", "Still owed"], rows: years.map(function (y) { var b = byYear[y.year_id] || { billed: 0, collected: 0, outstanding: 0 }; return [y.label, money(b.billed), money(b.collected), money(b.outstanding)]; }) },
      height: 260,
      build: function () {
        var options = baseOptions(false, true);
        options.scales = { x: axis({ grid: { display: false } }), y: axis({ beginAtZero: true, ticks: { color: muted, callback: function (v) { return moneyShort(v); } } }) };
        options.plugins.tooltip = { callbacks: { label: function (ctx) { return " " + ctx.dataset.label + ": " + money(ctx.parsed.y); } } };
        return { type: "bar", data: { labels: years.map(function (y) { return y.label; }), datasets: [
          { label: "Billed", data: years.map(function (y) { return (byYear[y.year_id] || {}).billed || 0; }), backgroundColor: MEAS[0], borderRadius: 4, maxBarThickness: 36 },
          { label: "Collected", data: years.map(function (y) { return (byYear[y.year_id] || {}).collected || 0; }), backgroundColor: GREEN, borderRadius: 4, maxBarThickness: 36 },
        ] }, options: options };
      },
    });

    var od = m.overdue;
    var headline = el("p", { class: "ot-total" }, [document.createTextNode(money(od.total)), el("small", { text: od.bills + (od.bills === 1 ? " bill" : " bills") + " overdue" })]);
    var overdueCard = card({
      title: "Overdue balances by age", measure: "overdue", color: ORDINAL[2], headline: od.total > 0 ? headline : null,
      empty: od.total > 0 ? "" : "Nothing is overdue today.",
      summary: od.buckets.map(function (b) { return b.label + ": " + money(b.amount); }).join("; ") + ".",
      note: "As of today, across every year: bills past their due date with money still owing, by how many days late. These are the same bills as Finance › Families.",
      table: { head: ["Days late", "Amount", "Bills", "Students"], rows: od.buckets.map(function (b) { return [b.label, money(b.amount), num(b.bills), num(b.students)]; }) },
      height: 240,
      build: function () {
        var options = baseOptions(false, false);
        options.scales = { x: axis({ grid: { display: false } }), y: axis({ beginAtZero: true, ticks: { color: muted, callback: function (v) { return moneyShort(v); } } }) };
        options.plugins.tooltip = { callbacks: { label: function (ctx) { var b = od.buckets[ctx.dataIndex]; return " " + money(b.amount) + " (" + b.bills + (b.bills === 1 ? " bill, " : " bills, ") + b.students + (b.students === 1 ? " student)" : " students)"); } } };
        return { type: "bar", data: { labels: od.buckets.map(function (b) { return b.label; }), datasets: [{ data: od.buckets.map(function (b) { return b.amount; }), backgroundColor: ORDINAL, borderRadius: 4, maxBarThickness: 56 }] }, options: options };
      },
    });
    return section("Money", "Needs PayGira Overview · " + m.currency, [monthCard, yearCard, overdueCard]);
  }

  // Start: the page opens on "Over the years" when it was asked to (a link, Mira).
  setView(root.getAttribute("data-start") === "years" ? "years" : "term");
})();
