"use client";

/**
 * A chat under Team & partners has no lead, on purpose: a team member, or a
 * number on the Not leads list. When that is wrong, the chat's own menu makes
 * it a lead, with everything written so far (owners and admins).
 */

import { MoreHorizontal } from "lucide-react";
import { useRef, useState } from "react";

import { LeadsError } from "../leads/leads-client";
import { notify } from "../notice-center";
import { Button } from "../ui/kit";
import { Sheet } from "../ui/sheet";
import { makeLead, type ThreadAddress } from "./chats-client";
import styles from "./not-team.module.css";

export function NotTeam({
  to,
  onMade,
}: {
  to: ThreadAddress;
  onMade: (leadId: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  // The same one again after a slow line: the server makes one lead.
  const command = useRef<string | null>(null);
  const make = async () => {
    if (busy) return;
    setBusy(true);
    command.current ??= crypto.randomUUID();
    try {
      const leadId = await makeLead(to, command.current);
      setOpen(false);
      onMade(leadId);
    } catch (reason) {
      notify({
        id: "chats-not-team",
        tone: "error",
        title: "Not changed",
        message:
          reason instanceof LeadsError
            ? reason.message
            : "That didn't work. Try again.",
      });
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <button
        data-sx-feature="chats_thread_menu"
        type="button"
        className={styles.more}
        aria-label="More for this chat"
        aria-haspopup="dialog"
        onClick={() => setOpen(true)}
      >
        <MoreHorizontal size={20} aria-hidden="true" />
      </button>
      <Sheet
        open={open}
        onClose={() => setOpen(false)}
        title="Is this a lead?"
        wide="center"
        data-sx-feature="chats_not_team"
      >
        <div className={styles.body}>
          <p>
            This chat is under Team &amp; partners. As a lead it gets a seller,
            with everything written so far.
          </p>
          <Button
            variant="primary"
            data-sx-feature="chats_not_team_make_lead"
            className={styles.go}
            aria-busy={busy || undefined}
            onClick={() => void make()}
          >
            Not team: treat as a lead
          </Button>
        </div>
      </Sheet>
    </>
  );
}
