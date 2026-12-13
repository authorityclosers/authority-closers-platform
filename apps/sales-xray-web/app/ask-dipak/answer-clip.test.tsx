import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AskDipakVideoPreview } from "../review-fixture/ask-dipak-video/preview";
import { WorkspaceAccessContext } from "../workspace-access";
import { AnswerClip, AnswerVideo, CLIP_COPY } from "./answer-clip";
import {
  inside,
  NOT_REVIEWED_BY_DIPAK,
  pickAnswerClip,
  readClips,
} from "./answer-clips";
import type { ChatMessage } from "./chat-state";
import { forgetVideos, fromServed, VIDEOS_PATH } from "./lesson-videos";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const approval = {
  voice: "own",
  video_source: "recorded",
  approval_state: "approved",
  approved_by: "dipak",
  approved_at: "2026-12-13T12:36:00Z",
};
const sample = {
  videos: {
    PB03: {
      src: "https://media.example.test/synthetic-lesson.mp4",
      poster: "https://media.example.test/synthetic-lesson.jpg",
      seconds: 70,
      title: "Synthetic practice lesson",
      video_source: "recorded",
      transcript: [
        { start: 2, end: 5, text: "Start with a practice question." },
        { start: 21, end: 24, text: "Summarize the customer's needs." },
        { start: 42, end: 45, text: "Clarify the budget." },
        { start: 46, end: 49, text: "Ask about the spending range." },
        { start: 50, end: 54, text: "Confirm the next step." },
      ],
      clips: [
        {
          ...approval,
          id: "practice",
          start: 0,
          end: 10,
          title: "Practice question",
          keywords: ["practice"],
        },
        {
          ...approval,
          id: "summarize",
          start: 20,
          end: 28,
          title: "Summarize their needs",
          keywords: ["summarize"],
        },
        {
          ...approval,
          id: "clarify-budget",
          start: 40,
          end: 60,
          title: "Clarify the budget",
          keywords: ["spending range", "budget"],
          primary: true,
          poster: "https://media.example.test/synthetic-budget.jpg",
        },
      ],
    },
  },
};
const LESSON_ANSWER: ChatMessage = {
  id: "lesson",
  role: "assistant",
  language: "en",
  source: "approved",
  lesson_id: "PB03",
  text: "Ask about their budget and confirm the next step.",
  clip: { lesson_id: "PB03", clip_id: "clarify-budget" },
};
const AI_ANSWER: ChatMessage = {
  ...LESSON_ANSWER,
  id: "ai",
  source: "ai",
  lesson_id: undefined,
  lesson_ids: ["PB03"],
};
const VIDEOS = fromServed(sample);
const PB03 = VIDEOS.PB03!;

let host: HTMLDivElement;
let root: Root;
let play: ReturnType<typeof vi.fn>;
let pause: ReturnType<typeof vi.fn>;
let seen: ((entries: { intersectionRatio: number }[]) => void) | null;

function quiet(reduce: boolean) {
  vi.stubGlobal("matchMedia", () => ({
    matches: reduce,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  }));
}

beforeEach(() => {
  forgetVideos();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  play = vi.fn(() => Promise.resolve());
  pause = vi.fn();
  Object.defineProperty(HTMLMediaElement.prototype, "play", {
    configurable: true,
    value: play,
  });
  Object.defineProperty(HTMLMediaElement.prototype, "pause", {
    configurable: true,
    value: pause,
  });
  seen = null;
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      constructor(
        callback: (entries: { intersectionRatio: number }[]) => void,
      ) {
        seen = callback;
      }
      observe() {}
      disconnect() {}
    },
  );
  quiet(false);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

