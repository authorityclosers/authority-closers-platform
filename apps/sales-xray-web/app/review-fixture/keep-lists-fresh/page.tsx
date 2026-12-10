import { notFound } from "next/navigation";

import { OlderFixture } from "../older/preview";

export default function Page() {
  if (process.env.NODE_ENV !== "development") notFound();
  return <OlderFixture settings />;
}
