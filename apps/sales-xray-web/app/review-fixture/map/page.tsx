import { notFound } from "next/navigation";

import { MapPreview } from "./map-preview";

/** Local visual review of the map with a made-up company. Never in a production build. */
export default function Page() {
  if (process.env.NODE_ENV !== "development") notFound();
  return <MapPreview />;
}
