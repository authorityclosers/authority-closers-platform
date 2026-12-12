import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import sample from "../review-fixture/ask-dipak-video/ob03-video.json";
import {
  AI_ANSWER,
  LESSON_ANSWER,
} from "../review-fixture/ask-dipak-video/preview";
import { AnswerClip, AnswerVideo, CLIP_COPY } from "./answer-clip";
import {
  answerLessons,
  inside,
  pickAnswerClip,
  pickClip,
  readClips,
  scoreClip,
} from "./answer-clips";
import type { ChatMessage } from "./chat-state";
import { forgetVideos, fromServed, VIDEOS_PATH } from "./lesson-videos";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const VIDEOS = fromServed(sample);
const OB03 = VIDEOS.OB03!;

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
  it("keeps Dipak's recording, its 33 lines and five clips", () => {
    expect(OB03.recorded).toBe("dipak");
    expect(OB03.title).toBe("“I will get back to you”");
    expect(OB03.transcript).toHaveLength(33);
    expect(OB03.clips?.map((c) => c.id)).toEqual([
      "why-not-push",
      "be-open",
      "what-i-say",
      "whats-stopping",
      "understand-first",
    ]);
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
      182,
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
    expect(pickClip(plain.PB03!, "anything")).toBeNull();
  });
});

describe("which clip an answer plays", () => {
  it("Dipak's OB03 answer plays 'Ask what is stopping them' (2:07-2:34)", () => {
    const pick = pickAnswerClip(LESSON_ANSWER, VIDEOS);
    expect(pick?.lesson).toBe("OB03");
    expect(pick?.clip.id).toBe("whats-stopping");
    expect(pick?.lines[0]?.text).toBe("लेकिन कई बार reason अलग होता है।");
    expect(pick?.lines.at(-1)?.text).toContain("decision नहीं ले पा रहे हो");
  });

  it("an AI answer picks from the lessons it was written from", () => {
    expect(answerLessons(AI_ANSWER)).toEqual(["OB03"]);
    expect(pickAnswerClip(AI_ANSWER, VIDEOS)?.clip.id).toBe("whats-stopping");
  });

  it("matches the point the answer makes, by keywords and shared words", () => {
    const open: ChatMessage = {
      ...AI_ANSWER,
      text: "Be transparent. No trick or technique: buyers see through it.",
    };
    expect(pickAnswerClip(open, VIDEOS)?.clip.id).toBe("be-open");
    const stopping = OB03.clips!.find((c) => c.id === "whats-stopping")!;
    expect(
      scoreClip(
        stopping,
        OB03.transcript!,
        "Ask which part they need to consider",
      ),
    ).toBeGreaterThanOrEqual(3);
  });

  it("with nothing in common, the lesson's primary clip", () => {
    const vague: ChatMessage = { ...AI_ANSWER, text: "Hmm." };
    expect(pickAnswerClip(vague, VIDEOS)?.clip.id).toBe("whats-stopping");
  });

  it("a clip the server names wins", () => {
    const named: ChatMessage = {
      ...LESSON_ANSWER,
      clip: { lesson_id: "OB03", clip_id: "understand-first" },
    };
    expect(pickAnswerClip(named, VIDEOS)?.clip.id).toBe("understand-first");
  });

  it("no clip for a question back, a user message, a lesson with no video, or no videos", () => {
    expect(
      pickAnswerClip({ ...LESSON_ANSWER, source: "diagnosis" }, VIDEOS),
    ).toBeNull();
    expect(
      pickAnswerClip({ ...LESSON_ANSWER, role: "user" }, VIDEOS),
    ).toBeNull();
    expect(
      pickAnswerClip({ ...LESSON_ANSWER, lesson_id: "DM02" }, VIDEOS),
    ).toBeNull();
    expect(pickAnswerClip(LESSON_ANSWER, null)).toBeNull();
  });

  it("a clip's lines are the transcript lines inside its range", () => {
    const lines = inside(OB03.transcript!, { start: 0, end: 36.2 });
    expect(lines[0]?.text).toBe("I will get back to you.");
    expect(lines.at(-1)?.text).toBe(
      "That's what we are going to see in this video.",
    );
  });
});

function draw(node: React.ReactNode) {
  act(() => root.render(node));
}

const pick = pickAnswerClip(LESSON_ANSWER, VIDEOS)!;

describe("the clip card under the answer", () => {
  it("says what it is: the point, Dipak's own recording, matched by AI, not reviewed by Dipak", () => {
    draw(<AnswerClip pick={pick} autoplay={false} />);
    expect(host.textContent).toContain("Ask what is stopping them");
    expect(host.textContent).toContain(
      `${CLIP_COPY.real} · ${CLIP_COPY.picked}`,
    );
    expect(host.textContent).toContain("Watch full lesson · 3:02");
    const video = host.querySelector("video")!;
    expect(video.getAttribute("src")).toBe(`${OB03.src}#t=127.4`);
    expect(video.getAttribute("poster")).toContain("clip-stopping.jpg");
    expect(video.hasAttribute("playsinline")).toBe(true);
    expect(video.hasAttribute("controls")).toBe(false);
    expect(host.querySelectorAll("ol button")).toHaveLength(6);
  });

  it("an AI video says so", () => {
    const ai = { ...pick, video: { ...pick.video, recorded: "ai" as const } };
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
    const line = host.querySelectorAll<HTMLButtonElement>("ol button")[3]!;
    act(() => line.click());
    expect(video.currentTime).toBeCloseTo(135.22, 1);
    expect(play).toHaveBeenCalledTimes(2);
  });

  it("at the clip's end it stops and offers Replay", () => {
    draw(
      <AnswerClip
        pick={pick}
        autoplay={false}
        still={{ time: 154, ended: true }}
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
      "Watch full lesson · 3:02",
      "Why “take your time” is not enough",
      "Be open with them, no tricks",
      "What I say instead",
      "Understand first, then solve",
    ]);
    act(() => chips[2]!.click());
    expect(host.textContent).toContain("Be open with them, no tricks");
    expect(host.querySelector("video")!.currentTime).toBeCloseTo(35.9, 1);
    act(() =>
      host
        .querySelector<HTMLButtonElement>(
          "[aria-label='More from this lesson'] button",
        )!
        .click(),
    );
    expect(host.querySelector("[data-full]")).not.toBeNull();
    expect(host.textContent).toContain("Full lesson · 3:02");
    expect(host.querySelectorAll("ol button")).toHaveLength(33);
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
      host.querySelector("[data-answer-clip='OB03:whats-stopping']"),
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
});
