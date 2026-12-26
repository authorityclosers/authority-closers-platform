// @vitest-environment happy-dom
import { beforeEach, expect, it } from "vitest";

import {
  DOOR_ATTRIBUTE,
  doorFirst,
  doorInitScript,
  openSignedOut,
  rememberDoor,
} from "./door-mark";

const root = document.documentElement;
const start = (path: string) => {
  window.history.replaceState(null, "", path);
  root.removeAttribute(DOOR_ATTRIBUTE);
  new Function(doorInitScript())();
  return root.hasAttribute(DOOR_ATTRIBUTE);
};

beforeEach(() => window.localStorage.clear());

it("opens a first visit on the sign-in page, from the first paint", () => {
  expect(start("/dashboard/")).toBe(true);
  expect(doorFirst()).toBe(true);
});

it("opens a device that was signed out there again, and one that is signed in never", () => {
  rememberDoor("out");
  expect(start("/leads")).toBe(true);
  rememberDoor("in");
  expect(start("/leads")).toBe(false);
  expect(doorFirst()).toBe(false);
});

it("leaves people signed in before this page existed on their own screens", () => {
  window.localStorage.setItem("sx.early.conversation", "1");
  expect(start("/")).toBe(false);
  expect(doorFirst()).toBe(false);
  window.localStorage.clear();
  window.localStorage.setItem("sx.last-access", "{}");
  expect(start("/")).toBe(false);
  expect(doorFirst()).toBe(false);
});

it("never covers the sample report, nor a call of their own to choose", () => {
  for (const path of ["/analysis/sample/", "/analysis/new", "/analysis/new/"]) {
    expect(start(path), path).toBe(false);
    expect(openSignedOut(path), path).toBe(true);
  }
  expect(openSignedOut("/analysis/calls")).toBe(false);
  expect(openSignedOut("/")).toBe(false);
});
