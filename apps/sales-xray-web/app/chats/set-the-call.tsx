"use client";

/**
 * "No reply needed" while a call they asked for is not set yet: asked once, in the
 * app's own sheet, so that nobody forgets it. "No" ends the chat all the same.
 */

import { Button } from "../ui/kit";
import { Sheet } from "../ui/sheet";
import { nearDayAndTime } from "./chats-client";
import styles from "./not-team.module.css";

export function SetTheCall({
  at,
  open,
  busy,
  onSet,
  onNo,
  onClose,
}: {
  at: string;
  open: boolean;
  busy: boolean;
  onSet: () => void;
  onNo: () => void;
  onClose: () => void;
}) {
  return (
    <Sheet
      open={open}
      onClose={onClose}
      title={`Set the call for ${nearDayAndTime(at)}?`}
      wide="center"
      data-sx-feature="chats_set_the_call"
    >
      <div className={styles.body}>
        <Button
          variant="primary"
          data-sx-feature="chats_set_the_call_yes"
          className={styles.go}
          aria-busy={busy || undefined}
          onClick={onSet}
        >
          Set the call
        </Button>
        <Button
          variant="ghost"
          data-sx-feature="chats_set_the_call_no"
          className={styles.go}
          aria-busy={busy || undefined}
          onClick={onNo}
        >
          No, don’t set it
        </Button>
      </div>
    </Sheet>
  );
}
