import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { loadavg } from "node:os";
import { pathToFileURL } from "node:url";
import { chromium } from "playwright";
import {
  answer,
  fixtureFor,
} from "../../apps/sales-xray-web/scripts/page-matrix-fixtures.mjs";

const roles = ["owner", "admin", "manager", "member"];
const railKeys = ["home", "tasks", "leads", "chats", "calls", "ask", "results"];
const isPage = "[data-page-slot]:not([data-standing-in])";

// The page matrix already supplies workspace identity, people and calls.
// These reads let the surrounding pages render their empty states and one lead.
function journeyData(role, data, now) {
  const { person_id: personId } = data["/v1/me/workspaces"];
  const canManage = role !== "member";
  const me = {
    person_id: personId,
    name: "Test Salesperson",
    role,
    can_manage: canManage,
    can_see_team: canManage,
    taking_leads: true,
  };
  const lead = {
    lead_id: "00000000-0000-4000-8000-000000000812",
    revision: 1,
    name: "Morgan Example",
    company: null,
    city: "Pune",
    language: null,
    interest: null,
    phone_last4: null,
    stage: "new",
    stage_label: "New",
    source: "manual",
    source_label: "Added by hand",
    owner_person_id: personId,
    owner_name: me.name,
    why: "New lead",
    why_kind: "new",
    next_action_at: null,
    created_at: now,
    attempts: 0,
    calls: 0,
    last_result: null,
    last_result_label: null,
    test_data: false,
    pipeline: "main",
    side: "inbound",
  };
  const list = { leads: [lead], total: 1, next_offset: null };
  const emptyList = { leads: [], total: 0, next_offset: null };
  const badge = { overdue: 0, to_call: 1 };
  const bucketCounts = { overdue: 0, today: 0, upcoming: 0 };
  const activity = {
    items: [],
    next_before: null,
    counts: {},
    today_counts: {},
    week_counts: {},
    timezone: "Asia/Kolkata",
  };
  return {
    "/v1/lead-desk": {
      me,
      counts: {
        open: 1,
        new: 1,
        follow_up_due: 0,
        not_connected: 0,
        later_today: 0,
        unassigned: 0,
      },
      numbers: {
        calls: 0,
        connected: 0,
        talk_seconds: 0,
        follow_ups_done: 0,
        new_assigned: 1,
      },
      queue: [lead],
      upcoming: [],
      templates: [],
      call_back: [],
      unanswered: [],
      call_mode: "simulated",
      sandbox: true,
      generated_at: now,
      badge,
    },
    "/v1/lead-desk/me": me,
    "/v1/lead-desk/board": {
      pipeline: "main",
      version: 1,
      total: 1,
      generated_at: now,
      groups: [
        {
          group: "active",
          label: "Open leads",
          count: 1,
          columns: [
            {
              step: "new",
              label: "New",
              kind: "new",
              milestone: "new",
              count: 1,
              overdue: 0,
              no_next: 0,
              cards: [lead],
              next_cursor: null,
              rot_hours: null,
              moves: [],
            },
          ],
        },
      ],
    },
    "/v1/lead-desk/leads": list,
    "/v1/lead-desk/leads?scope=team&shelf=archived": emptyList,
    "/v1/lead-desk/leads?scope=team&shelf=bin": emptyList,
    "/v1/lead-desk/badge": badge,
    "/v1/lead-desk/sides": {
      older: 0,
      inbound: { leads: 1, new: 1, to_call: 1, follow_ups: 0 },
      cold: { imported: 0, unworked: 0, attempted: 0 },
    },
    "/v1/lead-desk/tasks": { tasks: [], counts: bucketCounts },
    "/v1/lead-desk/activity": activity,
    "/v1/lead-desk/notes": activity,
    "/v1/lead-desk/work-queue": {
      fresh: [lead],
      stale: [],
      hot: [],
      due: [],
      overdue: [],
      upcoming: [],
      visits: [],
      counts: {},
      generated_at: now,
    },
    "/v1/lead-desk/availability": { people: [] },
    "/v1/lead-desk/chats": { threads: [], matched: 0 },
    "/v1/lead-desk/social/inbox": [],
    "/v1/lead-desk/whatsapp/inbox": [],
  };
}

export async function openVShellContext(browser, origin, role, viewport) {
  assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/);
  const context = await browser.newContext({
    viewport,
    reducedMotion: "reduce",
    serviceWorkers: "block",
    timezoneId: "UTC",
  });
  const now = "2026-12-11T08:00:00Z";
  const data = fixtureFor(role, Date.parse(now));
  Object.assign(data, journeyData(role, data, now));
  await context.route("**/*", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname === "/health")
      return route.fulfill({
        status: 200,
        json: { analysis_read_only: false },
      });
    if (url.pathname.startsWith("/v1/")) {
      const { status, body } = answer(
        data,
        role,
        request.method(),
        url.pathname,
        url.search,
      );
      return route.fulfill({ status, json: body });
    }
    if (request.method() !== "GET") return route.abort();
    return route.continue();
  });
  return context;
}

async function verifyPage(page, origin, href) {
  await page.waitForURL((url) => url.href === new URL(href, origin).href, {
    timeout: 35000,
  });
  await page.locator(isPage).waitFor({ timeout: 10000 });
  await page.waitForFunction(
    (selector) => {
      const content = document.querySelector(selector);
      if (!content || !content.textContent?.trim()) return false;
      return !content.matches('[aria-busy="true"]');
    },
    isPage,
    { timeout: 10000 },
  );
  assert.equal(
    await page.locator(`${isPage} [data-section-error]`).count(),
    0,
    "The destination must render its page",
  );
  assert.doesNotMatch(
    await page.locator(isPage).innerText(),
    /This page could not be found|Something glitched|Your leads didn.t load|Your chats didn.t load/i,
  );
}

