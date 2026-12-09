// Shared by the Admin controllers whose forms open in the side panel (?drawer=1).

// A side-panel form opened by its own address goes back to its page with the panel open.
function panelOnly(req, res, page) {
  if (res.locals.drawer) return true;
  res.redirect(`${page}${page.includes('?') ? '&' : '?'}drawer=${encodeURIComponent(req.originalUrl.split('?')[0])}`);
  return false;
}

const panelMissing = (res, text) => res.status(404).send(`<p class="ahd-missing">${text}</p>`);

// Who is acting, for a log line or a "by" field: the signed-in admin's name.
const adminName = (req) => [req.session.firstName, req.session.lastName].filter(Boolean).join(' ') || 'Managira';

module.exports = { panelOnly, panelMissing, adminName };
