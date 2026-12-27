import assert from "node:assert/strict";
import test from "node:test";
import type { SessionInfo } from "../src/lib/api.ts";
import { canUseMyResearch, canUseResearchBoard, routeRedirect } from "../src/lib/route-access.ts";

test("匿名只可直达登录、设密或备份登录入口", () => {
  for (const route of ["login", "setup", "backup"] as const) {
    assert.equal(routeRedirect(route, undefined), undefined);
  }
  assert.equal(routeRedirect("admin", undefined), "/login");
});

test("首次改密优先于邀请和备份，资料补齐仍允许打开设密链接", () => {
  assert.equal(routeRedirect("setup", "change_password"), "/change-password");
  assert.equal(routeRedirect("backup", "change_password"), "/change-password");
  assert.equal(routeRedirect("change-password", "change_password"), undefined);
  assert.equal(routeRedirect("setup", "complete_profile"), undefined);
  assert.equal(routeRedirect("backup", "complete_profile"), "/complete-profile");
  assert.equal(routeRedirect("complete-profile", "complete_profile"), undefined);
});

test("离组身份按直达页面资格处理，正常会话从登录页进入名册", () => {
  for (const route of ["departed", "own", "backup"] as const) {
    assert.equal(routeRedirect(route, "departed_read_only"), undefined);
  }
  assert.equal(routeRedirect("home", "departed_read_only"), "/profile");
  assert.equal(routeRedirect("login", "departed_read_only"), "/profile");
  assert.equal(routeRedirect("admin", "departed_read_only"), undefined);
  assert.equal(routeRedirect("unknown", "departed_read_only"), undefined);
  assert.equal(routeRedirect(undefined, "departed_read_only"), undefined);
  assert.equal(routeRedirect("login", "full"), "/students");
  assert.equal(routeRedirect("home", "full"), "/students");
  assert.equal(routeRedirect(undefined, "full"), undefined);
});

test("科研工作台仅允许当前在组导师使用", () => {
  const advisor: SessionInfo["effective"] = {
    accountId: "advisor", personId: "advisor-person", name: "导师", kind: "advisor", inGroup: true, roles: [],
  };
  const student: SessionInfo["effective"] = {
    accountId: "student", personId: "student-person", name: "学生", kind: "student", inGroup: true, roles: [],
  };
  const admin: SessionInfo["effective"] = { ...advisor, kind: "staff", roles: ["admin"] };

  assert.equal(canUseResearchBoard({ real: advisor, effective: advisor, access: "full" }), true);
  assert.equal(canUseResearchBoard({ real: admin, effective: advisor, access: "full" }), true);
  assert.equal(canUseResearchBoard({ real: advisor, effective: student, access: "full" }), false);
  assert.equal(canUseResearchBoard({ real: admin, effective: admin, access: "full" }), false);
  assert.equal(canUseResearchBoard({ real: advisor, effective: { ...advisor, inGroup: false }, access: "full" }), false);
  assert.equal(canUseResearchBoard({ real: advisor, effective: advisor, access: "change_password" }), false);
  assert.equal(canUseResearchBoard(undefined), false);
});

test("我的科研仅面向具有完整权限的在组学生身份", () => {
  const student: SessionInfo["effective"] = {
    accountId: "student", personId: "student-person", name: "学生", kind: "student", inGroup: true, roles: [],
  };
  const advisor: SessionInfo["effective"] = { ...student, accountId: "advisor", kind: "advisor" };
  const admin: SessionInfo["effective"] = { ...student, accountId: "admin", kind: "staff", roles: ["admin"] };
  const secretary: SessionInfo["effective"] = { ...student, kind: "staff", roles: ["secretary"] };

  assert.equal(canUseMyResearch({ real: student, effective: student, access: "full" }), true);
  assert.equal(canUseMyResearch({ real: admin, effective: student, access: "full" }), true);
  for (const actor of [advisor, admin, secretary]) {
    assert.equal(canUseMyResearch({ real: actor, effective: actor, access: "full" }), false);
  }
  assert.equal(canUseMyResearch({ real: student, effective: { ...student, inGroup: false }, access: "full" }), false);
  assert.equal(canUseMyResearch({ real: student, effective: student, access: "departed_read_only" }), false);
  assert.equal(canUseMyResearch({ real: student, effective: student, access: "complete_profile" }), false);
  assert.equal(canUseMyResearch({ real: student, effective: student, access: "change_password" }), false);
  assert.equal(canUseMyResearch(undefined), false);

  assert.equal(routeRedirect("my-research", undefined), "/login");
  assert.equal(routeRedirect("my-research", "change_password"), "/change-password");
  assert.equal(routeRedirect("my-research", "complete_profile"), "/complete-profile");
  assert.equal(routeRedirect("my-research", "departed_read_only"), undefined);
  assert.equal(routeRedirect("my-research", "full"), undefined);
});
