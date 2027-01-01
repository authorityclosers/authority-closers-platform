import { notFound } from "next/navigation";

import { WhatsAppConnectPreview } from "./preview";

/** Local visual review of connecting WhatsApp with a made-up number. Never in a production build. */
export default function Page() {
  if (process.env.NODE_ENV !== "development") notFound();
  return <WhatsAppConnectPreview />;
}
