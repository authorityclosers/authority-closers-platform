import { notFound } from "next/navigation";
import { RecordingNudgePreview } from "./preview";

export default async function Page({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  if (process.env.AC_SALES_XRAY_REVIEW !== "1") notFound();
  const { state } = await searchParams;
  return (
    <RecordingNudgePreview state={typeof state === "string" ? state : "all"} />
  );
}
