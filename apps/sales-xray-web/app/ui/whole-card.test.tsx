// @vitest-environment happy-dom
import Link from "next/link";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { isPassedCardClick, wholeCard } from "./whole-card";

vi.mock("next/link", () => ({
  default: ({
    href,
    ...props
  }: React.AnchorHTMLAttributes<HTMLAnchorElement>) => (
    <a {...props} href={href} />
  ),
}));

// IA-fix (11 Dec 2026): a card that looks clickable opens on any click on its
// own area, exactly as its main link or button would; its other controls keep
// their own clicks.
(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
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
  window.getSelection()?.removeAllRanges();
});

/** Every click that reaches the card's main link, with its keys. */
function follow(link: HTMLAnchorElement) {
  const seen: { href: string; ctrl: boolean; passed: boolean }[] = [];
  link.addEventListener("click", (event) => {
    event.preventDefault();
    seen.push({
      href: link.getAttribute("href")!,
      ctrl: event.ctrlKey,
      passed: isPassedCardClick(event),
    });
  });
  return seen;
}

const card = (extra?: React.ReactNode, mainDisabled = false) => (
  <article {...wholeCard} data-testid="card">
    <div>
      <h3 id="title">Google sign-in</h3>
      <p id="words">You can sign in with Google.</p>
    </div>
    <div id="actions">
      <Link
        href="/settings/security"
        data-card-main=""
        aria-disabled={mainDisabled || undefined}
      >
        Manage
      </Link>
      {extra}
    </div>
  </article>
);

const click = (element: Element, init: MouseEventInit = {}) =>
  act(async () => {
    element.dispatchEvent(
      new MouseEvent("click", { bubbles: true, cancelable: true, ...init }),
    );
  });

it("opens the main link from the card's words, title, padding and keys", async () => {
  await act(async () => root.render(card()));
  const seen = follow(host.querySelector("a")!);
  await click(host.querySelector("#title")!);
  await click(host.querySelector("#words")!);
  await click(host.querySelector("article")!);
  await click(host.querySelector("#words")!, { ctrlKey: true });
  expect(seen).toEqual([
    { href: "/settings/security", ctrl: false, passed: true },
    { href: "/settings/security", ctrl: false, passed: true },
    { href: "/settings/security", ctrl: false, passed: true },
    // Ctrl or Cmd still opens it in a new tab.
    { href: "/settings/security", ctrl: true, passed: true },
  ]);
  // The link itself: once, the person's own click.
  seen.length = 0;
  await click(host.querySelector("a")!);
  expect(seen).toEqual([
    { href: "/settings/security", ctrl: false, passed: false },
  ]);
  // One link on the card: it adds no role and no tab stop.
  const article = host.querySelector("article")!;
  expect(article.getAttribute("role")).toBeNull();
  expect(article.hasAttribute("tabindex")).toBe(false);
  expect(host.querySelectorAll("a, button, [tabindex]")).toHaveLength(1);
});

it("leaves the card's other buttons, switches and their row theirs", async () => {
  const other = vi.fn();
  const toggled = vi.fn();
  await act(async () =>
    root.render(
      card(
        <>
          <button type="button" id="test" onClick={other}>
            Send a test
          </button>
          <label id="switch">
            Keep a copy
            <input type="checkbox" role="switch" onChange={toggled} />
          </label>
        </>,
      ),
    ),
  );
  const seen = follow(host.querySelector("a")!);
  await click(host.querySelector("#test")!);
  expect(other).toHaveBeenCalledTimes(1);
  await act(async () =>
    host.querySelector<HTMLLabelElement>("#switch")!.click(),
  );
  expect(toggled).toHaveBeenCalledTimes(1);
  // The row holding them is a near miss, not a click on the card.
  await click(host.querySelector("#actions")!);
  expect(seen).toEqual([]);
});

it("opens nothing while words are selected, or without a main control", async () => {
  await act(async () => root.render(card()));
  const seen = follow(host.querySelector("a")!);
  const words = host.querySelector("#words")!;
  const range = document.createRange();
  range.selectNodeContents(words);
  window.getSelection()!.removeAllRanges();
  window.getSelection()!.addRange(range);
  await click(words);
  expect(seen).toEqual([]);
  window.getSelection()!.removeAllRanges();
  // A main control that is off opens nothing.
  await act(async () => root.render(card(null, true)));
  await click(host.querySelector("#words")!);
  expect(seen).toEqual([]);
  // No main control: nothing.
  await act(async () =>
    root.render(
      <article {...wholeCard}>
        <p id="alone">Coming soon</p>
      </article>,
    ),
  );
  await click(host.querySelector("#alone")!);
  expect(seen).toEqual([]);
});
