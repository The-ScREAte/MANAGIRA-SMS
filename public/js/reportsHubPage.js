  (function initHubMenu() {
    const navLinks = document.querySelectorAll('.nav-link');
    const sections = document.querySelectorAll('.hub-section');
    const navToggle = document.getElementById('hub-nav-toggle');
    const nav = document.getElementById('hub-nav');
    const navClose = document.getElementById('hub-nav-close');
    const overlay = document.getElementById('hub-nav-overlay');
    const navCollapseToggle = document.getElementById('hub-nav-collapse-toggle');
    const layout = document.getElementById('hub-layout');
    const menuCloseFrameDocuments = new WeakSet();

    const setNavOpen = isOpen => {
      nav.classList.toggle('open', isOpen);
      overlay.classList.toggle('show', isOpen && window.innerWidth > 900);
      navToggle.setAttribute('aria-expanded', isOpen ? 'true' : 'false');
      navToggle.setAttribute('aria-label', isOpen ? 'Close menu' : 'Open menu');
    };

    // Desktop-only icon-rail collapse. Remembered across page loads so the
    // hub doesn't jump back to the wide sidebar every time an embedded
    // panel link reloads this page.
    const NAV_COLLAPSE_STORAGE_KEY = 'managira-hub-nav-collapsed';
    if (navCollapseToggle && nav && layout) {
      const setNavCollapsed = isCollapsed => {
        nav.classList.toggle('is-collapsed', isCollapsed);
        layout.classList.toggle('is-nav-collapsed', isCollapsed);
        navCollapseToggle.setAttribute('aria-expanded', isCollapsed ? 'false' : 'true');
        navCollapseToggle.setAttribute('title', isCollapsed ? 'Expand sidebar' : 'Collapse sidebar');
      };

      let storedCollapsed = false;
      try {
        storedCollapsed = localStorage.getItem(NAV_COLLAPSE_STORAGE_KEY) === '1';
      } catch (_) {}
      setNavCollapsed(storedCollapsed);

      navCollapseToggle.addEventListener('click', () => {
        const isCollapsed = !nav.classList.contains('is-collapsed');
        setNavCollapsed(isCollapsed);
        try {
          localStorage.setItem(NAV_COLLAPSE_STORAGE_KEY, isCollapsed ? '1' : '0');
        } catch (_) {}
      });
    }

    if (!navToggle || !nav || !overlay) return;

    if (navToggle.dataset.spaMenuBound === '1') return;
    navToggle.dataset.spaMenuBound = '1';

    // Tracks whichever panel is currently on-screen, so the load handler
    // below knows it's safe to update the address bar when that panel's
    // iframe navigates internally (e.g. clicking a link inside it) — a
    // background-preloaded panel's internal navigation must never touch
    // the URL, since the user isn't looking at it.
    let activeGroup = null;

    // Marks the given section + its sidebar entry active, and (for the
    // expandable Term Reports group) opens/closes its submenu to match.
    function activateSectionOnly(sectionId) {
      activeGroup = sectionId;
      const navLink = document.querySelector(`.nav-link[data-section="${sectionId}"]`)
        || (function () {
          // A dropdown item's own panel: its dropdown header stands in.
          const sub = document.querySelector(`.nav-sublink[data-section="${sectionId}"]`);
          const menu = sub && sub.closest('.nav-submenu');
          return menu ? menu.parentElement.querySelector('.nav-group-toggle') : null;
        })();

      navLinks.forEach(l => l.classList.remove('active'));
      if (navLink) navLink.classList.add('active');

      sections.forEach(s => s.classList.remove('active'));
      const targetSection = document.getElementById(sectionId);
      if (targetSection) targetSection.classList.add('active');

      document.querySelectorAll('.nav-group-toggle').forEach(toggle => {
        const isThisGroup = toggle === navLink;
        toggle.setAttribute('aria-expanded', isThisGroup ? 'true' : 'false');
        const submenu = toggle.parentElement.querySelector('.nav-submenu');
        if (submenu) submenu.classList.toggle('open', isThisGroup);
      });

      if (window.innerWidth <= 900) {
        setNavOpen(false);
      }
    }

    function setEmbedLinkActive(url) {
      document.querySelectorAll('.nav-link, .nav-sublink').forEach(l => l.classList.remove('active'));
      const matches = document.querySelectorAll(`[data-embed-url="${CSS.escape(url)}"]`);
      matches.forEach(l => l.classList.add('active'));
      // A page opened from inside a panel (e.g. Archived Students from
      // Graduate / Archive) keeps its section highlighted.
      if (!matches.length && activeGroup) {
        const sectionLink = document.querySelector(`.nav-link[data-section="${activeGroup}"]`);
        if (sectionLink) sectionLink.classList.add('active');
      }
    }

    // Each destination is its own full standalone page with its own <head>
    // styles and breakpoints (not a fragment meant to be pasted into another
    // page). Loading it in a same-origin iframe — instead of fetching the
    // HTML and injecting it into this page — means it renders exactly as it
    // would in its own tab: its CSS/JS never collides with ours, and its
    // responsive layout reacts to its own real rendering width instead of
    // getting confused by being squeezed into a foreign container.
    // Adds ?embed=workspace to the target URL. The destination controllers
    // recognize this flag (same convention already used elsewhere in the
    // app) and skip rendering the global header/footer/chatbot for that
    // request, since this page already has its own.
    function withEmbedFlag(url) {
      const separator = url.includes('?') ? '&' : '?';
      return url + separator + 'embed=workspace';
    }

    // Inverse of withEmbedFlag — used to read back the iframe's *current*
    // location (after it has navigated internally, e.g. following a link)
    // as a clean, storable URL, stripped of the embed marker we added.
    // Guards against "about:blank" (the browser's own placeholder for an
    // iframe that hasn't finished navigating yet) so a load event racing
    // ahead of the real navigation can never get captured as a real page.
    // A pane whose page moved on (a link inside it, e.g. a report card) keeps its
    // src; clicking its menu item again brings it back to the section's page.
    function paneMovedAway(iframe, url) {
      try {
        const now = iframe.contentWindow && iframe.contentWindow.location.href;
        if (!now || now === 'about:blank') return false;
        const at = new URL(stripEmbedFlag(now), window.location.href);
        const home = new URL(url, window.location.href);
        return at.pathname !== home.pathname; // filters (the query) may change in place
      } catch (_) {
        return false;
      }
    }

    function stripEmbedFlag(href) {
      if (!href || href === 'about:blank') return null;
      try {
        const parsed = new URL(href, window.location.href);
        parsed.searchParams.delete('embed');
        return parsed.pathname + parsed.search + parsed.hash;
      } catch (err) {
        return null;
      }
    }

    // Full-page dashboards were never designed to render squeezed inside a
    // hub panel — if an embedded page's own navigation (a redirect, a link)
    // ever lands on one of these, break all the way out to a real top-level
    // page load instead of leaving it stuck inside the iframe. Returns true
    // if it fired, so the caller can skip its own iframe-specific handling.
    function escapeIframeForFullPageDashboard(href) {
      if (!href) return false;
      if (/^\/common\/(orgDashboard|publicDashboard)(?:[/?]|$)/.test(href)) {
        window.top.location.href = href;
        return true;
      }
      return false;
    }

    // Same-origin — nudge the loaded page to sit flush left instead of
    // centered with wide side margins, now that it has the full panel
    // width to itself and no longer needs to leave room for a header.
    function leftAlignEmbeddedDoc(iframe) {
      try {
        const doc = iframe.contentDocument;
        if (doc && doc.head && !doc.getElementById('__hub-left-align')) {
          const style = doc.createElement('style');
          style.id = '__hub-left-align';
          style.textContent = 'body{margin-left:0 !important;} main{margin-left:0 !important; margin-right:0 !important;}';
          doc.head.appendChild(style);
        }
      } catch (err) {
        // Cross-origin — nothing more we can do.
      }
    }

    // Watches for the iframe navigating to a NEW document — same-origin
    // pages inside it (Save buttons, switching classes, etc.) trigger real
    // navigations we don't otherwise get a callback for. pagehide fires
    // right as that starts, so we can show the spinner again immediately
    // instead of leaving a frozen-looking page until the next one arrives.
    // (Deliberately NOT beforeunload: a beforeunload listener on ANY frame
    // — including a subframe like this iframe — disqualifies the whole
    // top-level hub page from the browser's back-forward cache, forcing a
    // full reload every time a user leaves for a full-page destination and
    // clicks Back.)
    function watchForInternalNavigation(iframe, overlay) {
      try {
        const win = iframe.contentWindow;
        if (!win) return;
        win.addEventListener('pagehide', function() {
          overlay.hidden = false;
        });
      } catch (err) {
        // Cross-origin — nothing more we can do.
      }
    }

    // Keeps track of which URL is currently loaded (and cached, ready to
    // reuse) in each panel's iframe, so switching between sections you've
    // already visited is instant instead of re-fetching and re-rendering
    // every single time.
    const loadedPanelUrls = {};

    // A kept panel is shown again only if nothing was saved since it loaded: a save in one panel
    // (Report settings) changes what another shows (Terminal reports), so that one loads afresh.
    let lastSaveAt = 0;
    const panelLoadedAt = {};
    function watchForSaves(frameWindow) {
      try {
        if (!frameWindow || frameWindow.__mgSaveWatch) return;
        frameWindow.__mgSaveWatch = true;
        const mark = () => { lastSaveAt = Date.now(); };
        const realFetch = frameWindow.fetch;
        if (typeof realFetch === 'function') {
          frameWindow.fetch = function (input, init) {
            const method = String((init && init.method) || (input && input.method) || 'GET').toUpperCase();
            const result = realFetch.apply(this, arguments);
            if (method !== 'GET' && method !== 'HEAD') result.then((r) => { if (r && r.ok) mark(); }, () => {});
            return result;
          };
        }
        frameWindow.document.addEventListener('submit', (e) => {
          const form = e.target;
          if (form && String(form.method || 'get').toLowerCase() === 'post') mark();
        }, true);
      } catch (_) { /* a page from elsewhere: nothing to watch */ }
    }

    // Remembers the sidebar label for whichever URL is currently loaded in
    // each panel, so the polling backstop below can rebuild a proper hub
    // URL (with a human-readable label) without having to guess one.
    const panelLabels = {};

    // Backstop that keeps the address bar honest even when a single 'load'
    // event isn't enough to catch it — multi-step redirects inside the
    // embedded page, or a browser quirk around the timing of that event,
    // can otherwise leave the URL pointing at a stale page. This just
    // samples the truth every second: if the panel you're actually looking
    // at has navigated somewhere new (same-origin, so we can read it),
    // sync the address bar to match. Background-preloaded panels are never
    // touched since activeGroup only ever names the one on-screen.
    setInterval(function () {
      if (!activeGroup) return;
      const panel = document.querySelector('#' + activeGroup + ' .embed-panel-body');
      if (!panel) return;
      const iframe = panel.querySelector('.embed-iframe');
      if (!iframe) return;

      let currentHref;
      try {
        currentHref = stripEmbedFlag(iframe.contentWindow.location.href);
      } catch (err) {
        return; // Cross-origin — nothing more we can do.
      }
      if (!currentHref || loadedPanelUrls[activeGroup] === currentHref) return;
      if (escapeIframeForFullPageDashboard(currentHref)) return;

      loadedPanelUrls[activeGroup] = currentHref;
      const label = panelLabels[activeGroup];
      const hubUrl = '/common/reports?panel=' + encodeURIComponent(activeGroup)
        + '&page=' + encodeURIComponent(currentHref)
        + (label ? '&label=' + encodeURIComponent(label) : '');
      history.replaceState({ embedGroup: activeGroup, embedUrl: currentHref, embedLabel: label }, '', hubUrl);
    }, 1000);

    function loadEmbed(group, url, label, pushHistory, background) {
      if (escapeIframeForFullPageDashboard(url)) return;
      if (label) panelLabels[group] = label;
      const panel = document.querySelector('#' + group + ' .embed-panel-body');
      if (!panel) {
        if (!background) window.location.href = url;
        return;
      }

      // Already loaded in this panel — just make sure it's the visible/
      // active one and skip straight past the fetch + spinner entirely.
      if (loadedPanelUrls[group] === url && panel.querySelector('.embed-iframe') && !paneMovedAway(panel.querySelector('.embed-iframe'), url)
          && !(lastSaveAt > (panelLoadedAt[group] || 0) && !background)) {
        if (!background) {
          setEmbedLinkActive(url);
          if (pushHistory !== false) {
            const hubUrl = '/common/reports?panel=' + encodeURIComponent(group)
              + '&page=' + encodeURIComponent(url)
              + (label ? '&label=' + encodeURIComponent(label) : '');
            history.pushState({ embedGroup: group, embedUrl: url, embedLabel: label }, '', hubUrl);
          }
        }
        return;
      }

      // A silent background preload only ever needs to happen once per
      // panel — if something's already mid-flight (or finished) in there,
      // leave it alone instead of restarting the load.
      if (background && panel.querySelector('.embed-iframe')) return;

      // A load for this exact URL in this exact panel is already in flight
      // — most often the background preload queue got to it but hasn't
      // finished yet, and the user clicked over before it did. Its own
      // 'load' listener (already attached) will finish the job: hide the
      // spinner, reveal the iframe, and record it in loadedPanelUrls.
      // Tearing it down here to "start fresh" would throw away that
      // progress and force a whole second fetch — exactly what made
      // switching to a panel feel like it never learned to cache itself.
      // Just surface it and let it land. (Scoped to the same target URL
      // only — if the panel's existing iframe has since navigated
      // somewhere else internally, e.g. drilled into a sub-page, this nav
      // click should still reset it back to its own canonical page like
      // normal, not leave the sub-page showing.)
      const inFlightIframe = panel.querySelector('.embed-iframe');
      const inFlightMatchesTarget = inFlightIframe
        && inFlightIframe.src === new URL(withEmbedFlag(url), window.location.href).href
        && !paneMovedAway(inFlightIframe, url)
        && !(loadedPanelUrls[group] === url && lastSaveAt > (panelLoadedAt[group] || 0) && !background);
      if (inFlightMatchesTarget) {
        if (!background) {
          setEmbedLinkActive(url);
          if (pushHistory !== false) {
            const hubUrl = '/common/reports?panel=' + encodeURIComponent(group)
              + '&page=' + encodeURIComponent(url)
              + (label ? '&label=' + encodeURIComponent(label) : '');
            history.pushState({ embedGroup: group, embedUrl: url, embedLabel: label }, '', hubUrl);
          }
          if (inFlightIframe.style.display === 'none') {
            const overlay = panel.querySelector('.embed-overlay-spinner');
            if (overlay) overlay.hidden = false;
          }
        }
        return;
      }

      if (background) {
        // Clear out the static placeholder without showing a spinner —
        // nothing here is visible yet, it's just warming up for later.
        panel.innerHTML = '';
      } else {
        setEmbedLinkActive(url);
        panel.innerHTML = '<div class="embed-loading"><span class="btn-spinner" aria-hidden="true"></span>Loading ' + (label || 'page') + '…</div>';
      }

      const iframe = document.createElement('iframe');
      iframe.className = 'embed-iframe';
      iframe.title = label || 'Embedded page';
      iframe.style.display = 'none';

      const overlay = document.createElement('div');
      overlay.className = 'embed-overlay-spinner';
      overlay.hidden = true;
      overlay.innerHTML = '<span class="btn-spinner" aria-hidden="true"></span>Loading…';

      iframe.addEventListener('load', function onLoad() {
        // The very first "load" a freshly-inserted iframe fires can be for
        // the browser's own "about:blank" placeholder, racing ahead of the
        // real navigation we asked for — ignore it completely so it never
        // gets treated as the real page (it has no relation to `url`).
        if (iframe.contentWindow && iframe.contentWindow.location.href === 'about:blank') {
          return;
        }

        panelLoadedAt[group] = Date.now();
        watchForSaves(iframe.contentWindow);
        const frameDocument = iframe.contentDocument;
        if (frameDocument && !menuCloseFrameDocuments.has(frameDocument)) {
          menuCloseFrameDocuments.add(frameDocument);
          frameDocument.addEventListener('click', function() {
            if (nav.classList.contains('open')) setNavOpen(false);
          }, true);
        }

        try {
          const landedOn = stripEmbedFlag(iframe.contentWindow.location.href) || '';
          // A page preloading in the background that sends you to the
          // dashboard (no access, for example) is dropped quietly instead of
          // taking over the window.
          if (background && group !== activeGroup && /^\/common\/(orgDashboard|publicDashboard)(?:[/?]|$)/.test(landedOn)) {
            iframe.remove();
            overlay.remove();
            delete loadedPanelUrls[group];
            return;
          }
          if (escapeIframeForFullPageDashboard(landedOn)) return;
        } catch (err) {
          // Cross-origin — nothing more we can do.
        }

        const loading = panel.querySelector('.embed-loading');
        if (loading) loading.remove();
        iframe.style.display = 'block';
        overlay.hidden = true;
        leftAlignEmbeddedDoc(iframe);
        watchForInternalNavigation(iframe, overlay);

        // The iframe may have landed here via its OWN internal navigation
        // (a link clicked inside the embedded page), not just our initial
        // load — same-origin, so we can read its real current location.
        // Re-sync our URL/cache to wherever it actually ended up, so a
        // refresh of the hub page lands back on THIS page instead of
        // snapping back to whatever was first opened in this panel.
        try {
          const currentHref = stripEmbedFlag(iframe.contentWindow.location.href);
          if (currentHref && currentHref !== url) {
            url = currentHref;
            if (!background && group === activeGroup) {
              const hubUrl = '/common/reports?panel=' + encodeURIComponent(group)
                + '&page=' + encodeURIComponent(url)
                + (label ? '&label=' + encodeURIComponent(label) : '');
              history.replaceState({ embedGroup: group, embedUrl: url, embedLabel: label }, '', hubUrl);
            }
          }
        } catch (err) {
          // Cross-origin — nothing more we can do, keep the original url.
        }

        // Only cache it as "ready to reuse" once it's actually finished
        // loading successfully — never on a page that's still in flight.
        loadedPanelUrls[group] = url;
      });

      iframe.addEventListener('error', function() {
        delete loadedPanelUrls[group];
        panel.innerHTML = '<div class="embed-error">Could not load this here. '
          + '<a href="' + url + '" data-no-spa>Open it directly instead</a>.</div>';
      });

      // Set the real destination BEFORE inserting the iframe into the
      // document — appending a src-less iframe first is what queues that
      // spurious "about:blank" load in some browsers; giving it a src up
      // front means the only navigation that ever happens is the real one.
      iframe.src = withEmbedFlag(url);
      panel.appendChild(iframe);
      panel.appendChild(overlay);

      if (pushHistory !== false) {
        // Keep the visible address on /common/reports (with the open panel
        // encoded as query params) instead of the real destination URL —
        // otherwise a refresh reloads that destination as its own bare
        // top-level page instead of staying inside the Reports hub.
        const hubUrl = '/common/reports?panel=' + encodeURIComponent(group)
          + '&page=' + encodeURIComponent(url)
          + (label ? '&label=' + encodeURIComponent(label) : '');
        history.pushState({ embedGroup: group, embedUrl: url, embedLabel: label }, '', hubUrl);
      }
    }

    // Top-level items: the ones with a single destination (Organization
    // Stats, Activity Logs) are plain links — clicking
    // activates their panel and loads the page straight into it. Term
    // Reports has no destination of its own — clicking it only expands or
    // collapses its submenu and never touches the right panel; whatever
    // was showing there stays exactly as it was until one of the three
    // items underneath it is actually clicked.
    navLinks.forEach(link => {
      link.addEventListener('click', function(e) {
        if (this.classList.contains('nav-group-toggle')) {
          e.preventDefault();
          const submenu = this.parentElement.querySelector('.nav-submenu');
          if (!submenu) return;
          const nowOpen = !submenu.classList.contains('open');
          submenu.classList.toggle('open', nowOpen);
          this.setAttribute('aria-expanded', nowOpen ? 'true' : 'false');
          return;
        }

        e.preventDefault();
        const sectionId = this.getAttribute('data-section');
        const embedUrl = this.getAttribute('data-embed-url');
        const embedLabel = this.getAttribute('data-embed-label');
        activateSectionOnly(sectionId);
        if (embedUrl) {
          loadEmbed(sectionId, embedUrl, embedLabel);
        }
      });
    });

    document.querySelectorAll('.nav-sublink').forEach(link => {
      link.addEventListener('click', function(e) {
        e.preventDefault();
        const url = this.getAttribute('data-embed-url') || this.getAttribute('href');
        // Each item has its own panel (so it can stay loaded); older items
        // share their dropdown's panel.
        const group = this.getAttribute('data-section') || this.getAttribute('data-group');
        const label = this.getAttribute('data-embed-label') || this.textContent.trim();
        if (!url || !group) return;

        activateSectionOnly(group);
        loadEmbed(group, url, label);
      });
    });


    // Mobile navigation toggle
    navToggle.addEventListener('click', function(e) {
      e.stopPropagation();
      setNavOpen(!nav.classList.contains('open'));
    });

    navClose.addEventListener('click', function(e) {
      e.stopPropagation();
      setNavOpen(false);
    });

    overlay.addEventListener('click', function(e) {
      e.stopPropagation();
      setNavOpen(false);
    });

    document.addEventListener('click', function(e) {
      if (!nav.classList.contains('open')) return;
      if (nav.contains(e.target) || navToggle.contains(e.target)) return;
      setNavOpen(false);
    });

    document.addEventListener('keydown', function(e) {
      if (e.key !== 'Escape' || !nav.classList.contains('open')) return;
      setNavOpen(false);
      navToggle.focus();
    });

    window.addEventListener('blur', function() {
      if (!nav.classList.contains('open')) return;
      window.setTimeout(() => {
        if (document.activeElement?.tagName === 'IFRAME') setNavOpen(false);
      }, 0);
    });

    window.addEventListener('resize', function() {
      if (window.innerWidth > 900) setNavOpen(false);
    });

    window.addEventListener('popstate', function(e) {
      const state = e.state;
      if (state && state.embedGroup && state.embedUrl) {
        activateSectionOnly(state.embedGroup);
        loadEmbed(state.embedGroup, state.embedUrl, state.embedLabel, false);
        return;
      }

      // Back past the first panel we opened — fall back to whatever the
      // URL's own query params say, or the default section if there are
      // none, rather than leaving the old panel showing.
      const params = new URLSearchParams(window.location.search);
      const panel = params.get('panel');
      const page = params.get('page');
      if (panel && page && document.getElementById(panel)) {
        activateSectionOnly(panel);
        loadEmbed(panel, page, params.get('label'), false);
      } else {
        const defaultLink = document.querySelector('.nav-link[data-embed-url]');
        if (defaultLink) {
          activateSectionOnly(defaultLink.getAttribute('data-section'));
          loadEmbed(
            defaultLink.getAttribute('data-section'),
            defaultLink.getAttribute('data-embed-url'),
            defaultLink.getAttribute('data-embed-label'),
            false
          );
        }
      }
    });

    // Restoring this page from the browser's back-forward cache (e.g. after
    // leaving for a full page and clicking Back) resumes every panel iframe
    // exactly as frozen — including any async UI state one of them had
    // mid-flight (a row action showing its own inline "Loading…", a fetch()
    // that was in progress when the tab froze, etc). That request doesn't
    // get a chance to resolve, so the stuck state just comes back looking
    // like it's "loading forever." Throw away every cached panel and force
    // a genuinely fresh reload of whichever one is on screen — the rest
    // will simply reload on demand the next time their nav item is clicked,
    // same as a normal cold visit.
    window.addEventListener('pageshow', function (e) {
      if (!e.persisted) return;
      const activeUrl = activeGroup ? loadedPanelUrls[activeGroup] : null;
      Object.keys(loadedPanelUrls).forEach(function (group) {
        delete loadedPanelUrls[group];
        const panel = document.querySelector('#' + group + ' .embed-panel-body');
        if (panel) panel.innerHTML = '';
      });
      if (activeGroup && activeUrl) {
        loadEmbed(activeGroup, activeUrl, panelLabels[activeGroup], false);
      }
    });

    // On a fresh load (including a refresh), restore whichever panel was
    // open — encoded in the URL's own query params — instead of always
    // falling back to the default section. This is what makes refreshing
    // land back on the Reports hub with the same panel open, rather than
    // on the destination page's own bare, standalone view.
    const restoreParams = new URLSearchParams(window.location.search);
    const restorePanel = restoreParams.get('panel');
    const restorePage = restoreParams.get('page');

    let initialSection = null;
    if (restorePanel && restorePage && document.getElementById(restorePanel)
      && document.querySelector('[data-section="' + CSS.escape(restorePanel) + '"], [data-group="' + CSS.escape(restorePanel) + '"]')) {
      activateSectionOnly(restorePanel);
      loadEmbed(restorePanel, restorePage, restoreParams.get('label'), false);
      initialSection = restorePanel;
    } else {
      // Load whichever section is active by default on first render.
      // In the person's own menu order, a plain visit opens the top item.
      const arrangedTop = window.ManagiraMenuArrange ? ManagiraMenuArrange.topItem(document.querySelector('[data-arrange-menu="reports"]')) : null;
      const opensTop = Boolean(arrangedTop && arrangedTop.url && document.getElementById(arrangedTop.section));
      // Someone with fewer permissions opens the first item they do have.
      const initialActive = opensTop ? null : (document.querySelector('.nav-link.active[data-embed-url]')
        || document.querySelector('.nav-link[data-embed-url], .nav-sublink[data-embed-url]'));
      if (opensTop) {
        initialSection = arrangedTop.section;
        activateSectionOnly(arrangedTop.section);
        loadEmbed(arrangedTop.section, arrangedTop.url, arrangedTop.label, false);
      } else if (initialActive) {
        initialSection = initialActive.getAttribute('data-section') || initialActive.getAttribute('data-group');
        activateSectionOnly(initialSection);
        loadEmbed(
          initialSection,
          initialActive.getAttribute('data-embed-url'),
          initialActive.getAttribute('data-embed-label'),
          false
        );
      }
    }

    // Panels load on intent: pointing at, focusing or touching a menu item
    // starts loading it in its own hidden panel, so the click shows it at
    // once (on a slow or data-saver connection, panels load only when
    // clicked).
    const warmedSections = new Set(typeof initialSection !== 'undefined' && initialSection ? [initialSection] : []);
    function warmPanel(link) {
      const sectionId = link.getAttribute('data-section') || link.getAttribute('data-group');
      const url = link.getAttribute('data-embed-url');
      if (!sectionId || !url || warmedSections.has(sectionId)) return;
      const conn = navigator.connection;
      if (conn && (conn.saveData || /(^|-)2g$/.test(conn.effectiveType || ''))) return;
      // Warm the panels once per sitting: they stay saved, so opening this menu
      // again shouldn't ask the server for every page in it.
      try {
        const warmKey = 'hubWarmed:' + location.pathname;
        if (Date.now() - Number(sessionStorage.getItem(warmKey) || 0) < 10 * 60 * 1000) return;
        sessionStorage.setItem(warmKey, String(Date.now()));
      } catch (_) { /* private browsing: warm as usual */ }
      warmedSections.add(sectionId);
      loadEmbed(sectionId, url, link.getAttribute('data-embed-label'), false, true);
    }
    document.querySelectorAll('.nav-link[data-embed-url], .nav-sublink[data-embed-url]').forEach(function (link) {
      ['mouseenter', 'focus', 'touchstart'].forEach(function (type) {
        link.addEventListener(type, function () { warmPanel(link); }, { once: true, passive: true });
      });
    });

    // Once the page you opened has loaded, the other pages in this menu load
    // one at a time in the background while the browser is idle, and stay
    // loaded, so every later click shows its page at once. Skipped on slow or
    // data-saver connections, paused while the tab is hidden, and limited on
    // low-memory phones.
    (function preloadOtherPanelsWhenIdle() {
      const conn = navigator.connection;
      if (conn && (conn.saveData || /(^|-)2g$/.test(conn.effectiveType || ''))) return;
      const lowMemory = typeof navigator.deviceMemory === 'number' && navigator.deviceMemory < 4;
      let budget = lowMemory ? 1 : 2; // at most two panels in the background: each is a whole page (Management does the same)
      const links = Array.from(document.querySelectorAll('.nav-link[data-embed-url], .nav-sublink[data-embed-url]'));
      const idle = (fn) => (window.requestIdleCallback ? window.requestIdleCallback(fn, { timeout: 2500 }) : setTimeout(fn, 400));
      const loaded = (sectionId) => new Promise((resolve) => {
        const started = Date.now();
        (function check() {
          if (loadedPanelUrls[sectionId] || Date.now() - started > 12000) return resolve();
          setTimeout(check, 200);
        })();
      });
      const whenVisible = () => new Promise((resolve) => {
        if (!document.hidden) return resolve();
        document.addEventListener('visibilitychange', function onVis() {
          if (document.hidden) return;
          document.removeEventListener('visibilitychange', onVis);
          resolve();
        });
      });
      async function run() {
        if (activeGroup) await loaded(activeGroup);
        for (const link of links) {
          if (budget <= 0) return;
          const sectionId = link.getAttribute('data-section') || link.getAttribute('data-group');
          if (!sectionId || warmedSections.has(sectionId)) continue;
          await whenVisible();
          await new Promise((resolve) => idle(resolve));
          if (warmedSections.has(sectionId)) continue;
          warmPanel(link);
          budget -= 1;
          await loaded(sectionId);
        }
      }
      setTimeout(run, 600);
    })();
  })();
