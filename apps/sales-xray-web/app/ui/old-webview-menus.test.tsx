import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { RecentCallItem } from "../shell/recent-call-item";
import { Picker } from "./picker";

/* A WebView from before Chrome 114 has no popovers: no showPopover, and
   :popover-open is not a selector it knows. */

vi.mock("next/link", () => ({
  default: (props: React.AnchorHTMLAttributes<HTMLAnchorElement>) => (
    <a {...props} />
  ),
}));
(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let host: HTMLDivElement;

beforeEach(() => {
  expect("showPopover" in HTMLElement.prototype).toBe(false);
  vi.stubGlobal("CSS", {
    ...CSS,
    supports: (what: string) => !what.includes(":popover-open"),
  });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  document.querySelectorAll("dialog").forEach((dialog) => dialog.remove());
  vi.unstubAllGlobals();
});

const options = [
  { key: "all", label: "All chats" },
  { key: "mine", label: "My chats" },
];
const list = () => document.querySelector<HTMLElement>('[role="listbox"]');
const press = (target: Element) =>
  act(async () => {
    target.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    (target as HTMLElement).click();
  });

it("a floating list opens over the page, takes a tap and closes", async () => {
  const onChange = vi.fn();
  await act(async () =>
    root.render(
      <Picker
        mode="cell"
        title="Whose chats"
        value="all"
        options={options}
        onChange={onChange}
      />,
    ),
  );
  const button = host.querySelector("button")!;
  await press(button);
  // Not inside its own row, where the rows after it paint over it.
  expect(host.contains(list())).toBe(false);
  const floating = list()!.parentElement!;
  expect(floating.parentElement).toBe(document.body);
  expect(Number(floating.style.zIndex)).toBeGreaterThan(1100);

  await press(document.querySelectorAll('[role="option"]')[1]);
  expect(onChange).toHaveBeenCalledWith("mine");
  expect(list()).toBeNull();

  await press(button);
  expect(list()).not.toBeNull();
  await press(document.body);
  expect(list()).toBeNull();
});

it("inside a sheet the list stays in the sheet, which is over the page", async () => {
  const sheet = document.createElement("dialog");
  document.body.append(sheet);
  sheet.append(host);
  await act(async () =>
    root.render(
      <Picker
        mode="cell"
        defaultOpen
        title="Stage"
        value="all"
        options={options}
        onChange={vi.fn()}
      />,
    ),
  );
  expect(host.contains(list())).toBe(false);
  expect(list()!.parentElement!.parentElement).toBe(sheet);
});

it("a call's menu opens over the rows, answers and closes", async () => {
  await act(async () =>
    root.render(
      <RecentCallItem
        call={{
          id: "4f0c2a77-1b53-4c55-8d11-9f3a2b6e7c10",
          name: "Fictional call",
          date: "Sep 29, 2026",
        }}
        href="/analysis/calls/4f0c2a77-1b53-4c55-8d11-9f3a2b6e7c10"
        onChange={vi.fn()}
      />,
    ),
  );
  const menu = () => document.querySelector<HTMLElement>('[role="menu"]');
  const more = host.querySelector("button")!;
  await press(more);
  expect(menu()!.parentElement).toBe(document.body);
  expect(Number(menu()!.style.zIndex)).toBeGreaterThan(1100);
  // A tap inside it is not a tap elsewhere.
  const remove = [...menu()!.querySelectorAll("button")].find(
    (item) => item.textContent === "Delete…",
  )!;
  await press(remove);
  expect(menu()!.textContent).toContain("Delete this call and its report?");
  await press(document.body);
  expect(menu()).toBeNull();
});
