// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { normalizeTranscription } from "./one-pass-data";
import { TranscriptionSwitch } from "./one-pass-transcription";

const { refresh } = vi.hoisted(() => ({ refresh: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const LABEL = "Hear long phone calls at half price (report stays fast)";
const NOTE =
  "Calls someone adds by hand and short calls stay on the normal, fast tier.";
const LUNA = "One pass and report on OpenAI GPT-6 Luna, at normal speed";
const ALL_FLEX = "Hear and write up phone calls at half price";
const REVISIONS = { luna: 21, luna_listening_flex: 22, luna_flex: 23 };

type Choice = keyof typeof REVISIONS;

/** One choice as the server describes it once it is saved and sealed. */
const sealed = (name: Choice) => ({
  model: "gemini-3.1-flash-lite",
  profile_id: name,
  configuration_sha256: String(REVISIONS[name]).repeat(32),
  saved_revision: REVISIONS[name] as number | null,
  approved: true,
});

/** The server's answer with every Luna choice saved and sealed and one of them in use. */
function answer(active: Choice, changes: Record<string, unknown> = {}) {
  const steps = {
    luna: [],
    luna_listening_flex: ["asr"],
    luna_flex: ["asr", "coaching", "facts"],
  }[active];
  return {
    latest_revision: 23,
    active: {
      revision: REVISIONS[active],
      configuration_sha256: "a".repeat(64),
      transcription: { provider: "gemini", model: "gemini-3.1-flash-lite" },
      flex: steps.length > 0,
      flex_tasks: steps,
      one_pass: true,
      openai: true,
    },
    luna: sealed("luna"),
    luna_listening_flex: sealed("luna_listening_flex"),
    luna_flex: sealed("luna_flex"),
    classic_revision: 1,
    confirm: "one_pass",
    openai_confirm: "openai_dpa_signed",
    ...changes,
  };
}

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.restoreAllMocks();
});

const draw = (raw: unknown) =>
  act(async () =>
    root.render(<TranscriptionSwitch view={normalizeTranscription(raw)} />),
  );
const line = (label: string) =>
  [...host.querySelectorAll("strong")].find(
    (item) => item.textContent === label,
  )!.parentElement!;
const buttons = (within: Element) => [...within.querySelectorAll("button")];
const button = (within: Element, text: string) =>
  buttons(within).find((item) => item.textContent === text)!;
const type = (input: HTMLInputElement, value: string) =>
  act(async () => {
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
const answered = () =>
  vi
    .spyOn(globalThis, "fetch")
    .mockImplementation(async () => new Response("{}", { status: 200 }));

it("prepares the choice that only hears at half price, and says who it leaves alone", async () => {
  const sent = answered();
  const fresh = {
    ...sealed("luna_listening_flex"),
    saved_revision: null,
    approved: false,
  };
  await draw(answer("luna", { luna_listening_flex: fresh }));
  expect(line(LABEL).textContent).toContain(NOTE);
  expect(line(LUNA).textContent).toContain("In use.");
  await act(async () => button(line(LABEL), "Prepare").click());
  const [path, init] = sent.mock.calls[0];
  expect(path).toBe("/v1/admin/analysis-pipeline/transcription/prepare");
  expect(JSON.parse(String(init?.body))).toEqual({
    tier: "luna_listening_flex",
  });
});

it("takes the owner's typed word and reason to go to it", async () => {
  const sent = answered();
  await draw(answer("luna"));
  await act(async () => button(line(LABEL), "Switch to this").click());
  expect(sent).not.toHaveBeenCalled();
  const [reason, word] = host.querySelectorAll("input");
  // OpenAI is in use already, so its agreement word is not asked again.
  expect(host.querySelector("form")!.textContent).toContain(
    "Type one_pass to confirm",
  );
  await type(reason, "A made-up reason for this test");
  expect(button(host, "Switch").disabled).toBe(true);
  await type(word, "one_pass");
  expect(button(host, "Switch").disabled).toBe(false);
  await act(async () => button(host, "Switch").click());
  const [path, init] = sent.mock.calls[0];
  expect(path).toBe("/v1/admin/conversation/providers/activate");
  expect(JSON.parse(String(init?.body))).toEqual({
    expected_revision: 23,
    target_revision: 22,
    confirm: "one_pass",
    reason: "A made-up reason for this test",
  });
});

it("goes back to standard in one click, but not on to every step on Flex", async () => {
  const sent = answered();
  await draw(answer("luna_listening_flex"));
  expect(line(LABEL).textContent).toContain("In use.");
  // The report would start to wait too: that is the owner's to say.
  expect(buttons(line(ALL_FLEX)).map((item) => item.textContent)).toEqual([
    "Switch to this",
  ]);
  await act(async () => button(line(LUNA), "Switch back to this").click());
  expect(JSON.parse(String(sent.mock.calls[0][1]?.body))).toEqual({
    expected_revision: 23,
    target_revision: 21,
  });
});

it("reads a server that does not name the steps yet as a whole Flex choice", async () => {
  const old = answer("luna_flex");
  delete (old.active as Partial<typeof old.active>).flex_tasks;
  await draw(old);
  for (const label of [LUNA, LABEL])
    expect(buttons(line(label)).map((item) => item.textContent)).toEqual([
      "Switch back to this",
    ]);
});
