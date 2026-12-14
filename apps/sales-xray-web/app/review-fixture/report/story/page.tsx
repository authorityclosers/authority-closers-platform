import { notFound } from "next/navigation";

import { EXAMPLE_KINDS } from "../../../xray-report/example";
import type { OutcomeKind } from "../../../xray-report/model";
import { StoryShellPreview } from "./preview";

/**
 * `?example=won|lost|follow_up|decision_pending` shows the 15 Oct doc's
 * illustrative example (default follow_up); `?example=none` shows the
 * fictional Amit call through the real data mapping, and `?example=api` the
 * same call with a saved AI pointer review, exactly as the API sends it;
 * `?example=coach` adds a fictional Brain 4.0 read on Brain 4.0 beta settings
 * (the AI coaching score). `?example=rating&minutes=N` is that call on Brain 4.0
 * settings N minutes (default 1) after its report, before any score lands (the
 * top's "Rating…" states, owner 14 Dec 2026). `&clean=1` hides the development labels for
 * tutorial recordings; the call stays fictional.
 */
export default async function Page({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  if (process.env.NODE_ENV !== "development") notFound();
  const { example, clean, minutes } = await searchParams;
  const plain = clean === "1";
  if (example === "api")
    return <StoryShellPreview key="api" apiStructure clean={plain} />;
  if (example === "rating")
    return (
      <StoryShellPreview
        key={`rating-${minutes}`}
        coach
        ratingMinutes={Number(minutes) || 1}
        clean={plain}
      />
    );
  if (example === "coach")
    return <StoryShellPreview key="coach" apiStructure coach clean={plain} />;
  const kind =
    example === "none"
      ? null
      : EXAMPLE_KINDS.includes(example as OutcomeKind)
        ? (example as OutcomeKind)
        : "follow_up";
  return (
    <StoryShellPreview key={kind ?? "none"} example={kind} clean={plain} />
  );
}