async function waitForHeadroom() {
  while (loadavg()[0] > 6)
    await new Promise((resolve) => setTimeout(resolve, 5000));
}

export async function checkVShellRoutes(
  browser,
  origin,
  save,
  selectedRoles = roles,
) {
  const rows = [];
  for (const role of selectedRoles) {
    assert.ok(roles.includes(role));
    await waitForHeadroom();
    const context = await openVShellContext(browser, origin, role, {
      width: 1440,
      height: 900,
    });
    try {
      const page = await context.newPage();
      await page.goto(origin + "/analysis/calls?ui=calm", {
        waitUntil: "networkidle",
        timeout: 60000,
      });
      await page.locator('[data-sx-rail="calls"]').waitFor();
      await page.waitForFunction(
        (expected) =>
          document.querySelectorAll("[data-sx-rail]").length === expected,
        role === "member" ? 7 : 8,
      );
      assert.deepEqual(
        await page
          .locator("[data-sx-rail]")
          .evaluateAll((items) => items.map((item) => item.dataset.sxRail)),
        role === "member" ? railKeys : [...railKeys, "manage"],
      );
      const rails = await page.locator("[data-sx-rail]").evaluateAll((items) =>
        items.map((item) => ({
          key: item.dataset.sxRail,
          href: item.getAttribute("href"),
          label: item.getAttribute("aria-label"),
        })),
      );
      const click = async (link, item, surface) => {
        await waitForHeadroom();
        const before = page.url();
        try {
          assert.notEqual(before, new URL(item.href, origin).href);
          await link.click({ timeout: 5000 });
          await verifyPage(page, origin, item.href);
          rows.push({
            role,
            surface,
            ...item,
            urlChanged: true,
            rendered: true,
          });
        } catch (error) {
          rows.push({
            role,
            surface,
            ...item,
            urlChanged: before !== page.url(),
            rendered: false,
            failure: error.message.split("\n")[0],
            observedPath: new URL(page.url()).pathname,
          });
        }
        await save(rows);
      };

      for (const item of rails) {
        await click(page.locator(`[data-sx-rail="${item.key}"]`), item, "rail");
      }

      const edit = page.getByRole("button", { name: "Edit menu", exact: true });
      if (!(await edit.isVisible()))
        await page
          .getByRole("button", { name: "Expand sidebar navigation" })
          .click();
      // Edit menu exposes every role-gated row including sub-places in folded groups.
      await edit.click();
      const panelRows = await page
        .locator("#sx-vshell-panel [data-sx-page]")
        .evaluateAll((items) =>
          items.map((item) => ({
            href: item.getAttribute("href"),
            label: item.innerText.trim(),
            group: item.closest("[data-group]").getAttribute("data-group"),
          })),
        );
      assert.equal(
        new Set(panelRows.map((item) => item.href)).size,
        panelRows.length,
      );
      await page.getByRole("button", { name: "Done", exact: true }).click();
      assert.ok(
        panelRows.length >= 24,
        "The plan includes the role's sub-places",
      );
      for (const item of panelRows) {
        if (page.url() === new URL(item.href, origin).href) {
          const other = rails.find((rail) => rail.key !== item.group);
          await page.locator(`[data-sx-rail="${other.key}"]`).click();
          await verifyPage(page, origin, other.href);
        }
        if (!(await edit.isVisible()))
          await page
            .getByRole("button", { name: "Expand sidebar navigation" })
            .click();
        let row = page.locator(
          `#sx-vshell-panel [data-sx-page=${JSON.stringify(item.href)}]`,
        );
        if (!(await row.isVisible())) {
          const head = page.locator(`#sx-group-${item.group}`);
          if ((await head.getAttribute("aria-expanded")) === "false")
            await head.press("Enter");
          if (!(await row.isVisible())) {
            const parent = await head
              .locator("xpath=..")
              .locator("xpath=..")
              .locator("nav a[href]")
              .first()
              .getAttribute("href");
            if (parent && new URL(parent, origin).href !== page.url()) {
              await page
                .locator(
                  `#sx-vshell-panel [data-group="${item.group}"] [data-sx-page=${JSON.stringify(parent)}]`,
                )
                .click();
              await verifyPage(page, origin, parent);
            }
          }
          row = page.locator(
            `#sx-vshell-panel [data-sx-page=${JSON.stringify(item.href)}]`,
          );
        }
        await click(row, item, "panel");
      }
    } finally {
      await context.close();
    }
  }
  return rows;
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const [, , origin, output, ...selectedRoles] = process.argv;
  if (!origin || !output)
    throw new Error(
      "Usage: sx_vshell_routes.mjs <localhost origin> <results.json>",
    );
  const browser = await chromium.launch();
  try {
    const rows = await checkVShellRoutes(
      browser,
      origin,
      (result) => writeFile(output, JSON.stringify(result, null, 2)),
      selectedRoles.length ? selectedRoles : roles,
    );
    process.exitCode = rows.some((row) => !row.rendered || !row.urlChanged)
      ? 1
      : 0;
  } finally {
    await browser.close();
  }
}
