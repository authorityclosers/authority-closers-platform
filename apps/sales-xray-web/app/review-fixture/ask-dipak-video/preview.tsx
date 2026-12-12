"use client";

/**
 * Ask Dipak's video answers (owner, 12 Dec 2026): an answer with Dipak's own
 * clip of that point right under it. The sample is OB03 ("I'll think about
 * it"), from Dipak's own 3 Dec recording "I will get back to you" (3:02),
 * with its transcript and five clips (ob03-video.json, the shape
 * GET /v1/sales-xray/ask-dipak/videos serves). The video file is not in the
 * repo: the Mac bench (localhost:3016) serves it at /__media/ask-dipak/; on
 * any other machine the player shows its black frame.
 *
 * `?frame=<id>` opens one moment full size and frozen (`clip-muted`,
 * `clip-sound`, `clip-ended`, `full-lesson`, `clip-dark` ...) with ‹ › to
 * step through; `?frame=live` plays it for real; `?view=frames` is the sheet
 * of every frame. With no query: the live answer.
 */

import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type ReactNode,
} from "react";

import { ClipStillContext, type ClipStill } from "../../ask-dipak/answer-clip";
import { ChatMessage } from "../../ask-dipak/chat-message";
import type { ChatMessage as Message } from "../../ask-dipak/chat-state";
import css from "../../ask-dipak/chat.module.css";
import { VIDEOS_PATH, forgetVideos } from "../../ask-dipak/lesson-videos";
import { DsScope } from "../../ds/scope";
import { FrameSheet, FrameView, type FrameSpec } from "../_fixtures/frames";
import sample from "./ob03-video.json";

const QUESTION: Message = {
  id: "q1",
  role: "user",
  language: "en",
  text: "Customer says I'll think about it. What should I say?",
};

/** Dipak's OB03 quick answer as the app shows it in English. */
export const LESSON_ANSWER: Message = {
  id: "a1",
  role: "assistant",
  language: "en",
  source: "approved",
  lesson_id: "OB03",
  translated: true,
  text:
    "‘I'll think about it’ may mean comparing prices, talking to a partner, reviewing implementation or genuinely needing time.\n\n" +
    "Calmly ask: ‘Of course. Which part would you like time to consider, so no important information is missing?’\n\n" +
    "Respect a clear request for space or to stop discussing. Do not treat a vague follow-up date as an agreed promise." +
    "\n\nBetter thinking: Politely clarify once what they need to consider. Give genuine space without pressure.",
};

/** A fictional AI answer written from OB03 (sample text, not Dipak's). */
export const AI_ANSWER: Message = {
  id: "a2",
  role: "assistant",
  language: "en",
  source: "ai",
  label: "Dipak (AI) · Sample guidance",
  lesson_ids: ["OB03"],
  text:
    "Don't push and don't just say “take your time”.\n\n" +
    "- Be open with them: no tricks.\n" +
    "- Ask once, calmly, **what is stopping them** today: price, a competitor, terms, or someone else in the decision.\n" +
    "- Then solve that one thing.",
};

