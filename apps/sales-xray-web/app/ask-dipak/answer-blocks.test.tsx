import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { readBlock } from "./answer-blocks";
import { AnswerMarkdown } from "./answer-markdown";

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
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});
const show = (text: string, onAsk?: (t: string) => void) =>
  act(() => root.render(<AnswerMarkdown text={text} onAsk={onAsk} />));
const fence = (kind: string, body: unknown) =>
  "```sx-" + kind + "\n" + JSON.stringify(body) + "\n```";
const button = (name: RegExp) =>
  [...host.querySelectorAll("button")].find((b) =>
    name.test(b.textContent ?? b.getAttribute("aria-label") ?? ""),
  )!;

describe("answer cards", () => {
  it("grades a practice question on one tap and explains it", () => {
    show(
      "Try this:\n\n" +
        fence("choices", {
          question: "Buyer says it's too costly. First move?",
          options: [
            { text: "Offer a discount", why: "That teaches them to push." },
            {
              text: "Ask what they compare it with",
              correct: true,
              why: "Find the real comparison first.",
            },
          ],
        }),
    );
    expect(host.textContent).toContain("Try this:");
    act(() => button(/Offer a discount/).click());
    expect(button(/Offer a discount/).dataset.state).toBe("wrong");
    expect(button(/Ask what they compare/).dataset.state).toBe("right");
    expect(host.textContent).toContain("That teaches them to push.");
    expect(button(/Ask what they compare/).disabled).toBe(true);
  });

  it("sends an ungraded pick back to Dipak as the person's answer", () => {
    const onAsk = vi.fn();
    show(
      fence("choices", {
        question: "Which industry?",
        options: ["Real estate", "Insurance"],
      }),
      onAsk,
    );
    act(() => button(/Insurance/).click());
    expect(onAsk).toHaveBeenCalledWith("Insurance");
  });

  it("ticks steps and counts them", () => {
    show(
      fence("steps", {
        title: "Before the call",
        steps: ["Read the lead", "Plan one question"],
      }),
    );
    expect(host.textContent).toContain("0/2");
    act(() =>
      host.querySelector<HTMLButtonElement>('[role="checkbox"]')!.click(),
    );
    expect(host.textContent).toContain("1/2");
  });

  it("shows a script with copy for the seller's lines only", () => {
    show(
      fence("script", {
        lines: [
          { who: "buyer", text: "Too costly." },
          { who: "you", text: "Compared with what?" },
        ],
      }),
    );
    expect(host.querySelectorAll('[aria-label="Copy this line"]')).toHaveLength(
      1,
    );
    expect(host.textContent).toContain("Copy my lines");
  });

  it("never acts without Confirm, and says so when chat cannot do it yet", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(new Response("{}", { status: 404 }));
    vi.stubGlobal("fetch", fetchMock);
    show(
      fence("action", {
        id: "theme.accent:yellow",
        title: "Make your colour yellow",
      }),
    );
    expect(fetchMock).not.toHaveBeenCalled();
    await act(async () => button(/Confirm/).click());
    expect(fetchMock.mock.calls[0][0]).toBe(
      "/v1/sales-xray/ask-dipak/actions/theme.accent%3Ayellow/confirm",
    );
    expect(host.textContent).toContain("Nothing was changed");
  });

  it("shows a placeholder while a card is still arriving, and text when it does not fit", () => {
    show('Here:\n\n```sx-steps\n{"steps": ["Read');
    expect(host.querySelector('[role="status"]')).not.toBeNull();
    expect(host.textContent).not.toContain('"steps"');
    show("```sx-steps\nnot json\n```");
    expect(host.textContent).toContain("not json");
  });

  it("refuses unknown kinds and unsafe action ids", () => {
    expect(readBlock("html", "{}")).toBeUndefined();
    expect(
      readBlock("action", JSON.stringify({ id: "../x", title: "t" })),
    ).toBeUndefined();
  });
});
