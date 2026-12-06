import { chromium } from "playwright";
import { mkdir, writeFile } from "node:fs/promises";
const origin = "http://127.0.0.1:18217";
const out = process.argv[2] ?? "artifacts/visit-proof";
await mkdir(out, { recursive: true });
const browser = await chromium.launch({
  headless: true,
  args: ["--disable-dev-shm-usage"],
});
const receipts = [];
try {
  for (const [width, height, theme] of [
    [390, 844, "light"],
    [390, 844, "dark"],
    [360, 780, "light"],
    [1440, 900, "light"],
  ]) {
    const context = await browser.newContext({
      viewport: { width, height },
      colorScheme: theme,
      timezoneId: "Asia/Kolkata",
      reducedMotion: "reduce",
    });
    const page = await context.newPage();
    page.setDefaultTimeout(15000);
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await context.route("**/*", (route) => {
      const url = new URL(route.request().url());
      if (url.origin !== origin) return route.abort();
      if (
        url.pathname.includes("/v1/lead-desk/meetings/") &&
        url.pathname.endsWith("/calendar")
      )
        return route.fulfill({
          json: {
            ics: "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nEND:VCALENDAR\r\n",
            google_url:
              "https://calendar.google.com/calendar/render?action=TEMPLATE",
          },
        });
      if (url.pathname === "/v1/lead-desk/reports/visits")
        return route.fulfill({
          json: {
            period: url.searchParams.get("period"),
            new_leads: 12,
            visits_done: 4,
            bookings: 2,
          },
        });
      if (url.pathname.startsWith("/v1/")) return route.fulfill({ json: {} });
      return route.continue();
    });
    const shot = async (name) => {
      await page.waitForTimeout(400);
      const probe = await page.evaluate(() => {
        const w = document.documentElement.clientWidth;
        const dialog = document.querySelector('dialog[open], [role="dialog"]');
        const scope = dialog ?? document.querySelector("[data-visits-fixture]");
        const wide = [...scope.querySelectorAll("*")]
          .filter((el) => {
            const r = el.getBoundingClientRect();
            const style = getComputedStyle(el);
            return (
              r.width > 1 &&
              r.height > 1 &&
              style.visibility !== "hidden" &&
              (r.right > w + 1 || r.left < -1)
            );
          })
          .map((el) => el.tagName + "." + el.className)
          .slice(0, 10);
        return {
          width: w,
          pageWidth: document.documentElement.scrollWidth,
          wide,
        };
      });
      const id = `${width}-${theme}-${name}`;
      await page.screenshot({ path: `${out}/${id}.png`, fullPage: false });
      receipts.push({ id, probe, errors: [...errors] });
    };
    await page.goto(`${origin}/review-fixture/visits?theme=${theme}`, {
      waitUntil: "networkidle",
      timeout: 120000,
    });
    await page.locator("[data-visits-ready]").waitFor();
    await shot("visit");
    for (const [label, name] of [
      ["It happened", "complete"],
      ["Reschedule", "reschedule"],
      ["Didn't happen", "cancel"],
      ["Calendar and sharing", "tools"],
    ]) {
      await page.getByRole("button", { name: label, exact: true }).click();
      await page.getByRole("dialog").waitFor();
      await page.waitForTimeout(400);
      if (name === "cancel") {
        await page
          .getByRole("button", { name: "Cancelled", exact: true })
          .click();
        await page
          .getByRole("group", { name: "Why was it cancelled?" })
          .waitFor();
      }
      if (name === "tools") {
        await page
          .getByRole("button", { name: "Get calendar links", exact: true })
          .click();
        await page
          .getByRole("link", { name: "Add to Google Calendar", exact: true })
          .waitFor();
      }
      await shot(name);
      if (name === "complete" || name === "cancel") {
        await page.getByRole("button", { name: "Other", exact: true }).click();
        await page
          .getByRole("textbox", { name: /required for Other/ })
          .waitFor();
        await page
          .getByRole("textbox", { name: /required for Other/ })
          .scrollIntoViewIfNeeded();
        await shot(`${name}-other`);
      }
      if (name === "tools") {
        const draft = await page
          .getByRole("link", { name: "Share visit details", exact: true })
          .getAttribute("href");
        const text = new URL(draft).searchParams.get("text");
        if (
          !text.includes("maps/search") ||
          !text.includes("Fictional showroom")
        )
          throw new Error("Buyer draft is missing directions");
        await page.goBack();
      } else await page.keyboard.press("Escape");
      await page.getByRole("dialog").waitFor({ state: "hidden" });
    }
    await shot("after-back");
    for (const state of ["late", "empty", "loading"]) {
      await page.goto(
        `${origin}/review-fixture/visits?theme=${theme}&state=${state}`,
        { waitUntil: "networkidle" },
      );
      await shot(state);
    }
    await context.close();
  }
} finally {
  await writeFile(
    `${out}/receipt.json`,
    JSON.stringify(
      {
        fixture:
          "Synthetic browser-only transport; no provider sends. Real database coverage runs separately.",
        receipts,
      },
      null,
      2,
    ),
  );
  await browser.close();
}
if (
  receipts.some(
    (row) =>
      row.probe.pageWidth > row.probe.width + 1 ||
      row.probe.wide.length ||
      row.errors.length,
  )
)
  process.exitCode = 1;
console.log(
  JSON.stringify({
    shots: receipts.length,
    issues: receipts
      .filter(
        (row) =>
          row.probe.pageWidth > row.probe.width + 1 ||
          row.probe.wide.length ||
          row.errors.length,
      )
      .map((row) => row.id),
  }),
);