function install() {
  if (typeof window === "undefined") return true;
  forgetVideos();
  const real = window.fetch.bind(window);
  window.fetch = async (input, init) => {
    const url = String(input instanceof Request ? input.url : input);
    const path = url.replace(/^https?:\/\/[^/]+/, "").split("?")[0];
    if (path === VIDEOS_PATH)
      return new Response(JSON.stringify(sample), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    if (path.startsWith("/v1/"))
      return new Response(JSON.stringify({ detail: "Sample data only." }), {
        status: 404,
      });
    return real(input, init);
  };
  return true;
}

// The theme's colours live on the page root (:root[data-theme="dark"]). On the
// sheet, where light and dark frames sit side by side, a dark frame copies the
// dark values of the theme's variables onto itself instead (the page's
// security headers forbid an iframe of its own link).
const onSheet = () =>
  typeof window !== "undefined" &&
  new URLSearchParams(window.location.search).get("view") === "frames";

function darkValues(): Record<string, string> {
  const names = new Set<string>();
  for (const sheet of Array.from(document.styleSheets)) {
    let rules: CSSRuleList;
    try {
      rules = sheet.cssRules;
    } catch {
      continue;
    }
    // Every theme variable: the --sx-* names are aliases of --lx-* values,
    // resolved where they are declared.
    for (const rule of Array.from(rules))
      if (rule instanceof CSSStyleRule)
        for (const name of Array.from(rule.style))
          if (name.startsWith("--sx-") || name.startsWith("--lx-"))
            names.add(name);
  }
  const root = document.documentElement;
  const before = root.dataset.theme;
  root.dataset.theme = "dark";
  const style = getComputedStyle(root);
  const out: Record<string, string> = { colorScheme: "dark" };
  for (const name of names) out[name] = style.getPropertyValue(name);
  if (before) root.dataset.theme = before;
  else delete root.dataset.theme;
  return out;
}

function DarkPage({ children }: { children: ReactNode }) {
  useEffect(() => {
    const root = document.documentElement;
    const before = root.dataset.theme;
    root.dataset.theme = "dark";
    return () => {
      if (before) root.dataset.theme = before;
      else delete root.dataset.theme;
    };
  }, []);
  return <>{children}</>;
}

function Answer({
  answer = LESSON_ANSWER,
  still,
  dark,
}: {
  answer?: Message;
  still?: ClipStill;
  dark?: boolean;
}) {
  // On the sheet, a dark frame's colours are its own (see darkValues).
  const [scoped] = useState(() =>
    dark && onSheet() ? (darkValues() as CSSProperties) : null,
  );
  // Open with the clip in view and the end of the answer just above it, as
  // the seller sees it once the reply has streamed in.
  const scroll = useRef<HTMLDivElement | null>(null);
  useLayoutEffect(() => {
    const panel = scroll.current;
    if (!panel) return;
    const place = () => {
      const card = panel.querySelector<HTMLElement>("[data-answer-clip]");
      if (!card) return false;
      panel.scrollTop = Math.max(0, card.offsetTop - panel.offsetTop - 120);
      return true;
    };
    if (place()) return;
    // The clip mounts once the videos are read.
    const watch = new MutationObserver(() => {
      if (place()) watch.disconnect();
    });
    watch.observe(panel, { childList: true, subtree: true });
    return () => watch.disconnect();
  }, []);
  const body = (
    <DsScope>
      <section
        className={css.chat}
        data-chat-mode=""
        aria-label="Ask Dipak chat"
        style={{
          height: "100dvh",
          ...(scoped
            ? {
                ...scoped,
                background: "var(--sx-chat-canvas)",
                color: "var(--sx-ink)",
              }
            : {}),
        }}
      >
        <div ref={scroll} className={css.scroll} style={{ paddingTop: 16 }}>
          <ClipStillContext.Provider value={still ?? null}>
            {[QUESTION, answer].map((message) => (
              <ChatMessage
                key={message.id}
                message={message}
                mode="mentor"
                active={message.role === "assistant"}
                reveal={false}
                busy={false}
                onSuggestion={() => undefined}
                onOther={() => undefined}
              />
            ))}
          </ClipStillContext.Provider>
        </div>
      </section>
    </DsScope>
  );
  return dark && !scoped ? <DarkPage>{body}</DarkPage> : body;
}

const ask = sample.videos.OB03.clips.find((c) => c.id === "whats-stopping")!;

const CLIP_FRAMES: FrameSpec[] = [
  {
    id: "clip-poster",
    label: "Under the answer, before it plays (reduced motion or data saver)",
    render: () => <Answer still={{ time: ask.start }} />,
  },
  {
    id: "clip-muted",
    label: "Playing by itself, muted: Tap for sound",
    render: () => <Answer still={{ time: 131, playing: true, muted: true }} />,
  },
  {
    id: "clip-sound",
    label: "Sound on, the line being said marked",
    render: () => <Answer still={{ time: 145, playing: true, muted: false }} />,
  },
  {
    id: "clip-paused",
    label: "Paused by the seller",
    render: () => <Answer still={{ time: 140, muted: false }} />,
  },
  {
    id: "clip-ended",
    label: "End of the clip: Replay",
    render: () => (
      <Answer still={{ time: ask.end, muted: false, ended: true }} />
    ),
  },
  {
    id: "full-lesson",
    label: "Watch full lesson: the same player carries on",
    render: () => (
      <Answer still={{ time: 156, full: true, playing: true, muted: false }} />
    ),
  },
  {
    id: "other-clip",
    label: "More from this lesson: another point, a tap away",
    render: () => (
      <Answer
        still={{ clip: "be-open", time: 47, playing: true, muted: false }}
      />
    ),
  },
  {
    id: "ai-answer",
    label: "An AI answer written from OB03 picks its clip too",
    render: () => (
      <Answer answer={AI_ANSWER} still={{ time: 131, playing: true }} />
    ),
  },
];

const DARK_FRAMES: FrameSpec[] = [
  {
    id: "clip-dark",
    label: "Dark mode, playing muted",
    render: () => <Answer dark still={{ time: 131, playing: true }} />,
  },
  {
    id: "full-lesson-dark",
    label: "Dark mode, full lesson",
    render: () => (
      <Answer
        dark
        still={{ time: 156, full: true, playing: true, muted: false }}
      />
    ),
  },
];

const LIVE: FrameSpec = {
  id: "live",
  label: "Live: plays by itself, muted, then tap for sound",
  render: () => <Answer />,
};

const FRAMES = [...CLIP_FRAMES, ...DARK_FRAMES, LIVE];

const unchanging = () => () => undefined;

export function AskDipakVideoPreview() {
  useState(install);
  const query = useSyncExternalStore(
    unchanging,
    () => window.location.search,
    () => null,
  );
  if (query === null) return null;
  const params = new URLSearchParams(query);
  const frame = params.get("frame");
  if (frame)
    return (
      <main data-ask-dipak-video-fixture="">
        <FrameView
          frames={FRAMES}
          id={frame}
          at={params.get("at") ? Number(params.get("at")) : null}
          clean={params.get("clean") === "1"}
        />
      </main>
    );
  if (params.get("view") === "frames")
    return (
      <main data-ask-dipak-video-fixture="">
        <FrameSheet
          title="Ask Dipak · video answers · every frame"
          groups={[
            { title: "The clip under an answer", frames: CLIP_FRAMES },
            { title: "Dark mode", frames: DARK_FRAMES },
            { title: "Live", frames: [LIVE] },
          ]}
        />
      </main>
    );
  return (
    <main data-ask-dipak-video-fixture="">
      <Answer />
    </main>
  );
}
