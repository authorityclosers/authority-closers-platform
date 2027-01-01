/** The two addresses, apart from the pages' code: the menus carry only these. */
export const CAMPAIGNS_HREF = "/reports/campaigns";
/** Campaigns with the sheet for Google's account and statement open. */
export const GOOGLE_SETUP_HREF = `${CAMPAIGNS_HREF}?google=choose`;
export const TRACKING_HREF = "/reports/campaigns/tracking";
/** The one place a Pixel ID is put in: this website's, `use` already written. */
export const pixelHref = (site: string, use?: string) =>
  `${TRACKING_HREF}?site=${encodeURIComponent(site)}${use ? `&id=${encodeURIComponent(use)}` : ""}`;
