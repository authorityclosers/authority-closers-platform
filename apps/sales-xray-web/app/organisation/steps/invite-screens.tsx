"use client";

/** Bringing somebody in: their e-mail, what they will do, and the mail goes.
 *  An invitation waits here until they join, and can be sent again. */
import { Eye, Link2, Mail, X } from "lucide-react";
import { useState } from "react";

import { WhatsAppLogo } from "../../leads/brand-glyphs";
import { whatsappHref } from "../../leads/leads-client";
import {
  addMember,
  resendInvite,
  revokeInvite,
  type OrgRole,
} from "../organisation-api";
import { inviteWords } from "../organisation-view";
import { can, mayManage, ROLE_LABEL, rolesToGive } from "../roles";
import { BUY_SEATS_HREF } from "../seats-panel";
import { Field, Go, Line, Lines, styles } from "./kit";
import { MAY, MayPicks, NotHere } from "./person-screens";
import { firstOf, nameFromEmail, stepOf } from "./people";
import { Screen } from "./screen";
import { newShot } from "./shots";
import { said, useSave, useTeam } from "./team-data";

const ADDRESS = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

/** First name from an e-mail, or a word that fits any person. */
const calledBy = (email: string) => {
  const name = nameFromEmail(email);
  return name ? firstOf(name) : null;
};

export function NewScreen() {
  const { standing, wide, viewer, seats, people, invited, refresh, instead } =
    useTeam();
  const [email, setEmail] = useState("");
  const [step, setStep] = useState<"who" | "job">("who");
  const [role, setRole] = useState<Exclude<OrgRole, "owner">>("member");
  const { busy, save } = useSave("The invitation was not sent");
  const mail = email.trim().toLowerCase();
  const first = calledBy(mail);
  const name = ADDRESS.test(mail) ? first : null;
  const known = [...people, ...invited].find(
    (person) => person.email?.toLowerCase() === mail,
  );
  if (!can(viewer.role, "members.manage"))
    return (
      <Screen shot={newShot("", 0, standing, wide)} alt="An empty place">
        <h1>An owner brings people in</h1>
        <p className={styles.sub}>Ask an owner of {viewer.company}.</p>
      </Screen>
    );
  if (seats && !seats.exempt && seats.seatsAvailable < 1)
    return (
      <Screen
        shot={newShot("", 0, standing, wide)}
        size="tall"
        alt="No place is free"
        foot={
          seats.canBuy ? (
            <Go feature="team_steps_add_place" href={BUY_SEATS_HREF}>
              {seats.totalSeats ? "Add a place" : "Get places"}
            </Go>
          ) : undefined
        }
      >
        <h1>
          {seats.totalSeats
            ? `All ${seats.totalSeats} places are taken`
            : "No places yet"}
        </h1>
        <p className={styles.sub}>
          {seats.canBuy
            ? "Add one, then bring the new person in."
            : "Ask an owner to add one, then bring the new person in."}
        </p>
      </Screen>
    );
  if (step === "who")
    return (
      <Screen
        shot={newShot(name ?? "", 0, standing, wide, { sure: !!name })}
        alt={name ? `${name} on the step Sells` : "An empty place waits"}
        foot={
          <Go
            feature="team_steps_new_next"
            disabled={!ADDRESS.test(mail) || !!known}
            onClick={() => setStep("job")}
          >
            Next
          </Go>
        }
      >
        <h1>Who is coming?</h1>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            if (ADDRESS.test(mail) && !known) setStep("job");
          }}
        >
          <Field
            feature="team_steps_new_email"
            type="email"
            inputMode="email"
            autoCapitalize="none"
            enterKeyHint="next"
            aria-label="Their e-mail"
            placeholder="Their e-mail"
            value={email}
            maxLength={254}
            hint={
              known
                ? "status" in known && known.status === "invited"
                  ? "Already invited."
                  : "Already here."
                : null
            }
            onChange={(event) => setEmail(event.target.value)}
          />
        </form>
        <p className={styles.sub}>They sign in with this address.</p>
      </Screen>
    );
  const stands = role !== "viewer" && role !== "finance";
  return (
    <Screen
      shot={newShot(first ?? "New", stands ? stepOf(role) : 0, standing, wide, {
        sure: true,
      })}
      alt={`On the step “${MAY[role][0]}”`}
      foot={
        <Go
          feature="team_steps_new_send"
          icon={<Mail aria-hidden="true" />}
          busy={busy}
          onClick={() =>
            void save(async () => {
              await addMember(mail, role);
              said(`The invitation is on its way`, mail);
              refresh();
              instead("people");
            })
          }
        >
          Send the invitation
        </Go>
      }
    >
      <h1>What will {first ?? "they"} do?</h1>
      <MayPicks
        feature="team_steps_new_may"
        value={role}
        onChange={setRole}
        give={rolesToGive(viewer.role)}
      />
      <button
        data-sx-feature="team_steps_new_other_email"
        type="button"
        className={styles.more}
        onClick={() => setStep("who")}
      >
        {mail}
      </button>
    </Screen>
  );
}

export function InvitedScreen({ who }: { who: string | null }) {
  const { invited, expired, standing, wide, viewer, refresh, tab } = useTeam();
  const { busy, save } = useSave("That did not work");
  const member = invited.find((item) => item.inviteId === who);
  const old = expired.find((item) => item.inviteId === who);
  const invite = member ?? old;
  if (!invite) return <NotHere />;
  const email = invite.email ?? "";
  const first = calledBy(email) ?? "This person";
  const manages =
    can(viewer.role, "members.manage") && mayManage(viewer.role, invite.role);
  const title = member
    ? `${first} has not joined yet`
    : `${first}’s invitation ran out`;
  return (
    <Screen
      shot={newShot(
        nameFromEmail(email) || email.slice(0, 1).toUpperCase(),
        stepOf(invite.role),
        standing,
        wide,
        { close: true, line: "Invited" },
      )}
      size="low"
      alt={`${first}’s plate is still empty glass`}
    >
      <h1>{title}</h1>
      <p className={styles.sub}>{email}</p>
      {manages ? (
        <div className={styles.act}>
          <Go
            feature="team_steps_invite_again"
            icon={<Mail aria-hidden="true" />}
            busy={busy}
            onClick={() =>
              void save(async () => {
                await resendInvite(invite.inviteId);
                said("Sent again", "The new link works for 7 days.");
                refresh();
                // It is a new invitation, so this address is an old one now.
                tab("people");
              })
            }
          >
            Send it again
          </Go>
        </div>
      ) : null}
      <Lines>
        <Line icon={Eye} label="Will be" value={ROLE_LABEL[invite.role]} />
        {manages && member ? (
          <li>
            <a
              data-sx-feature="team_steps_invite_whatsapp"
              className={styles.line}
              href={whatsappHref(
                "",
                typeof window === "undefined"
                  ? ""
                  : inviteWords(viewer.company, invite.inviteId),
              )}
              target="_blank"
              rel="noopener noreferrer"
            >
              <WhatsAppLogo size={21} />
              <span className={styles.lineName}>Remind on WhatsApp</span>
              <i />
              <Link2 className={styles.chevron} aria-hidden="true" />
            </a>
          </li>
        ) : null}
        {manages && member ? (
          <Line
            feature="team_steps_invite_take_back"
            icon={X}
            label="Take it back"
            onClick={() =>
              void save(async () => {
                await revokeInvite(invite.inviteId);
                said("The invitation is taken back");
                refresh();
                tab("people");
              })
            }
          />
        ) : null}
      </Lines>
    </Screen>
  );
}
