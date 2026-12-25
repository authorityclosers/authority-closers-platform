"use client";

/** The messages every business needs, by when they are used: a tap opens one
 *  written out, ready to send for approval. */
import { PenLine } from "lucide-react";

import { PhoneAction, PhoneRows } from "../../settings/phone-rows";
import type { WaNumber } from "../whatsapp-client";
import { costWords, KIND_WORDS, type Kind } from "./rules";
import { STARTERS, type Starter } from "./starters";

const GROUPS: { kind: Kind; label: string }[] = [
  { kind: "UTILITY", label: KIND_WORDS.UTILITY },
  { kind: "MARKETING", label: KIND_WORDS.MARKETING },
];

export function ReadyMade({
  number,
  have,
  onOwn,
  onPick,
}: {
  number: Pick<WaNumber, "displayNumber">;
  /** Where each message there already stands, by its name. */
  have: Record<string, string>;
  onOwn: () => void;
  onPick: (starter: Starter) => void;
}) {
  return (
    <>
      <PhoneRows name="Your own">
        <PhoneAction
          icon={PenLine}
          tone="leads"
          title="Write my own"
          opens
          feature="whatsapp_message_own"
          onTap={onOwn}
        />
      </PhoneRows>
      {GROUPS.map(({ kind, label }) => (
        <PhoneRows
          key={kind}
          label={`${label}, ${costWords(kind, number.displayNumber).toLowerCase()}`}
        >
          {STARTERS.filter((item) => item.kind === kind).map((item) => (
            <PhoneAction
              key={item.key}
              icon={item.icon}
              tone={kind === "UTILITY" ? "company" : "calls"}
              title={item.title}
              sub={item.when}
              value={have[item.key] ?? null}
              opens
              feature="whatsapp_message_ready_made"
              onTap={() => onPick(item)}
            />
          ))}
        </PhoneRows>
      ))}
    </>
  );
}
