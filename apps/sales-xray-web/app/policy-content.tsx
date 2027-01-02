import Link from "next/link";

import { PolicyFooter } from "./policy-footer";
import { PricingCatalogue } from "./pricing-catalogue";
import type { Plan } from "./billing/contract";
import styles from "./policy-pages.module.css";
import { EmailText } from "./email-text";

export type PolicySlug =
  | "pricing"
  | "terms"
  | "privacy"
  | "refunds"
  | "delivery"
  | "contact"
  | "data-deletion";

const TITLES: Record<PolicySlug, string> = {
  pricing: "Pricing",
  terms: "Terms of service",
  privacy: "Privacy policy",
  refunds: "Refund and cancellation policy",
  delivery: "Delivery policy",
  contact: "Contact us",
  "data-deletion": "Data deletion",
};

// Each page's own "Last updated" date.
const UPDATED: Record<PolicySlug, [string, string]> = {
  pricing: ["2026-10-03", "3 October 2026"],
  terms: ["2026-10-03", "3 October 2026"],
  // What AI replies may remember and use beside the chat.
  privacy: ["2027-01-01", "1 January 2027"],
  refunds: ["2026-10-16", "16 October 2026"],
  delivery: ["2026-10-03", "3 October 2026"],
  contact: ["2026-10-16", "16 October 2026"],
  "data-deletion": ["2027-01-02", "2 January 2027"],
};

type Section = {
  title: string;
  paragraphs?: string[];
  bullets?: string[];
};

