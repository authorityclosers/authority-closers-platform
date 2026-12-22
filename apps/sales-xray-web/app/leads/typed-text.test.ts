// @vitest-environment happy-dom
import { beforeEach, expect, it } from "vitest";

import { recordRecent } from "../shell/calm/recents";
import { keepAnswerState, readAnswerState } from "./after-call-draft";
import { keepDraft, readDraft } from "./drafts";
import { claimTyped, forgetTyped } from "./typed-text";

const ME = "tenant-1:person-1";
const type = () => {
  keepDraft("quick-add:name", "Fictional Meera");
  keepDraft("note:lead-1", "Asked for the fee sheet");
  recordRecent("/leads/lead-1", "Fictional Meera", "lead");
  keepAnswerState(ME, { key: "lead-1:log", leadId: "lead-1" }, { note: "Hi" });
};
const left = () => [
  readDraft("quick-add:name"),
  readDraft("note:lead-1"),
  localStorage.getItem("sx.recents"),
  readAnswerState(ME, "lead-1:log"),
];

beforeEach(() => localStorage.clear());

it("forgets what was typed and opened here at log out, and nothing else", () => {
  localStorage.setItem("sales-xray:theme", "light");
  localStorage.setItem("sx-writes:v1", "[]");
  type();
  forgetTyped();
  expect(left()).toEqual(["", "", null, null]);
  expect(localStorage.getItem("sales-xray:theme")).toBe("light");
  expect(localStorage.getItem("sx-writes:v1")).toBe("[]");
});

it("keeps it for the same person, and never shows it to another", () => {
  claimTyped("person-1");
  type();
  claimTyped("person-1");
  expect(left()[0]).toBe("Fictional Meera");
  claimTyped("person-2");
  expect(left()).toEqual(["", "", null, null]);
  claimTyped(null);
  expect(localStorage.getItem("sx:typed-by")).toBe("person-2");
});
