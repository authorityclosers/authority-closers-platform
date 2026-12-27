"use client";

/**
 * Chats at /chats (owner, 20 Oct 2026: "salesxray should have a better chat
 * experience and not everything confused on one panel"). WhatsApp, Messenger
 * and Instagram conversations in one inbox: the list on the left, the open
 * chat beside it. Phones show one at a time; Back returns to the list.
 *
 * The open chat lives after "#" (#chat=<channel>:<lead id>), so a link or a
 * reload opens it again and its id never reaches a server log.
 */

import { Building2, MessagesSquare } from "lucide-react";
import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
} from "react";

import { AcquisitionShell } from "../acquisition-shell";
import { requestWorkspace } from "../call-ownership";
import { displayName } from "../display-name";
import { hashWords, isLeftOver, lastHash, tidyHash } from "../last-hash";
import { readLead } from "../leads/leads-client";
import { notify, dismissNotice } from "../notice-center";
import { SignedOutWelcome } from "../shell/signed-out-welcome";
import { Empty } from "../ui/kit";
import { useWorkspaceAccess } from "../workspace-access";
import { rememberSeen, useOutbox, useSeenMarks } from "./chats-badge";
import {
  CHANNELS,
  CHATS_PATH,
  isNumber,
  countWaiting,
  sameThread,
  sortThreads,
  readSla,
  threadKey,
  type ChatChannel,
  type ChatThread,
  type Sla,
} from "./chats-client";
import {
  canLookBack,
  lookBack,
  refreshChats,
  useChats,
  type Older,
} from "./chats-store";
import {
  ChatListSkeleton,
  ChatsFrame,
  ChatsSkeleton,
  useManagesChats,
} from "./chats-skeleton";
import { ThreadList } from "./thread-list";
import {
  InboxBar,
  inboxOf,
  NO_INBOX_FILTER,
  type InboxFilter,
} from "./inbox-phone";
import { useDeskKeys, type DeskPlaces } from "../ui/desk-keys";
import { DeskNext } from "./desk-next";
import { DeskWho } from "./desk-who";
import { LeadSheetDialog } from "./lead-panel";
import { readPanelChoice, savePanelChoice, useMedia } from "./media";
import { NewChat } from "./new-chat";
import { noteChats } from "./none-yet";
import { enqueue, retry, rowEntry, useOutgoing, withOutgoing } from "./outbox";
import { ThreadView } from "./thread-view";

const CLOCK_EVERY_MS = 30 * 1000;

/* ---------- The open chat, after "#" ---------- */

const readHash = () => lastHash(window.location.hash);
/** Every change of the address: the router's own steps on this page (Chats
 *  pressed again in the menu) raise no "hashchange". */
const onHash = (change: () => void) => {
  const steps = (window as { navigation?: EventTarget }).navigation;
  window.addEventListener("hashchange", change);
  steps?.addEventListener("currententrychange", change);
  return () => {
    window.removeEventListener("hashchange", change);
    steps?.removeEventListener("currententrychange", change);
  };
};

type Opened = Pick<ChatThread, "key" | "channel" | "leadId" | "accountId">;

/** Where "/" and R go. */
const KEYS: DeskPlaces = {
  search: '[data-sx-feature="chats_filter_search"]',
  write: 'section[aria-label^="Chat"] textarea',
};

/** The hash holds a lead address or the WhatsApp number and opaque contact key. */
export function openedFromHash(hash: string): Opened | null {
  const value = hashWords(hash).get("chat");
  if (!value) return null;
  const [channel, leadId, accountId] = value.split(":");
  if (!CHANNELS.includes(channel as ChatChannel)) return null;
  if (!leadId || !/^[0-9a-f-]{36}$/i.test(leadId)) return null;
  if (channel === "whatsapp" && /^[0-9a-f]{16}$/.test(accountId ?? ""))
    return { key: value, channel, leadId: null, accountId: leadId };
  if (accountId && !/^[0-9a-f-]{36}$/i.test(accountId)) return null;
  return {
    key: value,
    channel: channel as ChatChannel,
    leadId,
    accountId: accountId || null,
  };
}

// The chat this page opened on top of the list: Back pops it again, so the
// phone's own back button and the arrow do the same thing.
let pushedHash: string | null = null;

