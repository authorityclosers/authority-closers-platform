import { notFound } from "next/navigation";

import { CallStoryPreview } from "./call-story-preview";

/** Local visual review of a call's story with made-up calls. Never in a production build. */
export default function Page() {
  if (process.env.NODE_ENV !== "development") notFound();
  return <CallStoryPreview />;
}
