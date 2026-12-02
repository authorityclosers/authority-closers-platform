/** Canonical addresses for links people share; transport and OAuth keep their own origin. */
export function appOrigin(origin: string): string {
  switch (origin) {
    case "https://salesxray.authorityclosers.com":
      return "https://app.salesxray.in";
    case "https://salesxray-staging.authorityclosers.com":
      return "https://app-staging.salesxray.in";
    default:
      return origin;
  }
}
