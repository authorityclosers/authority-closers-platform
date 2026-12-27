import { Suspense } from "react";

import { MoneyRoute, MoneySkeleton } from "./money-page";

export default function Page() {
  return (
    <Suspense fallback={<MoneySkeleton />}>
      <MoneyRoute />
    </Suspense>
  );
}
