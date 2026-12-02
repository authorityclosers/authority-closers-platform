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
const consoleErrors = [];
const uncaught = [];
try {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  page.on("console", (message) => {
    if (message.type() === "error")
      consoleErrors.push(message.text().slice(0, 2000));
  });
  page.on("pageerror", (error) => uncaught.push(error.message.slice(0, 2000)));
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
    const smallTargets = await page
      .locator('[aria-label="Interactive sales mentor"] button')
      .evaluateAll(
        (buttons) =>
          buttons.filter((button) => {
            const box = button.getBoundingClientRect();
            return (
              box.width > 0 &&
              box.height > 0 &&
              (box.width < 44 || box.height < 44)
            );
          }).length,
      );
    assert.equal(smallTargets, 0);
    await page.screenshot({
      path: `${output}/mentor-${width}-${theme}.png`,
      fullPage: true,
    });
  }
  checks.push("No horizontal page overflow at 360, 390 light/dark and 1440");
  checks.push("Mentor button hit areas are at least 44 by 44 pixels");
  await page.setViewportSize({ width: 360, height: 780 });
  await page.emulateMedia({ colorScheme: "dark" });
  await page.evaluate(() => localStorage.setItem("sales-xray:theme", "dark"));
  await page.goto(route("empty"));
  await page.getByRole("textbox", { name: "Your sales question" }).waitFor();
  await page.evaluate(async () => {
    document.documentElement.style.fontSize = "130%";
    await new Promise((done) =>
      requestAnimationFrame(() => requestAnimationFrame(done)),
    );
  });
  const sideways = await page
    .locator(
      '[aria-label="Interactive sales mentor"], [aria-label="Interactive sales mentor"] [class*="conversation"]',
    )
    .evaluateAll(
      (panels) =>
        panels.filter((panel) => panel.scrollWidth > panel.clientWidth + 1)
          .length,
    );
  assert.equal(sideways, 0);
  await page.screenshot({
    path: `${output}/mentor-empty-360-dark-130.png`,
    fullPage: true,
  });
  checks.push(
    "Large text at 360 dark has no horizontal scrolling inside the mentor",
  );
  assert.equal(uncaught.length, 0);
  checks.push("No uncaught browser errors");
  await writeFile(
    `${output}/results.json`,
    JSON.stringify(
      {
        status: "passed",
        checks,
        console_errors: [...new Set(consoleErrors)],
        uncaught,
      },
      null,
      2,
    ),
  );
  process.stdout.write(`${checks.length} mentor browser checks passed\n`);
} finally {
  await browser.close();
}
