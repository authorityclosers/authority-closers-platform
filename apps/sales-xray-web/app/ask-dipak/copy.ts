/**
 * Ask Dipak's screen words, as Dipak's spec and sample have them (13 Nov
 * 2026), in his Hindi-English voice; nothing is translated or rewritten.
 * The sample's notes about itself ("this clickable sample", "demo
 * placeholders") are left out; the one line written here is NOT_READY, for a
 * question whose lesson isn't in the library yet (spec section 24).
 */
export const COPY = {
  title: "Ask Dipak",
  // Sentence case: no ALL CAPS Latin beside Hindi (redesign study §4).
  eyebrow: "Dipak Vishwakarma · Your sales mentor",
  // No emoji: Mukta has none, and phones showed an empty box (Dipak, 17 Nov 2026).
  hello: "Hey! Dipak this side.",
  intro: [
    "Sales में 10+ years और दो businesses build करने के दौरान एक बात बार-बार समझ आई है।",
    "कभी-कभी एक सही question पूरी sales conversation बदल देता है।",
    "यहाँ हम real situations explore करेंगे, decisions लेंगे और practical चीजें समझेंगे — एक-एक करके।",
  ],
  introAsk: "तो बताओ, आज क्या समझना चाहते हो?",
  // The compact greeting's fold (owner, 16 Nov 2026); Dipak's lines unchanged.
  introMore: "Dipak के बारे में",
  introLess: "कम दिखाएँ",
  savedLessons: "Saved lessons",
  searchPlaceholder: "Search questions or topics",
  explore: "Explore topics",
  seeAll: "See all",
  real: "Start with a real situation",
  // The question comes first, then his answer (Dipak's report 228, 16 Nov 2026).
  parts: "MCQ · Quick answer · Deep lesson",
  notice:
    "Choose a topic or describe your situation in search. Answers are curated from Dipak's lessons.",
  // One name wherever it is opened from: Lessons, the menu, a topic's Back.
  allTitle: "All lessons",
  topicChip: "Explore topics",
  topicSub: "अपनी situation से जुड़ा सवाल चुनिए।",
  categorySub: "जो सवाल आज आपके काम का हो, उसे खोलिए।",
  searchName: "Search",
  searchTitle: "क्या समझना चाहते हो?",
  searchSub: "अपनी sales situation या कोई topic search कीजिए।",
  noMatch: "अभी matching lesson नहीं मिला",
  noMatchHint:
    "एक और word या topic try करें—जैसे price, objection, trust या closing.",
  savedTitle: "Saved lessons",
  // My learning (redesign study §5 S6, 18 Nov 2026): our own words, counts only.
  learningTitle: "My learning",
  paneProgress: "Progress",
  paneSaved: "Saved",
  statSaved: "saved",
  statMissions: "missions on",
  statTried: "tried on calls",
  progressZero: "Your learning starts with one useful question.",
  keptOf: (kept: number, lessons: number) => `${kept} of ${lessons} kept`,
  savedSub: "अपने जरूरी questions फिर से खोलिए।",
  savedEmpty: "अभी कुछ save नहीं किया",
  savedEmptyHint: "किसी lesson का bookmark tap करके उसे यहाँ रख सकते हैं।",
  // His words above the before/after lines (doc 01), for every lesson's pair.
  shift: "इस answer से कौन-सी सोच बदलनी है",
  before: "पहले की गलत सोच",
  after: "नई सोच",
  better: "Better सोच",
  // A lesson comes from the API when opened (16 Nov 2026); words to redesign.
  loading: "Lesson खुल रहा है…",
  loadFailed: "यह lesson अभी नहीं खुल पाया। Internet check करके फिर try करें।",
  retry: "फिर try करें",
  quick: "Dipak का quick answer",
  turn: "अब आपकी बारी",
  feedback: "Dipak की बात",
  compare: "बाकी options भी चुनकर उनकी reasoning देखिए।",
  deep: "Deep lesson",
  deepSub: "पूरी situation को example से समझिए",
  cue: "याद रखने वाली बात",
  mission: "Next-call mission",
  // The mission as a plan (redesign study §5 S4.7, N-A): commit, then say after calls.
  missionTodo:
    "अगली relevant calls में try करेंगे? Commit करें, calls के बाद हम पूछेंगे।",
  related: "इसके बाद क्या सीखें?",
  save: "Save lesson",
  unsave: "Remove saved lesson",
  markMission: "I’ll try this mission on my next calls",
  undoMission: "Take this mission off",
  searchTool: "Search questions",
  savedTool: "Saved questions",
  backToQuestions: "Back to questions",
  notFound: "Lesson not found.",
  // The coaching loop's way in (13 Nov 2026 meeting); words to redesign.
  myMissions: "Pinned skills",
  myMissionsMeta: "Your pinned skills and calls to answer",
  // The home's section names (sx-redesign board pick B, 21 Nov 2026).
  myMissionsShort: "Pinned skills",
  lessonsLabel: "Lessons",
  // A lesson drafted for Dipak to confirm (owner, 16 Nov 2026).
  draftTag: "Draft · Dipak to confirm",
  draftMission: "Dipak के confirm करने के बाद यह mission mark कर पाएँगे।",
  notReadyChip: "Lesson not ready yet",
  notReady: "यह lesson अभी तैयार नहीं है। आप दूसरा सवाल खोल सकते हैं।",
  // The Coach's desk (owner's pick H-A, 17 Nov 2026; redesign study §5 S1).
  // Our own screen words, never shown as Dipak's.
  continue: "Continue",
  libraryTitle: "Dipak's lessons",
  libraryMeta: (lessons: number, topics: number) =>
    `${lessons} lessons · ${topics} topics · Start anywhere`,
  libraryGo: "Explore",
  missionLabel: "Your next-call mission",
  missionAsk: "Did you try it?",
  // The same answers as on the card after a call (combined-checkin.tsx).
  checkinAsk: (lead: string, at: string) =>
    // The day and hour stay on one line.
    `Did you do it on your call with ${lead}${at ? ` (${at.replaceAll(" ", "\u00a0")})` : ""}?`,
  checkinYes: "Yes",
  checkinNo: "Didn’t come up",
  checkinNote: "Your own word, not a score.",
  checkinFailed: "Not saved. Check your internet, then try again.",
  checkinThanks: (tried: number) =>
    `Noted. Tried on ${tried} ${tried === 1 ? "call" : "calls"} so far.`,
  // The lesson (owner's pick, 17 Nov 2026; redesign study §5 S3-S4). Our
  // screen words around his lesson, never shown as his.
  trackLabel: "Lesson parts",
  railLabel: "Keep in mind",
  pickHint: "कोई भी option चुनिए — हर एक पर Dipak की बात है।",
  // His answer waits for a pick (Dipak's report 228 note, 18 Nov 2026).
  gate: "पहले अपना option चुनिए। फिर Dipak का पूरा जवाब यहाँ खुलेगा।",
  gatePeek: "बिना चुने जवाब देखें",
  seen: "देखा",
  seeOption: "Option देखें",
  why: "क्यों",
  allSeen: "तीनों नज़रिए देख लिए।",
  deepClose: "बंद करें",
  missionCommit: "मैं try करूँगा",
  missionOff: "Mission हटाएँ",
  missionOn: "Mission on",
  missionAfter: "आपकी अगली calls के बाद हम पूछेंगे।",
  lessonCount: (count: number) =>
    `${count} ${count === 1 ? "lesson" : "lessons"}`,
  missionFull:
    "5 skills पहले से pinned हैं। Pinned skills में एक हटाकर इसे pin करें।",
} as const;

/**
 * How a pinned skill goes, in one wording wherever it shows: "Yes on 4 of 6
 * calls". Null before a call was asked about; "Didn't come up" is no miss.
 */
export function yesLine(skill: {
  done_calls: number;
  partly_calls?: number;
  not_done_calls: number;
}): string | null {
  const asked =
    skill.done_calls + (skill.partly_calls ?? 0) + skill.not_done_calls;
  return asked
    ? `Yes on ${skill.done_calls} of ${asked} ${asked === 1 ? "call" : "calls"}`
    : null;
}