/** One lead's WhatsApp chat, before the list knows it. */
const leadChat = (leadId: string): Opened => ({
  key: threadKey("whatsapp", leadId),
  channel: "whatsapp",
  leadId,
  accountId: null,
});

function openChat(thread: Opened, replace: boolean) {
  const next = `#chat=${thread.key}`;
  if (tidyHash() === next) return;
  if (replace) window.history.replaceState(window.history.state, "", next);
  else
    window.history.pushState(
      { ...window.history.state, sxChatOverList: true },
      "",
      next,
    );
  if (!replace || pushedHash) pushedHash = next;
  window.dispatchEvent(new HashChangeEvent("hashchange"));
}

function closeChat() {
  const here = tidyHash();
  if (!here) return;
  if (pushedHash === here) {
    pushedHash = null;
    window.history.back();
    return;
  }
  pushedHash = null;
  window.history.replaceState(
    window.history.state,
    "",
    window.location.pathname + window.location.search,
  );
  window.dispatchEvent(new HashChangeEvent("hashchange"));
}

/**
 * A chat opened from a lead's page or an alert: the list goes under it, so the
 * phone's own Back shows the chats first, as the arrow does, and only then the
 * page before. Once per arrival; a refresh finds it done.
 */
function putListUnder() {
  // A plain link to Chats: the chats, not the one this page was loaded with.
  if (isLeftOver(!!window.history.state?.sxChatOverList)) {
    pushedHash = null;
    window.history.replaceState(
      window.history.state,
      "",
      window.location.pathname + window.location.search,
    );
    window.dispatchEvent(new HashChangeEvent("hashchange"));
    return;
  }
  const hash = tidyHash();
  const { pathname, search } = window.location;
  if (!openedFromHash(hash)) return;
  if (!window.history.state?.sxChatOverList) {
    window.history.replaceState(window.history.state, "", pathname + search);
    window.history.pushState(
      { ...window.history.state, sxChatOverList: true },
      "",
      hash,
    );
  }
  pushedHash = hash;
}

/** The name of a lead whose chat is not in the list yet. */
function useLeadName(leadId: string | null): string | undefined {
  const [found, setFound] = useState<{ id: string; name: string } | null>(null);
  useEffect(() => {
    if (!leadId) return;
    const controller = new AbortController();
    readLead(leadId, controller.signal).then(
      ({ lead }) => setFound({ id: leadId, name: displayName(lead.name) }),
      () => !controller.signal.aborted && setFound({ id: leadId, name: "" }),
    );
    return () => controller.abort();
  }, [leadId]);
  return found && found.id === leadId ? found.name : undefined;
}

export { ChatsSkeleton };

/* ---------- The page ---------- */

