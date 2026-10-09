import { AcquisitionStudio } from "./acquisition-studio";
import { HomeEntry } from "./home-entry";
import { StandaloneStudio } from "./standalone-studio";
import {
  requestedExistingCallId,
  type SalesXraySearchParams,
} from "./existing-call-entry";

export default async function Page({
  searchParams,
}: {
  searchParams: Promise<SalesXraySearchParams>;
}) {
  const staticPreview = process.env.AC_SALES_XRAY_STATIC_PREVIEW === "1";
  const params = staticPreview ? null : await searchParams;
  const studioEntry =
    staticPreview ||
    ["call", "new", "sx-fixture", "sx-review-local"].some(
      (key) => params?.[key] !== undefined,
    );
  if (!studioEntry) return <HomeEntry />;
  const requestedCallId = params ? requestedExistingCallId(params) : undefined;
  return (
    <StandaloneStudio>
      <AcquisitionStudio
        requestedCallId={requestedCallId}
        deferRouteSelection={staticPreview}
      />
    </StandaloneStudio>
  );
}
