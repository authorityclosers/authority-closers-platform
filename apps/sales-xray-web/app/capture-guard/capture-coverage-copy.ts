/** Coverage follows the browser locale; the shared shell has no language switch. */
export type CoverageLanguage = "en" | "hi" | "mr";

export function coverageLanguage(locale: string): CoverageLanguage {
  const language = locale.toLowerCase().split(/[-_]/)[0];
  return language === "hi" || language === "mr" ? language : "en";
}

export const COVERAGE_COPY = {
  en: {
    found: "Recording found",
    days: "days",
    of: "of",
    noCalls: "No answered calls",
    quality: "Data quality · 7 days",
    unconfirmed: "calls unconfirmed",
    noOutcome: "dials without an outcome",
    includes: "Found includes recordings you choose not to upload.",
    noSync: "No call-history sync in 24 hours. Counts may be incomplete.",
    truncated: "High call volume: most recent calls only.",
    unavailable: "Capture counts are unavailable. Try again shortly.",
    /** The panel's name (only the reader's own calls are counted) and its
     *  marks. */
    short: {
      title: "Your recordings found",
      none: "No recordings found yet",
      sync: "Not synced",
      unconfirmed: "Unconfirmed",
      outcome: "No outcome",
      day: "24 h",
    },
  },
  hi: {
    found: "रिकॉर्डिंग मिली",
    days: "दिन",
    of: "में से",
    noCalls: "कोई कॉल उठाई नहीं गई",
    quality: "डेटा की गुणवत्ता · 7 दिन",
    unconfirmed: "कॉल की पुष्टि नहीं हुई",
    noOutcome: "डायल का नतीजा दर्ज नहीं है",
    includes: "अपलोड न की गई मिली रिकॉर्डिंग भी गिनी जाती हैं।",
    noSync: "24 घंटे से कॉल हिस्ट्री सिंक नहीं हुई। गिनती अधूरी हो सकती है।",
    truncated: "बहुत कॉल हैं: केवल हाल की कॉल गिनी गई हैं।",
    unavailable:
      "रिकॉर्डिंग की गिनती अभी उपलब्ध नहीं है। थोड़ी देर में फिर देखें।",
    /** The panel's name (only the reader's own calls are counted) and its
     *  marks. */
    short: {
      title: "आपकी मिली हुई रिकॉर्डिंग",
      none: "अभी कोई रिकॉर्डिंग नहीं मिली",
      sync: "सिंक नहीं",
      unconfirmed: "पुष्टि नहीं",
      outcome: "नतीजा नहीं",
      day: "24 घंटे",
    },
  },
  mr: {
    found: "रेकॉर्डिंग मिळाली",
    days: "दिवस",
    of: "पैकी",
    noCalls: "कोणताही कॉल उचलला गेला नाही",
    quality: "डेटाची गुणवत्ता · 7 दिवस",
    unconfirmed: "कॉलची पुष्टी झाली नाही",
    noOutcome: "डायलचा निकाल नोंदलेला नाही",
    includes: "अपलोड न केलेल्या मिळालेल्या रेकॉर्डिंगही मोजल्या जातात.",
    noSync: "24 तासांत कॉल हिस्ट्री सिंक झालेली नाही. मोजणी अपूर्ण असू शकते.",
    truncated: "कॉल जास्त आहेत: फक्त अलीकडचे कॉल मोजले आहेत.",
    unavailable:
      "रेकॉर्डिंगची मोजणी सध्या उपलब्ध नाही. थोड्या वेळाने पुन्हा पाहा.",
    /** The panel's name (only the reader's own calls are counted) and its
     *  marks. */
    short: {
      title: "तुमच्या मिळालेल्या रेकॉर्डिंग",
      none: "अजून एकही रेकॉर्डिंग मिळाली नाही",
      sync: "सिंक नाही",
      unconfirmed: "खात्री नाही",
      outcome: "निकाल नाही",
      day: "24 तास",
    },
  },
} as const;
