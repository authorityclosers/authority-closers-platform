import { chromium } from "playwright";
import { mkdir, writeFile } from "node:fs/promises";

const origin = process.argv[2] ?? "http://127.0.0.1:31241";
const output = process.argv[3] ?? "/tmp/list-tools-proof";
await mkdir(output, { recursive: true });
const browser = await chromium.launch({
  headless: true,
  args: ["--no-sandbox", "--disable-dev-shm-usage"],
});
const receipt = [];
try {
  for (const width of [360, 390, 1440])
    for (const theme of ["light", "dark"]) {
      const page = await browser.newPage({
        viewport: { width, height: width === 1440 ? 900 : 844 },
        colorScheme: theme,
        hasTouch: width < 800,
        isMobile: width < 800,
        reducedMotion: "reduce",
      });
      const errors = [];
      page.on("pageerror", (error) => errors.push(error.message));
      await page.goto(`${origin}/review-fixture/list-tools?theme=${theme}`, {
        waitUntil: "domcontentloaded",
        timeout: 120000,
      });
      await page.locator("[data-list-tools-fixture]").waitFor();
      for (const state of ["Overview", "Export", "Filters", "Numbers", "Bin"]) {
        if (state !== "Overview")
          await page
            .getByRole("navigation", { name: "Review tools" })
            .getByRole("button", { name: state, exact: true })
            .click();
        if (state !== "Overview") await page.getByRole("dialog").waitFor();
        const overflow = await page.evaluate(
          () =>
            document.documentElement.scrollWidth >
            document.documentElement.clientWidth,
        );
        const file = `${width}-${theme}-${state.toLowerCase()}.png`;
        await page.screenshot({
          path: `${output}/${file}`,
          fullPage: state === "Overview",
          animations: "disabled",
        });
        receipt.push({
          width,
          theme,
          state,
          file,
          overflow,
          errors: [...errors],
        });
        if (state !== "Overview") {
          await page.goBack();
          await page.getByRole("dialog").waitFor({ state: "hidden" });
        }
      }
      await page.goto(
        `${origin}/review-fixture/leads?view=all&theme=${theme}`,
        { waitUntil: "domcontentloaded", timeout: 120000 },
      );
      await page
        .getByText("Asha Fictional", { exact: true })
        .first()
        .waitFor({ timeout: 60000 });
      const listFile = `${width}-${theme}-lead-list.png`;
      const listOverflow = await page.evaluate(
        () =>
          document.documentElement.scrollWidth >
          document.documentElement.clientWidth,
      );
      await page.screenshot({
        path: `${output}/${listFile}`,
        animations: "disabled",
      });
      receipt.push({
        width,
        theme,
        state: "Lead list",
        file: listFile,
        overflow: listOverflow,
        errors: [...errors],
      });
      await page.evaluate(() => {
        for (const element of document.querySelectorAll("*")) {
          if (
            element instanceof HTMLElement &&
            ["auto", "scroll"].includes(getComputedStyle(element).overflowY)
          )
            element.scrollTop = element.scrollHeight;
        }
      });
      const endFile = `${width}-${theme}-lead-list-end.png`;
      await page.screenshot({
        path: `${output}/${endFile}`,
        animations: "disabled",
      });
      receipt.push({
        width,
        theme,
        state: "Lead list end",
        file: endFile,
        overflow: listOverflow,
        errors: [...errors],
      });
      await page.close();
    }
} finally {
  await browser.close();
  await writeFile(`${output}/receipt.json`, JSON.stringify(receipt, null, 2));
}
if (receipt.some((item) => item.errors?.length))
  throw new Error("A browser error was recorded");
if (receipt.some((item) => item.overflow))
  throw new Error("Horizontal overflow found");
console.log(
  `${receipt.length} screenshots; no horizontal overflow; Back closes each overlay`,
);
