// @vitest-environment happy-dom
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { expect, it, vi } from "vitest";
import {
  isCompanyApp,
  isCompanyAppUserAgent,
  useCompanyApp,
} from "./company-app";
import { inAppInitScript, keepInAppMark } from "./in-app";

const ua = "Android SalesXrayApp/1.2.3 SalesXrayCompany/1";
it.each([
  null,
  "",
  "SalesXrayCompany/1",
  "SalesXrayApp/1",
  ua + "0",
  ua + ".1",
  "Other" + ua.slice(8),
])("requires both app tokens in %s", (value) => {
  expect(isCompanyAppUserAgent(value)).toBe(false);
});

it("marks before paint and restores both marks on Back while hydrating from the website", async () => {
  const agent = vi.spyOn(navigator, "userAgent", "get").mockReturnValue(ua);
  const root = document.documentElement;
  new Function(inAppInitScript())();
  expect(root.matches("[data-sx-app][data-sx-company]")).toBe(true);
  expect(isCompanyApp()).toBe(true);
  expect(renderToString(createElement(() => String(useCompanyApp())))).toBe(
    "false",
  );
  const stop = keepInAppMark(window);
  root.removeAttribute("data-sx-company");
  window.dispatchEvent(new Event("pageshow"));
  expect(root.hasAttribute("data-sx-company")).toBe(true);
  root.removeAttribute("data-sx-company");
  await vi.waitFor(() =>
    expect(root.hasAttribute("data-sx-company")).toBe(true),
  );
  stop();
  agent.mockRestore();
  root.removeAttribute("data-sx-app");
  root.removeAttribute("data-sx-company");
});