describe("the served shape: a lesson video with its transcript and clips", () => {
  it("keeps the transcript and approved clip provenance", () => {
    expect(PB03.title).toBe("Synthetic practice lesson");
    expect(PB03.transcript).toHaveLength(5);
    expect(PB03.clips?.map((c) => c.id)).toEqual([
      "practice",
      "summarize",
      "clarify-budget",
    ]);
    expect(PB03.clips?.[0]).toMatchObject(approval);
  });

  it("leaves out clips it can't play: outside the recording, too short, unnamed, repeated", () => {
    const clips = readClips(
      [
        { id: "ok", start: 1, end: 20, title: "Fine" },
        { id: "late", start: 170, end: 200, title: "Past the end" },
        { id: "blink", start: 4, end: 5, title: "Too short" },
        { id: "nameless", start: 1, end: 20, title: "" },
        { id: "ok", start: 2, end: 30, title: "Same id" },
        { id: "Bad Id", start: 1, end: 20, title: "Bad id" },
        {
          id: "poster",
          start: 1,
          end: 20,
          title: "P",
          poster: "//evil.test/a.jpg",
        },
      ],
      180,
    );
    expect(clips.map((c) => c.id)).toEqual(["ok", "poster"]);
    expect(clips[1]!.poster).toBeUndefined();
  });

  it("a video without clips is still a lesson video, with no clip for answers", () => {
    const plain = fromServed({
      videos: { PB03: { src: "/v/a.mp4", poster: "/v/a.jpg", seconds: 61 } },
    });
    expect(plain.PB03).toEqual({
      src: "/v/a.mp4",
      poster: "/v/a.jpg",
      seconds: 61,
    });
    expect(pickAnswerClip(LESSON_ANSWER, plain)).toBeNull();
  });
});

describe("which clip an answer plays", () => {
  it("plays the matching clip for a lesson answer", () => {
    const pick = pickAnswerClip(LESSON_ANSWER, VIDEOS);
    expect(pick?.lesson).toBe("PB03");
    expect(pick?.clip.id).toBe("clarify-budget");
    expect(pick?.lines[0]?.text).toBe("Clarify the budget.");
    expect(pick?.lines.at(-1)?.text).toContain("Confirm the next step.");
  });

  it("does not pick the lesson's primary clip when the server finds no match", () => {
    expect(
      pickAnswerClip({ ...AI_ANSWER, clip: undefined }, VIDEOS),
    ).toBeNull();
  });

  it("a clip the server names wins", () => {
    const named: ChatMessage = {
      ...LESSON_ANSWER,
      clip: { lesson_id: "PB03", clip_id: "practice" },
    };
    expect(pickAnswerClip(named, VIDEOS)?.clip.id).toBe("practice");
    expect(
      pickAnswerClip({ ...named, lesson_ids: ["NX02"] }, VIDEOS)?.clip.id,
    ).toBe("practice");
  });

  it("no clip for a question back, a user message, a lesson with no video, or no videos", () => {
    expect(
      pickAnswerClip({ ...LESSON_ANSWER, source: "diagnosis" }, VIDEOS),
    ).toBeNull();
    expect(
      pickAnswerClip({ ...LESSON_ANSWER, role: "user" }, VIDEOS),
    ).toBeNull();
    expect(
      pickAnswerClip(
        { ...LESSON_ANSWER, clip: { lesson_id: "OB03", clip_id: "practice" } },
        VIDEOS,
      ),
    ).toBeNull();
    expect(pickAnswerClip(LESSON_ANSWER, null)).toBeNull();
  });

  it("a clip's lines are the transcript lines inside its range", () => {
    const lines = inside(PB03.transcript!, { start: 20, end: 28 });
    expect(lines.map(({ text }) => text)).toEqual([
      "Summarize the customer's needs.",
    ]);
  });
});

function draw(node: React.ReactNode) {
  act(() => root.render(node));
}

const pick = pickAnswerClip(LESSON_ANSWER, VIDEOS)!;

