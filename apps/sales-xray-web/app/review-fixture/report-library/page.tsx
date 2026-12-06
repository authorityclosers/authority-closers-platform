import { notFound } from "next/navigation";
import { ReportLibraryPreview } from "./preview";

/** Fictional read-only loader proof. Never available in a production build. */
export default function Page() {
  if (process.env.NODE_ENV !== "development") notFound();
  return <ReportLibraryPreview />;
}
