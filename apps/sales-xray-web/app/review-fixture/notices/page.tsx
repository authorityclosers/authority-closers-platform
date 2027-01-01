import { notFound } from "next/navigation";

import { NoticesPreview } from "./notices-preview";

export default function NoticesFixture() {
  if (process.env.NODE_ENV !== "development") notFound();
  return <NoticesPreview />;
}
