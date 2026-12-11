import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { AnswerMarkdown } from "./answer-markdown";
import { humanDetail } from "./chat-state";

const html = (text: string) =>
  renderToStaticMarkup(<AnswerMarkdown text={text} />);

describe("AnswerMarkdown", () => {
  it("shows a model answer's bold, italics and lists, not the asterisks", () => {
    const out = html(
      "Start with **one neutral question**:\n\n*What is part of their offer?*\n\n- Ask what they compare\n- Don't discount\n\n1. Listen\n2. Follow up",
    );
    expect(out).toContain("<strong>one neutral question</strong>");
    expect(out).toContain("<em>What is part of their offer?</em>");
    expect(out).toMatch(
      /<ul[^>]*><li>Ask what they compare<\/li><li>Don&#x27;t discount<\/li><\/ul>/,
    );
    expect(out).toMatch(
      /<ol[^>]*start="1"[^>]*><li>Listen<\/li><li>Follow up<\/li><\/ol>/,
    );
    expect(out).not.toContain("**");
  });

  it("splits a lead-in line from the list under it and keeps headings short", () => {
    const out = html("### Try this\nThree steps:\n- One\n- Two");
    expect(out).toContain("Try this");
    expect(out).not.toContain("#");
    expect(out).toMatch(/Three steps:<\/span><ul/);
  });

  it("never turns the model's text into HTML", () => {
    const out = html("<img src=x onerror=alert(1)> **ok**");
    expect(out).not.toContain("<img");
    expect(out).toContain("&lt;img");
  });

  it("hides a bold marker that has not closed yet while the reply arrives", () => {
    expect(html("Say **this calm")).not.toContain("**");
  });
});

describe("humanDetail", () => {
  it("keeps the server's sentence and drops bare HTTP words", () => {
    expect(humanDetail("Not Found")).toBeUndefined();
    expect(humanDetail("Internal Server Error")).toBeUndefined();
    expect(humanDetail(404)).toBeUndefined();
    expect(humanDetail("This lesson is not available.")).toBe(
      "This lesson is not available.",
    );
  });
});
