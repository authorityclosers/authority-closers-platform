import { Suspense } from "react";

import { LeadsRoute } from "./leads-page";
import { LeadsWaiting } from "./leads-skeleton";
import { serverLeads } from "./leads-server";

export default async function Page({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const initial = await serverLeads(searchParams);
  return (
    <Suspense fallback={<LeadsWaiting />}>
      <LeadsRoute initial={initial} />
    </Suspense>
  );
}
