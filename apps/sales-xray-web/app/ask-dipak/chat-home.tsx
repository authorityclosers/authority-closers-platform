"use client";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { DsScope } from "../ds/scope";
import { useWorkspaceAccess } from "../workspace-access";
import { identityOf, readCallsList } from "../calls-cache";
import { readGrowth } from "./coaching-client";
import { MentorComposer } from "./mentor-composer";
import { ChatMessage } from "./chat-message";
import {
  EMPTY_CHAT_STATE,
  chatRequest,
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
import { COPY } from "./copy";
import { go } from "./nav";
import css from "./chat.module.css";

export function ChatHome({
  personId,
  tenantId,
}: {
  personId: string;
  tenantId: string;
}) {
  const key = storageKey(personId, tenantId);
  const [state, setState] = useState<ChatState>({ ...EMPTY_CHAT_STATE });
  const stateRef = useRef(state);
  const update = (change: Partial<ChatState>) => {
    const next = { ...stateRef.current, ...change };
    stateRef.current = next;
    saveState(key, next);
    setState(next);
  };
  const [thread, setThread] = useState<Conversation | null>(null);
  const [history, setHistory] = useState<readonly Summary[]>([]);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState(false);
  const sending = useRef(false);
  const alive = useRef(true);
  const [error, setError] = useState("");
  const [loaded, setLoaded] = useState(false);
  const [revealing, setRevealing] = useState<string | null>(null);
  const [missions, setMissions] = useState<number | null>(null);
  const [report, setReport] = useState<string | null>(null);
  const [more, setMore] = useState(false);
  const [deleting, setDeleting] = useState<string | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [title, setTitle] = useState("");
  const root = useRef<HTMLElement>(null);
  const scroll = useRef<HTMLDivElement>(null);
  const atBottom = useRef(true);
  const access = useWorkspaceAccess();
  const today = new Date().toISOString().slice(0, 10);

  useEffect(() => {
    alive.current = true;
    const restored = readState(key);
    stateRef.current = restored;
    queueMicrotask(() => {
      if (alive.current) setState(restored);
    });
    const controller = new AbortController();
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
            if (!controller.signal.aborted) setThread(body);
          })
        : Promise.resolve(),
    ])
      .catch((e) => {
        if (!controller.signal.aborted)
          setError(e instanceof Error ? e.message : "Couldn’t load chat.");
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoaded(true);
      });
    void readGrowth()
      .then((body) => {
        if (!controller.signal.aborted) setMissions(body.active.length);
      })
      .catch(() => {});
    return () => {
      alive.current = false;
      controller.abort();
    };
  }, [key]);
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
        `${Math.max(160, bottom - node.getBoundingClientRect().top - 12)}px`,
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
    if (atBottom.current && scroll.current)
      scroll.current.scrollTop = scroll.current.scrollHeight;
  }, [thread, busy, historyOpen]);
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
    try {
      const body = await chatRequest<Conversation>(`/${id}`);
      if (!alive.current) return;
      update({ active: id, pending: undefined });
      setThread(body);
      setHistoryOpen(false);
      setRevealing(null);
      atBottom.current = true;
    } catch (e) {
      if (alive.current) setError((e as Error).message);
    } finally {
      if (alive.current) setBusy(false);
    }
  };
  const send = async (text: string, suggestion?: Suggestion, retry = false) => {
    if (
      sending.current ||
      !loaded ||
      !text.trim() ||
      (stateRef.current.pending && !retry)
    )
      return;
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
    update({ pending, introduced: true });
    setMore(false);
    atBottom.current = true;
    try {
      const body = await chatRequest<Conversation>(
        `/${pending.thread}/messages`,
        {
          method: "POST",
          body: JSON.stringify({
            request_id: pending.id,
            text: pending.text,
            language: pending.language,
            suggestion_id: pending.suggestion_id,
            after: pending.after,
          }),
        },
      );
      const next = {
        ...stateRef.current,
        active: body.id,
        pending: undefined,
        draft: stateRef.current.draft === text ? "" : stateRef.current.draft,
      };
      saveState(key, next);
      stateRef.current = next;
      if (!alive.current) return;
      setState(next);
      setThread(body);
      setRevealing(body.messages.at(-1)?.id ?? null);
      await refreshHistory();
    } catch (e) {
      if (alive.current) setError((e as Error).message);
    } finally {
      sending.current = false;
      if (alive.current) setBusy(false);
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
  const mutate = async (id: string, method: "DELETE" | "PATCH") => {
    setBusy(true);
    setError("");
    try {
      const body = await chatRequest<Conversation>(`/${id}`, {
        method,
        ...(method === "PATCH" ? { body: JSON.stringify({ title }) } : {}),
      });
      if (method === "DELETE" && thread?.id === id) newChat();
      if (method === "PATCH" && thread?.id === id) setThread(body);
      setDeleting(null);
      setRenaming(null);
      await refreshHistory();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const messages = thread?.messages ?? [];
  const latest = messages.at(-1);
  return (
    <DsScope>
      <section ref={root} className={css.chat} aria-label="Ask Dipak chat">
        <header className={css.header}>
          <div className={css.identity}>
            <strong>Ask Dipak</strong>
            <p className={css.hint}>
              AI mentor based on Dipak’s approved material
            </p>
          </div>
          <div className={css.actions}>
            <button type="button" onClick={newChat} disabled={busy || !loaded}>
              New chat
            </button>
            <button
              type="button"
              onClick={() => {
                setHistoryOpen((v) => !v);
                void refreshHistory().catch((e) => setError(e.message));
              }}
              disabled={busy}
            >
              History
            </button>
            <details className={css.menu}>
              <summary aria-label="More Ask Dipak options">•••</summary>
              <div className={css.menuPanel}>
                <button type="button" onClick={() => go({ kind: "saved" })}>
                  Saved lessons
                </button>
                <button type="button" onClick={() => go({ kind: "missions" })}>
                  My Next-Call Missions
                </button>
                <button type="button" onClick={() => go({ kind: "search" })}>
                  Search lessons
                </button>
              </div>
            </details>
          </div>
        </header>
        <div className={css.language}>
          <label htmlFor="chat-language">Reply language</label>
          <select
            id="chat-language"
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
        </div>
        <div
          ref={scroll}
          className={css.scroll}
          onScroll={(event) => {
            const panel = event.currentTarget;
            atBottom.current =
              panel.scrollHeight - panel.scrollTop - panel.clientHeight < 72;
          }}
        >
          {historyOpen ? (
            <section className={css.history} aria-label="Conversation history">
              <h2>History</h2>
              <input
                type="search"
                aria-label="Search conversations"
                placeholder="Search conversation titles"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
              {!history.length && (
                <p>No conversations yet. Start with a sales question.</p>
              )}
              {history
                .filter((item) =>
                  item.title.toLowerCase().includes(query.toLowerCase()),
                )
                .map((item) => (
                  <div key={item.id} className={css.historyItem}>
                    <button
                      type="button"
                      onClick={() => void resume(item.id)}
                      disabled={busy}
                    >
                      {item.title}
                      <br />
                      <small>
                        {new Date(item.updated_at).toLocaleDateString()}
                      </small>
                    </button>
                    <div className={css.actions}>
                      <button
                        type="button"
                        onClick={() => {
                          setRenaming(item.id);
                          setTitle(item.title);
                        }}
                      >
                        Rename
                      </button>
                      <button
                        type="button"
                        onClick={() => setDeleting(item.id)}
                      >
                        Delete
                      </button>
                    </div>
                    {renaming === item.id && (
                      <form
                        onSubmit={(e) => {
                          e.preventDefault();
                          void mutate(item.id, "PATCH");
                        }}
                      >
                        <input
                          aria-label="Conversation title"
                          maxLength={160}
                          value={title}
                          onChange={(e) => setTitle(e.target.value)}
                        />
                        <button disabled={busy || !title.trim()}>
                          Save title
                        </button>
                        <button type="button" onClick={() => setRenaming(null)}>
                          Cancel
                        </button>
                      </form>
                    )}
                    {deleting === item.id && (
                      <div role="alert">
                        <p>
                          Delete this conversation permanently? Saved lessons
                          and missions stay on your account.
                        </p>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void mutate(item.id, "DELETE")}
                        >
                          Delete conversation
                        </button>
                        <button type="button" onClick={() => setDeleting(null)}>
                          Cancel
                        </button>
                      </div>
                    )}
                  </div>
                ))}
            </section>
          ) : messages.length ? (
            <>
              {messages.map((message) => (
                <ChatMessage
                  key={message.id}
                  message={message}
                  active={latest?.id === message.id && !state.pending}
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
              <button
                type="button"
                onClick={newChat}
                disabled={busy || !loaded}
              >
                End for now
              </button>
            </>
          ) : (
            <div className={css.welcome}>
              <h2>Hey! Dipak this side.</h2>
              <p>आज किस चीज़ में मदद चाहिए?</p>
              {(!state.introduced || more) && (
                <div className={css.intro}>
                  <p>
                    Ask a sales question, get a practical answer from Dipak’s
                    approved lessons, then practise if you want.
                  </p>
                  {more && COPY.intro.map((line) => <p key={line}>{line}</p>)}
                  <button
                    type="button"
                    onClick={() => {
                      setMore(false);
                      update({ introduced: true });
                      root.current?.querySelector("textarea")?.focus();
                    }}
                  >
                    Start asking
                  </button>
                </div>
              )}
              <button type="button" onClick={() => setMore((v) => !v)}>
                {more ? "Read less" : "Read more"}
              </button>
              <div className={css.starters} aria-label="Start a conversation">
                {[
                  "Customer says price is high",
                  "When is the right time to close?",
                ].map((text, index) => (
                  <button
                    key={text}
                    type="button"
                    disabled={busy || !loaded}
                    onClick={() => void send(text)}
                  >
                    <span className={css.letter}>{"AB"[index]}</span>
                    {text}
                  </button>
                ))}
                {report && (
                  <a href={`/analysis/calls/${encodeURIComponent(report)}`}>
                    What should I improve from my last call?
                  </a>
                )}
              </div>
              {history[0] && (
                <div className={css.card}>
                  <span>Continue · {history[0].title}</span>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void resume(history[0].id)}
                  >
                    Resume conversation
                  </button>
                </div>
              )}
              <div className={css.card}>
                <span>
                  My Next-Call Missions{" "}
                  {missions === null ? "" : `· ${missions} active`}
                </span>
                <button type="button" onClick={() => go({ kind: "missions" })}>
                  Open missions
                </button>
              </div>
              {state.challengeDismissed !== today && (
                <div className={css.card}>
                  <span>
                    Daily 2-minute challenge · try an approved lesson scenario
                  </span>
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
              <div className={css.secondary}>
                <button type="button" onClick={() => go({ kind: "topics" })}>
                  Explore topics
                </button>
                <button type="button" onClick={() => go({ kind: "saved" })}>
                  Saved lessons
                </button>
                <button type="button" onClick={() => go({ kind: "search" })}>
                  Search
                </button>
              </div>
            </div>
          )}
          {busy && state.pending && (
            <>
              <p className={css.user}>{state.pending.text}</p>
              <p role="status">Finding guidance from Dipak’s material…</p>
            </>
          )}
          {!loaded && <p role="status">Opening your conversations…</p>}
          {error && (
            <div className={css.error} role="alert">
              <p>{error}</p>
              {state.pending ? (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() =>
                    void send(state.pending!.text, undefined, true)
                  }
                >
                  Retry message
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
          {!busy && state.pending && !error && (
            <button
              type="button"
              onClick={() => void send(state.pending!.text, undefined, true)}
            >
              Retry unsent message
            </button>
          )}
        </div>
        {revealing && (
          <button type="button" onClick={() => setRevealing(null)}>
            Show full reply
          </button>
        )}
        <div className={css.composer} data-notice-bar="">
          <MentorComposer
            compact
            value={state.draft}
            onChange={(draft) => update({ draft })}
            voiceLanguage={speechLanguage(state.language, latest?.language)}
            onSend={(text) => void send(text)}
            busy={busy || !loaded || Boolean(state.pending)}
          />
        </div>
      </section>
    </DsScope>
  );
}