export function ChatsRoute() {
  const access = useWorkspaceAccess();
  const hash = useSyncExternalStore(onHash, readHash, () => "");
  const opened = openedFromHash(hash);
  const authenticated =
    access?.authenticated === true &&
    access.status === "ready" &&
    !!access.context;
  const personId = access?.context?.personId ?? null;
  const contextKey = `${personId}:${access?.context?.tenantId}`;

  const [sla, setSla] = useState<Sla | null>(null);
  const [inbox, setInbox] = useState<InboxFilter>(NO_INBOX_FILTER);
  const marks = useSeenMarks(personId);
  const manages = useManagesChats() === true;
  const [starting, setStarting] = useState(false);
  // How the look further back went, and in whose chats.
  const [look, setLook] = useState<{
    of: string;
    older: "asking" | Older;
  } | null>(null);
  const older = look?.of === contextKey ? look.older : null;
  const lookOlder = () => {
    setLook({ of: contextKey, older: "asking" });
    void lookBack(
      (all) => inboxOf(all, inbox, marks, personId).shown.length,
    ).then((next) => setLook({ of: contextKey, older: next }));
  };
  useOutbox(
    authenticated ? contextKey : null,
    !!access && access.status !== "loading",
  );
  const mine = useOutgoing();
  // One shared reader: every 15 s while this screen is open and in view,
  // paused while hidden, again on coming back and right after a send.
  const { list, error, version } = useChats({
    live: authenticated,
    screen: true,
  });
  const [now, setNow] = useState(() => new Date());
  // The lead beside the chat: open by default on wide screens, then as the
  // person last left it; on phones a sheet, opened on demand per chat.
  const narrow = useMedia("(max-width: 899.98px)");
  // "/" to search, R to write, Esc a step out (J, K and Enter: the list's own).
  useDeskKeys(opened ? closeChat : null, KEYS, !narrow);
  const wide = useMedia("(min-width: 1200px)");
  const [panelChoice, setPanelChoice] = useState<boolean | null>(
    readPanelChoice,
  );
  const [sheetFor, setSheetFor] = useState<string | null>(null);

  const refresh = useCallback(() => void refreshChats({ force: true }), []);

  useEffect(() => {
    if (authenticated) putListUnder();
  }, [authenticated, hash]);

  // The reply target, where the list doesn't bring it.
  useEffect(() => {
    if (!authenticated) return;
    void readSla().then(setSla);
  }, [authenticated, contextKey]);

  // With a list on screen, a failed refresh is a corner card only.
  useEffect(() => {
    if (!error) {
      dismissNotice("chats-load");
      return;
    }
    if (list && error.status !== 403)
      notify({
        id: "chats-load",
        tone: "error",
        title: "Chats didn't refresh",
        message: error.message,
        action: { label: "Try again", run: refresh },
      });
  }, [error, list, refresh]);

  // The waiting clocks move on by themselves.
  useEffect(() => {
    const clock = window.setInterval(() => setNow(new Date()), CLOCK_EVERY_MS);
    return () => window.clearInterval(clock);
  }, []);

  // What is on its way shows in its row at once (outbox.ts).
  const threads = useMemo(
    () =>
      sortThreads(
        (list?.threads ?? []).map((thread) => withOutgoing(thread, mine)),
      ),
    [list, mine],
  );
  // The next outline knows whether there was anything to show.
  useEffect(() => {
    if (list) noteChats(contextKey, !list.threads.length);
  }, [contextKey, list]);
  const openThread =
    (opened &&
      threads.find((thread) =>
        opened.leadId ? sameThread(thread, opened) : thread.key === opened.key,
      )) ??
    null;
  // Written to first, or older than the list: the lead itself knows its name.
  const unlisted = useLeadName(
    authenticated && list && opened?.leadId && !openThread
      ? opened.leadId
      : null,
  );

  if (!authenticated) {
    const loading =
      !access || access.authenticated === null || access.status === "loading";
    return loading ? (
      <ChatsSkeleton />
    ) : (
      <AcquisitionShell
        authenticated={access?.authenticated === true}
        active="chats"
      >
        <SignedOutWelcome
          title="Sign in to see your chats"
          text="WhatsApp, Messenger and Instagram chats with your leads, in one place."
        />
      </AcquisitionShell>
    );
  }

  if (error && !list) {
    const organisation = access?.workspaces?.find(
      (workspace) =>
        workspace.kind === "organisation" && workspace.sales_xray_enabled,
    );
    return (
      <AcquisitionShell authenticated active="chats">
        {error.status === 403 ? (
          <Empty
            data-sx-feature="chats_route_set_up_an_organisation_open"
            icon={Building2}
            title="Chats work inside an organisation"
            text={
              organisation
                ? `Your team's chats are in ${organisation.name}.`
                : "Set up an organisation to bring your leads' chats here."
            }
            action={
              organisation
                ? {
                    onClick: () =>
                      requestWorkspace(organisation.tenant_id, CHATS_PATH),
                    label: `Switch to ${organisation.name}`,
                  }
                : { href: "/organisation", label: "Set up an organisation" }
            }
          />
        ) : (
          <Empty
            data-sx-feature="chats_route_try_again_open"
            icon={MessagesSquare}
            title="Your chats didn't load"
            text={error.message}
            action={{ onClick: refresh, label: "Try again" }}
          />
        )}
      </AcquisitionShell>
    );
  }

  const ready = !!list;
  const showScopes = manages && (list ? list.owners : true);
  const phoneInbox = inboxOf(threads, inbox, marks, personId);
  const waiting = countWaiting(threads, marks);
  const shownThread = opened
    ? {
        ...opened,
        // Undefined while the list loads; empty when the chat is older than it.
        leadName: openThread
          ? openThread.leadName
          : opened.leadId
            ? unlisted
            : ready
              ? ""
              : undefined,
        unnamed: openThread?.unnamed ?? (!!unlisted && isNumber(unlisted)),
        // As the list counts them now: the last visit's count was read since.
        unread: version ? openThread?.unread : undefined,
        lastId: openThread?.lastId,
        lastAt: openThread?.lastAt,
        place: openThread?.place,
        waId: openThread?.waId,
        binned: openThread?.binned,
      }
    : null;
  const leadId = shownThread?.leadId ?? null;
  const panelShown = !narrow && !!leadId && (panelChoice ?? wide);
  const toggleLead = () => {
    if (narrow) {
      setSheetFor(leadId);
      return;
    }
    setPanelChoice(!panelShown);
    savePanelChoice(!panelShown);
  };

  /** The row's last message didn't go: that one once more, never a second. */
  const sendAgain = (thread: ChatThread) => {
    const waiting = rowEntry(thread, mine);
    if (waiting && !waiting.lost) retry(waiting.id);
    else if (!waiting && thread.lastId && thread.channel === "whatsapp")
      enqueue({
        to: thread,
        kind: thread.lastKind ?? "text",
        text: "",
        again: thread.lastId,
      });
    // Anything else needs a look first: the chat says what can be done.
    else openChat(thread, !!opened);
  };

  return (
    <AcquisitionShell
      authenticated
      active="chats"
      mobileFit
      immersive
      pageName={waiting ? `Chats (${waiting})` : "Chats"}
    >
      <ChatsFrame
        open={!!opened}
        none={ready && !threads.length}
        panel={
          panelShown && leadId ? (
            <DeskWho
              key={leadId}
              leadId={leadId}
              onClose={() => {
                setPanelChoice(false);
                savePanelChoice(false);
              }}
            />
          ) : null
        }
        list={
          ready ? (
            <>
              <InboxBar
                filter={inbox}
                onChange={setInbox}
                threads={threads}
                views={phoneInbox.views}
                manages={showScopes}
                onNew={() => setStarting(true)}
              />
              <ThreadList
                threads={threads}
                shown={phoneInbox.shown}
                marks={marks}
                sla={list?.sla ?? sla}
                activeKey={openThread?.key ?? opened?.key ?? null}
                now={now}
                onOpen={(thread) => openChat(thread, !!opened)}
                onClear={() => setInbox(NO_INBOX_FILTER)}
                onAgain={sendAgain}
                onOlder={
                  older === "asking" || canLookBack() ? lookOlder : undefined
                }
                older={
                  older === "asking"
                    ? older
                    : canLookBack()
                      ? older === "none"
                        ? null
                        : older
                      : "none"
                }
                canConnect={manages}
              />
            </>
          ) : (
            <ChatListSkeleton manages={manages} />
          )
        }
        thread={
          shownThread ? (
            <ThreadView
              // One lead has one WhatsApp chat, whichever number the row names.
              key={
                shownThread.channel === "whatsapp" && shownThread.leadId
                  ? threadKey("whatsapp", shownThread.leadId)
                  : shownThread.key
              }
              thread={shownThread}
              leadShown={panelShown}
              onLead={toggleLead}
              onBack={closeChat}
              onChanged={refresh}
              onMadeLead={(id) => {
                refresh();
                openChat(leadChat(id), true);
              }}
              onSeen={(at, accountId) => {
                // Read up to the newest message on screen, on every device.
                if (personId && openThread)
                  rememberSeen(personId, openThread, at, accountId);
              }}
            />
          ) : ready && !narrow && threads.length ? (
            <DeskNext
              threads={phoneInbox.shown}
              now={now}
              onOpen={(thread) => openChat(thread, false)}
            />
          ) : null
        }
      />
      <NewChat
        open={starting}
        manages={manages}
        onClose={() => setStarting(false)}
        onPick={(id) => {
          setStarting(false);
          const known = threads.find(
            (thread) => thread.channel === "whatsapp" && thread.leadId === id,
          );
          openChat(known ?? leadChat(id), !!opened);
        }}
      />
      {narrow && leadId ? (
        <LeadSheetDialog
          key={leadId}
          leadId={leadId}
          open={sheetFor === leadId}
          onClose={() => setSheetFor(null)}
        />
      ) : null}
    </AcquisitionShell>
  );
}
