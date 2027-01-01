import { Suspense } from "react";

import { CommissionRoute, CommissionSkeleton } from "./commission-page";

export default function Page() {
  return (
    <Suspense fallback={<CommissionSkeleton />}>
      <CommissionRoute />
    </Suspense>
  );
}
