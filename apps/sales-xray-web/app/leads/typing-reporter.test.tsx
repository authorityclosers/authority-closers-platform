// @vitest-environment happy-dom
import { act, useEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { useTyping } from "./lead-sheet";

// Dipak, 20 Dec 2026: shaking to report opened the reporter with its words
// box focused, the lead page took that for typing and hid the Call bar, and
// the picture showed the page without it. The reporter's box doesn't count.

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let host: HTMLElement;
let seen = false;

/** Tells the test what the page thinks, after each render. */
function Probe({ tell }: { tell: (typing: boolean) => void }) {
  const typing = useTyping();
  useEffect(() => {
    tell(typing);
  }, [tell, typing]);
  return null;
}

beforeEach(() => {
  vi.spyOn(window, "matchMedia").mockImplementation(
    (query: string) =>
      ({
        matches: query.includes("coarse"),
        media: query,
        addEventListener: () => {},
        removeEventListener: () => {},
      }) as unknown as MediaQueryList,
  );
  host = document.createElement("div");
  document.body.append(host);
});

afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

it("counts typing on the page, not in the bug reporter", async () => {
  await act(async () => {
    root = createRoot(host);
    root.render(<Probe tell={(typing) => (seen = typing)} />);
  });
  const note = document.createElement("textarea");
  const reporter = document.createElement("div");
  reporter.setAttribute("data-bug-reporter", "");
  const words = document.createElement("textarea");
  reporter.append(words);
  document.body.append(note, reporter);

  await act(async () => words.focus());
  expect(seen).toBe(false);

  await act(async () => note.focus());
  expect(seen).toBe(true);
  // Shaken while typing a note: the reporter opens, and the page stays as
  // it was under it.
  await act(async () => words.focus());
  expect(seen).toBe(true);
  await act(async () => note.focus());
  await act(async () => note.blur());
  expect(seen).toBe(false);
});
