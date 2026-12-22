import { notFound } from "next/navigation";

import { UploadPreview, type UploadStep } from "./preview";

/**
 * The real New analysis upload (acquisition-studio.tsx) with fictional answers, for
 * tutorials ("Upload a recording you already have"). `?step=picked` has a recording
 * chosen, `?step=details` the "Verify and continue" step with the terms ticked,
 * `?step=analysing` the call being analysed; otherwise the empty upload page.
 * `&at=waiting|listening|finding|writing|ready|failed|short` holds the analysis at
 * that point (finding without it), `&at=walk` goes through it to the report.
 * `?step=sending` sends the recording (a few seconds; `&sent=45` holds it at 45 %)
 * and then goes the whole way to the report; `&refuse=minutes|signed-out|busy` has
 * the server refuse the start, and `?step=analysing&refuse=status` stop answering.
 * `&leave=8` goes to another page after eight seconds: the small card carries on.
 * `?step=words` has the call's lines alone, as they stand under its voice.
 * Each screen is its own step.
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
    step === "sending" ||
    step === "analysing" ||
    step === "words"
      ? step
      : "start";
  return <UploadPreview key={shown} step={shown} />;
}
