import { Suspense } from "react";

import {
  CampaignsRoute,
  CampaignsSkeleton,
} from "../../campaigns/campaigns-page";

export default function Page() {
  return (
    <Suspense fallback={<CampaignsSkeleton />}>
      <CampaignsRoute />
    </Suspense>
  );
}
