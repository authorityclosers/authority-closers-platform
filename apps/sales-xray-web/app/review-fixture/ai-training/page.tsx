import { readFileSync } from "node:fs";
import { join } from "node:path";

import { notFound } from "next/navigation";

import { AiTrainingPreview } from "./ai-training-preview";

/** Local visual review of teaching the AI with a made-up company. Never in a production build. */
export default function Page() {
  if (process.env.NODE_ENV !== "development") notFound();
  const trades = JSON.parse(
    readFileSync(
      join(
        process.cwd(),
        "../../packages/python/ac_platform/lead_desk/company_profile/trades.json",
      ),
      "utf8",
    ),
  ) as unknown;
  return <AiTrainingPreview trades={trades} />;
}
