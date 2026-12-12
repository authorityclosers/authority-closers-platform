// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const fake = vi.hoisted(() => ({ read: vi.fn() }));
vi.mock("../ask-dipak/coaching-client", () => ({ readTeam: fake.read }));

import { SellerPinned, skillLine } from "./seller-pinned";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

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
});

const skill = {
  question_id: "PB03",
  title: "Price objection",
  active: true,
  done_calls: 4,
  partly_calls: 1,
  not_done_calls: 1,
  no_opportunity_calls: 3,
};

// Dipak's call of 12 Dec 2026: the owner sees how each pinned skill went.
it("counts Yes against the calls it came up on; Didn't come up is no miss", () => {
  expect(skillLine(skill)).toBe("Yes on 4 of 6 calls · partly on 1");
  expect(
    skillLine({
      ...skill,
      done_calls: 0,
      partly_calls: 0,
      not_done_calls: 0,
    }),
  ).toBe("Hasn’t come up on a call yet");
});

it("shows only this seller's pinned skills, and nothing to a seller", async () => {
  fake.read.mockResolvedValue({
    max_active: 6,
    people: [
      {
        person_id: "p1",
        name: "Ravi",
        active: ["PB03"],
        missions: [
          skill,
          { ...skill, question_id: "X", title: "Old", active: false },
        ],
      },
    ],
  });
  await act(async () => root.render(<SellerPinned person="p1" />));
  expect(
    [...host.querySelectorAll("li strong")].map((e) => e.textContent),
  ).toEqual(["Price objection"]);
  fake.read.mockRejectedValue(new Error("403"));
  await act(async () => root.render(<SellerPinned key="p2" person="p2" />));
  expect(host.textContent).toBe("");
});
