import { describe, expect, it } from "vitest";
import { can } from "../organisation/roles";
import { SETTINGS_SECTIONS } from "../settings/settings-sections";
import {
  desktopOrganisationSetting,
  findSettings,
  settingsAreas,
  settingsLocation,
} from "./settings-catalog";

const owner = { kind: "organisation", role: "owner" } as const;
const manager = { kind: "organisation", role: "manager" } as const;
const member = { kind: "organisation", role: "member" } as const;

describe("desktop settings sections", () => {
  it("retains a heading and section identity for every old Settings address", () => {
    for (const { id } of SETTINGS_SECTIONS) {
      const href = `/settings/${id}`;
      expect(settingsLocation(href, true).current?.href).toBe(href);
    }
    expect(settingsLocation("/settings/profile", true).space).toBe("personal");
    expect(settingsLocation("/settings/lead-rules", true).space).toBe(
      "company",
    );
    expect(settingsLocation("/settings/team", false).space).toBe("personal");
    expect(
      settingsLocation("/settings/keep-lists-fresh", true).current?.label,
    ).toBe("Keep lists fresh");
  });

  it("keeps company permissions and searches only the viewer's own areas", () => {
    const groups = settingsAreas("company", manager, (permission) =>
      can(manager.role, permission),
    );
    const find = (query: string) =>
      findSettings(groups, query).map(({ row }) => row.href);
    expect(find("लीड किसको")).toEqual(["/settings/lead-rules"]);
    expect(find("api keys")).toEqual([]);
    expect(find("invoices")).toEqual([]);
    expect(settingsAreas("company", member, () => false)).toEqual([]);
    const own = settingsAreas("personal", member, (permission) =>
      can(member.role, permission),
    );
    expect(findSettings(own, "role").map(({ row }) => row.href)).toEqual([
      "/settings/team",
    ]);
  });

  it.each([
    [null, null, "/manage"],
    ["members", null, "/settings/team"],
    ["team", null, "/settings/team"],
    ["leads", "stages", "/settings/stages"],
    ["leads", "sources", "/settings/sources"],
    ["connections", "pulse", "/settings/pulse"],
    ["integrations", null, "/settings/developers"],
    ["analytics", null, null],
  ])("opens the frame for company tab %s part %s", (tab, part, href) => {
    expect(desktopOrganisationSetting(tab, part, owner)).toBe(href);
  });
});
