import { expect, it } from "vitest";

import { can, mayManage, roleLabel, rolesToGive } from "./roles";

it("says what each role may do, as the server does", () => {
  expect(can("owner", "billing.pay")).toBe(true);
  expect(can("admin", "billing.pay")).toBe(false);
  expect(can("finance", "billing.pay")).toBe(true);
  expect(can("manager", "team.view")).toBe(true);
  expect(can("manager", "leads.manage")).toBe(true);
  expect(can("manager", "leads.delete")).toBe(false);
  expect(can("manager", "members.manage")).toBe(false);
  expect(can("viewer", "team.view")).toBe(true);
  expect(can("viewer", "leads.work")).toBe(false);
  expect(can("member", "team.view")).toBe(false);
  expect(can("member", "leads.work")).toBe(true);
  // Unknown roles may do nothing, including prototype names.
  for (const role of [null, undefined, "", "learner", "constructor", "OWNER"])
    expect(can(role, "team.view")).toBe(false);
});

it("names roles, and offers what owners and admins may give", () => {
  expect(roleLabel("member")).toBe("Seller");
  expect(roleLabel("manager")).toBe("Sales manager");
  expect(roleLabel("something new")).toBe("Seller");
  expect(rolesToGive("owner")).toEqual([
    "admin",
    "manager",
    "member",
    "viewer",
    "finance",
  ]);
  // The server's rule (tenancy/roles.py roles_managed_by; team audit B2-B4):
  // an admin gives the roles below their own, never Admin or Finance.
  expect(rolesToGive("admin")).toEqual(["manager", "member", "viewer"]);
  for (const role of ["manager", "member", "viewer", "finance", null, "x"])
    expect(rolesToGive(role)).toEqual([]);
  expect(mayManage("admin", "manager")).toBe(true);
  expect(mayManage("admin", "admin")).toBe(false);
  expect(mayManage("admin", "finance")).toBe(false);
  expect(mayManage("owner", "admin")).toBe(true);
  expect(mayManage("owner", "owner")).toBe(false);
  expect(mayManage("manager", "member")).toBe(false);
});
