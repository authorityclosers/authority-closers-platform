import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import {
  AcquisitionFileStage,
  type AcquisitionFileStageProps,
} from "./acquisition-file-stage";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const first = new File([new Uint8Array(1024)], "Discovery call.m4a", {
  type: "audio/mp4",
  lastModified: 1,
});
const second = new File([new Uint8Array(512)], "Follow-up call.wav", {
  type: "audio/wav",
  lastModified: 2,
});
const third = new File([new Uint8Array(256)], "Closing call.mp3", {
  type: "audio/mpeg",
  lastModified: 3,
});

let host: HTMLDivElement;
let root: Root;
let callbacks: Pick<
  AcquisitionFileStageProps,
  "onSelect" | "onRemove" | "onClear" | "onAddFiles"
>;

beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  callbacks = {
    onSelect: vi.fn(),
    onRemove: vi.fn(),
    onClear: vi.fn(),
    onAddFiles: vi.fn(),
  };
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.restoreAllMocks();
});

async function renderStage(props: Partial<AcquisitionFileStageProps> = {}) {
  await act(async () =>
    root.render(
      <AcquisitionFileStage
        files={[]}
        selectedFile={null}
        maxBytes={100_000_000}
        maxMinutes={60}
        disabled={false}
        {...callbacks}
        {...props}
      />,
    ),
  );
}

it("turns Choose a file off and says why when no file can be analysed", async () => {
  // Redmi QA on the owner's production build, 13 Nov 2026: with the minutes
  // used up, Choose a file stayed on and a corner card covered it.
  await renderStage({
    blocked:
      "Analysis minutes used up. Ask your workspace owner for more minutes.",
  });
  const browse = [...host.querySelectorAll("button")].find(
    (button) => button.textContent === "Choose a file",
  );
  expect(browse?.disabled).toBe(true);
  expect(host.querySelector('[role="status"]')?.textContent).toBe(
    "Analysis minutes used up. Ask your workspace owner for more minutes.",
  );
  await renderStage({ blocked: null });
  expect(
    [...host.querySelectorAll("button")].find(
      (button) => button.textContent === "Choose a file",
    )?.disabled,
  ).toBe(false);
  expect(host.querySelector('[role="status"]')).toBeNull();
});

it("offers accessible local browse and only supplied file limits", async () => {
  await renderStage();
  expect(host.textContent).toContain("Drop your call recording here");
  expect(host.textContent).toContain("Up to 100 MB · 60 min per call");
  expect(host.textContent).toContain("Choose a file");
  const input = host.querySelector<HTMLInputElement>('input[type="file"]')!;
  const click = vi.spyOn(input, "click").mockImplementation(() => {});
  await act(async () =>
    host.querySelector<HTMLButtonElement>("button")!.click(),
  );
  expect(click).toHaveBeenCalledOnce();
  expect(input.multiple).toBe(true);
});

it("has a phone's words for a phone, and never says click (ph2-30)", async () => {
  await renderStage();
  // CSS shows one of the two lines: a phone reads what a tap does.
  expect(host.querySelector("strong")?.textContent).toBe(
    "Drop your call recording hereAdd your call recording",
  );
  expect(host.textContent).not.toMatch(/click/i);
  await renderStage({ files: [first] });
  expect(host.textContent).toContain("Add another recording");
  expect(host.textContent).not.toMatch(/click/i);
});

it.each([
  "amr",
  "awb",
  "aac",
  "3ga",
  "webm",
  "opus",
  "mp4",
  "mov",
  "m4b",
  "3gp",
  "mkv",
  "mka",
  "aiff",
  "aif",
  "wma",
  "asf",
  "wmv",
  "caf",
])(
  "keeps a phone %s file selectable even without a browser MIME type",
  async (extension) => {
    const phone = new File(["fictional"], `Phone call.${extension}`);
    await renderStage({ files: [phone], selectedFile: null });
    const select = host.querySelector<HTMLButtonElement>("li button")!;
    expect(select.disabled).toBe(false);
    expect(host.textContent).not.toContain("Unsupported");
    await act(async () => select.click());
    expect(callbacks.onSelect).toHaveBeenCalledWith(phone);
  },
);

it("shows one chosen call by its name and size, with one cross to remove it", async () => {
  await renderStage({ files: [first], selectedFile: first });
  const rows = host.querySelectorAll('ul[aria-label="Added audio files"] li');
  expect(rows).toHaveLength(1);
  expect(rows[0]?.textContent).toContain("Discovery call.m4a");
  // Its length is said once it is measured, never guessed.
  expect(host.querySelector("small")?.textContent).toBe("2 KB");
  // One call has nothing to count, choose between or clear.
  expect(host.textContent).not.toMatch(/added|Selected|Clear all|Ready/);
  await act(async () =>
    host
      .querySelector<HTMLButtonElement>(
        'button[aria-label="Remove Discovery call.m4a"]',
      )!
      .click(),
  );
  expect(callbacks.onRemove).toHaveBeenCalledWith(first);
});

