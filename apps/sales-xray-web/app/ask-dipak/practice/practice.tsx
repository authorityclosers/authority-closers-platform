"use client";

/**
 * Practice (docs/product/ask-dipak.md): does a seller really use the skill?
 * Its screens lie over the app like the company set-up, one thing at a time,
 * and stand in Ask Dipak's own address, so Back is one screen.
 */
import { usePathname } from "next/navigation";

import { FullScreen } from "../../ai-training/training-frame";
import { can } from "../../organisation/roles";
import { useWorkspaceAccess } from "../../workspace-access";
import { ASK_PATH, go, type AskView } from "../nav";
import { Buyers } from "./buyers";
import { Give } from "./give";
import { HeardCalls } from "./heard-calls";
import { Score } from "./score";
import { Person, PersonHeard, Team } from "./team";
import { Today } from "./today";
import { WeekTestScreen } from "./week-test";

/** What somebody may do here: the server says it again on every read. */
export function useTrainingRights() {
  const access = useWorkspaceAccess();
  const here = access?.workspaces?.find(
    (one) => one.tenant_id === access.context?.tenantId,
  );
  const company = here?.kind === "organisation";
  return {
    /** Sees who practises what. */
    team: company && can(here.role, "team.view"),
    /** Practises: a seller, a manager, or a person on their own. */
    sells: !company || here.role === "member" || here.role === "manager",
    /** Sells too, where the company is small: practises from the team's page. */
    leads: company && (here.role === "owner" || here.role === "admin"),
  };
}

export function Practice({
  view,
  back,
}: {
  view: Extract<AskView, { kind: "practice" }>;
  back: () => void;
}) {
  const path = usePathname();
  const context = useWorkspaceAccess()?.context;
  const rights = useTrainingRights();
  const who = context ? `${context.personId}:${context.tenantId}` : "";
  const shared = { who, back };
  const team = (
    <Team
      {...shared}
      onMine={
        rights.leads ? () => go({ kind: "practice", screen: "mine" }) : null
      }
    />
  );
  const mine = (
    <Today
      {...shared}
      onTeam={
        rights.team ? () => go({ kind: "practice", screen: "team" }) : null
      }
    />
  );
  const screen = () => {
    switch (view.screen) {
      case "test":
        return <WeekTestScreen {...shared} />;
      case "buyers":
        return <Buyers {...shared} />;
      case "score":
        return <Score {...shared} chat={view.id!} />;
      case "heard":
        return view.id ? (
          <PersonHeard {...shared} id={view.id} />
        ) : (
          <HeardCalls {...shared} />
        );
      case "team":
        return team;
      case "person":
        return <Person {...shared} id={view.id!} />;
      case "give":
        return <Give {...shared} id={view.id!} />;
      case "today":
        // An owner's first question is the team; their own practice is one tap away.
        return !rights.sells && rights.team ? team : mine;
      case "mine":
        return mine;
    }
  };
  return (
    <FullScreen path={path?.startsWith("/review-fixture/") ? path : ASK_PATH}>
      {screen()}
    </FullScreen>
  );
}
