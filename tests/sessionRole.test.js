const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const { lookingIn, isManagerSession } = require("../utils/sessionRole");

const admin = { userId: 310, userRole: "Admin", accountType: "Admin", organizationId: 63, superAdminOrgSwitch: true };

test("a platform admin who opened a school counts as its manager", () => {
  assert.equal(lookingIn(admin), true);
  assert.equal(isManagerSession(admin), true);
});

test("an admin who has not opened a school is not a school manager", () => {
  assert.equal(isManagerSession({ ...admin, superAdminOrgSwitch: false }), false);
  assert.equal(isManagerSession({ ...admin, organizationId: null }), false);
});

test("managers and the school's own account still count; teachers do not", () => {
  assert.equal(isManagerSession({ userRole: "Manager", accountType: "Manager" }), true);
  assert.equal(isManagerSession({ userRole: "Manager", accountType: "Organization" }), true);
  assert.equal(isManagerSession({ userRole: "Teacher", accountType: "Teacher" }), false);
});

test("the manager-only checks ask sessionRole, not the role name", () => {
  for (const file of ["controllers/tenantController.js", "controllers/ssoController.js", "middleware/migrationLock.js"]) {
    assert.match(fs.readFileSync(file, "utf8"), /sessionRole/, file);
  }
});

test("Report Builder shows a looking-in admin every saved report but keeps changes with the owner", () => {
  const source = fs.readFileSync("controllers/reportBuilderController.js", "utf8");
  assert.match(source, /seeAll/);
  assert.match(source, /NOT \$4::boolean AND NOT \$6::boolean AND \(\$5::boolean/);
  // Saving, importing and starring are open to them too: what they save is theirs.
  assert.doesNotMatch(source, /isn't available while you're looking into a school/);
});
