import { notFound } from "next/navigation";

import { UUID } from "../../../../acquisition-client";
import { CallStoryPage } from "../../../../call-story/call-story-page";
import { ReportSettingsWarmUp } from "../../../../report-settings-warm";

// As the call's report page: the static preview build needs one concrete path,
// real calls render on demand and any other id is not found.
export function generateStaticParams() {
  return [{ callId: "preview" }];
}

export default async function Page({
  params,
}: {
  params: Promise<{ callId: string }>;
}) {
  const { callId } = await params;
  if (!UUID.test(callId)) notFound();
  return (
    <>
      <ReportSettingsWarmUp />
      <CallStoryPage callId={callId} />
    </>
  );
}