const SECTIONS: Partial<Record<PolicySlug, Section[]>> = {
  "data-deletion": [
    {
      title: "How to ask",
      paragraphs: [
        "In Sales XRay, open Settings, then Delete account, and type DELETE to confirm. If Delete account is not there, as on the website, open Sign-in & security first. Your account closes at once and you are signed out on every device. We send confirmation if your account has an email address.",
        "If a company login is linked to another sign-in, use your own sign-in to close the whole account. If you lost access or have no account email, use Delete account on the sign-in page or contact us with your company and login. Do not send a password. We verify your identity before deleting the account.",
        "Your company keeps calls on its leads when you leave or delete your account.",
        'Or email admin@authorityclosers.com from the email address your data is linked to, with the subject "Delete my data". Say what you want deleted: your whole account, particular recordings or reports, or a lead.',
        "If you have a Sales XRay account, you can also ask for a recording or report to be deleted from inside your account.",
      ],
    },
    {
      title: "If you own an organisation",
      paragraphs: [
        "If your organisation has other members, make one of them an owner first (Organisation, then Members), so your team keeps its workspace. An organisation you are the only member of closes with your account.",
      ],
    },
    {
      title: "Leads from Facebook or Instagram forms",
      paragraphs: [
        "Businesses that use Sales XRay can receive the answers you give in their Facebook or Instagram lead forms, such as your name, phone number and email address. That business decides how it uses your details, so you can also ask it directly.",
        "To have such a lead deleted from Sales XRay, email us the phone number or email address you entered in the form. We delete the lead and tell the business that we have.",
      ],
    },
    {
      title: "Businesses that connected a Facebook Page",
      paragraphs: [
        "In Sales XRay, open Leads, then Sources, and disconnect the Page. New leads stop arriving at once.",
        "To remove Sales XRay's access at Meta as well, open Facebook Settings, then Business integrations, and remove Sales XRay Leads.",
        "To delete the leads already received, or the stored connection to your Page, email us.",
      ],
    },
    {
      title: "If you signed in with Facebook",
      paragraphs: [
        "We keep only your Facebook person id and the name and email Facebook shared, to sign you in. Ask for your account to be deleted as above and they go with it.",
        "To remove Sales XRay at Facebook too, open Facebook Settings, then Apps and websites, and remove Sales XRay Sign-in.",
      ],
    },
    {
      title: "What we delete",
      bullets: [
        "Account details: name, email address and mobile number.",
        "Recordings, transcripts and reports.",
        "Leads and what is stored with them, including lead-form answers, notes and call history.",
        "The stored connection to a Facebook Page.",
      ],
    },
    {
      title: "When",
      paragraphs: [
        "We confirm that we received your request as soon as it arrives, and complete the deletion within 2 days. If you change your mind, write to us before then.",
      ],
    },
    {
      title: "What we keep",
      bullets: [
        "Invoices and payment records that tax law requires us to keep.",
        "Audit records that show a request was made and carried out.",
        "Backups and copies held by our service providers, which this request does not delete.",
      ],
    },
    {
      title: "More",
      paragraphs: ["See the Privacy policy at /privacy."],
    },
  ],
  delivery: [
    {
      title: "Online service",
      paragraphs: [
        "Sales XRay is an online software service. Nothing is shipped.",
        "Your plan and analysis minutes are added to your account after our server receives payment confirmation from Razorpay.",
        "You use the service in your browser at the Sales XRay website. Reports are delivered in your account, and you can download them where your plan allows.",
        "If your plan minutes do not appear after a successful payment, email us with your order number so we can investigate.",
      ],
    },
  ],
  refunds: [
    {
      title: "Cancellation",
      paragraphs: [
        "You can cancel at any time to stop the next renewal. Your plan stays active until the end of the period you have paid for. We do not charge a cancellation fee.",
      ],
    },
    {
      title: "Subscription refunds",
      paragraphs: [
        "If you ask within 7 days of a new subscription payment and have not used any minutes from it, we refund the full amount.",
        "After you use minutes, that period's payment is not refundable. Unused minutes do not turn into money.",
      ],
    },
    {
      title: "Top-up refunds",
      paragraphs: [
        "Top-up packs are refundable within 7 days only if none of the pack's minutes have been used.",
      ],
    },
    {
      title: "Failed, duplicate, or incorrect charges",
      paragraphs: [
        "Failed, duplicate or wrongly charged payments are refunded in full. To report a problem, email admin@authorityclosers.com from your account email and include the order number.",
      ],
    },
    {
      title: "How refunds are paid",
      paragraphs: [
        "Refunds are paid to the original payment method through Razorpay. The provider and your bank control when the credit appears.",
      ],
    },
    {
      title: "How to ask",
      paragraphs: [
        "Email admin@authorityclosers.com from your account email and include your order number.",
      ],
    },
    {
      title: "Organisation plans",
      paragraphs: [
        "Only an owner of the organisation can cancel or ask for a refund.",
      ],
    },
  ],
  terms: [
    {
      title: "1. Who we are",
      paragraphs: [
        'Sales XRay is provided by Vikriya Solutions LLP, trading as Estate Autopilots, Pune, India ("we"). By creating an account or paying for a plan, you agree to these terms.',
      ],
    },
    {
      title: "2. The service",
      paragraphs: [
        "Sales XRay analyses sales-call recordings that you upload and produces written reports and coaching suggestions. Reports use automated analysis and may contain mistakes. Use them as guidance, not as the only basis for employment, legal or financial decisions.",
      ],
    },
    {
      title: "3. Your account",
      paragraphs: [
        "Keep your sign-in secure. You are responsible for activity in your account. Organisation owners decide who joins their organisation and what members can see.",
      ],
    },
    {
      title: "4. Recordings and consent",
      paragraphs: [
        "Upload only recordings you are allowed to use. You must have every participant's consent to record and analyse the call, as the law that applies to you requires. Do not upload recordings of minors or special-category personal data unless the law allows it.",
      ],
    },
    {
      title: "5. Acceptable use",
      paragraphs: [
        "Do not misuse the service, try to break its security, resell it without our written agreement, or upload unlawful content.",
      ],
    },
    {
      title: "6. Plans and payment",
      bullets: [
        "Plan prices, billing intervals, and included details are shown in the current catalogue and at checkout. Review the amount shown before you confirm payment.",
        "Monthly and yearly subscriptions continue under the payment authorization and provider rules for the selected plan. A later charge may require approval from your bank or payment method. We do not promise a separate Sales XRay reminder before each renewal.",
        "You can cancel at any time to stop the next renewal. Your current paid period remains active until it ends.",
        "Usage is based on the duration processed for each analysed recording. Minutes expire or roll over as shown in the plan details.",
        "Plan payments use Razorpay hosted checkout. Razorpay handles payment credentials entered there. Sales XRay receives payment status and transaction references needed to provide the service, not complete card credentials.",
      ],
    },
    {
      title: "7. Cancellation and refunds",
      paragraphs: ["See the Refund and cancellation policy at /refunds."],
    },
    {
      title: "8. Your content",
      paragraphs: [
        "You own your recordings and reports. We use them to provide the service for the retention period shown in the applicable plan and processing notice. You may request deletion from your account. A deletion request queues removal from active Sales XRay stores. Audit records remain, and this process does not delete backups or provider-held copies; separate retention periods for those copies are not stated here.",
      ],
    },
    {
      title: "9. Our service",
      paragraphs: [
        "The software, report designs and analysis methods belong to us. We may change features. We will tell you before a change that reduces what a paid plan includes.",
      ],
    },
    {
      title: "10. Liability",
      paragraphs: [
        'The service is provided "as is". To the extent the law allows, our total liability for any claim is limited to the amount you paid us in the 3 months before the claim. We are not liable for indirect or consequential loss.',
      ],
    },
    {
      title: "11. Ending",
      paragraphs: [
        "You may close your account at any time. We may suspend accounts that break these terms, after notice where reasonable.",
      ],
    },
    {
      title: "12. Law",
      paragraphs: [
        "These terms are governed by the laws of India. The courts at Pune, Maharashtra have jurisdiction.",
      ],
    },
    {
      title: "13. Changes and contact",
      paragraphs: [
        "We may update these terms and will show the date of the latest version. For questions, see /contact.",
      ],
    },
  ],
  privacy: [
    {
      title: "Who is responsible",
      paragraphs: [
        "Sales XRay is a product of Authority Closers. Subscriptions are sold and invoiced by Vikriya Solutions LLP, trading as Estate Autopilots, Pune. Contact: admin@authorityclosers.com.",
      ],
    },
    {
      title: "What we collect",
      bullets: [
        "Account details: name, email address, and mobile number.",
        "Your recordings, transcripts, and reports.",
        "The leads a business keeps in Sales XRay: their name, phone number, email address, company, city, what they are interested in and any other details the business or its lead forms give, and what its team adds to them, such as the stage, notes, follow-ups, meetings and the deal amount.",
        "When your team uses Money to collect, we keep the amounts customers owe, due dates, payments, remaining balances and the payment method your team records against a lead. This helps your team follow up and reconcile payments.",
        "Usage and billing records, including plan, minutes, and orders.",
        "If you use Google sign-in, the Google account identifier and basic profile information needed to authenticate or link your identity. We do not receive your Google password. We keep your first and last name, language setting, Google Workspace email domain when supplied, and a small copy of your Google profile photo.",
        "Razorpay processes payment credentials entered in its hosted checkout. Sales XRay receives payment status and transaction references, not complete card credentials.",
        "If a business connects its WhatsApp number, Facebook Page or Instagram account to Sales XRay: the messages people send that business there, and the business's replies.",
        "Chats may include photos, videos and voice notes.",
        "A problem report can include an image, a voice note, recent actions, loading times and errors to help diagnose the problem.",
        "How you use the app and how fast it responds: screens, taps, response times, errors, page speed, the app version and the type of device and network, and masked replays and heatmaps of how pages are used. See Usage analytics, below.",
      ],
    },
    {
      title: "Android app: calls and recordings",
      paragraphs: [
        "In the Android version for manual call logging, tapping Call opens your phone's dialer. This version does not read your phone's call history or search for recordings. When you return, you can save the result and a follow-up. If you called outside the app, open the lead and log the call by hand.",
        "Other Android versions may ask to read your call log (phone number, time, duration and call type, such as incoming, outgoing or missed). Some also ask for phone state (whether a call is ringing, connected or ended) or recordings saved by your dialer. With your permission, these versions use that information to match calls and recordings to leads and show their call history. Reading the call log does not record call audio.",
        "Where available, automatic work-call logging is optional and requires a signed-in company account. After you enable it and grant permission, it can check call history in the background, including when the app is closed. Only calls matching that workspace's leads are uploaded; other calls are not uploaded.",
        "Versions with recording access read saved recordings through audio permission or a recording folder you choose. A lead-call recording is uploaded for analysis only after you accept its processing terms, or enable automatic upload for that folder after accepting the automatic-upload terms. The accepted terms identify the analysis providers, purpose and retention. Audio and transcripts are shared with the analysis providers described below; call metadata is stored in your workspace to provide the service.",
        "Where available, you can turn off work-call logging and automatic uploads in the app, stop sharing a recording folder or revoke permissions in Android Settings. This stops future access or upload for that feature; it does not delete data already uploaded. For deletion of uploaded calls, recordings or your account, see /data-deletion. Recordings saved by your dialer remain on your phone unless you delete them there.",
      ],
    },
    {
      // Facts from the app itself (sales-xray-apps, apps/phone/ios): its
      // Info.plist, its packages and its plugins.
      title: "iPhone app",
      paragraphs: [
        "The iPhone app asks for the microphone and for Apple's speech recognition only when you use a mic in it. On iPhone, Apple may process your speech to turn questions and practice answers into text. You can edit a question before sending it. Spoken practice answers may go straight into the exercise. A voice note you record for a bug report is sent as audio with that report.",
        "The microphone check in company setup turns the microphone on for a moment to see that it works. Nothing is recorded or sent.",
        "If you choose to take a photo, for example for your profile, your iPhone asks for the camera. It reaches Sales XRay only if you choose to use that photo.",
        "The iPhone app cannot read your phone's call log or the call recordings saved on your phone. A recording reaches Sales XRay only when you choose the file and upload it.",
        "Microsoft Clarity does not run in the iPhone app, and the app does not include Firebase Crashlytics. The company apps for iPhone and Android do not collect web usage analytics or record session replays.",
      ],
    },
    {
      title: "Why we use it",
      bullets: [
        "To provide analysis and reports.",
        "To run your account, plan, and billing.",
        "To keep the service secure.",
        "To make Sales XRay faster, easier to use and cheaper to run (usage analytics).",
        "To meet legal and tax duties.",
      ],
    },
    {
      title: "Who we share with",
      bullets: [
        "Hosting and analysis service providers needed to operate Sales XRay. Before an analysis starts, the processing plan shows the analysis provider and purpose and asks you to accept that processing.",
        "Razorpay for payments made through its hosted checkout.",
        // The owner agreed these words (20 Dec 2026): lead_desk/journey/providers.
        "If a business connects an ad account (Meta, Google Ads, LinkedIn, TikTok or Microsoft Advertising) and switches on sending, we tell that platform when a lead reaches a stage: the stage or event name and the time, the lead's email address and phone number in scrambled (hashed) form, and the platform's own lead, click or browser ID if we have it. LinkedIn does not get the phone number. We may also send our own ID for the lead or event and, to Meta, the lead's country, both hashed. This can include leads the team typed in, not only leads from ads. We do not send names, notes, deal amounts or call details.",
        "Google (the Gemini API, provided by Google LLC), to draft replies to messages, only for a business that switches on AI replies. See AI replies to messages, below.",
        "Anthropic (the Claude API, provided by Anthropic PBC, USA), to draft replies to messages, only for a business that switches on AI replies. See AI replies to messages, below.",
        "Google (the Gemini API, provided by Google LLC), to write answers in Ask Dipak. See Ask Dipak's AI, below.",
        "Google (Firebase Crashlytics, provided by Google LLC), for crash reports from the Android app. From app version 1.0.26 they follow the usage analytics switch. See Usage analytics, below.",
        "Microsoft (Microsoft Clarity, provided by Microsoft Corporation, USA), for masked replays and heatmaps of how pages are used, only while usage analytics is on. See Usage analytics, below.",
        // The owner's words, verbatim (27 Oct 2026; a test pins them).
        "When you connect an AI assistant such as ChatGPT or Claude, it can read the calls, reports and leads you allow, including your leads' contact details, only while you stay connected.",
        "Sales XRay does not use your recordings or reports to target advertising.",
      ],
    },
    {
      // The notice's words, version sx-product-analytics-2026-10-28-v3 (telemetry/sales_xray.py
      // NOTICES; a test pins them). New words are a new version there.
      title: "Usage analytics",
      paragraphs: [
        "Sales X-Ray records how its app is used and how fast it responds, to make it faster, easier to use and cheaper to run. It records the screens and report sections you open and for how long, taps and how quickly the app responds to them, errors, page speed, the app version and the type of device and network. In the Android app it also records how the app itself runs (how fast it starts, how smoothly it draws and why it last closed), the phone's make, model, Android and WebView versions, its memory and free-storage tier, its battery-saver and notification settings, its network type and speed tier, and which of the app's permissions are on. It never records call content, transcripts, lead names, phone numbers, email addresses, contacts or location. Records are kept for 180 days and are never used to score you or to set your access, payments or plan.",
        "This is on in every workspace unless it is turned off. You can turn it off for yourself at any time in Settings, Privacy; an owner or admin can turn it off for the whole workspace there. Sandbox workspaces never record it. Crash reports from the Android app go to Firebase Crashlytics (provided by Google); from app version 1.0.26 they stop too when this is turned off.",
        "While this is on for someone signed in, Sales X-Ray may also use Microsoft Clarity (provided by Microsoft Corporation, USA) to see where its screens are hard to use: replays of how pages are used and heatmaps of taps and scrolling, on the web and in the Android app. All text, and everything in leads, calls, reports, transcripts and chats, is masked on your device before anything reaches Clarity, and Sales X-Ray never tells Clarity who you are. Clarity stores two cookies of its own to link a visit's pages, keeps replays for 30 days (13 months for one we save to study) and heatmaps for 13 months. When this is turned off, Clarity stops from the next time the app opens.",
      ],
    },
    {
      title: "AI service providers for call analysis",
      bullets: [
        "Google (the Gemini API, provided by Google LLC): the call audio and its transcript, to transcribe the call and to prepare and score your coaching report. Under Google's paid Gemini API terms, the data is not used to train Google's models.",
        "OpenAI (the OpenAI API, provided by OpenAI, L.L.C., USA): the call transcript as text, never the audio, to prepare and score your coaching report. Data sent to the OpenAI API is not used to train OpenAI's models. Sales XRay asks OpenAI not to store its answers. OpenAI keeps API data in its abuse-monitoring logs for up to 30 days, or longer only where the law requires; once OpenAI grants zero data retention for Sales XRay, it keeps none there.",
      ],
      paragraphs: [
        "Before an analysis starts, the upload terms for that call name which of these providers will process it, and you accept that processing. These providers may process the data outside India.",
        "Calls analysed before 21 October 2026 were transcribed by ElevenLabs (its Scribe speech-to-text API), which keeps that data under its published API terms.",
      ],
    },
    {
      title: "AI replies to messages",
      paragraphs: [
        "A business that uses Sales XRay can switch on AI replies for the messages people send it on WhatsApp, Messenger or Instagram. To draft a reply, Sales XRay then sends Google (the Gemini API, provided by Google LLC) the business's own description of itself and the words of up to the last 10 messages in that one conversation. If the person did not come from a Facebook or Instagram lead form, their first name is sent too. If the business keeps things to send, such as a price list, their names are sent too, never the files or what is in them.",
        "Sales XRay does not send Google the answers given in Facebook or Instagram lead forms, or the phone number or email address saved with a lead.",
        // Named here before anything is sent: lead_desk/ai_replies/companies.py (a test holds them together).
        "Anthropic (the Claude API, provided by Anthropic PBC, USA) can draft the reply in place of Google. It gets the same as Google and never more: no lead form answers, no saved phone number or email address, and no call recording or transcript. If one of the two does not answer in time, Sales XRay asks the other.",
        // lead_desk/ai_replies/memory.py, founder_says.py and from_calls.py; each has a switch of its own.
        "The business can let the AI remember. Sales XRay then keeps short notes of what a person wrote in these chats, such as what they want, their budget and what was promised, and sends them with the person's next message to the company that drafts the reply. The business can see, correct and delete each note, and all of them are deleted with the person's record. The business can also let the AI use answers its founder has opened to the team.",
        "If the business switches it on, Google also gets a few short facts that Sales XRay already took from the business's own calls with that person. Anthropic never gets them, and they are never used for a person who came from a Facebook or Instagram lead form.",
        "Under Anthropic's commercial terms it may not train its models on this data. Anthropic keeps it for up to 30 days, or longer if it was flagged for breaking Anthropic's usage policy (up to 2 years; safety scores about it for up to 7 years) or if the law requires it. It may process the data outside India.",
        "The business chooses whether a person at the business reads each draft before it is sent, or whether replies are sent automatically. AI replies answer only about the business, hand the conversation to a person on complaints, on anything they cannot answer from the business's own description, or when you ask for a person, and stop when you reply STOP.",
      ],
    },
    {
      // What ask_dipak/chat_http.py and provider_hub/mentor.py send; the iPhone
      // app's question is ask-dipak/ai-consent.tsx.
      title: "Ask Dipak's AI",
      paragraphs: [
        "Ask Dipak uses Google (the Gemini API, provided by Google LLC) to write its answers. To write one, Sales XRay sends Google your question as text, earlier messages in the same chat, and the lessons by Dipak that match it.",
        "Sales XRay does not add your name, email address, leads, calls or recordings, or messages from your other chats. Anything you type in the chat yourself is sent as you wrote it.",
        "In the iPhone app, Sales XRay asks for your permission before your first message goes to Google. If you choose Not now, Sales XRay does not send your question to Google.",
      ],
    },
    {
      title: "How long we keep it",
      paragraphs: [
        "The plan and accepted processing plan show the retention period for recordings and reports. You may request deletion from your account. A deletion request queues removal from active Sales XRay stores. Audit records remain. This deletion path does not delete backups or provider-held copies; their separate retention periods are not stated here. Transaction and audit records may remain after account closure.",
      ],
    },
    {
      title: "Your rights",
      paragraphs: [
        "You may contact us about access, correction, or deletion of your personal data, or to raise a grievance. Email admin@authorityclosers.com. We handle requests under applicable law.",
        "To ask for deletion, including leads from Facebook or Instagram lead forms, see /data-deletion.",
      ],
    },
    {
      title: "People in your calls",
      paragraphs: [
        "You confirm that you have the required consent from people in your calls, as set out in section 4 of the Terms of service.",
      ],
    },
  ],
};

