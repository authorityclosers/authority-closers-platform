"use client";

/**
 * Chats on a phone, as its own full screen (owner, live bench, 18 Dec 2026:
 * "full screen mode and we can work completely inside this with one simple top
 * left button to go back", "clean just like WhatsApp"). One bar: Back, the
 * name, search and the filters. Under it, the views a seller works from, each
 * with its count: who needs a reply, what is unread, what did not go out and
 * which leads have no seller.
 */

import {
  CircleAlert,
  ChevronLeft,
  MailOpen,
  MessagesSquare,
  Reply,
  Search,
  SlidersHorizontal,
  UserRoundX,
  UsersRound,
  X,
  type LucideIcon,
} from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";

import { shortName } from "../display-name";
import { stepBack } from "../shell/step-back";
import { Avatar, controlChoiceValue } from "../ui/kit";
import { Sheet } from "../ui/sheet";
import { ChannelMark } from "./channel-mark";
import {
  CHANNEL_LABEL,
  CHANNELS,
  isUnread,
  type ChatChannel,
  type ChatThread,
  type SeenMarks,
} from "./chats-client";
import styles from "./inbox-phone.module.css";

export type InboxView = "all" | "reply" | "unread" | "failed" | "no_seller";

export type InboxFilter = {
  view: InboxView;
  channel: ChatChannel | "all";
  /** One seller's chats, by person id. */
  seller: string | null;
  search: string;
};

export const NO_INBOX_FILTER: InboxFilter = {
  view: "all",
  channel: "all",
  seller: null,
  search: "",
};

const notSent = (thread: ChatThread) =>
  thread.lastDirection === "out" && thread.lastStatus === "failed";

/** Team and partner chats are not leads, so they never need a seller. */
const noSeller = (thread: ChatThread) => !thread.ownerId && !thread.waId;

const digits = (value: string) => value.replace(/\D/g, "");

/** The chats the search, the app and the seller leave, before the view. */
function narrowed(threads: ChatThread[], filter: InboxFilter): ChatThread[] {
  const words = filter.search.trim().toLocaleLowerCase();
  const number = digits(words);
  return threads.filter(
    (thread) =>
      (filter.channel === "all" || thread.channel === filter.channel) &&
      (!filter.seller || thread.ownerId === filter.seller) &&
      (!words ||
        thread.leadName.toLocaleLowerCase().includes(words) ||
        (number.length > 2 &&
          digits(`${thread.leadName} ${thread.waId ?? ""}`).includes(number))),
  );
}

/** The chats on screen, and how many each view holds. */
export function inboxOf(
  threads: ChatThread[],
  filter: InboxFilter,
  marks: SeenMarks,
) {
  const all = narrowed(threads, filter);
  const views: Record<InboxView, ChatThread[]> = {
    all,
    reply: all.filter((thread) => thread.waiting),
    unread: all.filter((thread) => isUnread(thread, marks)),
    failed: all.filter(notSent),
    no_seller: all.filter(noSeller),
  };
  return { views, shown: views[filter.view] };
}

const VIEWS: { key: InboxView; label: string; Icon: LucideIcon }[] = [
  { key: "all", label: "All", Icon: MessagesSquare },
  { key: "reply", label: "Reply", Icon: Reply },
  { key: "unread", label: "Unread", Icon: MailOpen },
  { key: "failed", label: "Not sent", Icon: CircleAlert },
  { key: "no_seller", label: "No seller", Icon: UserRoundX },
];

/** The page of this app it was opened from; Leads when it was opened on its own. */
function useGoBack() {
  const router = useRouter();
  return () => stepBack("/leads", router);
}

