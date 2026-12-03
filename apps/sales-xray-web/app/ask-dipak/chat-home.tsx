"use client";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { Menu, SquarePen, Target, ChevronRight, Languages } from "lucide-react";
import { BrandMark } from "../shell/brand-lockup";
import { ChatHistory } from "./chat-history";
import { DsScope } from "../ds/scope";
import { useWorkspaceAccess } from "../workspace-access";
import { identityOf, readCallsList } from "../calls-cache";
import { readGrowth } from "./coaching-client";
import { MentorComposer } from "./mentor-composer";
import { ChatMessage } from "./chat-message";
import {
  EMPTY_CHAT_STATE,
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
import { go } from "./nav";
import css from "./chat.module.css";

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
  const [history, setHistory] = useState<readonly Summary[]>([]);
  const [historyOpen, setHistoryOpen] = useState(showHistory);
  const [historyRoute, setHistoryRoute] = useState(showHistory);
  if (historyRoute !== showHistory) {
    setHistoryRoute(showHistory);
    setHistoryOpen(showHistory);
  }
  const [busy, setBusy] = useState(false);
  const sending = useRef(false);
  const alive = useRef(true);
  const writeController = useRef<AbortController | null>(null);
  const [error, setError] = useState("");
  const [loaded, setLoaded] = useState(false);
  const [revealing, setRevealing] = useState<string | null>(null);
  const [missions, setMissions] = useState<number | null>(null);
  const [report, setReport] = useState<string | null>(null);
  const [more, setMore] = useState(false);
  const root = useRef<HTMLElement>(null);
  const scroll = useRef<HTMLDivElement>(null);
  const atBottom = useRef(true);
  const access = useWorkspaceAccess();
  const today = new Date().toISOString().slice(0, 10);
  const copy = recoveryCopy(
    state.pending?.language ?? state.language,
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
        stateRef.current.pending?.language ?? stateRef.current.language,
        stateRef.current.pending?.text,
      ).lost,
    [],
  );

  useEffect(() => {
    alive.current = true;
    const restored = readState(key);
    stateRef.current = restored;
    queueMicrotask(() => {
      if (alive.current) setState(restored);
    });
    const controller = new AbortController();
    let disposed = false;
    const timeout = setTimeout(() => controller.abort(), 15_000);
    void Promise.all([
      chatRequest<{ conversations: Summary[] }>("", {
        signal: controller.signal,
      }).then((body) => {
        if (!controller.signal.aborted) setHistory(body.conversations);
      }),
      restored.active
        ? chatRequest<Conversation>(`/${restored.active}`, {
            signal: controller.signal,
          }).then((body) => {
            if (!controller.signal.aborted) accept(body);
          })
        : Promise.resolve(),
    ])
      .catch((e) => {
        if (disposed) return;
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
        if (!controller.signal.aborted) setMissions(body.active.length);
      })
      .catch(() => {});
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
    const fit = () => {
      const viewport = window.visualViewport;
      const navigation = document
        .querySelector('nav[aria-label="Mobile Sales Xray navigation"]')
        ?.getBoundingClientRect();
      const bottom = Math.min(
        panel?.getBoundingClientRect().bottom ?? innerHeight,
        (viewport?.height ?? innerHeight) + (viewport?.offsetTop ?? 0),
        navigation && navigation.height > 0 ? navigation.top : innerHeight,
      );
      node.style.setProperty(
        "--chat-height",
        `${Math.max(160, bottom - node.getBoundingClientRect().top)}px`,
      );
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
  }, []);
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
  useEffect(() => {
    const panel = scroll.current;
    if (!panel || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      if (atBottom.current) panel.scrollTop = panel.scrollHeight;
    });
    Array.from(panel.children).forEach((child) => observer.observe(child));
    return () => observer.disconnect();
  }, [thread]);
  const refreshHistory = async () => {
    const body = await chatRequest<{ conversations: Summary[] }>();
    if (alive.current) setHistory(body.conversations);
  };
  const resume = async (id: string) => {
    if (sending.current) return;
    setError("");
    setBusy(true);
    const controller = new AbortController();
    writeController.current = controller;
    const timeout = setTimeout(() => controller.abort(), 15_000);
    try {
      const body = await chatRequest<Conversation>(`/${id}`, {
        signal: controller.signal,
      });
      if (!alive.current || controller.signal.aborted) return;
      accept(body);
      setHistoryOpen(false);
      setRevealing(null);
      atBottom.current = true;
    } catch (e) {
      if (!alive.current) return;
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
  const send = async (text: string, suggestion?: Suggestion, retry = false) => {
    if (!retry && (stateRef.current.pending || thread?.pending)) return;
    if (sending.current || !loaded || !text.trim()) return;
    if (retry && stateRef.current.pending?.accepted) {
      await resume(stateRef.current.pending.thread);
      return;
    }
    sending.current = true;
    setBusy(true);
    setError("");
    setHistoryOpen(false);
    const current = stateRef.current;
    const pending =
      retry && current.pending
        ? current.pending
        : {
            id: crypto.randomUUID(),
            thread: thread?.id ?? crypto.randomUUID(),
            text,
            after: thread?.messages.at(-1)?.id ?? null,
            ...(suggestion ? { suggestion_id: suggestion.id } : {}),
            language: current.language,
          };
    update({ pending, active: pending.thread, introduced: true });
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
            after: pending.after,
          }),
        },
      );
      if (!alive.current || controller.signal.aborted) return;
      accept(body);
      atBottom.current = true;
      setRevealing(body.pending ? null : (body.messages.at(-1)?.id ?? null));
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
        if (alive.current) setBusy(false);
      }
    }
  };
  const newChat = () => {
    if (sending.current) return;
    update({ active: null, pending: undefined });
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
  const waiting = Boolean(state.pending || thread?.pending);
  const messages = thread?.messages ?? [];
  const latest = messages.at(-1);
  return (
    <DsScope>
      <section ref={root} className={css.chat} aria-label="Ask Dipak chat">
        <header className={css.header}>
          <button
            type="button"
            aria-label="History"
            aria-haspopup="dialog"
            aria-expanded={historyOpen}
            onClick={() => {
              setHistoryOpen(true);
              void refreshHistory().catch((e) => setError(e.message));
            }}
            disabled={busy}
          >
            <Menu size={24} aria-hidden="true" />
            <span className={css.srOnly}>History</span>
          </button>
          <div className={css.identity}>
            <BrandMark markOnly />
            <div>
              <strong>Ask Dipak</strong>
              <span
                className={css.identityNote}
                title="AI mentor based on Dipak’s approved material"
                aria-label="AI mentor based on Dipak’s approved material"
              >
                AI mentor
              </span>
            </div>
          </div>
          <button
            type="button"
            aria-label="New chat"
            onClick={newChat}
            disabled={busy || !loaded}
          >
            <SquarePen size={24} aria-hidden="true" />
            <span className={css.srOnly}>New chat</span>
          </button>
        </header>
        <ChatHistory
          open={historyOpen}
          onClose={() => setHistoryOpen(false)}
          history={history}
          active={thread?.id}
          busy={busy || !loaded}
          onResume={(id) => void resume(id)}
          onNew={newChat}
          onMutate={mutate}
          missions={missions}
          error={error}
        >
          <details
            className={css.about}
            open={more}
            onToggle={(e) => setMore(e.currentTarget.open)}
          >
            <summary>About Ask Dipak</summary>
            <p>AI mentor based on Dipak’s approved material.</p>
            <p>
              Ask a sales question, get a practical answer from Dipak’s approved
              lessons, then practise if you want.
            </p>
            {COPY.intro.map((line) => (
              <p key={line}>{line}</p>
            ))}
          </details>
          {state.challengeDismissed !== today && (
            <div className={css.challenge}>
              <p>Daily 2-minute challenge · try an approved lesson scenario</p>
              <button
                type="button"
                onClick={() => go({ kind: "lesson", id: "PB03" })}
              >
                Try it
              </button>
              <button
                type="button"
                aria-label="Dismiss daily challenge"
                onClick={() => update({ challengeDismissed: today })}
              >
                Dismiss
              </button>
            </div>
          )}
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
          {messages.length ? (
            <>
              {messages.map((message) => (
                <ChatMessage
                  key={message.id}
                  message={message}
                  active={latest?.id === message.id && !waiting}
                  reveal={revealing === message.id}
                  busy={busy}
                  onSuggestion={(suggestion) =>
                    void send(suggestion.text, suggestion)
                  }
                  onRevealed={() => setRevealing(null)}
                  onOther={() => {
                    scroll.current?.parentElement
                      ?.querySelector("textarea")
                      ?.focus();
                  }}
                />
              ))}
            </>
          ) : (
            <div className={css.welcome}>
              <button
                className={css.missionPill}
                type="button"
                onClick={() => go({ kind: "missions" })}
              >
                <Target size={18} aria-hidden="true" />
                <span>My missions</span>
                <span className={css.missionCount}>
                  {missions === null ? "" : `· ${missions} active`}
                </span>
                <ChevronRight size={16} aria-hidden="true" />
              </button>
              <div className={css.hero}>
                <h2>Hey! Dipak this side.</h2>
                <p lang="hi">आज किस चीज़ में मदद चाहिए?</p>
                <p className={css.hint}>
                  AI mentor based on Dipak’s approved material
                </p>
                {history[0] && (
                  <button
                    className={css.continue}
                    type="button"
                    disabled={busy}
                    onClick={() => void resume(history[0].id)}
                  >
                    Continue · {history[0].title}
                    <ChevronRight size={16} aria-hidden="true" />
                  </button>
                )}
              </div>
              <div className={css.starters} aria-label="Start a conversation">
                {[
                  ["Price objection", "ग्राहक कह रहा है कीमत ज़्यादा है", "hi"],
                  [
                    "First call",
                    "पहिल्या कॉलमध्ये विश्वास कसा जिंकायचा?",
                    "mr",
                  ],
                  ["Follow-up", "Reply nahi aa raha, ab kya karun?", "hi-Latn"],
                ]
                  .slice(0, report ? 2 : 3)
                  .map(([label, text, lang]) => (
                    <button
                      key={label}
                      type="button"
                      disabled={busy || !loaded}
                      onClick={() => void send(text)}
                    >
                      <strong>{label}</strong>
                      <span lang={lang}>{text}</span>
                    </button>
                  ))}
                {report && (
                  <a href={`/analysis/calls/${encodeURIComponent(report)}`}>
                    What should I improve from my last call?
                  </a>
                )}
              </div>
            </div>
          )}
          {state.pending &&
            !messages.some(
              (message) => message.request_id === state.pending!.id,
            ) && (
              <p className={css.user} data-chat-user="">
                {state.pending.text}
              </p>
            )}
          {waiting && !error && <p role="status">{copy.waiting}</p>}
          {!loaded && <p role="status">Opening your conversations…</p>}
          {error && (
            <div className={css.error} role="alert">
              <p>{error}</p>
              {waiting ? (
                <button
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
              type="button"
              onClick={() => void send(state.pending!.text, undefined, true)}
            >
              {copy.retry}
            </button>
          )}
        </div>
        <div className={css.composer} data-notice-bar="">
          <label className={css.language}>
            <Languages size={20} aria-hidden="true" />
            <span className={css.srOnly}>Reply language</span>
            <select
              id="chat-language"
              aria-label="Reply language"
              value={state.language}
              onChange={(event) =>
                update({ language: event.target.value as Language })
              }
            >
              <option value="auto">Auto</option>
              <option value="en">EN</option>
              <option value="hi">हि</option>
              <option value="mr">म</option>
              <option value="hinglish">Hinglish</option>
            </select>
          </label>
          <MentorComposer
            compact
            value={state.draft}
            onChange={(draft) => update({ draft })}
            voiceLanguage={speechLanguage(state.language, latest?.language)}
            onSend={(text) => void send(text)}
            busy={busy || !loaded || waiting}
          />
        </div>
      </section>
    </DsScope>
  );
}