// These page paths and email addresses, written in the text, become links.
const LINKED =
  /(\/(?:privacy|data-deletion)(?=[.,\s]|$)|[\w.+-]+@[\w-]+(?:\.[\w-]+)+)/;

function Linked({ text }: { text: string }) {
  return (
    <>
      {text.split(LINKED).map((part, index) =>
        index % 2 === 0 ? (
          part
        ) : part.includes("@") ? (
          <a
            data-sx-feature="policy_content_email_open"
            key={index}
            href={`mailto:${part}`}
          >
            <EmailText address={part} />
          </a>
        ) : (
          <a data-sx-feature="policy_content_link_open" key={index} href={part}>
            {part}
          </a>
        ),
      )}
    </>
  );
}

function ContentSections({
  slug,
}: {
  slug: Exclude<PolicySlug, "pricing" | "contact">;
}) {
  return (
    <div className={styles.sections}>
      {(SECTIONS[slug] ?? []).map((section) => (
        <section className={styles.section} key={section.title}>
          <h2>{section.title}</h2>
          {section.bullets ? (
            <ul>
              {section.bullets.map((bullet) => (
                <li key={bullet}>
                  <Linked text={bullet} />
                </li>
              ))}
            </ul>
          ) : null}
          {section.paragraphs?.map((paragraph) => (
            <p key={paragraph}>
              <Linked
                text={paragraph.replaceAll("Sales X-Ray", "Sales XRay")}
              />
            </p>
          ))}
        </section>
      ))}
    </div>
  );
}

