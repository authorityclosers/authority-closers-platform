import { Suspense } from "react";

import {
  TrackingRoute,
  TrackingSkeleton,
} from "../../../campaigns/tracking-page";

export default function Page() {
  return (
    <Suspense fallback={<TrackingSkeleton />}>
      <TrackingRoute />
    </Suspense>
  );
}
