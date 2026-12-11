import { describe, expect, it } from "vitest";

import { ORG_ROLES } from "../organisation/organisation-api";
import { can, rolesToGive } from "../organisation/roles";
import {
  accessColumns,
  invitationHref,
  inviteAddresses,
  inviteResultId,
  roleWords,
  teamRoleLabel,
} from "./team-roles";

describe("desktop team access", () => {
  it("shows only the permissions recorded by Sales X-Ray and describes every role", () => {
    for (const role of ORG_ROLES) {
      expect(roleWords[role]).toHaveLength(3);
      for (const column of accessColumns)
        expect(column.allows(role)).toBe(can(role, column.capability));
    }
    expect(rolesToGive("admin").map(teamRoleLabel)).toEqual([
      "Sales manager",
      "Salesperson",
      "Viewer",
    ]);
    expect(rolesToGive("manager")).toEqual([]);
    expect(rolesToGive("member")).toEqual([]);
  });

  it("normalizes duplicate addresses and reports invalid entries before sending", () => {
    expect(
      inviteAddresses(
        " One@Example.test, two@example.test\nONE@example.test; invalid ",
      ),
    ).toEqual({
      addresses: ["one@example.test", "two@example.test", "invalid"],
      invalid: ["invalid"],
    });
    expect(inviteAddresses(" , \n")).toEqual({ addresses: [], invalid: [] });
  });

  it("shares only a returned invitation ID and uses the canonical accept address", () => {
    const inviteId = "11111111-1111-4111-8111-111111111111";
    expect(inviteResultId({ invite_id: inviteId })).toBe(inviteId);
    expect(inviteResultId({ invite_id: null })).toBeNull();
    expect(inviteResultId({ invite_id: "invite" })).toBeNull();
    expect(invitationHref(inviteId)).toBe(
      `/organisation/invites?invite_id=${inviteId}`,
    );
  });
});
