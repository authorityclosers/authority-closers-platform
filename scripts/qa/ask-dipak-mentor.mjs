// Hosted/dev proof only. No real calls, AI calls or customer data.
// Usage: node scripts/qa/ask-dipak-mentor.mjs <dev-origin> <output-directory>
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { chromium } from "playwright";

const [origin, output] = process.argv.slice(2);
if (!origin || !output)
  throw new Error("Expected dev origin and output directory");
await mkdir(output, { recursive: true });
const browser = await chromium.launch({ headless: true });
const checks = [];
try {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  const route = (state) => `${origin}/review-fixture/ask-dipak?mentor=${state}`;
  await page.goto(route("lesson"));
  await page.getByText("Approved stored lesson", { exact: false }).waitFor();
  assert.equal(
    await page.getByRole("region", { name: "Your turn", exact: true }).count(),
    1,
  );
  assert.equal(
    await page.getByRole("region", { name: "One follow-up question" }).count(),
    0,
  );
  await page
    .getByRole("region", { name: "Your turn", exact: true })
    .getByRole("button")
    .first()
    .click();
  await page.getByRole("region", { name: "One follow-up question" }).waitFor();
  await page.getByRole("button", { name: "Compare other options" }).click();
  await page.getByRole("button", { name: "Not now", exact: true }).click();
  await page
    .getByRole("heading", { name: "Next-call mission", exact: true })
    .waitFor();
  checks.push("Stored answer, MCQ, comparison, one diagnosis and Skip");
  await page.screenshot({
    path: `${output}/mentor-practice-390.png`,
    fullPage: true,
  });
  await page.goto(route("empty"));
  await page.evaluate(() => {
    window.SpeechRecognition = undefined;
    window.webkitSpeechRecognition = undefined;
  });
  await page
    .getByRole("button", { name: "Speak question", exact: true })
    .click();
  const draft = page.getByRole("textbox", { name: "Your sales question" });
  await draft.fill("I need help with a sales question");
  assert.equal(await draft.inputValue(), "I need help with a sales question");
  checks.push("Unsupported microphone keeps typing available");
  await page.goto(route("checkin"));
  await page
    .getByRole("button", { name: "No opportunity", exact: true })
    .click();
  assert.equal(
    await page
      .getByRole("button", { name: "No opportunity", exact: true })
      .getAttribute("aria-pressed"),
    "true",
  );
  await page.screenshot({
    path: `${output}/combined-checkin-390.png`,
    fullPage: true,
  });
  await page
    .getByRole("button", { name: "Skip practice", exact: true })
    .click();
  assert.equal(
    await page
      .getByRole("region", { name: "Next-call practice", exact: true })
      .count(),
    0,
  );
  checks.push("Four-state section is optional and Skip closes it");
  for (const [width, height, theme] of [
    [390, 844, "light"],
    [390, 844, "dark"],
    [360, 780, "light"],
    [1440, 900, "light"],
  ]) {
    await page.setViewportSize({ width, height });
    await page.emulateMedia({ colorScheme: theme });
    await page.evaluate(
      (mode) => localStorage.setItem("sales-xray:theme", mode),
      theme,
    );
    await page.goto(route("lesson"));
    await page.getByText("Approved stored lesson", { exact: false }).waitFor();
    assert.equal(
      await page.evaluate(
        () =>
          document.documentElement.scrollWidth >
          document.documentElement.clientWidth,
      ),
      false,
    );
    await page.screenshot({
      path: `${output}/mentor-${width}-${theme}.png`,
      fullPage: true,
    });
  }
  checks.push("No horizontal page overflow at 360, 390 light/dark and 1440");
  await writeFile(
    `${output}/results.json`,
    JSON.stringify({ status: "passed", checks }, null, 2),
  );
  process.stdout.write(`${checks.length} mentor browser checks passed\n`);
} finally {
  await browser.close();
}
