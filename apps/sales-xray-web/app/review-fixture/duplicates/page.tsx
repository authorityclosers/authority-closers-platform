import { notFound } from "next/navigation";
import { Suspense } from "react";

import { DuplicatesPreview } from "./duplicates-preview";

/** Local visual review of Settings > Duplicates with made-up leads. Never in a production build. */
export default function Page() {
  if (process.env.NODE_ENV !== "development") notFound();
  return (
    <Suspense fallback={null}>
      <DuplicatesPreview />
    </Suspense>
  );
}
