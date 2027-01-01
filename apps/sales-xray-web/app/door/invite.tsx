import type { ReactNode } from "react";

import type { PendingInvite } from "../organisation/organisation-api";
import { Door, DoorMain, SHOP } from "./door";

/** What an invitation makes you, inside a sentence: "a seller", "an admin". */
const AS_ROLE: Record<string, string> = {
  admin: "an admin",
  manager: "a sales manager",
  viewer: "a viewer",
  finance: "their finance person",
};

/** A team waits for this person: which one, as what, and one key to join. */
export function InvitePage({
  invite,
  joining,
  fault,
  left,
  right,
  main = false,
  inside = false,
  busy = false,
  feature,
  onJoin,
  children,
}: {
  invite: PendingInvite;
  joining: boolean;
  fault?: ReactNode;
  left?: ReactNode;
  right?: ReactNode;
  main?: boolean;
  inside?: boolean;
  /** Another invitation of theirs is being joined. */
  busy?: boolean;
  /** What the usage events call the main button. */
  feature: string;
  onJoin: () => void;
  /** What else they can do, under the main button. */
  children?: ReactNode;
}) {
  return (
    <Door
      screen="invited"
      main={main}
      inside={inside}
      picture={{ ...SHOP, name: invite.organisationName }}
      left={left}
      right={right}
      title={`${invite.organisationName} invited you`}
      line={`You join as ${AS_ROLE[invite.role] ?? "a seller"}.`}
      fault={fault}
    >
      <DoorMain
        data-sx-feature={feature}
        busy={joining}
        disabled={busy}
        aria-label={`Join ${invite.organisationName}`}
        onClick={(event) => {
          if (event.detail < 2) onJoin();
        }}
      >
        {joining ? "Joining" : "Join"}
      </DoorMain>
      {children}
    </Door>
  );
}
