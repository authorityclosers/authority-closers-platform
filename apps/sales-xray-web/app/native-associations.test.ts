import { expect, it } from "vitest";

import { GET as android } from "./.well-known/assetlinks.json/route.discovery";
import { GET as apple } from "./.well-known/apple-app-site-association/route.discovery";
import { associations } from "./native-associations";

it("does not invent signing identities or associate staging or hostile hosts", async () => {
  expect(associations().android).toEqual([]);
  expect(associations().apple.applinks.details).toEqual([]);
  for (const host of [
    "app-staging.salesxray.in",
    "app.salesxray.in.evil.example",
  ]) {
    const request = new Request("https://internal/", {
      headers: { "x-forwarded-host": host },
    });
    expect(android(request).status).toBe(404);
    expect(apple(request).status).toBe(404);
  }
  const request = new Request("https://internal/", {
    headers: { "x-forwarded-host": "app.salesxray.in" },
  });
  expect(android(request).status).toBe(200);
  expect(android(request).headers.get("content-type")).toContain(
    "application/json",
  );
  expect(await apple(request).json()).toEqual({
    applinks: { apps: [], details: [] },
  });
});

it("binds verified identities to the exact package and scoped user pages", () => {
  const fingerprint = Array(32).fill("AB").join(":");
  const result = associations({
    androidSha256CertFingerprints: [fingerprint],
    appleAppId: "ABC1234567.com.authorityclosers.salesxray",
  });
  expect(result.android[0].target).toEqual({
    namespace: "android_app",
    package_name: "com.authorityclosers.salesxray",
    sha256_cert_fingerprints: [fingerprint],
  });
  expect(result.apple.applinks.details[0].paths).toContain(
    "/organisation/invites",
  );
  expect(result.apple.applinks.details[0].paths).not.toContain("*");
  expect(result.apple.applinks.details[0].paths).not.toContain("/v1/*");
  const invalid = associations({
    androidSha256CertFingerprints: ["upload-key-placeholder"],
    appleAppId: "OTHER.com.evil.app",
  });
  expect(invalid.android).toEqual([]);
  expect(invalid.apple.applinks.details).toEqual([]);
});
