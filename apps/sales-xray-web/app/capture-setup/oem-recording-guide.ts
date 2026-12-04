/** Guide hints from the Neeti mobile atlas; menus vary with OS/region. A guide is never proof. */
export const OEM_BRANDS = [
  "xiaomi",
  "samsung",
  "oppo",
  "realme",
  "oneplus",
  "vivo",
  "huawei",
  "honor",
  "tecno",
  "infinix",
  "itel",
  "asus",
  "lenovo",
  "motorola",
  "nokia",
  "nothing",
  "google",
] as const;
export type OemBrand = (typeof OEM_BRANDS)[number];
export function oemFamily(brand: string): OemBrand | "other" {
  const value = brand.toLowerCase();
  if (["redmi", "poco", "miui", "hyperos"].includes(value)) return "xiaomi";
  if (value === "iqoo") return "vivo";
  if (value === "hmd") return "nokia";
  if (value === "cmf") return "nothing";
  return OEM_BRANDS.includes(value as OemBrand) ? (value as OemBrand) : "other";
}
export function oemGuide(brand: string) {
  const family = oemFamily(brand);
  const oplus = ["oppo", "realme", "oneplus"].includes(family);
  const steps =
    family === "samsung"
      ? [
          "Choose Samsung Phone in Settings → Apps → Default apps → Phone app.",
          "Samsung Phone → ⋮ → Settings → Record calls → Auto record calls.",
          "Under Always record, include Numbers not in your contacts. If leads are contacts, include those numbers too, or choose All calls.",
        ]
      : oplus
        ? [
            "On Android 12 or later, ODialer may be available for this phone and region. Install it only if the Play listing offers it.",
            "Settings → Apps → Default apps → Phone app → ODialer (or the built-in Phone app).",
            "Phone / ODialer → ⋮ → Settings → Call recording → Record calls automatically → All numbers.",
          ]
        : family === "xiaomi"
          ? [
              "Settings → Apps → Default apps → Phone app: choose Xiaomi Phone if listed. Many Redmi / POCO phones only offer Google Phone.",
              "Xiaomi Phone → ☰ or ⋮ → Settings → Call recording → Record calls automatically → All numbers.",
            ]
          : family === "vivo"
            ? [
                "Settings → Apps → Default apps → Phone: choose vivo Phone. If asked, turn its switch on → OK → Set now.",
                "vivo Phone → ⋮ or ⚙ → Settings → Call recording → Auto record calls → All calls.",
              ]
            : ["huawei", "honor"].includes(family)
              ? [
                  "Settings → Apps → Default apps → Phone: choose the built-in Honor / Huawei Phone app if listed.",
                  "Phone → ⋮ → Settings → Automatic call recording → All calls, if available.",
                ]
              : ["tecno", "infinix", "itel"].includes(family)
                ? [
                    "Settings → App management → Default apps → Phone app: choose the built-in Phone app instead of Google Phone, if listed.",
                    "Phone → ⋮ → Settings → Call recording → Auto record calls → All calls, if available.",
                  ]
                : [
                    "Open Phone → ⋮ or your profile picture → Settings → Call recording (or Record calls).",
                    "If offered, turn on automatic recording for all calls. Some versions use Settings → Network & internet → Call → Advanced → Call recording.",
                  ];
  const battery =
    family === "xiaomi"
      ? "Settings → Apps → Manage apps → Sales X-Ray → Battery saver → No restrictions."
      : ["oppo", "realme", "oneplus"].includes(family)
        ? "Settings → Apps → Sales X-Ray → Battery usage → Allow background activity."
        : family === "vivo"
          ? "Settings → Battery → Background power consumption management → Sales X-Ray → Allow."
          : ["huawei", "honor"].includes(family)
            ? "Settings → Battery → App launch → Sales X-Ray → Manage manually; allow background activity and auto-launch."
            : "Settings → Apps → Sales X-Ray → Battery → Unrestricted (or Allow background activity).";
  const autostart =
    family === "xiaomi"
      ? "Settings → Apps → Permissions → Background autostart → Sales X-Ray → On."
      : ["oppo", "realme", "oneplus"].includes(family)
        ? "Settings → Apps → Auto launch → Sales X-Ray → On."
        : family === "vivo"
          ? "Settings → Apps → Permission management → Autostart → Sales X-Ray → On."
          : ["huawei", "honor"].includes(family)
            ? "Settings → Battery → App launch → Sales X-Ray → Manage manually → Auto-launch."
            : ["tecno", "infinix", "itel"].includes(family)
              ? "Phone Master → App management → Auto-start management → Sales X-Ray → Allow."
              : family === "asus"
                ? "Mobile Manager → PowerMaster → Auto-start manager → Sales X-Ray → Allow."
                : family === "lenovo"
                  ? "Settings → Apps → Auto-start management → Sales X-Ray → Allow, if offered."
                  : "Use the app's Battery / App info screen. This phone may have no separate auto-start switch.";
  return { family, steps, oplus, battery, autostart };
}
