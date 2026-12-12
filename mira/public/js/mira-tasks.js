/* Mira tasks (feature mira_tasks; services/tasks.js, routes/tasksRoute.js): the Tasks window.
 * Lists the person's own tasks. Pause, Resume and Cancel don't act here: each puts a request into
 * the chat, so it is a preview the person confirms like every other change.
 * Everything from people or the server is drawn as text. */
(function () {
  "use strict";
  var overlay = document.getElementById("miraTasksOverlay");
  if (!overlay) return;
  var pane = overlay.querySelector("[data-tk-pane]");
  var STATES = { active: "Running", paused: "Paused", done: "Finished", failed: "Stopped" };

  function el(tag, cls, text) {
    var node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined && text !== null) node.textContent = text;
    return node;
  }
  function when(iso) {
    if (!iso) return "Not scheduled";
    var d = new Date(iso);
    return Number.isNaN(d.getTime()) ? "Not scheduled" : d.toLocaleString([], { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
  }
  function ask(text) {
    var input = document.getElementById("miraInput");
    if (!input || input.offsetParent === null) input = document.getElementById("miraInputDocked") || input;
    if (!input) return;
    input.value = text;
    input.dispatchEvent(new Event("input", { bubbles: true }));
    var form = input.closest("form");
    close();
    if (form && form.requestSubmit) form.requestSubmit();
  }
  function actionButton(label, text) {
    var button = el("button", "mira-btn", label);
    button.type = "button";
    button.addEventListener("click", function () { ask(text); });
    return button;
  }
  function card(task) {
    var box = el("li", "mira-skill");
    var top = el("div", "mira-skill-top");
    var text = el("div", "mira-skill-text");
    text.appendChild(el("strong", null, task.title));
    text.appendChild(el("span", null, task.what));
    text.appendChild(el("span", null, "Next run: " + (task.state === "active" ? when(task.nextRun) : "none while " + (STATES[task.state] || task.state).toLowerCase())));
    if (task.lastResult) text.appendChild(el("span", null, "Last result: " + task.lastResult));
    top.appendChild(text);
    top.appendChild(el("span", "mira-skill-mode", STATES[task.state] || task.state));
    box.appendChild(top);
    var row = el("div", "mira-skill-foot");
    var ref = "my task “" + task.title + "” (task " + task.id + ")";
    if (task.state === "active") row.appendChild(actionButton("Pause", "Pause " + ref));
    if (task.state === "paused") row.appendChild(actionButton("Resume", "Resume " + ref));
    if (task.state === "active" || task.state === "paused") row.appendChild(actionButton("Cancel", "Cancel " + ref));
    var chat = el("button", "mira-btn", "Open its chat");
    chat.type = "button";
    chat.addEventListener("click", function () { close(); if (window.miraOpenChat) window.miraOpenChat(task.chatId); });
    row.appendChild(chat);
    box.appendChild(row);
    return box;
  }
  function render(data) {
    pane.textContent = "";
    if (!data.tasks.length) {
      pane.appendChild(el("p", "mira-skills-empty", "You have no tasks yet. Ask Mira for one in the chat."));
      if (data.bell === false) pane.appendChild(el("p", "mira-skills-empty", "Bell notes aren\u2019t available for the school account. Each task\u2019s updates are posted in its own chat."));
      return;
    }
    var list = el("ul", "mira-skills-list");
    data.tasks.forEach(function (task) { list.appendChild(card(task)); });
    pane.appendChild(list);
    pane.appendChild(el("p", "mira-skills-empty", data.tasks.length + " of " + data.limit + " tasks."));
    if (data.bell === false) pane.appendChild(el("p", "mira-skills-empty", "Bell notes aren\u2019t available for the school account. Each task\u2019s updates are posted in its own chat."));
  }
  function load() {
    pane.textContent = "";
    pane.appendChild(el("p", "mira-skills-empty", "Loading…"));
    (window.miraFetch || fetch)("/api/tasks", { credentials: "same-origin", headers: { Accept: "application/json" } })
      .then(function (res) { return res.json().then(function (body) { if (!res.ok) throw new Error(body.error || "That didn’t work. Try again."); return body; }); })
      .then(render)
      .catch(function (error) { pane.textContent = ""; pane.appendChild(el("p", "mira-skills-empty", error.message)); });
  }
  function open() {
    var menu = document.getElementById("miraUserMenu");
    if (menu) menu.hidden = true;
    overlay.hidden = false;
    load();
  }
  function close() { overlay.hidden = true; }

  var closeBtn = document.getElementById("miraTasksClose");
  if (closeBtn) closeBtn.addEventListener("click", close);
  overlay.addEventListener("click", function (event) { if (event.target === overlay) close(); });
  document.addEventListener("keydown", function (event) { if (event.key === "Escape" && !overlay.hidden) close(); });
  var menuBtn = document.getElementById("miraTasksBtn");
  if (menuBtn) menuBtn.addEventListener("click", open);
})();
