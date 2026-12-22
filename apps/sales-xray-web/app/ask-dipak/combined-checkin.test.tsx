import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { CombinedCheckin, SURE_AT } from "./combined-checkin";

const fake = vi.hoisted(() => ({
  read: vi.fn(),
  write: vi.fn(),
  growth: vi.fn(),
  setActive: vi.fn(),
  notify: vi.fn(),
}));
vi.mock("./coaching-client", () => ({
  readCheck: fake.read,
  answerPractice: fake.write,
  readGrowth: fake.growth,
  setActive: fake.setActive,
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
  fake.setActive.mockReset().mockResolvedValue({});
  fake.growth.mockReset().mockResolvedValue({
    missions: [
      {
        question_id: "PG01",
        done_calls: 4,
        partly_calls: 1,
        not_done_calls: 1,
      },
    ],
  });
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

const chosen = () =>
  [...host.querySelectorAll('[aria-pressed="true"]')].map(
    (item) => item.textContent,
  );

it("saves one tap at once and shows the count it changed", async () => {
  await show();
  expect(fake.write).not.toHaveBeenCalled();
  await click("Yes");
  expect(fake.write).toHaveBeenCalledExactlyOnceWith("fictional-call", {
    PG01: "yes",
  });
  expect(chosen()).toEqual(["Yes"]);
  expect(host.querySelector('[role="status"]')?.textContent).toBe(
    "Yes on 4 of 6 calls",
  );
  // Nothing else to press: no Save, and no offer to unpin yet.
  expect(host.textContent).not.toContain("Save");
  expect(host.textContent).not.toContain("Unpin");
  // The same answer again sends nothing.
  await click("Yes");
  expect(fake.write).toHaveBeenCalledOnce();
});

it("keeps all four answers, the two big ones first", async () => {
  await show();
  const labels = [...host.querySelectorAll("fieldset button")].map(
    (item) => item.textContent,
  );
  expect(labels).toEqual(["Yes", "Not yet", "Partly", "Didn’t come up"]);
  await click("Didn’t come up");
  expect(fake.write).toHaveBeenCalledExactlyOnceWith("fictional-call", {
    PG01: "no_opportunity",
  });
});

// Dipak's call of 12 Dec 2026: "Did you handle the price objection the Dipak way?"
it("asks Dipak's question on each pinned skill", async () => {
  await show();
  expect(host.querySelector("legend")?.textContent).toBe(
    "Ask deeper questions",
  );
  expect(host.textContent).toContain(
    "Did you do it the Dipak way on this call?",
  );
  expect(host.querySelector("h3")?.textContent).toBe("Pinned skills");
});

it("offers to unpin a skill the seller has, and unpins it only on that tap", async () => {
  const counted = (done_calls: number, not_done_calls: number) =>
    fake.growth.mockResolvedValue({
      missions: [{ question_id: "PG01", done_calls, not_done_calls }],
    });
  // Often a Yes, but as often not: no offer yet.
  counted(SURE_AT, SURE_AT);
  await show();
  await click("Partly");
  expect(host.textContent).not.toContain("Unpin");
  counted(SURE_AT, 1);
  await click("Yes");
  expect(host.textContent).toContain("Yes on 5 of 6 calls");
  expect(fake.setActive).not.toHaveBeenCalled();
  await click("Sure of it? Unpin");
  expect(fake.setActive).toHaveBeenCalledExactlyOnceWith("PG01", false);
  expect(host.textContent).toContain("Unpinned");
});

it("shows no count for a skill that never came up", async () => {
  fake.growth.mockResolvedValue({
    missions: [{ question_id: "PG01", done_calls: 0, not_done_calls: 0 }],
  });
  await show();
  await click("Didn’t come up");
  expect(host.querySelector('[role="status"]')).toBeNull();
});

it("Skip does not record a negative answer", async () => {
  await show();
  await click("Skip");
  expect(fake.write).not.toHaveBeenCalled();
  expect(host.querySelector("section")).toBeNull();
});

it("takes the answer back when it could not be saved, and offers it again", async () => {
  let reject: (error: Error) => void = () => {};
  fake.write.mockReturnValue(
    new Promise((_resolve, no) => {
      reject = no;
    }),
  );
  await show();
  const partly = [...host.querySelectorAll("button")].find(
    (button) => button.textContent === "Partly",
  )!;
  await act(async () => {
    partly.click();
    partly.click();
  });
  expect(fake.write).toHaveBeenCalledOnce();
  await act(async () => reject(new Error("offline")));
  expect(chosen()).toEqual([]);
  expect(fake.notify).toHaveBeenCalledOnce();
  fake.write.mockResolvedValue({});
  await act(async () => fake.notify.mock.calls[0][0].action.run());
  expect(fake.write).toHaveBeenLastCalledWith("fictional-call", {
    PG01: "partly",
  });
  expect(chosen()).toEqual(["Partly"]);
});

it("keeps the answer when only the count can't be read", async () => {
  fake.growth.mockRejectedValue(new Error("offline"));
  await show();
  await click("Yes");
  expect(chosen()).toEqual(["Yes"]);
  expect(fake.notify).not.toHaveBeenCalled();
  expect(host.querySelector('[role="status"]')).toBeNull();
});