describe("the clip card under the answer", () => {
  it("labels a point from Dipak's own recording and the automatic match", () => {
    draw(<AnswerClip pick={pick} autoplay={false} />);
    expect(host.textContent).toContain("Clarify the budget");
    expect(host.textContent).toContain(
      `${CLIP_COPY.real} · ${CLIP_COPY.picked}`,
    );
    expect(host.textContent).toContain("Watch full lesson · 1:10");
    const video = host.querySelector("video")!;
    expect(video.getAttribute("src")).toBe(`${PB03.src}#t=40`);
    expect(video.getAttribute("poster")).toContain("synthetic-budget.jpg");
    expect(video.hasAttribute("playsinline")).toBe(true);
    expect(video.hasAttribute("controls")).toBe(false);
    expect(host.querySelectorAll("ol button")).toHaveLength(3);
  });

  it("an AI video says so", () => {
    const ai = {
      ...pick,
      clip: {
        ...pick.clip,
        voice: "clone" as const,
        video_source: "ai_character" as const,
      },
    };
    draw(<AnswerClip pick={ai} autoplay={false} />);
    expect(host.textContent).toContain(`${CLIP_COPY.ai} · ${CLIP_COPY.picked}`);
  });

  it("starts by itself, muted, once the newest answer's card is on screen; pauses when it leaves", () => {
    draw(<AnswerClip pick={pick} autoplay />);
    expect(play).not.toHaveBeenCalled();
    act(() => seen?.([{ intersectionRatio: 0.8 }]));
    expect(play).toHaveBeenCalledTimes(1);
    expect(host.querySelector("video")!.muted).toBe(true);
    act(() => seen?.([{ intersectionRatio: 0.1 }]));
    expect(pause).toHaveBeenCalled();
  });

  it("never by itself for an older answer or when the phone asks for reduced motion", () => {
    draw(<AnswerClip pick={pick} autoplay={false} />);
    act(() => seen?.([{ intersectionRatio: 1 }]));
    expect(play).not.toHaveBeenCalled();
    act(() => root.unmount());
    root = createRoot(host);
    quiet(true);
    draw(<AnswerClip pick={pick} autoplay />);
    act(() => seen?.([{ intersectionRatio: 1 }]));
    expect(play).not.toHaveBeenCalled();
    expect(host.querySelector("button")?.getAttribute("aria-label")).toBe(
      CLIP_COPY.play,
    );
  });

  it("Sound on unmutes and plays; a tap on a line plays from that line", () => {
    draw(<AnswerClip pick={pick} autoplay={false} />);
    const video = host.querySelector("video")!;
    act(() =>
      (
        host.querySelector(
          `[aria-label="${CLIP_COPY.unmute}"]`,
        ) as HTMLButtonElement
      ).click(),
    );
    expect(video.muted).toBe(false);
    expect(play).toHaveBeenCalledTimes(1);
    const line = host.querySelectorAll<HTMLButtonElement>("ol button")[1]!;
    act(() => line.click());
    expect(video.currentTime).toBe(46);
    expect(play).toHaveBeenCalledTimes(2);
  });

  it("at the clip's end it stops and offers Replay", () => {
    draw(
      <AnswerClip
        pick={pick}
        autoplay={false}
        still={{ time: 60, ended: true }}
      />,
    );
    expect(host.querySelector("button")?.getAttribute("aria-label")).toBe(
      CLIP_COPY.replay,
    );
  });

  it("More from this lesson: another point a tap away; Watch full lesson carries on", () => {
    draw(<AnswerClip pick={pick} autoplay={false} />);
    const chips = [
      ...host.querySelectorAll<HTMLButtonElement>(
        "[aria-label='More from this lesson'] button",
      ),
    ];
    expect(chips.map((c) => c.textContent)).toEqual([
      "Watch full lesson · 1:10",
      "Practice question",
      "Summarize their needs",
    ]);
    act(() => chips[2]!.click());
    expect(host.textContent).toContain("Summarize their needs");
    expect(host.querySelector("video")!.currentTime).toBe(20);
    act(() =>
      host
        .querySelector<HTMLButtonElement>(
          "[aria-label='More from this lesson'] button",
        )!
        .click(),
    );
    expect(host.querySelector("[data-full]")).not.toBeNull();
    expect(host.textContent).toContain("Full lesson · 1:10");
    expect(host.querySelectorAll("ol button")).toHaveLength(5);
    expect(host.textContent).toContain(CLIP_COPY.back);
  });
});

