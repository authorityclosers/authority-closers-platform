import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { CombinedCheckin } from "./combined-checkin";

const fake = vi.hoisted(() => ({
  read: vi.fn(),
  write: vi.fn(),
  notify: vi.fn(),
}));
vi.mock("./coaching-client", () => ({
  readCheck: fake.read,
  answerPractice: fake.write,
}));
vi.mock("../notice-center", () => ({ notify: fake.notify }));
(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root;
let host: HTMLDivElement;
beforeEach(() => {
  fake.read.mockReset().mockResolvedValue({
    missions: [
      {
        question_id: "PG01",
        title: "Ask deeper questions",
        mission: "Ask one connected question",
        answer: null,
      },
    ],
  });
  fake.write.mockReset().mockResolvedValue({});
  fake.notify.mockClear();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});
async function show() {
  await act(async () =>
    root.render(<CombinedCheckin callId="fictional-call" />),
  );
}
async function click(label: string) {
  const button = Array.from(host.querySelectorAll("button")).find(
    (item) => item.textContent === label,
  )!;
  await act(async () => button.click());
}

it("saves all selected answers together for the same call; only an explicit choice is sent", async () => {
  await show();
  expect(fake.write).not.toHaveBeenCalled();
  await click("Didn’t come up");
  await click("Save");
  expect(fake.write).toHaveBeenCalledExactlyOnceWith("fictional-call", {
    PG01: "no_opportunity",
  });
  expect(host.querySelector("section")).toBeNull();
});

// Dipak's call of 12 Dec 2026: "Did you handle the price objection the Dipak way?"
it("asks Dipak's question on each pinned skill", async () => {
  await show();
  expect(host.querySelector("legend")?.textContent).toBe(
    "Ask deeper questions",
  );
  expect(host.textContent).toContain(
    "Did you handle these the Dipak way on this call?",
  );
  expect(host.querySelector("h3")?.textContent).toBe("Your pinned skills");
});

it("Skip does not record a negative answer", async () => {
  await show();
  await click("Skip");
  expect(fake.write).not.toHaveBeenCalled();
  expect(host.querySelector("section")).toBeNull();
});

it("keeps answers for retry when the request fails and does not duplicate in-flight saves", async () => {
  let reject: (error: Error) => void = () => {};
  fake.write.mockReturnValue(
    new Promise((_resolve, no) => {
      reject = no;
    }),
  );
  await show();
  await click("Partly");
  const save = Array.from(host.querySelectorAll("button")).find(
    (button) => button.textContent === "Save",
  )!;
  await act(async () => {
    save.click();
    save.click();
  });
  expect(fake.write).toHaveBeenCalledOnce();
  await act(async () => reject(new Error("offline")));
  expect(host.querySelector('[aria-pressed="true"]')?.textContent).toBe(
    "Partly",
  );
  expect(fake.notify).toHaveBeenCalledOnce();
  fake.write.mockResolvedValue({});
  await click("Save");
  expect(fake.write).toHaveBeenLastCalledWith("fictional-call", {
    PG01: "partly",
  });
});
