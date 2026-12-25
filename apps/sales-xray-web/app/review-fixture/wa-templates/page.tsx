import { Suspense } from "react";

import { notFound } from "next/navigation";

import { Preview } from "./preview";

export default function Page() {
  if (process.env.NODE_ENV !== "development") notFound();
  return (
    <Suspense fallback={<p>Loading message templates…</p>}>
      <Preview />
    </Suspense>
  );
}
