import { UserRound } from "lucide-react";
import type { CSSProperties } from "react";

import { BRANDS, type Brand } from "../brands/brand-registry";
import { BrandMark } from "../report-entities";
import { Avatar } from "../ui/kit";
import { CHANNEL_LABEL, isNumber, type ChatChannel } from "./chats-client";
import styles from "./chats.module.css";

// The apps' own marks, from the brand library the Lead sources use too.
// Instagram's colour file is a dark glyph that vanishes in dark mode, so it
// uses its one-colour mark in Instagram's colour (as Lead sources does).
const find = (key: string) => BRANDS.find((brand) => brand.key === key);
const instagram = find("instagram");
const MARKS: Record<ChatChannel, Brand | undefined> = {
  whatsapp: find("whatsapp"),
  messenger: find("messenger"),
  instagram: instagram ? { ...instagram, logo: false } : undefined,
};

/** The channel's own colour and mark, small: WhatsApp, Messenger, Instagram. */
export function ChannelMark({
  channel,
  size = 16,
  labelled = false,
}: {
  channel: ChatChannel;
  size?: number;
  labelled?: boolean;
}) {
  const brand = MARKS[channel];
  return (
    <span
      className={styles.channelMark}
      data-channel={channel}
      style={{ "--mark": `${size}px` } as CSSProperties}
      role={labelled ? "img" : undefined}
      aria-label={labelled ? CHANNEL_LABEL[channel] : undefined}
      aria-hidden={labelled ? undefined : "true"}
    >
      {brand ? (
        <BrandMark brand={brand} size={Math.round(size * 0.78)} />
      ) : null}
    </span>
  );
}

/**
 * A soft tone per name (sx-redesign board pick, owner 21 Nov 2026): lead
 * faces in the v1.90 Home tints, so two leads with the same initials
 * (Ashwini and the workspace's "AS") still look apart.
 */
const TONES = ["emerald", "sky", "orange", "violet", "rose"] as const;
export function avatarTone(name: string): (typeof TONES)[number] {
  let sum = 0;
  for (const letter of name) sum = (sum * 31 + letter.charCodeAt(0)) >>> 0;
  return TONES[sum % TONES.length];
}

/** The person's initials with their channel's mark on the corner; a person's
 *  outline while all we have is a number, never its first digit. */
export function ChatAvatar({
  name,
  channel,
  size = 40,
}: {
  name: string;
  channel: ChatChannel;
  size?: number;
}) {
  return (
    <span
      className={styles.chatAvatar}
      data-tone={avatarTone(name)}
      aria-hidden="true"
    >
      {isNumber(name) ? (
        <span className={styles.noFace} style={{ width: size, height: size }}>
          <UserRound size={Math.round(size * 0.55)} strokeWidth={2} />
        </span>
      ) : (
        <Avatar name={name.replace(/^~/, "")} size={size} />
      )}
      <ChannelMark
        channel={channel}
        size={Math.max(14, Math.round(size * 0.42))}
      />
    </span>
  );
}
