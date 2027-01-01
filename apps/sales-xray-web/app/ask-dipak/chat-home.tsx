"use client";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  ArrowLeft,
  ChevronDown,
  Info,
  Menu,
  MessageCircleQuestion,
  SquarePen,
  X,
  Zap,
} from "lucide-react";
import { one } from "../ui/one/one";
import { useBackClose } from "../ui/back-close";
import { useTabAgain } from "../shell/tab-again";
import { ChatWelcome } from "./chat-welcome";
import { Segmented, Skeleton } from "../ui/kit";
import { LearningHome } from "./learning-home";
import { ChatHistory } from "./chat-history";
import { useLastAnswer } from "../shell/last-answer";
import { DsScope } from "../ds/scope";
import { useWorkspaceAccess } from "../workspace-access";
import { identityOf, readCallsList } from "../calls-cache";
import { keepData, useKept } from "../shell/kept-data";
import { readGrowth, type Growth, type Mission } from "./coaching-client";
import { useBrainOn } from "./brain-on";
import { useAiConsent } from "./ai-consent";
import { MentorComposer } from "./mentor-composer";
import { ChatMessage } from "./chat-message";
import { FounderReply } from "./founder-reply";
import {
  EMPTY_CHAT_STATE,
  LAST_CHATS,
  chatRequest,
  ChatRequestError,
  readState,
  saveState,
  speechLanguage,
  storageKey,
  type ChatState,
  type Conversation,
  type Summary,
  type Suggestion,
  type Language,
} from "./chat-state";
import { reconciledState, recoveryCopy } from "./chat-recovery";
import { COPY } from "./copy";
import { lessonOfDay } from "./library";
import { go, handedAsk, handedFrom, takeAsk } from "./nav";
import { answersGiven, PracticeTop, ScoreDoor } from "./practice/score-door";
import css from "./chat.module.css";
import styles from "./places.module.css";

/** The seller's pinned skills and how many may be pinned. */
type Pins = { most: number | undefined; skills: readonly Mission[] };

/** Less than this many pixels for the whole chat is little: a phone with its
    keyboard open, or on its side. */
const SHORT = 520;
/** The last conversation, by its name and number (kept-data.ts). */
const LAST_CHAT = "ask:last";
/** The pinned skills as they stood last. */
const LAST_PINS = "ask:pins";

const NO_CHATS: readonly Summary[] = [];

