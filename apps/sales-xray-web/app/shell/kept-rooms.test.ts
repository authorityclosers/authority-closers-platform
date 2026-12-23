// @vitest-environment happy-dom
import { beforeEach, expect, it } from "vitest";

import { keepRoom, roomsInitScript } from "./kept-rooms";

const root = document.documentElement;
const room = () => root.style.getPropertyValue("--sx-room-recents");
const open = () => {
  root.removeAttribute("style");
  new Function(roomsInitScript())();
};

beforeEach(() => {
  window.localStorage.clear();
  root.removeAttribute("style");
});

it("gives a part the height it stood at last, before anything is drawn", () => {
  open();
  expect(room()).toBe("");
  keepRoom("recents", 251);
  expect(room()).toBe("251px");
  open();
  expect(room()).toBe("251px");
});

it("keeps no height a side panel cannot have", () => {
  keepRoom("recents", 0);
  keepRoom("recents", 4000);
  open();
  expect(room()).toBe("");
});

it("opens as usual where the kept sizes cannot be read", () => {
  for (const kept of ["{", "null", '{"recents":"tall"}', '{"a;b":90}']) {
    window.localStorage.setItem("sx:rooms", kept);
    expect(open).not.toThrow();
    expect(root.getAttribute("style") ?? "").toBe("");
  }
});