function ContactDetails() {
  return (
    <div className={styles.sections}>
      <section className={styles.section}>
        <h2>Sales XRay and seller</h2>
        <p>
          Sales XRay is a product of Authority Closers. Subscriptions are sold
          and invoiced by Vikriya Solutions LLP, trading as Estate Autopilots.
        </p>
        <dl className={styles.details}>
          <div>
            <dt>Registered office</dt>
            <dd>
              Office 102, Manorath Apartment, Plot No. 26, Sr. No. 94, Lane No.
              10, Bhusari Colony (Right), Near Kothrud Depot, Kothrud, Pune
              411038, Maharashtra, India.
            </dd>
          </div>
          <div>
            <dt>Email</dt>
            <dd>
              <a
                data-sx-feature="policy_content_link_open"
                href="mailto:admin@authorityclosers.com"
              >
                <EmailText address="admin@authorityclosers.com" />
              </a>
            </dd>
          </div>
          <div>
            <dt>Phone</dt>
            <dd>
              <a
                data-sx-feature="policy_content_option_91_91562_81682"
                href="tel:+919156281682"
              >
                +91 91562 81682
              </a>
              {" · "}
              <a
                data-sx-feature="policy_content_option_91_86685_15406"
                href="tel:+918668515406"
              >
                +91 86685 15406
              </a>
            </dd>
          </div>
        </dl>
        <p>
          For account, payment, refund, or privacy requests, email us with your
          account email and order number where relevant.
        </p>
      </section>
    </div>
  );
}

export function PolicyPage({
  slug,
  pricingPlans,
}: {
  slug: PolicySlug;
  pricingPlans?: Plan[];
}) {
  return (
    <main className={styles.page} data-policy-page={slug}>
      <header className={styles.top}>
        <Link
          data-sx-feature="policy_content_sales_x_ray"
          className={styles.brand}
          href="/"
        >
          Sales XRay
        </Link>
      </header>
      <article className={styles.content}>
        <p className={styles.eyebrow}>Sales XRay</p>
        <h1>{TITLES[slug]}</h1>
        <p className={styles.updated}>
          Last updated{" "}
          <time dateTime={UPDATED[slug][0]}>{UPDATED[slug][1]}</time>
        </p>
        {slug === "pricing" ? (
          <>
            <p className={styles.intro}>
              Plan details and prices below come from the current catalogue.
              Prices are in Indian rupees.
            </p>
            <PricingCatalogue initialPlans={pricingPlans} />
          </>
        ) : slug === "contact" ? (
          <ContactDetails />
        ) : (
          <ContentSections slug={slug} />
        )}
      </article>
      <PolicyFooter />
    </main>
  );
}
