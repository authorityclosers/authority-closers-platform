import { notFound } from "next/navigation";

import { UploadPreview, type UploadStep } from "./preview";

/**
 * The real New analysis upload (acquisition-studio.tsx) with fictional answers, for
 * tutorials ("Upload a recording you already have"). `?step=picked` has a recording
 * chosen, `?step=details` the "Verify and continue" step with the terms ticked,
 * `?step=analysing` the call being analysed; otherwise the empty upload page.
 * `&at=waiting|listening|finding|writing|ready|failed|short` holds the analysis at
 * that point (finding without it), `&at=walk` goes through it to the report.
 * `?step=words` has the call's lines alone, as they stand under its voice.
 * Each screen is its own step: "Analyse my call" stays on the details step here.
 * Nothing leaves the browser. Never in a production build.
 */
export default async function Page({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  if (process.env.NODE_ENV !== "development") notFound();
  const { step } = await searchParams;
  const shown: UploadStep =
    step === "picked" ||
    step === "details" ||
    step === "analysing" ||
    step === "words"
      ? step
      : "start";
  return <UploadPreview key={shown} step={shown} />;
}
