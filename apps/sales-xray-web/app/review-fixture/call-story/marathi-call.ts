import type { SalesReport, Transcript } from "../../report-contract";
import { syntheticReport } from "../report/synthetic-report";

/** A made-up call in Marathi and English about a solar roof. Nobody real. */
const LINES: readonly (readonly [voice: "S0" | "S1", text: string])[] = [
  ["S0", "नमस्कार, मी अर्जुन बोलतोय. सोलर बद्दल तुम्ही विचारलं होतं ना?"],
  ["S1", "हो, आमचं महिन्याचं लाइट बिल खूप जास्त येतं. ते कमी करायचं आहे."],
  ["S0", "समजलं. घरावर किती जागा आहे, आणि बिल साधारण किती येतं?"],
  ["S1", "सहा हजार पर्यंत जातं. पण पैसे एकदम भरायला जमणार नाही."],
  ["S0", "आपण पाच वर्षांची वॉरंटी देतो, आणि पॅनल जर्मन टेक्नॉलॉजीचे आहेत."],
  ["S1", "वॉरंटी ठीक आहे, पण पावसाळ्यात चालेल का, हीच भीती आहे मला."],
  ["S0", "चालतं. मी तुम्हाला माहिती पाठवतो."],
  ["S1", "ठीक आहे, शनिवारी संध्याकाळी फोन करा, घरचे सगळे असतील."],
];

export function marathiCall(): { report: SalesReport; transcript: Transcript } {
  let at = 1_000;
  const segments = LINES.map(([speaker_id, text], index) => {
    const start_ms = at;
    const end_ms = at + text.length * 78;
    at = end_ms + 700;
    return { id: `m${index}`, speaker_id, text, start_ms, end_ms };
  });
  const said = (index: number, quote = LINES[index][1]) => ({
    segment_id: `m${index}`,
    quote,
    start_ms: segments[index].start_ms,
    end_ms: segments[index].end_ms,
  });
  const transcript = {
    source_sha256: "0".repeat(64),
    revision: "fixture-marathi",
    timebase_id: "fixture",
    duration_ms: at,
    segments,
  } as unknown as Transcript;
  const report = {
    ...(syntheticReport as unknown as SalesReport),
    summary:
      "The customer wants a lower light bill, but cannot pay the whole amount at once.",
    summary_evidence: [said(1), said(3)],
    strengths: [
      {
        title: "You asked for the bill and the space on the roof",
        explanation: "Two short questions gave you the size of the plant.",
        evidence: [said(2)],
      },
    ],
    improvements: [
      {
        title: "You spoke of the panels before the payment",
        explanation:
          'He said he cannot pay at once. Say: "महिन्याला किती रक्कम तुम्हाला सोपी जाईल?" before the warranty.',
        evidence: [said(4)],
      },
    ],
    missed_opportunities: [],
    objection_analysis: [
      {
        title: "Whether it works in the rains",
        explanation: "He fears the monsoon.",
        evidence: [said(5)],
      },
    ],
    closing_analysis: [],
    overview: undefined,
    story: undefined,
    report_content: undefined,
    pillars: undefined,
    structure: {
      version: "report-structure/1",
      prospect_profile: {
        version: "prospect-profile/1",
        wants: {
          value: "A lower light bill",
          evidence: [{ segment_id: "m1", quote: "ते कमी करायचं आहे." }],
        },
        stopping: {
          value: "Paying at once",
          evidence: [
            { segment_id: "m3", quote: "पैसे एकदम भरायला जमणार नाही." },
          ],
        },
      },
    },
  } as unknown as SalesReport;
  return { report, transcript };
}
