import { notFound } from "next/navigation";

import { VoicePreview } from "./preview";

/**
 * Local visual review of the voice a call is drawn with while its report is
 * made, with a made-up recording. `?phase=picked|sending|listening|finding|
 * writing|ready|rest`, `?arrived=0.4`, `?quiet=1` for a call not measured yet,
 * `?tour=1` for all of them in turn. Never in a production build.
 */
export default async function Page({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  if (process.env.NODE_ENV !== "development") notFound();
  const { phase, arrived, quiet, tour } = await searchParams;
  return (
    <VoicePreview
      phase={typeof phase === "string" ? phase : "listening"}
      arrived={typeof arrived === "string" ? Number(arrived) : undefined}
      quiet={quiet === "1"}
      tour={tour === "1"}
    />
  );
}
