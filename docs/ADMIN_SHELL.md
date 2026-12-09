# Admin shell

One shared look for every Admin page: `public/css/adminShell.css`. It is linked from `views/layout.ejs` for every `/admin` path, before any page stylesheet, so a rule here that must beat a page's own CSS is written `body.admin-area ...`. The header card and the page content fill the window between the same two gutters (`--ad-gutter`: `clamp(16px, 2vw, 32px)`). There is no max-width: a 2400px window uses its width.

## Rules

- Admin pages use `.ad-*` classes and `--ad-*` tokens. No per-page `max-width`, no `margin: 0 auto` on a page wrapper.
- Colours come from tokens (`--ad-surface`, `--ad-line`, `--ad-ink`, `--ad-text`, `--ad-muted`, `--ad-brand`, status pairs `--ad-ok/-bg`, `--ad-warn/-bg`, `--ad-danger/-bg`, `--ad-info/-bg`). Dark is `html[data-appearance="dark"]` and the tokens already switch; do not write hex colours in new markup.
- Names still in markup are mapped onto the shell: `.ah` (wrapper of the hub, billing and organization pages), `.ah-card`, `.ah-btn*`, `.ah-table`, `.ah-kpi--*` (icon colours inside `.ad-kpi`). The older `.admin-btn*`, `.admin-card`, `.admin-table`, `.admin-badge*`, `.admin-input`/`-select`/`-textarea`/`-label` and `.ah-head*`, `.ah-crumbs`, `.ah-search`, `.ap-tabs` classes had no markup left and were removed (see `docs/ADMIN_CLEANUP.md`): use the `.ad-*` classes below.
- Legacy page wrappers still widened in the shell: `.ade`, `.employment-container`, `.frq`, `.frr`, `.dashboard-wrapper`, `.mg`; `.content-container` is a card wrapper with margin gutters. A new page uses `.ad-page`.

## Classes

Page: `ad-page`, `ad-crumbs` (links, last item `<span aria-current>`), `ad-head` (left block with `ad-title` + `ad-sub`, then `ad-actions`), `ad-stack`, `ad-row`, `ad-grid` (auto-fill, `--2`, `--3`, `--sidebar`), `ad-kpis` + `ad-kpi` (`ad-kpi__label`, `ad-kpi__value`).
Card: `ad-card` with `ad-card__head` (`__title`, `__sub`, `__actions`), `ad-card__body`, `ad-card__foot`. Filters: `ad-toolbar` (`--bare` outside a card, `ad-toolbar__spacer`), `ad-search` (a label around an icon and an input).
Table: `<div class="ad-table-wrap"><table class="ad-table">`; `ad-num` on right-aligned number cells, `ad-actions-cell` on the last cell, `ad-link`, `ad-cell-sub`; add `ad-table-wrap--sticky` for a sticky head. The wrap scrolls inside its card on phones, never the page.
Buttons (36px): `ad-btn` + `ad-btn--primary` (one main action per area), `--quiet`, `--danger`, `--icon`, `--sm`, `--block`. Menu: `<details class="ad-menu"><summary class="ad-btn ad-btn--icon">` + `ad-menu__list` / `ad-menu__item`.
Forms: `ad-field` (label + control + hint), `ad-label`, `ad-input`, `ad-select`, `ad-textarea`, `ad-hint`, `ad-form-grid`, `ad-form-actions`.
Other: `ad-tabs` + `ad-tab` (`is-on`, `ad-tab__count`), `ad-badge` (`--ok`, `--warn`, `--danger`, `--info`, `--muted`, `--dot`), `ad-alert` (`--info`, `--warn`, `--error`, `--ok`), `ad-empty` (+ `--sm`), `ad-loading`, `ad-spinner`, `ad-skeleton`, `ad-toasts` + `ad-toast`.

## Restyling a page in ten steps

1. Wrap the page in `<div class="ad-page">` (or keep `.ah`); delete the page's own max-width, centring and body background rules.
2. Open with `<nav class="ad-crumbs">`, then `<header class="ad-head">`: `<div><h1 class="ad-title">…</h1><p class="ad-sub">one line</p></div><div class="ad-actions">…</div>`.
3. Put each block in an `ad-card`; its title row is `ad-card__head`, search and filters are an `ad-toolbar`.
4. Tables: `ad-table-wrap` > `ad-table`; numbers `ad-num`; row buttons `ad-btn ad-btn--sm`, last cell `ad-actions-cell`.
5. One `ad-btn--primary` per page area; the rest default or `--quiet`; destructive is `--danger`.
6. Fields use `ad-field`, `ad-input`, `ad-select`; group with `ad-form-grid`; buttons at the end in `ad-form-actions`.
7. Status words are `ad-badge`; messages are `ad-alert`; nothing to show is `ad-empty` with one plain sentence and one action.
8. Use `ad-grid` / `ad-kpis` for side-by-side blocks so they fill a wide window; never a fixed column count above 3.
9. Keep page-only CSS to what the shell lacks, scoped with the page's own class, using `var(--ad-*)` colours; never a width cap.
10. Check at 1440, 1920 and 390 px, light and dark: no horizontal page scroll, header and content share the same left and right edges. Use a normal browser user agent (a HeadlessChrome agent is drawn light), and sign in as a platform Admin; shards, migrations and backups also need a fresh password and `MIGRATION_CODES=off` on a local copy.
