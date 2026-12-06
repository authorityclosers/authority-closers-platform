import { notFound } from "next/navigation";
import { RecordingNudgePreview } from "./preview";

export default function Page() {
  if (process.env.AC_SALES_XRAY_REVIEW !== "1") notFound();
  return <RecordingNudgePreview />;
}
