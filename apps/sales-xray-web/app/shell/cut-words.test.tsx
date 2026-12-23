// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { cutWords, useCutWords } from "./cut-words";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

type Run = { words: HTMLElement; frames: Keyframe[]; ms: number } & Partial<
  Omit<Animation, "onfinish">
> & { onfinish?: () => void };

let host: HTMLDivElement;
let root: Root;
let runs: Run[];
let calm = false;
let pointer = true;

const LINE = { overflow: "hidden", whiteSpace: "nowrap" } as const;
const CUT = { ...LINE, textOverflow: "ellipsis" } as const;

function Page() {
  useCutWords();
  return (
    <table>
      <tbody>
        <tr>
          <td>
            <button type="button">
              <strong style={{ ...CUT, display: "block" }} data-wide="300">
                Dr. Anantha Padmanabhan Example
              </strong>
              <small style={{ ...CUT, display: "block" }} data-wide="160">
                Example Property Consultants
              </small>
            </button>
          </td>
          <td>
            <span style={{ ...CUT, display: "block" }} data-wide="100">
              Fits
            </span>
          </td>
          <td>
            <span style={{ ...LINE, display: "block" }} data-wide="240">
              Cut on purpose, not a word
            </span>
          </td>
        </tr>
      </tbody>
    </table>
  );
}

const at = (words: string) =>
  [...host.querySelectorAll<HTMLElement>("strong, small, span")].find(
    (one) => one.textContent === words,
  )!;

const point = (target: Element, more: Partial<PointerEventInit> = {}) =>
  act(async () => {
    target.dispatchEvent(
      new PointerEvent("pointerover", {
        bubbles: true,
        pointerType: "mouse",
        ...more,
      }),
    );
  });

beforeEach(async () => {
  vi.useFakeTimers();
  runs = [];
  calm = false;
  pointer = true;
  vi.stubGlobal("matchMedia", (query: string) => ({
    get matches() {
      return query.includes("hover") ? pointer : calm;
    },
  }));
  HTMLElement.prototype.animate = function (frames, options) {
    const run: Run = {
      words: this,
      frames: frames as Keyframe[],
      ms: (options as KeyframeAnimationOptions).duration as number,
      currentTime: 0,
      playbackRate: 1,
      cancel: vi.fn(),
      play: vi.fn(),
    };
    runs.push(run);
    return run as unknown as Animation;
  };
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(100);
  vi.spyOn(HTMLElement.prototype, "scrollWidth", "get").mockImplementation(
    function (this: HTMLElement) {
      return Number(this.dataset.wide ?? 100);
    },
  );
  await act(async () => root.render(<Page />));
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  delete (HTMLElement.prototype as { animate?: unknown }).animate;
});

it("slides everything cut in a cell to its end once the pointer rests there", async () => {
  const name = at("Dr. Anantha Padmanabhan Example");
  await point(name);
  expect(runs).toHaveLength(0);
  await act(async () => vi.advanceTimersByTime(350));
  // The name and the place under it, on one clock, each as far as its own end.
  expect(runs.map((run) => run.words.tagName)).toEqual(["STRONG", "SMALL"]);
  expect(runs.map((run) => run.frames.at(-1)?.textIndent)).toEqual([
    "-200px",
    "-60px",
  ]);
  expect(new Set(runs.map((run) => run.ms)).size).toBe(1);
  // No "…" on the way, and it is back once the words are.
  expect(name.style.textOverflow).toBe("clip");
  runs.forEach((run) => (run.currentTime = 2000));
  await point(at("Fits"));
  expect(runs[0].play).toHaveBeenCalledOnce();
  expect(runs[0].playbackRate).toBeLessThan(-1);
  runs[0].onfinish?.();
  expect(runs[0].cancel).toHaveBeenCalledOnce();
  expect(name.style.textOverflow).toBe("");
});

it("leaves words that fit, boxes cut on purpose, a passing pointer and a drag", async () => {
  await point(at("Fits"));
  await act(async () => vi.advanceTimersByTime(1000));
  await point(at("Cut on purpose, not a word"));
  await act(async () => vi.advanceTimersByTime(1000));
  await point(at("Example Property Consultants"), { buttons: 1 });
  await act(async () => vi.advanceTimersByTime(1000));
  await point(at("Example Property Consultants"));
  await act(async () => vi.advanceTimersByTime(200));
  await point(at("Fits"));
  await act(async () => vi.advanceTimersByTime(1000));
  await point(at("Example Property Consultants"), { pointerType: "touch" });
  await act(async () => vi.advanceTimersByTime(1000));
  expect(runs).toHaveLength(0);
});

it("shows the end at once to someone who asked for less movement", async () => {
  calm = true;
  await point(at("Example Property Consultants"));
  await act(async () => vi.advanceTimersByTime(350));
  expect(runs.map((run) => run.ms)).toEqual([0, 0]);
  await point(at("Fits"));
  expect(runs[0].cancel).toHaveBeenCalledOnce();
  expect(runs[0].play).not.toHaveBeenCalled();
});

it("counts words a list ends softly itself, and never a row of boxes", () => {
  const cell = document.createElement("td");
  cell.innerHTML = `<span id="soft" data-wide="180" style="display:block;white-space:nowrap;--cut-end:soft">Webinar<i style="position:absolute;display:block">, change source</i></span>
    <span data-wide="180" style="display:flex;white-space:nowrap;text-overflow:ellipsis">Row</span>
    <span data-wide="180" style="display:block;white-space:nowrap;text-overflow:ellipsis"><b style="display:inline-block">Box</b></span>`;
  host.append(cell);
  expect(cutWords(cell).map(({ words }) => words.id)).toEqual(["soft"]);
});
