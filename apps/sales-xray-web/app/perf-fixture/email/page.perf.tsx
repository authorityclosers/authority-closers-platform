import { notFound } from "next/navigation";
import { EmailSettingsPanel } from "../../email/email-settings";
import { LeadEmail } from "../../email/lead-email";

/** Synthetic browser proof only; ordinary application builds exclude .perf.tsx routes. */
export default function Page() {
  if (process.env.AC_SALES_XRAY_PERF_FIXTURES !== "1") notFound();
  return (
    <main style={{ maxWidth: 900, margin: "0 auto", padding: 16 }}>
      <h1>Email</h1>
      <EmailSettingsPanel />
      <h2>Fictional lead</h2>
      <LeadEmail leadId="00000000-0000-4000-8000-000000000718" />
    </main>
  );
}
