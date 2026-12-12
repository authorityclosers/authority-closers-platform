import { notFound } from "next/navigation";

import { AskDipakVideoPreview } from "./preview";

/** Local visual review of Ask Dipak's video answers. Never in a production build. */
export default function Page() {
  if (process.env.NODE_ENV !== "development") notFound();
  return <AskDipakVideoPreview />;
}
