import { Suspense } from "react";
import { notFound } from "next/navigation";
import { RecordingSourcePreview } from "./preview";

export default function Page() {
  if (process.env.NODE_ENV !== "development") notFound();
  return (
    <Suspense fallback={null}>
      <RecordingSourcePreview />
    </Suspense>
  );
}