describe("AnswerVideo: only when the server allows the lesson's video", () => {
  it("draws the clip from the served videos, and nothing when there are none", async () => {
    const fetcher = vi.fn(async () => ({ ok: true, json: async () => sample }));
    vi.stubGlobal("fetch", fetcher);
    await act(async () => {
      root.render(<AnswerVideo message={LESSON_ANSWER} active={false} />);
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(fetcher).toHaveBeenCalledWith(VIDEOS_PATH, expect.anything());
    expect(
      host.querySelector("[data-answer-clip='PB03:clarify-budget']"),
    ).not.toBeNull();

    act(() => root.unmount());
    root = createRoot(host);
    forgetVideos();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({ ok: true, json: async () => ({ videos: {} }) })),
    );
    await act(async () => {
      root.render(<AnswerVideo message={LESSON_ANSWER} active />);
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(host.innerHTML).toBe("");
  });

  it("shows the server's timed pending excerpt only in the workspace that received it", async () => {
    const line = sample.videos.PB03.transcript[3]!;
    const pending = {
      ...sample.videos.PB03.clips[2],
      src: "/media/pending.mp4",
      approval_state: "pending",
      not_reviewed_by_dipak: true,
    };
    const clips = { ...sample.videos.PB03, clips: [pending] };
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ videos: { PB03: clips } }),
      })
      .mockResolvedValueOnce({ ok: true, json: async () => ({ videos: {} }) });
    vi.stubGlobal("fetch", fetcher);
    const message: ChatMessage = {
      ...LESSON_ANSWER,
      clip: {
        lesson_id: "PB03",
        clip_id: "clarify-budget",
        start: line.start,
        end: line.end,
        transcript: [line],
      },
    };
    const renderWorkspace = (
      tenantId: string,
      answer: ChatMessage = message,
    ) => (
      <WorkspaceAccessContext.Provider
        value={{
          status: "ready",
          authenticated: true,
          retry: () => undefined,
          context: {
            tenantId,
            sessionId: "one-session",
            personId: "one-person",
          },
        }}
      >
        <AnswerVideo message={answer} active={false} />
      </WorkspaceAccessContext.Provider>
    );
    await act(async () => root.render(renderWorkspace("allowed")));
    expect(host.textContent).toContain(NOT_REVIEWED_BY_DIPAK);
    expect(host.querySelector("video")?.getAttribute("src")).toBe(
      "/media/pending.mp4#t=6,9",
    );
    expect(host.querySelector("input")?.min).toBe("46");
    expect(host.querySelector("input")?.max).toBe("49");
    expect(host.querySelectorAll("ol li")).toHaveLength(1);
    expect(host.textContent).toContain(line.text);
    expect(host.textContent).not.toContain(CLIP_COPY.full);
    draw(renderWorkspace("allowed", { ...message, clip: undefined }));
    expect(host.innerHTML).toBe("");
    await act(async () => root.render(renderWorkspace("unlisted")));
    expect(host.innerHTML).toBe("");
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
});

it("plays standalone cuts on their own timeline and offers no full lesson", () => {
  const budgetSrc = "https://media.example.test/synthetic-budget.mp4";
  const otherSrc = "https://media.example.test/synthetic-practice.mp4";
  const [practice, summarize, budget] = sample.videos.PB03.clips;
  const standalone = fromServed({
    videos: {
      PB03: {
        seconds: 70,
        transcript: PB03.transcript,
        clips: [
          { ...practice, src: otherSrc },
          { ...summarize, src: otherSrc, approval_state: "pending" },
          { ...budget, src: budgetSrc, voice: "clone", video_source: "edit" },
        ],
      },
    },
  });
  draw(
    <AnswerClip
      pick={pickAnswerClip(LESSON_ANSWER, standalone)!}
      autoplay={false}
    />,
  );
  const video = host.querySelector("video")!;
  expect(video.getAttribute("src")).toBe(budgetSrc);
  expect(host.textContent).toContain(CLIP_COPY.cloned);
  expect(host.textContent).not.toContain(CLIP_COPY.full);
  expect(host.textContent).not.toContain("Summarize their needs");
  act(() => host.querySelectorAll<HTMLButtonElement>("ol button")[1]!.click());
  expect(video.currentTime).toBe(6);
  act(() =>
    host
      .querySelector<HTMLButtonElement>(
        "[aria-label='More from this lesson'] button",
      )!
      .click(),
  );
  const other = host.querySelector("video")!;
  expect(other.getAttribute("src")).toBe(otherSrc);
  act(() => other.dispatchEvent(new Event("loadedmetadata")));
  expect(other.currentTime).toBe(0);
  expect(play).toHaveBeenCalledTimes(2);
});

it("the OB03 review fixture displays the withdrawal without loading any media", () => {
  const fetcher = vi.fn();
  vi.stubGlobal("fetch", fetcher);
  draw(<AskDipakVideoPreview />);
  expect(host.textContent).toContain("until a new take is approved");
  expect(host.querySelector("video, img, audio")).toBeNull();
  expect(fetcher).not.toHaveBeenCalled();
});