export function InboxBar({
  filter,
  onChange,
  threads,
  views,
  manages,
}: {
  filter: InboxFilter;
  onChange: (next: InboxFilter) => void;
  /** Every chat, for the apps and sellers to choose from. */
  threads: ChatThread[];
  views: Record<InboxView, ChatThread[]>;
  /** Owners and admins see the team's chats, by seller. */
  manages: boolean;
}) {
  const back = useGoBack();
  const [searching, setSearching] = useState(false);
  const [choosing, setChoosing] = useState(false);
  const field = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (searching) field.current?.focus();
  }, [searching]);
  const channels = CHANNELS.filter((channel) =>
    threads.some((thread) => thread.channel === channel),
  );
  const sellers = manages
    ? [
        ...new Map(
          threads.flatMap((thread) =>
            thread.ownerId && thread.ownerName
              ? [[thread.ownerId, thread.ownerName] as const]
              : [],
          ),
        ),
      ].sort((a, b) => a[1].localeCompare(b[1]))
    : [];
  const picked = (filter.channel === "all" ? 0 : 1) + (filter.seller ? 1 : 0);
  const choices = channels.length > 1 || sellers.length > 1;
  return (
    <div className={styles.top}>
      <header className={styles.bar}>
        {searching ? (
          <>
            <label className={styles.search}>
              <Search size={18} strokeWidth={2} aria-hidden="true" />
              <input
                ref={field}
                data-sx-feature="chats_filter_search"
                data-sx-search=""
                data-sx-results={
                  filter.search.trim() ? views.all.length : undefined
                }
                type="search"
                enterKeyHint="search"
                value={filter.search}
                placeholder="Name or number"
                aria-label="Find a chat by name or number"
                onChange={(event) =>
                  onChange({ ...filter, search: event.target.value })
                }
              />
            </label>
            <button
              data-sx-feature="chats_filter_search_clear"
              data-sx-clears="chats_filter_search"
              type="button"
              className={styles.tool}
              aria-label="Close search"
              onClick={() => {
                onChange({ ...filter, search: "" });
                setSearching(false);
              }}
            >
              <X size={22} strokeWidth={2} aria-hidden="true" />
            </button>
          </>
        ) : (
          <>
            <button
              data-sx-feature="chats_back"
              type="button"
              className={styles.tool}
              aria-label="Back"
              onClick={back}
            >
              <ChevronLeft size={26} strokeWidth={2.25} aria-hidden="true" />
            </button>
            <p className={styles.title}>Chats</p>
            {threads.length ? (
              <button
                data-sx-feature="chats_filter_search_open"
                type="button"
                className={styles.tool}
                aria-label="Find a chat"
                onClick={() => setSearching(true)}
              >
                <Search size={22} strokeWidth={2} aria-hidden="true" />
              </button>
            ) : null}
            {choices ? (
              <button
                data-sx-feature="chats_filter_sheet_open"
                type="button"
                className={styles.tool}
                aria-label={picked ? `Filters, ${picked} on` : "Filters"}
                aria-haspopup="dialog"
                data-on={picked || undefined}
                onClick={() => setChoosing(true)}
              >
                <SlidersHorizontal
                  size={22}
                  strokeWidth={2}
                  aria-hidden="true"
                />
              </button>
            ) : null}
          </>
        )}
      </header>
      {/* Before the first chat there is nothing to count or find: the page says
          what comes here, with no row of zeros over it. */}
      {threads.length ? (
        <div className={styles.views} role="group" aria-label="Show">
          {VIEWS.filter(({ key }) => manages || key !== "no_seller").map(
            ({ key, label, Icon }) => (
              <button
                key={key}
                data-sx-feature={`chats_view_${key}`}
                data-sx-kind="change"
                type="button"
                aria-pressed={filter.view === key}
                data-view={key}
                data-none={views[key].length ? undefined : ""}
                onClick={() => onChange({ ...filter, view: key })}
              >
                <span>
                  <Icon size={18} strokeWidth={2} aria-hidden="true" />
                  {views[key].length ? (
                    <strong>{views[key].length}</strong>
                  ) : null}
                </span>
                <small>{label}</small>
              </button>
            ),
          )}
        </div>
      ) : null}
      <Sheet
        open={choosing}
        onClose={() => setChoosing(false)}
        title="Filter chats"
        hideTitle
        closeButton={false}
      >
        <div className={styles.choices}>
          {channels.length > 1 ? (
            <div role="group" aria-label="App" className={styles.apps}>
              {(["all", ...channels] as const).map((channel) => (
                <button
                  key={channel}
                  data-sx-feature="chats_filter_channel"
                  data-sx-kind="change"
                  data-sx-value={controlChoiceValue(
                    ["all", "whatsapp", "messenger", "instagram"],
                    channel,
                  )}
                  type="button"
                  aria-pressed={filter.channel === channel}
                  onClick={() => {
                    onChange({ ...filter, channel });
                    setChoosing(false);
                  }}
                >
                  {channel === "all" ? (
                    <MessagesSquare
                      size={28}
                      strokeWidth={1.75}
                      aria-hidden="true"
                    />
                  ) : (
                    <ChannelMark channel={channel} size={30} />
                  )}
                  {channel === "all" ? "All apps" : CHANNEL_LABEL[channel]}
                </button>
              ))}
            </div>
          ) : null}
          {sellers.length > 1 ? (
            <ul className={styles.sellers} aria-label="Seller">
              {[[null, "Everyone"] as const, ...sellers].map(([id, name]) => (
                <li key={id ?? "all"}>
                  <button
                    data-sx-feature="chats_filter_owner"
                    data-sx-kind="change"
                    data-sx-value={id ? "seller" : "all"}
                    type="button"
                    aria-pressed={filter.seller === id}
                    onClick={() => {
                      onChange({ ...filter, seller: id });
                      setChoosing(false);
                    }}
                  >
                    {id ? (
                      <Avatar
                        name={name}
                        photoUrl={`/v1/people/${id}/photo`}
                        size={36}
                      />
                    ) : (
                      <span className={styles.everyone} aria-hidden="true">
                        <UsersRound size={20} strokeWidth={2} />
                      </span>
                    )}
                    <span>{id ? shortName(name) : name}</span>
                    <strong>
                      {
                        threads.filter((thread) => !id || thread.ownerId === id)
                          .length
                      }
                    </strong>
                  </button>
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      </Sheet>
    </div>
  );
}

/** The bar and its views while the chats load: same places, same heights.
 *  `none`: there was no chat at the last look, so no views either. */
export function InboxBarSkeleton({
  manages = true,
  none = false,
}: {
  manages?: boolean;
  none?: boolean;
}) {
  return (
    <div className={styles.top} aria-hidden="true">
      <div className={styles.bar}>
        <span className={styles.tool}>
          <ChevronLeft size={26} strokeWidth={2.25} />
        </span>
        <p className={styles.title}>Chats</p>
      </div>
      {none ? null : (
        <div className={styles.views}>
          {VIEWS.filter(({ key }) => manages || key !== "no_seller").map(
            ({ key, label, Icon }) => (
              <button key={key} type="button" tabIndex={-1} data-none="">
                <span>
                  <Icon size={18} strokeWidth={2} />
                </span>
                <small>{label}</small>
              </button>
            ),
          )}
        </div>
      )}
    </div>
  );
}
