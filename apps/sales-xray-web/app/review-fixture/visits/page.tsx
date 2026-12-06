import { notFound } from "next/navigation";
import { VisitsPreview } from "./visits-preview";
export default function Page() {
  if (process.env.NODE_ENV !== "development") notFound();
  return <VisitsPreview />;
}
