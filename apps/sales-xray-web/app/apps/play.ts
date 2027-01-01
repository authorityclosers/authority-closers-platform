import { PLAY_OPT_IN_URL, PLAY_STORE_URL } from "./release";
export { PLAY_OPT_IN_URL, PLAY_STORE_URL } from "./release";

export type PlayWords = Readonly<{
  /** Where every Play button goes. */
  url: string;
  /** Under "Android" on /apps and in the Get the app dialog. */
  where: string;
  /** The main action. */
  get: string;
  /** For someone moving from the download-link app. */
  switching: string;
  /** The download-link app's card. */
  cardTitle: string;
  cardMessage: string;
}>;

export function playWords(storeUrl: string | null): PlayWords {
  // A recording the downloaded app hasn't sent yet goes with it when it is
  // uninstalled: check Reports first (orchestrator, 24 Oct 2026).
  const switching =
    "Already using the downloaded app? Keep it until Google Play is available to you and every recording shows as sent in Reports.";
  return storeUrl
    ? {
        url: storeUrl,
        where: "On Google Play",
        get: "Get it on Google Play",
        switching,
        cardTitle: "Sales XRay is now on Google Play",
        cardMessage:
          "Before you uninstall, open Reports and make sure every recording shows as sent. Then switch to Google Play. Your saved calls and leads stay in your account.",
      }
    : {
        url: PLAY_OPT_IN_URL,
        where: "Google Play for invited testers",
        get: "Testers: install from Google Play",
        switching,
        cardTitle: "Sales XRay is moving to Google Play",
        cardMessage:
          "If you have a Play invitation, use Google Play for your next install. Before you uninstall, open Reports and make sure every recording shows as sent. Your saved calls and leads stay in your account. No invite yet? Keep using this app.",
      };
}

export const PLAY = playWords(PLAY_STORE_URL);

/**
 * Changes this phone holds that the server doesn't have yet, said before an
 * uninstall (which deletes them): orchestrator, 24 Oct 2026.
 */
export function unsentLine(count: number): string {
  return `${count === 1 ? "1 change" : `${count} changes`} not sent yet — open Sales XRay online first.`;
}
