// @vitest-environment happy-dom
import { renderToString } from "react-dom/server";
import type { ContextType } from "react";
import { expect, it } from "vitest";

import { WorkspaceAccessContext } from "../workspace-access";
import { HeroHomeOn, useRunsTeam } from "./hero-outline";

function Runs() {
  return <>{String(useRunsTeam())}</>;
}
const runs = (role: string | null, on = true) =>
  renderToString(
    <WorkspaceAccessContext.Provider
      value={
        (role === null
          ? null
          : {
              authenticated: true,
              context: { personId: "p", sessionId: "s", tenantId: "t" },
              workspaces: [{ tenant_id: "t", kind: "organisation", role }],
            }) as unknown as ContextType<typeof WorkspaceAccessContext>
      }
    >
      <HeroHomeOn.Provider value={on}>
        <Runs />
      </HeroHomeOn.Provider>
    </WorkspaceAccessContext.Provider>,
  );

it("is for those who run the team, and only on the app's own Home", () => {
  for (const role of ["owner", "admin", "manager"])
    expect(runs(role)).toBe("true");
  for (const role of ["member", "viewer", "finance"])
    expect(runs(role)).toBe("false");
  expect(runs(null)).toBe("true");
  expect(runs("owner", false)).toBe("false");
});
