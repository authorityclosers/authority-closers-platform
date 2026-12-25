import { notFound } from "next/navigation";

import { TeamPreview } from "../../organisation/steps/team-preview";

export default function Page() {
  if (process.env.NODE_ENV !== "development") notFound();
  return <TeamPreview />;
}
