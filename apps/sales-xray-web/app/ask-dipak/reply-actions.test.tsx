import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { LISTEN_ON, ReplyActions, REPLY_ACTIONS } from "./reply-actions";
import { resetBackCloseForTests } from "../ui/back-close";

const { growth, activate, saveMission, go, notify } = vi.hoisted(() => ({
  growth: vi.fn(),
  activate: vi.fn(),
  saveMission: vi.fn(),
  go: vi.fn(),
  notify: vi.fn(),
}));
vi.mock("./coaching-client", () => ({
  readGrowth: growth,
  setActive: activate,
}));
vi.mock("./progress", () => ({ setItem: saveMission }));
vi.mock("./nav", () => ({ go }));
vi.mock("../notice-center", () => ({ notify }));
(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root;
let host: HTMLDivElement;
const ask = vi.fn();
const end = vi.fn();
const save = vi.fn();
const message = {
  id: "answer",
  role: "assistant" as const,
  text: "Exact approved answer",
  lesson_id: "PB03",
  language: "en" as const,
};
beforeEach(() => {
  vi.clearAllMocks();
  resetBackCloseForTests();
  growth.mockResolvedValue({ active: [] });
  activate.mockResolvedValue({ active: ["PB03"] });
  saveMission.mockResolvedValue(true);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  vi.stubGlobal("matchMedia", () => ({
    matches: false,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }));
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  resetBackCloseForTests();
  vi.unstubAllGlobals();
});
const button = (text: string) =>
  [...host.querySelectorAll("button")].find(
    (b) => b.textContent?.trim() === text,
  )!;
const mount = async () => {
  await act(async () =>
    root.render(
      <ReplyActions
        message={message}
        active
        busy={false}
        onAsk={ask}
        onEnd={end}
        onSave={save}
      />,
    ),
  );
};
const more = async () => {
  await act(async () =>
    host
      .querySelector<HTMLButtonElement>('[aria-label="More answer actions"]')!
      .click(),
  );
};
it.each(REPLY_ACTIONS.map(([label], index) => [label, index] as const))(
  "performs the %s action",
  async (label, index) => {
    await mount();
    await more();
    await act(async () =>
      [...host.querySelectorAll("button")]
        .find((b) => b.textContent?.trim() === label)!
        .click(),
    );
    if ([1, 3, 5].includes(index))
      expect(go).toHaveBeenCalledWith({ kind: "lesson", id: "PB03" });
    else if (index === 6) expect(end).toHaveBeenCalledOnce();
    else
      expect(ask).toHaveBeenCalledWith(
        index === 4
          ? "Practise this with me. Play a fictional buyer, one turn at a time."
          : label,
      );
  },
);
it("waits for the saved mission before pinning and keeps retries available on failure", async () => {
  let complete!: (ok: boolean) => void;
  saveMission.mockImplementationOnce(
    () =>
      new Promise<boolean>((resolve) => {
        complete = resolve;
      }),
  );
  await mount();
  await act(async () => button("Pin mission").click());
  expect(activate).not.toHaveBeenCalled();
  expect(button("Pin mission").disabled).toBe(true);
  await act(async () => complete(true));
  expect(saveMission).toHaveBeenCalledWith("PB03", "mission", true);
  expect(activate).toHaveBeenCalledWith("PB03", true);
  expect(button("Pinned").disabled).toBe(true);
});
it("does not activate a mission after its save fails", async () => {
  saveMission.mockResolvedValue(false);
  await mount();
  await act(async () => button("Pin mission").click());
  expect(activate).not.toHaveBeenCalled();
  expect(button("Pin mission").disabled).toBe(false);
  expect(notify).toHaveBeenCalledWith(
    expect.objectContaining({ title: "Couldn’t pin this mission" }),
  );
});
it("keeps Listen off until Dipak's own voice is in, and never autoplays", async () => {
  const speak = vi.fn();
  vi.stubGlobal("speechSynthesis", { speak, cancel: vi.fn() });
  await mount();
  expect(LISTEN_ON).toBe(false);
  expect(button("Listen")).toBeUndefined();
  expect(speak).not.toHaveBeenCalled();
});

it("uses shared growth on mount and updates every reply after pinning", async () => {
  const changed = vi.fn();
  await act(async () =>
    root.render(
      <ReplyActions
        message={message}
        active
        busy={false}
        activeLessons={[]}
        onGrowthChange={changed}
      />,
    ),
  );
  expect(growth).not.toHaveBeenCalled();
  await act(async () => button("Pin mission").click());
  expect(growth).toHaveBeenCalledOnce();
  expect(changed).toHaveBeenLastCalledWith({ active: ["PB03"] });
  await act(async () =>
    root.render(
      <ReplyActions
        message={{ ...message, id: "other-answer" }}
        active
        busy={false}
        activeLessons={["PB03"]}
        onGrowthChange={changed}
      />,
    ),
  );
  expect(button("Pinned").disabled).toBe(true);
  expect(growth).toHaveBeenCalledOnce();
});
