"use client";

/**
 * Quick replies (24 Dec 2026): the team's ready messages, with this person's
 * name in them already. A tap puts one in the reply box to read, change and
 * send; nothing goes by itself. They are the same ones as after a call
 * (lead_desk/vocabulary.py), in case an older server doesn't send them.
 */

import { Zap } from "lucide-react";

import { fillTemplate, isCompany } from "../leads/leads-client";
import { Sheet } from "../ui/sheet";
import type { ChatDetail } from "./chats-client";
import styles from "./composer.module.css";
import { greeting } from "./template-parts";

export const BUILT_IN = [
  {
    key: "missed_call",
    label: "Tried calling",
    text: "Hi {first_name}, this is {my_name} from {org}. I tried calling you just now. When is a good time to talk?",
  },
  {
    key: "follow_up",
    label: "Following up",
    text: "Hi {first_name}, just following up on your enquiry. Is this a good time for a quick call?",
  },
  {
    key: "as_promised",
    label: "As promised",
    text: "Hi {first_name}, thank you for your time today. As promised, here are the details:",
  },
];

/** A ready message as this person will read it; a name we don't know leaves
 *  no hole. */
export function quickText(
  text: string,
  detail: Pick<ChatDetail, "fill" | "profile">,
  leadName?: string | null,
): string {
  const name =
    greeting(leadName) ||
    greeting(detail.fill?.name) ||
    greeting(detail.profile);
  const { business } = detail.fill ?? {};
  // A login named like the company: one name, once.
  const company = isCompany(detail.fill?.me, business);
  const me = company ? null : detail.fill?.me;
  const known = [
    [
      /\{my_name\} from \{org\}/g,
      [me, business].filter(Boolean).join(" from "),
    ],
    [
      / - \{my_name\}, \{org\}/g,
      me || business ? ` - ${[me, business].filter(Boolean).join(", ")}` : "",
    ],
    [/\{first_name\}/g, name],
  ] as const;
  const words = known.reduce(
    (now, [part, value]) => now.replace(part, value),
    text,
  );
  return fillTemplate(words, {
    leadName: name,
    myName: detail.fill?.me ?? "",
    org: business ?? "",
  })
    .replace(/ this is \.\s*/g, " ")
    .replace(/^(Hi|Hello) ,/, "$1,");
}

/** Opens them, from the row above the box. */
export function QuickChip({ onOpen }: { onOpen: () => void }) {
  return (
    <button
      data-sx-feature="chats_quick_open"
      type="button"
      className={styles.quickChip}
      aria-haspopup="dialog"
      aria-label="Quick replies"
      onClick={onOpen}
    >
      <Zap size={15} strokeWidth={2} aria-hidden="true" />
      <span>
        Quick
        <span className={styles.spare} data-spare="">
          {" "}
          replies
        </span>
      </span>
    </button>
  );
}

export function QuickReplies({
  open,
  onClose,
  detail,
  leadName,
  onPick,
}: {
  open: boolean;
  onClose: () => void;
  detail: ChatDetail;
  leadName?: string | null;
  onPick: (text: string) => void;
}) {
  const ready = detail.quick?.length ? detail.quick : BUILT_IN;
  return (
    <Sheet wide="center" open={open} onClose={onClose} title="Quick replies">
      <ul className={styles.quickList}>
        {ready.map((each) => {
          const words = quickText(each.text, detail, leadName);
          return (
            <li key={each.key}>
              <button
                data-sx-feature="chats_quick_pick"
                type="button"
                onClick={() => {
                  onClose();
                  onPick(words);
                }}
              >
                <strong>{each.label}</strong>
                <span>{words}</span>
              </button>
            </li>
          );
        })}
      </ul>
    </Sheet>
  );
}
