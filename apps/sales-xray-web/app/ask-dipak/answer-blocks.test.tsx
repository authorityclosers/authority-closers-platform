import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { plainAnswer, readBlock } from "./answer-blocks";
import { priceSum } from "./answer-cards";
import { AnswerMarkdown } from "./answer-markdown";
import { PRACTISE } from "./practise";
import { sampleCards } from "../review-fixture/ask-dipak/sample-cards";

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
const show = (text: string, onAsk?: (t: string) => void, answered?: string) =>
  act(() =>
    root.render(
      <AnswerMarkdown text={text} onAsk={onAsk} answered={answered} />,
    ),
  );
const type = (input: HTMLInputElement, value: string) =>
  act(() => {
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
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
    // Not sent after all ("Not now" in the iPhone's question): still open.
    expect(button(/Insurance/).dataset.state).toBeUndefined();
    expect(button(/Real estate/).disabled).toBe(false);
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

describe("the cards that go on with the talk", () => {
  it.each(Object.keys(sampleCards).filter((kind) => kind !== "new"))(
    "draws the %s card with its words and no JSON",
    (kind) => {
      show(sampleCards[kind], () => undefined);
      expect(host.querySelector(`[data-block="${kind}"]`)).not.toBeNull();
      expect(host.textContent).not.toContain("{");
      for (const control of host.querySelectorAll("button, a, input"))
        expect(control.getAttribute("data-sx-feature")).toMatch(
          /^[a-z][a-z0-9_]{0,47}$/,
        );
      // One main button and at most one more.
      const actions = host.querySelector('[class*="actions"]');
      expect(actions?.children.length ?? 0).toBeLessThanOrEqual(2);
    },
  );

  it("says the words of a card it does not know, as plain text", () => {
    show(fence("hologram", { id: "x", text: "<b>Listen</b> first" }));
    expect(host.textContent).toBe("<b>Listen</b> first");
    expect(host.querySelector("b")).toBeNull();
    expect(plainAnswer(sampleCards.objection)).not.toContain("```");
    expect(plainAnswer("No card here.")).toBe("No card here.");
  });

  it("fills a message's blanks before it can go to WhatsApp", () => {
    show(sampleCards.message);
    const send = host.querySelector<HTMLAnchorElement>("a")!;
    const [name, day, time] = host.querySelectorAll("input");
    const tap = () => {
      const event = new MouseEvent("click", {
        bubbles: true,
        cancelable: true,
      });
      act(() => void send.dispatchEvent(event));
      return event.defaultPrevented;
    };
    expect(tap()).toBe(true);
    expect(document.activeElement).toBe(name);
    type(name, "Asha");
    type(day, "Friday");
    type(time, "4 pm");
    expect(decodeURIComponent(send.href)).toBe(
      "https://wa.me/?text=Hi Asha, we missed each other today.\nShall we speak on Friday at 4 pm? It takes ten minutes.",
    );
  });

  it("practises an objection with Dipak", () => {
    const onAsk = vi.fn();
    show(sampleCards.objection, onAsk);
    act(() => button(/Practise this/).click());
    expect(onAsk).toHaveBeenCalledWith(
      `${PRACTISE} Start with: “Another company is cheaper”`,
    );
  });

  it("works out discount and instalments to the rupee", () => {
    expect(priceSum(45000, 10, 3)).toEqual({
      total: 40500,
      off: 4500,
      each: 13500,
      last: 13500,
    });
    const odd = priceSum(10000, 0, 3);
    expect(odd.each * 2 + odd.last).toBe(10000);
    const onAsk = vi.fn();
    show(fence("price", { months: 2 }), onAsk);
    act(() => button(/Write the message/).click());
    expect(onAsk).not.toHaveBeenCalled();
    type(host.querySelector('input[inputmode="numeric"]')!, "50,000");
    expect(host.textContent).toContain("₹25,000");
    act(() => button(/Write the message/).click());
    expect(onAsk.mock.calls[0][0]).toContain("full price ₹50,000");
  });

  it("scores a quiz and teaches what was missed", () => {
    const onAsk = vi.fn();
    show(sampleCards.quiz, onAsk);
    act(() => button(/Offer 10% off/).click());
    expect(host.textContent).toContain("He learns that pushing works.");
    act(() => button(/Next question/).click());
    act(() => button(/Ask what is still open/).click());
    act(() => button(/See my score/).click());
    expect(host.textContent).toContain("1/2");
    act(() => button(/Teach me what I missed/).click());
    expect(onAsk.mock.calls[0][0]).toContain("I got 1 of 2 right.");
  });

  it("goes through the steps one by one and ends in practice", () => {
    const onAsk = vi.fn();
    show(sampleCards.cards, onAsk);
    for (const at of [1, 2, 3]) {
      expect(host.textContent).toContain(`${at} of 4`);
      act(() => button(/Next step/).click());
    }
    act(() => button(/Practise it/).click());
    expect(onAsk).toHaveBeenCalledWith(PRACTISE);
  });

  it("shows only the words of a card whose data is broken", () => {
    show(
      'Old one.\n\n```sx-quiz\n{"title":"Price talk","questions":[{"que\n```',
    );
    expect(host.textContent).toContain("Price talk");
    expect(host.textContent).not.toMatch(/[{}[\]"]/);
  });

  it("keeps a sum of crores in whole rupees on one line", () => {
    show(fence("price", { price: 12_345_678.4 }));
    expect(host.querySelector("[data-long]")?.textContent).toContain(
      "₹1,23,45,678",
    );
  });

  it("shows the choice made earlier when a saved chat opens again", () => {
    show(sampleCards.choices, () => undefined, "His partner");
    expect(button(/His partner/).dataset.state).toBe("chosen");
    expect(button(/He does/).disabled).toBe(true);
    // Nothing can be sent while an answer is on its way.
    show(sampleCards.choices);
    expect(button(/He does/).disabled).toBe(true);
  });
});
