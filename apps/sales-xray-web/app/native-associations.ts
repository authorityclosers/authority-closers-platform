import configured from "./native-associations.json";
import { publicOrigin } from "./oauth-discovery";

const PATHS = [
  "/leads",
  "/leads/*",
  "/analysis",
  "/analysis/*",
  "/dashboard",
  "/dashboard/",
  "/organisation/invites",
  "/organisation/invites/",
];
const FINGERPRINT = /^([0-9A-F]{2}:){31}[0-9A-F]{2}$/;
const APP_ID = /^[A-Z0-9]{10}\.com\.authorityclosers\.salesxray$/;

type Signing = {
  androidSha256CertFingerprints: string[];
  appleAppId: string | null;
};

/** Public signing identities must be verified by the store admin before association activates. */
export function associations(signing: Signing = configured) {
  const fingerprints = signing.androidSha256CertFingerprints;
  return {
    android:
      fingerprints.length > 0 &&
      fingerprints.every((value) => FINGERPRINT.test(value))
        ? [
            {
              relation: ["delegate_permission/common.handle_all_urls"],
              target: {
                namespace: "android_app",
                package_name: "com.authorityclosers.salesxray",
                sha256_cert_fingerprints: fingerprints,
              },
            },
          ]
        : [],
    apple: {
      applinks: {
        apps: [],
        details:
          signing.appleAppId && APP_ID.test(signing.appleAppId)
            ? [
                {
                  appID: signing.appleAppId,
                  paths: PATHS,
                },
              ]
            : [],
      },
    },
  };
}

export function associationAnswer(
  request: Request,
  platform: "android" | "apple",
) {
  if (publicOrigin(request.headers) !== "https://app.salesxray.in") {
    return Response.json({ error: "not_found" }, { status: 404 });
  }
  return Response.json(associations()[platform], {
    headers: { "cache-control": "public, max-age=300" },
  });
}
