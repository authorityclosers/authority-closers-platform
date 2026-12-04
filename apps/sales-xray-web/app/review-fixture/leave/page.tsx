import { notFound } from "next/navigation";
import { LeavePreview } from "./preview";

export default function Page() {
  if (process.env.NODE_ENV !== "development") notFound();
  return <LeavePreview />;
}
