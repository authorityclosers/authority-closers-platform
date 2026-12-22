import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { submissionId, transcript } from "../tests/acquisition-fixture";
import { useEarlyWords, wordsOf } from "./early-words";
import type { Transcript } from "./report-contract";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const said = (
  lines: readonly (readonly [string | null, string])[],
): Transcript => ({
  source_sha256: "a".repeat(64),
  revision: "words-r1",
  timebase_id: "words-t1",
  duration_ms: lines.length * 5_000,
  segments: lines.map(([speaker_id, text], index) => ({
    id: `s${index + 1}`,
    speaker_id,
    start_ms: index * 5_000,
    end_ms: index * 5_000 + 4_000,
    text,
  })),
});
const call = said([
  ["one", "How do new clients usually come in to you?"],
  ["two", "Mostly referrals, and some months are dry."],
]);

let root: Root;
let container: HTMLDivElement;
let looking: DocumentVisibilityState;
let answers: (() => Response)[];
const asked = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>();
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });

function Screen(props: {
  id?: string | null;
  enabled?: boolean;
  stage: string | null;
}) {
  const words = useEarlyWords(
    props.id === undefined ? submissionId : props.id,
    { enabled: props.enabled ?? true, stage: props.stage },
  );
  return words ? (
    <ol>
      {words.lines.map((line) => (
        <li key={line.id} data-voice={line.voice}>
          {line.text}
        </li>
      ))}
    </ol>
  ) : null;
}
/** The lines on the screen; null while it has no words. */
const lines = () => {
  const list = container.querySelector("ol");
  return list && [...list.children].map((line) => line.textContent);
};
const show = (props: Parameters<typeof Screen>[0]) =>
  act(async () => root.render(<Screen {...props} />));
const look = (state: DocumentVisibilityState) =>
  act(async () => {
    looking = state;
    document.dispatchEvent(new Event("visibilitychange"));
  });

beforeEach(() => {
  looking = "visible";
  answers = [];
  asked.mockReset();
  asked.mockImplementation(async () =>
    (answers.shift() ?? (() => json(call)))(),
  );
  vi.stubGlobal("fetch", asked);
  vi.spyOn(document, "visibilityState", "get").mockImplementation(
    () => looking,
  );
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("asks for the words once, when the listening step is over", async () => {
  for (const stage of [null, "C0", "C1", "C2"]) await show({ stage });
  expect(asked).not.toHaveBeenCalled();
  await show({ stage: "C4" });
  expect(asked).toHaveBeenCalledTimes(1);
  const [url, init] = asked.mock.calls[0];
  expect(url).toBe(
    `/v1/conversation/acquisition/submissions/${submissionId}/transcript?early=true`,
  );
  expect(init).toMatchObject({ credentials: "same-origin", cache: "no-store" });
  expect(lines()).toEqual([
    "How do new clients usually come in to you?",
    "Mostly referrals, and some months are dry.",
  ]);
  expect(
    [...container.querySelectorAll("li")].map((line) => line.dataset.voice),
  ).toEqual(["0", "1"]);
  // They are here: no later step asks again.
  await show({ stage: "C5" });
  await show({ stage: "C6" });
  expect(asked).toHaveBeenCalledTimes(1);
});

it("asks once more at each later step while the server has none, without a word about it", async () => {
  answers = [
    () => json({ detail: "The transcript will appear soon." }, 404),
    () => {
      throw new TypeError("Failed to fetch");
    },
  ];
  await show({ stage: "C3" });
  await show({ stage: "C3" });
  expect(asked).toHaveBeenCalledTimes(1);
  expect(lines()).toBeNull();
  await show({ stage: "C4" });
  expect(asked).toHaveBeenCalledTimes(2);
  expect(lines()).toBeNull();
  await show({ stage: "C5" });
  expect(asked).toHaveBeenCalledTimes(3);
  expect(lines()).toHaveLength(2);
});

it("never asks while the screen is hidden, and asks when it is looked at", async () => {
  looking = "hidden";
  await show({ stage: "C4" });
  expect(asked).not.toHaveBeenCalled();
  await look("visible");
  expect(asked).toHaveBeenCalledTimes(1);
  expect(lines()).toHaveLength(2);
});

it("asks nothing when it is off or has no call, and never shows one call's words on another", async () => {
  await show({ stage: "C4", enabled: false });
  await show({ stage: "C4", id: null });
  expect(asked).not.toHaveBeenCalled();
  await show({ stage: "C4" });
  expect(lines()).not.toBeNull();
  answers = [() => json({}, 404)];
  await show({ stage: "C4", id: "22222222-2222-4222-8222-222222222222" });
  expect(asked).toHaveBeenCalledTimes(2);
  expect(lines()).toBeNull();
});

it("keeps nothing on the device", async () => {
  const keep = vi.spyOn(Storage.prototype, "setItem");
  await show({ stage: "C4" });
  expect(lines()).not.toBeNull();
  expect(keep).not.toHaveBeenCalled();
});

it("reads an answer that is not a transcript as no words", async () => {
  answers = [() => json({ ...call, segments: [{ text: "no times" }] })];
  await show({ stage: "C4" });
  expect(lines()).toBeNull();
});

it("takes real lines worth reading, in call order, each once", () => {
  const { lines: read, voices } = wordsOf(
    said([
      ["one", "Haan. Haan haan haan haan haan haan."],
      ["one", "Right. So where would you like the revenue to be?  Per month."],
      ["two", "[Withheld for privacy]"],
      ["two", "You can reach me on 98 7654 3210 any day this week."],
      ["two", "I want to reach ten lakh, and I want it every month."],
      ["one", "so where would you like the revenue to be?"],
      ["one", "मेरी टीम मेरे बिना कॉल क्लोज़ नहीं कर पाती।"],
    ]),
  );
  expect(voices).toBe(2);
  expect(read.map(({ id, text }) => [id, text])).toEqual([
    ["s2:1", "So where would you like the revenue to be?"],
    ["s5:0", "I want to reach ten lakh, and I want it every month."],
    ["s7:0", "मेरी टीम मेरे बिना कॉल क्लोज़ नहीं कर पाती।"],
  ]);
});

it("breaks a long sentence at its commas only, word for word", () => {
  const text =
    "We cover weekly sessions, sales systems, hiring, team training, accountability, SOPs and the wider business strategy, so the whole engine improves together.";
  const read = wordsOf(said([["one", text]])).lines;
  expect(read.length).toBeGreaterThan(1);
  expect(read.map((line) => line.text).join(" ")).toBe(text);
});

it("reads the saved call's own transcript shape", () => {
  expect(wordsOf(transcript as Transcript).voices).toBeGreaterThan(0);
});
