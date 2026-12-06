import { chromium } from "playwright";
import { mkdir, writeFile } from "node:fs/promises";
const origin = process.argv[2] ?? "http://127.0.0.1:31241";
const output = process.argv[3] ?? "/tmp/list-states-proof";
await mkdir(output, { recursive: true });
const browser = await chromium.launch({
  headless: true,
  args: ["--no-sandbox", "--disable-dev-shm-usage"],
});
const receipt = [];
try {
  for (const width of [360, 390, 1440])
    for (const theme of ["light", "dark"])
      for (const state of ["empty-notes", "source-error", "impact-loading"]) {
        const page = await browser.newPage({
          viewport: { width, height: width === 1440 ? 900 : 844 },
          colorScheme: theme,
          hasTouch: width < 800,
          isMobile: width < 800,
          reducedMotion: "reduce",
        });
        const errors = [];
        page.on("pageerror", (error) => errors.push(error.message));
        const flag =
          state === "source-error"
            ? "&failure=1"
            : state === "impact-loading"
              ? "&loading=1"
              : "";
        await page.goto(
          `${origin}/review-fixture/list-tools?theme=${theme}${flag}`,
          { waitUntil: "domcontentloaded", timeout: 120000 },
        );
        await page.locator("[data-list-tools-fixture]").waitFor();
        if (state === "empty-notes") {
          await page
            .getByRole("button", { name: "Notes (0)", exact: true })
            .click();
          await page
            .getByText("No events of this kind yet.", { exact: true })
            .waitFor();
        } else {
          const action = state === "source-error" ? "Filters" : "Bin";
          await page
            .getByRole("navigation", { name: "Review tools" })
            .getByRole("button", { name: action, exact: true })
            .click();
          await page.getByRole("dialog").waitFor();
          await page
            .getByText(
              state === "source-error"
                ? "Source choices did not load"
                : "Checking calls, notes, tasks and meetings…",
              { exact: true },
            )
            .waitFor();
        }
        const overflow = await page.evaluate(
          () =>
            document.documentElement.scrollWidth >
            document.documentElement.clientWidth,
        );
        const file = `${width}-${theme}-${state}.png`;
        await page.screenshot({
          path: `${output}/${file}`,
          animations: "disabled",
        });
        receipt.push({ width, theme, state, file, overflow, errors });
        await page.close();
      }
} finally {
  await browser.close();
  await writeFile(
    `${output}/states-receipt.json`,
    JSON.stringify(receipt, null, 2),
  );
}
if (receipt.some((row) => row.overflow || row.errors.length))
  throw new Error("A state has overflow or a browser error");
console.log(
  `${receipt.length} state screenshots; no overflow or browser errors`,
);
