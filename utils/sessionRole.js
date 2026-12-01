// Who a session is, for the places that ask "is this a manager?" by role name.
//
// A Managira admin who opened a school from Admin (`superAdminOrgSwitch`) carries the role
// 'Admin' and the admin's own user id (a row that belongs to no school). They must see and reach
// everything the school's manager does, so any check that means "a manager of this school"
// asks here instead of comparing the role name by hand.

// A platform admin looking into a school.
const lookingIn = (session) => Boolean(session && session.superAdminOrgSwitch && session.organizationId && session.userId);

// The school's manager, the school's own account, or a platform admin looking in.
function isManagerSession(session) {
  const s = session || {};
  const role = String(s.userRole || (s.user && s.user.account_type) || "").trim().toLowerCase();
  return role === "manager" || String(s.accountType || "").trim().toLowerCase() === "organization" || lookingIn(s);
}

module.exports = { lookingIn, isManagerSession };
