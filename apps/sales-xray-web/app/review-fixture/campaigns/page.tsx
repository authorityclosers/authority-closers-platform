import { notFound } from "next/navigation";

import { CampaignsPreview } from "./campaigns-preview";

/** Local visual review of Campaigns and "Is tracking working?". Never in a production build. */
export default function Page() {
  if (process.env.NODE_ENV !== "development") notFound();
  return <CampaignsPreview />;
}
