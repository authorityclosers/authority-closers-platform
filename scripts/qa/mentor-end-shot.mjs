// Supplemental read-only review picture of the mission end at 360 px.
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { chromium } from "playwright";
const [origin, output] = process.argv.slice(2);
await mkdir(output, { recursive: true });
const browser = await chromium.launch();
try {
  const page = await browser.newPage({ viewport: { width: 360, height: 780 } });
  await page.goto(`${origin}/review-fixture/ask-dipak?mentor=lesson`);
  await page.getByRole("button", { name: "End practice", exact: true }).click();
  const pin = page.getByRole("button", { name: "Pin this mission", exact: true });
  await pin.scrollIntoViewIfNeeded();
  assert.equal(await pin.isVisible(), true);
  await page.screenshot({ path: `${output}/mentor-360-light-end.png`, fullPage: true });
  await writeFile(`${output}/end-shot-result.json`, JSON.stringify({ status: "passed", check: "The mission end and pin action are reachable at 360 px" }, null, 2));
} finally { await browser.close(); }