export function ChatHome({
  personId,
  tenantId,
  showHistory = false,
  children,
}: {
  personId: string;
  tenantId: string;
  showHistory?: boolean;
  children?: ReactNode;
}) {
  const key = storageKey(personId, tenantId);
  const [state, setState] = useState<ChatState>({ ...EMPTY_CHAT_STATE });
  const [restoredKey, setRestoredKey] = useState<string | null>(null);
  const stateRef = useRef(state);
  const update = useCallback(
    (change: Partial<ChatState>) => {
      const next = { ...stateRef.current, ...change };
      stateRef.current = next;
      saveState(key, next);
      setState(next);
    },
    [key],
  );
  const [thread, setThread] = useState<Conversation | null>(null);
  const [read, setHistory] = useState<readonly Summary[]>(NO_CHATS);
  const [savedHistory, setSavedHistory] = useState<readonly Summary[]>([]);
  const [savedOnly, setSavedOnly] = useState(false);
  const [chatMode, setChatMode] = useState(false);
  /** This chat was opened by another screen (Founders Brain's "Try it", a buyer
   *  to practise with): its name, and Back goes there. */
  const [handed, setHanded] = useState("");
  const [historyOpen, setHistoryOpen] = useState(showHistory);
  const [historyRoute, setHistoryRoute] = useState(showHistory);
  if (historyRoute !== showHistory) {
    setHistoryRoute(showHistory);
    setHistoryOpen(showHistory);
  }
  const [busy, setBusy] = useState(false);
  const sending = useRef(false);
  const viewEpoch = useRef(0);
  const alive = useRef(true);
  const writeController = useRef<AbortController | null>(null);
  const [error, setError] = useState("");
  const [loaded, setLoaded] = useState(false);
  // Only a chat being brought back holds the box: a new question never waits
  // for the list of old ones.
  const restoring =
    chatMode && !loaded && !thread && Boolean(state.active || state.pending);
  const [revealing, setRevealing] = useState<string | null>(null);
  const stopRevealing = useCallback(() => setRevealing(null), []);
  const [preview, setPreview] = useState<{ id: string; text: string } | null>(
    null,
  );
  const previewText = preview?.id === state.pending?.id ? preview?.text : null;
  const consent = useAiConsent(personId);
  const [growth, setGrowth] = useState<Growth | null>(null);
  const missions = growth?.active?.length ?? null;
  const [report, setReport] = useState<string | null>(null);
  const [more, setMore] = useState(false);
  const root = useRef<HTMLElement>(null);
  const scroll = useRef<HTMLDivElement>(null);
  const atBottom = useRef(true);
  const access = useWorkspaceAccess();
  // Founders Brain, one tap away, where the company has it.
  const brainOn = useBrainOn();
  // Continue learning stands in its place from the first frame, from the last
  // visit, so the cards under it never move down when the list comes.
  const owner = identityOf(access?.context);
  const lastChat = useKept<Pick<Summary, "id" | "title">>(owner, LAST_CHAT);
  const [listed, setListed] = useState(false);
  const { last: lastChats, keep: keepChats } = useLastAnswer<
    readonly Summary[]
  >(
    LAST_CHATS,
    (value) =>
      Array.isArray(value) &&
      value.every((chat: Summary) => typeof chat.title === "string"),
  );
  const history = listed || read.length ? read : (lastChats ?? NO_CHATS);
  useEffect(() => {
    if (!listed) return;
    keepChats(history);
    const [first] = history;
    keepData(
      owner,
      LAST_CHAT,
      first ? { id: first.id, title: first.title } : null,
    );
  }, [listed, owner, history, keepChats]);
  // So do the pinned skills. Until they are known their place waits: "Pin a
  // skill" is never said to someone who has one.
  const lastPins = useKept<Pins>(owner, LAST_PINS);
  const [pinsRead, setPinsRead] = useState(false);
  const pins: Pins | null = growth
    ? {
        most: growth.max_active,
        skills: growth.missions?.filter((mission) => mission.active) ?? [],
      }
    : lastPins;
  useEffect(() => {
    if (growth)
      keepData<Pins>(owner, LAST_PINS, {
        most: growth.max_active,
        skills: growth.missions?.filter((mission) => mission.active) ?? [],
      });
  }, [growth, owner]);
  const today = new Date().toISOString().slice(0, 10);
  const copy = recoveryCopy(
    state.pending?.language && state.pending.language !== "auto"
      ? state.pending.language
      : state.language,
    state.pending?.text,
  );
  const accept = useCallback(
    (body: Conversation) => {
      update(reconciledState(stateRef.current, body));
      setThread(body);
    },
    [update],
  );
  const lost = useCallback(
    () =>
      recoveryCopy(
        stateRef.current.pending?.language &&
          stateRef.current.pending.language !== "auto"
          ? stateRef.current.pending.language
          : stateRef.current.language,
        stateRef.current.pending?.text,
      ).lost,
    [],
  );

  // Keep SSR/hydration neutral until the local mode and private session are restored.
  useEffect(() => {
    alive.current = true;
    const kept = readState(key);
    // A question handed over (nav.ts) gets a chat of its own; an unsent one
    // is never dropped for it.
    const restored: ChatState =
      handedAsk() && !kept.pending
        ? { ...kept, mode: "chat", active: null, screen: "home" }
        : kept;
    stateRef.current = restored;
    queueMicrotask(() => {
      if (alive.current) {
        setState(restored);
        setChatMode(
          restored.screen === "chat" ||
            (!restored.screen && Boolean(restored.active)),
        );
        setRestoredKey(key);
      }
    });
    const controller = new AbortController();
    let disposed = false;
    const epoch = viewEpoch.current;
    const timeout = setTimeout(() => controller.abort(), 15_000);
    void Promise.all([
      chatRequest<{ conversations: Summary[] }>("", {
        signal: controller.signal,
      }).then((body) => {
        // A question asked meanwhile has read a newer list already.
        if (controller.signal.aborted) return;
        setHistory((now) =>
          now.length && epoch !== viewEpoch.current ? now : body.conversations,
        );
        setListed(true);
      }),
      chatRequest<{ conversations: Summary[] }>("/saved", {
        signal: controller.signal,
      }).then((body) => {
        if (!controller.signal.aborted)
          setSavedHistory((now) =>
            now.length && epoch !== viewEpoch.current
              ? now
              : body.conversations,
          );
      }),
      restored.active
        ? chatRequest<Conversation>(`/${restored.active}`, {
            signal: controller.signal,
          }).then((body) => {
            // A new chat or question begun meanwhile stays on screen.
            if (!controller.signal.aborted && epoch === viewEpoch.current)
              accept(body);
          })
        : Promise.resolve(),
    ])
      .catch((e) => {
        if (disposed || sending.current) return;
        if (
          e instanceof ChatRequestError &&
          e.status === 404 &&
          restored.pending?.accepted
        ) {
          update({ active: null, pending: undefined });
          setThread(null);
          setError(recoveryCopy(restored.language).deleted);
        } else
          setError(
            restored.pending
              ? lost()
              : e instanceof Error
                ? e.message
                : "Couldn’t load chat.",
          );
      })
      .finally(() => {
        clearTimeout(timeout);
        if (!disposed) setLoaded(true);
      });
    void readGrowth()
      .then((body) => {
        if (!controller.signal.aborted) setGrowth(body);
      })
      .catch(() => {})
      .finally(() => {
        if (!controller.signal.aborted) setPinsRead(true);
      });
    return () => {
      alive.current = false;
      disposed = true;
      clearTimeout(timeout);
      controller.abort();
      writeController.current?.abort();
      writeController.current = null;
      sending.current = false;
    };
  }, [key, accept, lost, update]);

  // Recovery is GET-only. The server owns the dispatch fence and the 240s fallback.
  const pendingThread = thread?.pending ? thread.id : null;
  useEffect(() => {
    if (!loaded || !pendingThread || error) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    let attempts = 0;
    let cancelled = false;
    const poll = async () => {
      const timeout = setTimeout(() => controller.abort(), 15_000);
      try {
        const body = await chatRequest<Conversation>(`/${pendingThread}`, {
          signal: controller.signal,
        });
        if (cancelled) return;
        if (controller.signal.aborted) {
          setError(lost());
          return;
        }
        accept(body);
        if (body.pending) {
          if (++attempts >= 65) {
            setError(lost());
            return;
          }
          timer = setTimeout(
            () => void poll(),
            Math.min(750 * 2 ** attempts, 5_000),
          );
        }
      } catch (failure) {
        if (cancelled || !alive.current) return;
        if (failure instanceof ChatRequestError && failure.status === 404) {
          update({ active: null, pending: undefined });
          setThread(null);
          setError(recoveryCopy(stateRef.current.language).deleted);
        } else setError(lost());
      } finally {
        clearTimeout(timeout);
      }
    };
    timer = setTimeout(() => void poll(), 750);
    return () => {
      cancelled = true;
      clearTimeout(timer);
      controller.abort();
    };
  }, [loaded, pendingThread, error, accept, lost, update]);

  useEffect(() => {
    const offline = () => {
      if (!stateRef.current.pending && !pendingThread) return;
      writeController.current?.abort();
      sending.current = false;
      setBusy(false);
      setError(lost());
    };
    window.addEventListener("offline", offline);
    return () => window.removeEventListener("offline", offline);
  }, [pendingThread, lost]);

  useEffect(() => {
    const controller = new AbortController();
    if (access?.status === "ready")
      void readCallsList(identityOf(access.context), controller.signal)
        .then((page) => {
          if (!controller.signal.aborted)
            setReport(
              page.submissions.find((item) => item.hasReport)?.id ?? null,
            );
        })
        .catch(() => {});
    return () => controller.abort();
  }, [access]);
  useLayoutEffect(() => {
    const node = root.current;
    if (!node) return;
    let parent = node.parentElement;
    while (parent && !/auto|scroll/.test(getComputedStyle(parent).overflowY))
      parent = parent.parentElement;
    const panel = parent;
    let shift = 0;
    const fit = () => {
      const viewport = window.visualViewport;
      // The phone's keyboard scrolls the page to show the box being typed
      // in, and an empty half of the chat then fills what is left of the
      // screen. The chat always fits what shows, so it goes back to its top.
      if (panel?.scrollTop) panel.scrollTop = 0;
      if (window.scrollY > 0) window.scrollTo(0, 0);
      const navigation = document
        .querySelector('nav[aria-label="Mobile Sales XRay navigation"]')
        ?.getBoundingClientRect();
      const bottom = Math.min(
        panel?.getBoundingClientRect().bottom ?? innerHeight,
        (viewport?.height ?? innerHeight) + (viewport?.offsetTop ?? 0),
        navigation && navigation.height > 0 ? navigation.top : innerHeight,
      );
      // A browser that slides what shows down the page instead (iPhone):
      // the chat follows it.
      const top = node.getBoundingClientRect().top - shift;
      shift = Math.max(0, Math.round((viewport?.offsetTop ?? 0) - top));
      const height = Math.max(160, bottom - top - shift);
      node.style.setProperty("--chat-top", `${shift}px`);
      node.style.setProperty("--chat-height", `${height}px`);
      // Little height, as with the phone's keyboard open: a start shows its
      // box and its button before anything else (places.module.css).
      const short = height < SHORT;
      node.toggleAttribute("data-short", short);
      if (short && scroll.current?.contains(document.activeElement))
        scroll.current.scrollTop = 0;
    };
    fit();
    const observer =
      typeof ResizeObserver === "undefined" ? null : new ResizeObserver(fit);
    if (panel) observer?.observe(panel);
    window.addEventListener("resize", fit);
    window.visualViewport?.addEventListener("resize", fit);
    window.visualViewport?.addEventListener("scroll", fit);
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", fit);
      window.visualViewport?.removeEventListener("resize", fit);
      window.visualViewport?.removeEventListener("scroll", fit);
    };
  }, [restoredKey]);
  useLayoutEffect(() => {
    const panel = scroll.current;
    if (!panel || !atBottom.current) return;
    const turns = panel.querySelectorAll<HTMLElement>("[data-chat-user]");
    const user = turns[turns.length - 1];
    if (user) {
      panel.style.setProperty(
        "--chat-turn-height",
        `${Math.max(0, panel.clientHeight - user.offsetHeight - 48)}px`,
      );
      panel.scrollTop +=
        user.getBoundingClientRect().top -
        panel.getBoundingClientRect().top -
        12;
      atBottom.current = false;
    }
  }, [thread, busy]);
  // Only a conversation follows its newest words; the home screens stay where
  // they open, at the top.
  useEffect(() => {
    const panel = scroll.current;
    if (!chatMode || !panel || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      if (atBottom.current) panel.scrollTop = panel.scrollHeight;
    });
    Array.from(panel.children).forEach((child) => observer.observe(child));
    return () => observer.disconnect();
  }, [chatMode, thread, restoredKey, previewText]);
  const refreshHistory = async () => {
    const [body, saved] = await Promise.all([
      chatRequest<{ conversations: Summary[] }>(),
      chatRequest<{ conversations: Summary[] }>("/saved"),
    ]);
    if (alive.current) {
      setHistory(body.conversations);
      setSavedHistory(saved.conversations);
    }
  };
  const resume = async (id: string) => {
    if (sending.current) return;
    const epoch = ++viewEpoch.current;
    setError("");
    setBusy(true);
    const controller = new AbortController();
    writeController.current = controller;
    const timeout = setTimeout(() => controller.abort(), 15_000);
    try {
      const body = await chatRequest<Conversation>(`/${id}`, {
        signal: controller.signal,
      });
      if (
        !alive.current ||
        controller.signal.aborted ||
        epoch !== viewEpoch.current
      )
        return;
      accept(body);
      update({ screen: "chat" });
      setChatMode(true);
      setHistoryOpen(false);
      setRevealing(null);
      atBottom.current = true;
    } catch (e) {
      if (!alive.current || epoch !== viewEpoch.current) return;
      if (e instanceof ChatRequestError && e.status === 404) {
        update({ active: null, pending: undefined });
        setThread(null);
        setError(recoveryCopy(stateRef.current.language).deleted);
      } else setError(lost());
    } finally {
      clearTimeout(timeout);
      if (writeController.current === controller) {
        writeController.current = null;
        if (alive.current) setBusy(false);
      }
    }
  };
  const send = async (
    text: string,
    suggestion?: Suggestion,
    retry = false,
    actionLanguage?: Language,
    more = false,
  ) => {
    if (!retry && (stateRef.current.pending || thread?.pending)) return;
    if (sending.current || restoring || !text.trim()) return;
    if (retry && stateRef.current.pending?.accepted) {
      await resume(stateRef.current.pending.thread);
      return;
    }
    // The iPhone app asks once before anything goes to the AI; the words stay.
    if (
      consent.hold(
        () => void send(text, suggestion, retry, actionLanguage, more),
      )
    )
      return;
    sending.current = true;
    ++viewEpoch.current;
    setBusy(true);
    setError("");
    setHistoryOpen(false);
    setPreview(null);
    const current = stateRef.current;
    const pending =
      retry && current.pending
        ? current.pending
        : {
            id: crypto.randomUUID(),
            thread: (chatMode ? thread?.id : null) ?? crypto.randomUUID(),
            text,
            after: chatMode ? (thread?.messages.at(-1)?.id ?? null) : null,
            ...(suggestion ? { suggestion_id: suggestion.id } : {}),
            ...(more ? { more } : {}),
            // Always detected from the words; an old saved choice no
            // longer pins it, since there is no picker to undo it.
            language: actionLanguage ?? "auto",
          };
    if (!chatMode) setThread(null);
    setChatMode(true);
    update({
      pending,
      active: pending.thread,
      introduced: true,
      screen: "chat",
    });
    setMore(false);
    atBottom.current = true;
    const controller = new AbortController();
    writeController.current = controller;
    const timeout = setTimeout(() => controller.abort(), 75_000);
    try {
      const body = await chatRequest<Conversation>(
        `/${pending.thread}/messages`,
        {
          method: "POST",
          signal: controller.signal,
          body: JSON.stringify({
            request_id: pending.id,
            text: pending.text,
            language: pending.language,
            suggestion_id: pending.suggestion_id,
            more: pending.more,
            after: pending.after,
          }),
        },
        (text) => {
          const sent = stateRef.current.pending;
          if (
            alive.current &&
            !controller.signal.aborted &&
            sent?.id === pending.id
          ) {
            update({ pending: { ...sent, accepted: true } });
            setPreview({ id: sent.id, text });
          }
        },
      );
      if (!alive.current || controller.signal.aborted) return;
      accept(body);
      atBottom.current = true;
      const reply = body.messages.at(-1);
      setRevealing(
        body.pending || reply?.source === "ai" ? null : (reply?.id ?? null),
      );
      void refreshHistory().catch(() => {});
    } catch (e) {
      if (!alive.current || writeController.current !== controller) return;
      if (e instanceof ChatRequestError && e.status === 404) {
        update({ active: null, pending: undefined });
        setThread(null);
        setError(recoveryCopy(stateRef.current.language).deleted);
      } else if (e instanceof ChatRequestError && e.status === 409) {
        try {
          const latest = await chatRequest<Conversation>(`/${pending.thread}`, {
            signal: controller.signal,
          });
          if (!alive.current || controller.signal.aborted) return;
          // This request was rejected, so its draft is still unsent. Follow
          // another device's accepted turn without adopting it as our retry.
          if (
            !latest.messages.some(
              (message) => message.request_id === pending.id,
            )
          )
            update({ pending: undefined });
          accept(latest);
          if (!latest.pending) setError(e.message);
        } catch {
          setError(lost());
        }
      } else setError(e instanceof ChatRequestError ? e.message : lost());
    } finally {
      clearTimeout(timeout);
      if (writeController.current === controller) {
        writeController.current = null;
        sending.current = false;
        if (alive.current) {
          setPreview(null);
          setBusy(false);
        }
      }
    }
  };
  // "Try it" in Founders Brain: its question is asked here as a seller would,
  // once the chat has read what it kept.
  const ask = useRef(send);
  useEffect(() => {
    ask.current = send;
  });
  useEffect(() => {
    if (restoredKey !== key) return;
    const question = takeAsk();
    if (!question) return;
    if (stateRef.current.pending) update({ draft: question });
    else {
      setHanded(handedFrom());
      void ask.current(question);
    }
  }, [restoredKey, key, update]);
  const newChat = () => {
    if (sending.current) return;
    ++viewEpoch.current;
    update({ active: null, pending: undefined, screen: "chat" });
    setChatMode(true);
    setThread(null);
    setRevealing(null);
    setHistoryOpen(false);
    setError("");
    atBottom.current = true;
  };
  const mutate = async (
    id: string,
    method: "DELETE" | "PATCH",
    title?: string,
  ) => {
    setBusy(true);
    setError("");
    try {
      const body = await chatRequest<Conversation>(`/${id}`, {
        method,
        ...(method === "PATCH" ? { body: JSON.stringify({ title }) } : {}),
      });
      if (method === "DELETE" && thread?.id === id) newChat();
      if (method === "PATCH" && thread?.id === id) setThread(body);
      await refreshHistory();
      return true;
    } catch (e) {
      setError((e as Error).message);
      return false;
    } finally {
      setBusy(false);
    }
  };
  const home = () => {
    ++viewEpoch.current;
    update({ screen: "home" });
    setChatMode(false);
    setHanded("");
    if (scroll.current) scroll.current.scrollTop = 0;
    setHistoryOpen(false);
    setRevealing(null);
    void readGrowth()
      .then((body) => {
        if (alive.current) setGrowth(body);
      })
      .catch(() => {});
  };
  // The Android host routes its Back callback through WebView.goBack().
  // Keep chat beneath its sheets in the same shared history stack.
  useBackClose(chatMode && !handed, home);
  useTabAgain("ask", home);
  const saveAnswer = async (id: string, saved: boolean) => {
    if (!thread) return;
    const epoch = viewEpoch.current;
    const body = await chatRequest<Conversation>(
      `/${thread.id}/messages/${id}/saved`,
      {
        method: "PUT",
        body: JSON.stringify({ saved }),
      },
    );
    if (!alive.current) return;
    if (epoch === viewEpoch.current) accept(body);
    await refreshHistory().catch(() => {});
  };
  const waiting = Boolean(state.pending || thread?.pending);
  const messages = thread?.messages ?? [];
  const latest = messages.at(-1);
  const mentor = state.mode !== "chat";
  if (restoredKey !== key)
    return (
      <DsScope>
        <section {...one(css.chat)} aria-label="Ask Dipak" aria-busy="true" />
      </DsScope>
    );
  // Chat's own start: an empty chat, or none yet. Lessons: its page.
  const start =
    !restoring && !mentor && (!chatMode || (!messages.length && !waiting));
  const lessons = !restoring && mentor && !chatMode;
  const composer = (
    <div
      className={start ? styles.box : css.composer}
      data-notice-bar={start ? undefined : ""}
    >
      {/* No language picker: Dipak answers in the language you write
              or speak (owner, 12 Dec 2026: "language ka option dene ki koi
              zarurat nahi"). */}
      <MentorComposer
        compact
        start={start}
        toBuyer={answersGiven(messages) !== null}
        // Sent: the box empties at once, like ChatGPT, while the saved
        // draft stays for a retry and comes back if the send fails
        // (owner, 12 Dec 2026).
        value={
          busy && state.pending && state.draft.trim() === state.pending.text
            ? ""
            : state.draft
        }
        onChange={(draft) => update({ draft })}
        voiceLanguage={speechLanguage("auto", latest?.language)}
        onSend={(text) => void send(text)}
        busy={busy || restoring || waiting}
      />
    </div>
  );
  return (
    <DsScope>
      <section
        ref={root}
        {...one(css.chat)}
        data-chat-mode={chatMode || undefined}
        aria-label={chatMode ? "Ask Dipak chat" : "Ask Dipak home"}
      >
        <header className={css.header}>
          {chatMode ? (
            <button
              data-sx-feature="askdipak_chat_home_back_to_ask_dipak"
              type="button"
              className={css.homeBack}
              onClick={handed ? () => window.history.back() : home}
              aria-label={
                handed ? `Back to ${handed}` : "Back to Ask Dipak home"
              }
            >
              <ArrowLeft size={20} aria-hidden="true" />
              <span>{handed || "Ask Dipak"}</span>
            </button>
          ) : (
            <button
              data-sx-feature="askdipak_chat_home_history"
              type="button"
              aria-label="History"
              aria-haspopup="dialog"
              aria-expanded={historyOpen}
              onClick={() => {
                setSavedOnly(false);
                setHistoryOpen(true);
                void refreshHistory().catch((e) => setError(e.message));
              }}
              disabled={busy}
            >
              <Menu size={24} aria-hidden="true" />
              <span className={css.srOnly}>History</span>
            </button>
          )}
          {/* Chat | Lessons sits in the top bar, small, the way ChatGPT
              puts its model picker there (owner, 12 Dec 2026). */}
          <div className={css.modeSwitch}>
            <Segmented
              data-sx-feature="askdipak_composer_mode"
              telemetryValues={["chat", "mentor", "brain"]}
              label="Ask Dipak mode"
              items={[
                { key: "chat", label: "Chat" },
                ...(brainOn ? [{ key: "brain" as const, label: "Brain" }] : []),
                { key: "mentor", label: "Lessons" },
              ]}
              value={mentor ? "mentor" : "chat"}
              onChange={(mode) => {
                // A screen of its own: Back comes to this place again.
                if (mode === "brain") return go({ kind: "brain" });
                update({ mode });
                // Lessons is a place of its own: from a chat it opens there.
                if (chatMode && mode === "mentor") home();
              }}
            />
          </div>
          <button
            data-sx-feature="askdipak_chat_home_new_chat"
            type="button"
            aria-label="New chat"
            onClick={newChat}
            disabled={busy}
          >
            <SquarePen size={24} aria-hidden="true" />
            <span className={css.srOnly}>New chat</span>
          </button>
        </header>
        {chatMode ? <PracticeTop messages={messages} /> : null}

        <ChatHistory
          open={historyOpen}
          savedOnly={savedOnly}
          onSavedOnly={setSavedOnly}
          onClose={() => setHistoryOpen(false)}
          history={savedOnly ? savedHistory : history}
          active={thread?.id}
          busy={busy || restoring}
          loading={!loaded}
          onResume={(id) => void resume(id)}
          onNew={newChat}
          onMutate={mutate}
          missions={missions}
          error={error}
        >
          {state.challengeDismissed !== today && (
            <div className={css.challenge}>
              <span className={css.challengeIcon} aria-hidden="true">
                <Zap size={18} />
              </span>
              <p>
                <strong>Daily challenge</strong>
                <span>2 minutes · one real scenario</span>
              </p>
              <button
                data-sx-feature="askdipak_chat_home_start"
                type="button"
                className={css.challengeGo}
                onClick={() => go({ kind: "lesson", id: lessonOfDay(today) })}
              >
                Start
              </button>
              <button
                data-sx-feature="askdipak_chat_home_dismiss_daily_challenge"
                type="button"
                className={css.challengeX}
                aria-label="Dismiss daily challenge"
                onClick={() => update({ challengeDismissed: today })}
              >
                <X size={16} aria-hidden="true" />
              </button>
            </div>
          )}
          <details
            className={css.about}
            open={more}
            onToggle={(e) => setMore(e.currentTarget.open)}
          >
            <summary data-sx-feature="askdipak_chat_home_about_ask_dipak">
              <Info size={20} aria-hidden="true" />
              About Ask Dipak
              <ChevronDown size={18} aria-hidden="true" />
            </summary>
            <p>AI mentor based on Dipak’s approved material.</p>
            <p>
              Ask a sales question, get a practical answer from Dipak’s approved
              lessons, then practise if you want.
            </p>
            {COPY.intro.map((line) => (
              <p key={line}>{line}</p>
            ))}
          </details>
          {children}
        </ChatHistory>
        <div
          ref={scroll}
          className={css.scroll}
          onScroll={(event) => {
            const panel = event.currentTarget;
            atBottom.current =
              panel.scrollHeight - panel.scrollTop - panel.clientHeight < 72;
          }}
        >
          {restoring ? (
            <div className={css.opening} role="status">
              <span className={css.srOnly}>Opening your chat</span>
              <Skeleton width="64%" height={44} radius={18} />
              <Skeleton width="38%" height={14} />
              <Skeleton height={14} />
              <Skeleton width="94%" height={14} />
              <Skeleton width="72%" height={14} />
            </div>
          ) : start ? (
            <ChatWelcome
              busy={busy || waiting}
              missions={missions}
              report={report}
              history={history}
              onResume={(id) => void resume(id)}
              onAsk={(text) => void send(text)}
              onAll={() => {
                setSavedOnly(false);
                setHistoryOpen(true);
              }}
            >
              {composer}
            </ChatWelcome>
          ) : lessons ? (
            <LearningHome
              busy={busy || waiting}
              pinned={pins?.skills ?? (pinsRead ? [] : undefined)}
              maxPinned={pins?.most}
              report={report}
              recent={
                history[0] ?? (listed ? undefined : (lastChat ?? undefined))
              }
              onResume={(id) => void resume(id)}
              onAsk={(text) => void send(text)}
              challenge={
                state.challengeDismissed === today ? null : lessonOfDay(today)
              }
              onDismissChallenge={() => update({ challengeDismissed: today })}
              onAbout={() => {
                setMore(true);
                setHistoryOpen(true);
              }}
              onSaved={() => {
                setSavedOnly(true);
                setHistoryOpen(true);
                void refreshHistory().catch(() => {});
              }}
            />
          ) : messages.length ? (
            <>
              {messages.map((message, at) => {
                // The founder's answer and Dipak's tip are one reply.
                if (message.tip && messages[at - 1]?.source === "founder")
                  return null;
                if (message.source === "founder") {
                  const next = messages[at + 1];
                  const tip = next?.tip ? next : undefined;
                  // Before that, both answers stood in full, one after the
                  // other; such a chat keeps its look.
                  if (tip || next?.role !== "assistant")
                    return (
                      <FounderReply
                        key={message.id}
                        message={message}
                        tip={tip}
                        active={latest?.id === (tip ?? message).id && !waiting}
                        reveal={revealing === (tip ?? message).id}
                        busy={busy}
                        onSuggestion={(suggestion) =>
                          void send(suggestion.text, suggestion)
                        }
                        onRevealed={stopRevealing}
                        onMore={(text) =>
                          void send(
                            text,
                            undefined,
                            false,
                            message.language,
                            true,
                          )
                        }
                      />
                    );
                }
                return (
                  <ChatMessage
                    key={message.id}
                    message={message}
                    mode={mentor ? "mentor" : "chat"}
                    active={latest?.id === message.id && !waiting}
                    reveal={revealing === message.id}
                    busy={busy}
                    onSuggestion={(suggestion) =>
                      void send(suggestion.text, suggestion)
                    }
                    onRevealed={stopRevealing}
                    onAsk={(text) =>
                      void send(text, undefined, false, message.language)
                    }
                    answered={
                      at === messages.length - 1
                        ? state.pending?.text
                        : messages[at + 1].role === "user"
                          ? messages[at + 1].text
                          : undefined
                    }
                    question={
                      messages
                        .slice(0, at)
                        .findLast(({ role }) => role === "user")?.text
                    }
                    thread={thread?.id}
                    onEnd={home}
                    onSave={(saved) => saveAnswer(message.id, saved)}
                    activeLessons={growth?.active}
                    onGrowthChange={setGrowth}
                    onOther={() => {
                      scroll.current?.parentElement
                        ?.querySelector("textarea")
                        ?.focus();
                    }}
                  />
                );
              })}
            </>
          ) : waiting ? null : (
            <div className={css.emptyChat}>
              <h2>What would you like to ask?</h2>
              <p>Type or speak your sales question below.</p>
              <button
                data-sx-feature="askdipak_chat_home_history"
                type="button"
                onClick={() => {
                  setSavedOnly(false);
                  setHistoryOpen(true);
                }}
              >
                History
              </button>
            </div>
          )}
          {chatMode &&
            state.pending &&
            !messages.some(
              (message) => message.request_id === state.pending!.id,
            ) && (
              <p className={css.user} data-chat-user="">
                {state.pending.text}
              </p>
            )}
          {chatMode &&
            waiting &&
            !error &&
            (previewText ? (
              <article
                className={css.reply}
                data-latest
                aria-label="Ask Dipak reply"
                aria-busy="true"
              >
                <div className={css.replyHead}>
                  <p className={css.source}>Dipak (AI) · Sample guidance</p>
                </div>
                <div className={css.answerText}>
                  {previewText}
                  <span className={css.cursor} aria-hidden="true" />
                </div>
              </article>
            ) : (
              // ChatGPT's wait: one quiet "Thinking" line with a light sweep,
              // where the answer will start (owner, 12 Dec 2026).
              <p role="status" className={css.thinking}>
                <span className={css.thinkingDot} aria-hidden="true" />
                <span className={css.thinkingWord} aria-hidden="true">
                  Thinking
                </span>
                <span className={css.srOnly}>{copy.waiting}</span>
              </p>
            ))}
          {error && (
            <div className={css.error} role="alert">
              <p>{error}</p>
              {waiting ? (
                <button
                  data-sx-feature="askdipak_chat_home_retry"
                  type="button"
                  disabled={busy}
                  onClick={() =>
                    state.pending
                      ? void send(state.pending.text, undefined, true)
                      : thread && void resume(thread.id)
                  }
                >
                  {copy.retry}
                </button>
              ) : (
                <button
                  data-sx-feature="askdipak_chat_home_retry_loading"
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    setError("");
                    void refreshHistory()
                      .then(() => setLoaded(true))
                      .catch((e) => setError(e.message));
                  }}
                >
                  Retry loading
                </button>
              )}
              {state.active && (
                <button
                  data-sx-feature="askdipak_chat_home_resume_latest_messages"
                  type="button"
                  disabled={busy}
                  onClick={() => void resume(state.active!)}
                >
                  Resume latest messages
                </button>
              )}
            </div>
          )}
          {!busy && state.pending && !thread?.pending && !error && (
            <button
              data-sx-feature="askdipak_chat_home_send"
              type="button"
              onClick={() => void send(state.pending!.text, undefined, true)}
            >
              {copy.retry}
            </button>
          )}
        </div>
        {/* Chat's start has the box in the page; Lessons a small Ask. */}
        {start ? null : lessons ? (
          <div className={styles.askDock} data-notice-bar="">
            <button
              data-sx-feature="askdipak_learning_home_open_chat"
              type="button"
              className={styles.ask}
              onClick={() => {
                update({ mode: "chat" });
                if (scroll.current) scroll.current.scrollTop = 0;
              }}
            >
              <MessageCircleQuestion size={20} aria-hidden="true" />
              Ask
            </button>
          </div>
        ) : (
          <>
            <ScoreDoor
              chat={thread?.id}
              messages={messages}
              waiting={busy || waiting}
            />
            {composer}
          </>
        )}
        {consent.sheet}
      </section>
    </DsScope>
  );
}
