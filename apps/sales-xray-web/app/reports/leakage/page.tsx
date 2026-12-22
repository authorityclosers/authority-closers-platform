import { Suspense } from "react";

import { LeakageRoute, LeakageSkeleton } from "../../leakage/leakage-page";

export default function Page() {
  return (
    <Suspense fallback={<LeakageSkeleton />}>
      <LeakageRoute />
    </Suspense>
  );
}
