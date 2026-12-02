import { expect, it } from "vitest";

import { appOrigin } from "./app-origin";

it("shares canonical links from legacy native shells without crossing environments", () => {
  expect(appOrigin("https://salesxray.authorityclosers.com")).toBe(
    "https://app.salesxray.in",
  );
  expect(appOrigin("https://salesxray-staging.authorityclosers.com")).toBe(
    "https://app-staging.salesxray.in",
  );
  for (const origin of [
    "https://app.salesxray.in",
    "https://app-staging.salesxray.in",
    "http://localhost:3016",
    "https://salesxray.authorityclosers.com.evil.example",
  ]) {
    expect(appOrigin(origin)).toBe(origin);
  }
});