it("shows several calls as one row of names: tap one to send it first, remove one, or clear all", async () => {
  await renderStage({ files: [first, second, third], selectedFile: first });
  const rows = host.querySelectorAll('ul[aria-label="Added audio files"] li');
  // Every name is in the row, which slides: no pages to turn.
  expect(rows).toHaveLength(3);
  expect(rows[0]?.getAttribute("data-selected")).toBe("true");
  expect(rows[0]?.querySelector("button")?.getAttribute("aria-pressed")).toBe(
    "true",
  );
  await act(async () =>
    rows[1]?.querySelector<HTMLButtonElement>("button")?.click(),
  );
  expect(callbacks.onSelect).toHaveBeenCalledWith(second);
  await act(async () =>
    host
      .querySelector<HTMLButtonElement>(
        'button[aria-label="Remove Closing call.mp3"]',
      )!
      .click(),
  );
  expect(callbacks.onRemove).toHaveBeenCalledWith(third);
  await act(async () =>
    [...host.querySelectorAll<HTMLButtonElement>("button")]
      .find((button) => button.textContent === "Clear all")!
      .click(),
  );
  expect(callbacks.onClear).toHaveBeenCalledOnce();
});

it("asks which call goes first when none is chosen", async () => {
  await renderStage({ files: [first, second], selectedFile: null });
  expect(host.querySelector("small")?.textContent).toBe(
    "Choose which one goes first",
  );
});

it("says why a call can't be sent, in the limit's own megabytes", async () => {
  const large = new File(["1"], "Long call.wav", { type: "audio/wav" });
  Object.defineProperty(large, "size", { value: 104_000_000 });
  await renderStage({ files: [large], selectedFile: large });
  expect(host.querySelector("small")?.textContent).toBe(
    "104.0 MB · Over size limit",
  );
});

it("puts the call's own choices under its voice, and nothing before there is a call", async () => {
  await renderStage({ children: <p id="choices">Report language</p> });
  expect(host.querySelector("#choices")).toBeNull();
  await renderStage({
    files: [first],
    selectedFile: first,
    children: <p id="choices">Report language</p>,
  });
  const voice = host.querySelector('[role="img"]')!;
  const under = host.querySelector("#choices")!;
  expect(
    voice.compareDocumentPosition(under) & Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
});

it("forwards dropped files locally without an upload or analysis action", async () => {
  await renderStage();
  const drop = new Event("drop", { bubbles: true, cancelable: true });
  Object.defineProperty(drop, "dataTransfer", {
    value: { files: [first, second] },
  });
  await act(async () =>
    host.querySelector('[role="group"]')!.dispatchEvent(drop),
  );
  expect(drop.defaultPrevented).toBe(true);
  expect(callbacks.onAddFiles).toHaveBeenCalledWith([first, second]);
  expect(host.textContent).not.toContain("Processing");
});

it("disables browse, selection, removal and drop during an active action", async () => {
  await renderStage({
    files: [first, second],
    selectedFile: first,
    disabled: true,
  });
  expect(
    [...host.querySelectorAll<HTMLButtonElement>("button")].filter(
      (button) => !button.disabled,
    ),
  ).toHaveLength(0);
  const drop = new Event("drop", { bubbles: true, cancelable: true });
  Object.defineProperty(drop, "dataTransfer", { value: { files: [third] } });
  await act(async () =>
    host.querySelector('[role="group"]')!.dispatchEvent(drop),
  );
  expect(callbacks.onAddFiles).not.toHaveBeenCalled();
});

it("keeps one voice on screen: humming before there is a call, then the chosen call's", async () => {
  await renderStage();
  const voice = () => host.querySelectorAll('[role="img"]');
  expect(voice()).toHaveLength(1);
  const before = voice()[0]!;
  expect(before.getAttribute("data-phase")).toBe("picked");
  expect(before.getAttribute("aria-label")).toBe(
    "Waiting for a call recording",
  );
  await renderStage({ files: [first], selectedFile: first });
  expect(voice()).toHaveLength(1);
  expect(voice()[0]?.getAttribute("data-phase")).toBe("picked");
  expect(voice()[0]?.getAttribute("aria-label")).toBe("Your call's voice");
  // The same picture, not a new one: it never flashes as a call is chosen.
  expect(voice()[0]).toBe(before);
  // It rests only when nothing can be added.
  await renderStage({ blocked: "Analysis minutes used up." });
  expect(voice()[0]?.getAttribute("data-phase")).toBe("rest");
});
