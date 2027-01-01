// @vitest-environment node
/**
 * The long talk is only cut, never written: all he said is in the pieces, word
 * for word and in his order. Made-up founders in English, Hinglish, Hindi,
 * Marathi and a mix of them; what the rules find is held against what a person
 * reading along would say, and the share they get right is held too.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { partsOf, type OpenBrain } from "./brain-parts";
import { RULED, firstWords, sortTalk, stillQuiet } from "./brain-talk-sort";

/** The guide itself, from the server's own file. */
const guide = readFileSync(
  fileURLToPath(
    new URL(
      "../../../../packages/python/ac_platform/ask_dipak/founders_brain_questions.py",
      import.meta.url,
    ),
  ),
  "utf8",
);
const questions = [
  ...guide.matchAll(
    /Question\(\s*"(q\d+)",\s*(\d+),\s*(\d+),\s*"([^"]+)",\s*"([^"]+)",\s*\(?((?:\s*"(?:[^"\\]|\\.)*")+)/g,
  ),
].map(([, id, number, day, part, topic, text]) => ({
  id,
  number: Number(number),
  day: Number(day),
  part,
  topic,
  intro: null,
  text: [...text.matchAll(/"((?:[^"\\]|\\.)*)"/g)]
    .map(([, one]) => one)
    .join(""),
  answer: null as string | null,
  skipped: false,
}));
const brain: OpenBrain = {
  enabled: true,
  can_edit: true,
  title: "",
  framing: "",
  per_sitting: 5,
  days: [1, 2, 3, 4, 5, 6, 7].map((day) => ({ day, theme: `Day ${day}` })),
  questions,
  next: "q001",
  answered: 0,
  total: questions.length,
  own: [],
  owner_only: [],
};

/** Each line is one pause; beside it the question a person would put it under
 *  ("" for none of the guide's). */
const TALKS: Record<string, readonly (readonly [string, string])[]> = {
  "English, with stops": [
    ["We started in 2009, in my father's garage.", "q002"],
    ["Our first customer was a tailor who sat all day.", "q009"],
    ["Our customers are mostly small offices that are moving.", "q023"],
    ["The Classic sells the most.", "q047"],
    ["The Classic is ₹8,400.", "q097"],
    ["GST is extra, eighteen percent.", "q101"],
    ["Delivery is free above five chairs.", "q100"],
    ["If they don't answer, call again after two days.", "q129"],
    ["After four calls, stop.", "q131"],
  ],
  "English, no stops": [
    ["the classic costs eight thousand four hundred rupees", "q097"],
    ["and never say it is the cheapest in the city", "q062"],
    ["when they say it is too expensive tell them it lasts ten years", "q108"],
    ["you can give five percent discount on your own", "q110"],
    ["for more discount call me first", "q113"],
    ["we deliver in four days in Pune", "q142"],
    ["if a chair breaks we replace it for five years", "q141"],
    ["we take UPI and bank transfer", "q146"],
  ],
  Hinglish: [
    ["humne 2012 mein shuru kiya tha chhoti si dukaan se", "q002"],
    ["hamare zyadatar customers school aur coaching wale hain", "q023"],
    ["sabse zyada Classic bikti hai", "q047"],
    ["rate hai saat hazaar do sau", "q097"],
    ["agar customer bole mehnga hai toh pehle quality dikhao", "q108"],
    ["discount paanch percent tak de sakte ho", "q110"],
    ["usse zyada discount chahiye toh mujhse poochho", "q113"],
    ["nayi lead aaye toh das minute mein call karo", "q073"],
    ["delivery chaar din mein ho jaati hai", "q142"],
    ["agar jawab nahi aata toh do din baad phir call karo", "q129"],
    ["EMI bhi hai teen mahine ki", "q136"],
  ],
  Hindi: [
    ["हमने 2010 में शुरू किया था।", "q002"],
    ["हमारा पहला ग्राहक एक दर्जी था।", "q009"],
    ["सबसे ज़्यादा क्लासिक बिकती है।", "q047"],
    ["क्लासिक की कीमत ₹8,400 है।", "q097"],
    ["पाँच कुर्सी के ऊपर डिलीवरी फ्री है।", "q100"],
    ["ग्राहक बोले महंगा है तो बताओ दस साल चलती है।", "q108"],
    ["पांच प्रतिशत से ज़्यादा छूट मत देना।", "q110"],
    ["रिफंड सात दिन में होता है।", "q139"],
    ["शिकायत आए तो पहले माफी मांगो।", "q152"],
  ],
  Marathi: [
    ["आम्ही 2015 मध्ये सुरू केलं", "q002"],
    ["आमचे ग्राहक जास्त करून शाळा आहेत", "q023"],
    ["क्लासिकची किंमत आठ हजार आहे", "q097"],
    ["डिलिव्हरी मोफत आहे", "q100"],
    ["पाच वर्षांची हमी देतो", "q138"],
    ["जास्त सवलत हवी असेल तर मला विचारा", "q113"],
    ["नवीन लीड आली की लगेच फोन करा", "q073"],
    ["दोन दिवसांनी पुन्हा फोन करा", "q128"],
    ["हप्त्यावर पण घेता येतं", "q136"],
  ],
  "All mixed": [
    ["so our company basically we make chairs for offices", "q022"],
    ["idea aaya jab papa ki peeth mein dard tha", "q004"],
    ["हम कभी झूठ नहीं बोलते customer से", "q017"],
    ["premium aur classic mein fark sirf fabric ka hai", "q055"],
    ["price bolne ke baad chup raho let them talk", "q107"],
    ["दूसरी company सस्ता दे रही है तो warranty compare karo", "q118"],
    ["they say I will think about it tab poochho kya sochna hai", "q119"],
    ["call ke baad WhatsApp pe photo bhejo", "q126"],
    ["fifty percent advance milne par order confirm", "q147"],
    ["gussa customer ho toh mujhe call karo", "q162"],
  ],
};
/** Words the rules were never tuned on, written before the first run. */
const FRESH: Record<string, readonly (readonly [string, string])[]> = {
  "A coaching class": [
    ["We opened in 2016 with nine students.", "q002"],
    ["Our students are mostly from small towns.", "q023"],
    ["The six month course is ₹45,000.", "q097"],
    ["You can pay in three instalments.", "q136"],
    ["Never promise a job.", "q062"],
    [
      "If they say they must ask their father, invite him to a free class.",
      "q120",
    ],
    ["There is no refund after the second week.", "q139"],
    ["Call a new enquiry within five minutes.", "q073"],
  ],
  "Solar panels, Hinglish": [
    ["teen kilowatt ka system ek lakh assi hazaar ka hai", "q097"],
    ["installation free hai", "q100"],
    ["pachees saal ki warranty milti hai", "q141"],
    ["log poochte hain subsidy kab milegi", ""],
    ["site visit ke baad quotation bhejo", ""],
    ["quotation pandrah din valid hai", "q106"],
    [
      "agar bole ki dusri company sasta de rahi hai toh panel ka brand poochho",
      "q118",
    ],
    ["lead aate hi call karo turant", "q073"],
  ],
  "A tiffin service, Marathi": [
    ["महिन्याचा डबा तीन हजार रुपयांना आहे", "q097"],
    ["रविवारी सुट्टी असते", ""],
    ["पैसे आधी घ्या, UPI किंवा रोख", "q146"],
    ["तक्रार आली तर मला सांगा", "q152"],
    ["कधीही उशीर झाला तर आधी फोन करा", ""],
  ],
};

/** The same again, as people really talk: fillers, half sentences, no stops. */
const LOOSE: Record<string, readonly (readonly [string, string])[]> = {
  "A gym owner": [
    [
      "ok so see what happens is when someone walks in don't start with the price",
      "",
    ],
    ["ask them first why they want to join na", "q079"],
    ["then show them the gym floor", ""],
    ["yearly plan is twelve thousand monthly is fifteen hundred", "q097"],
    [
      "people say bahut mehnga hai then tell them it is thirty rupees a day",
      "q108",
    ],
    ["and see if someone leaves in between we don't give money back", "q139"],
    ["but they can freeze it for two months", ""],
    ["whoever doesn't reply just send one WhatsApp after three days", "q129"],
    ["not more than two messages yaar people get irritated", "q131"],
  ],
  "A furniture maker, Hindi and English": [
    ["देखो सबसे पहले तो ग्राहक को बैठाओ चाय पिलाओ", ""],
    ["पूछो घर में कितने लोग हैं और कमरे का साइज क्या है", "q090"],
    ["सागवान की लकड़ी है हमारी plywood नहीं है", "q048"],
    ["डबल बेड बत्तीस हजार से शुरू होता है", "q097"],
    ["आधा पैसा पहले आधा डिलीवरी पर", "q147"],
    ["बनने में बीस दिन लगते हैं", "q142"],
    ["कोई बोले बाहर सस्ता मिलता है तो लकड़ी का टुकड़ा दिखा दो", "q118"],
    ["पॉलिश खराब हो जाए एक साल में तो हम फ्री में करके देते हैं", "q141"],
  ],
  "A software seller": [
    ["basically we help clinics keep their patient records", "q022"],
    [
      "the doctor always decides but the receptionist can kill the deal",
      "q039",
    ],
    ["starts at nine hundred ninety nine a month per clinic", "q097"],
    ["first month is free no card needed", "q103"],
    ["biggest fear is that data will be lost so talk about backup", "q037"],
    ["if they want something custom don't say yes ask me", ""],
    ["training takes one hour we do it on video call", ""],
  ],
};

const SECOND: Record<string, readonly (readonly [string, string])[]> = {
  "A caterer, Hinglish": [
    ["shaadi ka season November se February tak rehta hai", ""],
    ["per plate paanch sau se shuru hota hai veg ka", "q097"],
    ["sau plate se kam ka order hum nahi lete", ""],
    [
      "log hamesha poochte hain ki dessert included hai kya to haan hai",
      "q099",
    ],
    ["tasting ke liye bulao pehle, uske baad hi final baat karo", ""],
    ["dulhan ki mummy decide karti hai mostly", "q039"],
    ["tees percent booking pe lete hain baaki function ke baad", "q147"],
    ["date cancel hui to booking ka paisa wapas nahi", "q140"],
    ["agar koi do hafte tak phone na uthaye to chhod do", "q131"],
    ["mera pehla order mere dost ki shaadi ka tha", "q009"],
  ],
  "A dental clinic": [
    [
      "patients are scared of pain, so say it won't hurt before anything else",
      "q037",
    ],
    ["a root canal is six thousand with the cap", "q097"],
    ["we never tell anyone their teeth will be perfect", "q062"],
    ["insurance is not accepted right now", ""],
    ["most of them come through Google", ""],
    ["they pay by card or cash at the desk", "q146"],
    ["ring everybody the day after treatment", "q153"],
    ["if someone is angry pass the phone to me", "q162"],
  ],
};

const THIRD: Record<string, readonly (readonly [string, string])[]> = {
  "A printing press, Marathi and English": [
    ["आम्ही लग्नपत्रिका आणि बॅनर छापतो", "q022"],
    ["शंभर पत्रिका दोन हजार पाचशेला", "q097"],
    ["डिझाईन फुकट आहे पण बदल दोनदाच", "q100"],
    ["गिऱ्हाईक घाईत असतं, तीन दिवसांत द्यावं लागतं", "q142"],
    ["चूक आमची असेल तर पुन्हा छापून देतो", "q141"],
    ["old customers bring their cousins every year", "q154"],
    ["अर्धे पैसे आधी घ्यायचे", "q147"],
  ],
  "A travel agent": [
    ["I used to drive a tourist bus before this", "q003"],
    ["Families with small kids are who we do best", "q024"],
    ["Goa for four people is around thirty two thousand", "q097"],
    ["flights are on their own, we only do hotel and cab", "q054"],
    [
      "when somebody says let me see and get back, ask which dates they are looking at",
      "q119",
    ],
    ["ping them on WhatsApp with two hotel photos the same evening", "q126"],
    ["knock off five hundred if they pay today, nothing more", "q110"],
    ["you can't promise the weather, so don't", "q062"],
  ],
  "A coaching owner, Hinglish": [
    ["maine 2014 mein ek kamre se shuru kiya", "q002"],
    ["bachche ke papa se baat karo, wahi paise dete hain", "q039"],
    ["pehle poochho ki pichhli class mein kitne marks aaye", "q079"],
    ["fees do kist mein de sakte hain", "q136"],
    ["dusri coaching ki burai kabhi mat karna", "q118"],
    ["demo class free hai, wahan le aao bas", "q093"],
    ["do baar phone na uthe to message chhod do", "q129"],
  ],
};

/** Written after the last rule and never used to change one: how it does on
 *  founders it has not met. */
const UNSEEN: Record<string, readonly (readonly [string, string])[]> = {
  "A tile dealer, Hinglish": [
    ["dekho hum pandrah saal se tiles bech rahe hain", "q002"],
    ["contractor laata hai par paisa ghar ka malik deta hai", "q039"],
    ["bathroom ki tile chalees rupaye foot se chalu", "q097"],
    [
      "koi bole online kam mein mil raha hai to bolo tutne pe kaun dega",
      "q118",
    ],
    ["tutne wali tile hum badal dete hain", "q141"],
    ["maal do din mein site pe pahunch jata hai", "q142"],
    ["bada order ho to mere se rate poochh lena", "q113"],
    ["jo sirf rate poochhe usko photo bhej do", "q126"],
    ["Sunday ko dukaan band rehti hai", ""],
  ],
  "A yoga teacher": [
    ["I was a banker for eleven years and my back gave up", "q003"],
    ["mostly women over forty come to us", "q023"],
    ["three thousand a month, two classes a week", "q097"],
    ["the first class is on us", "q103"],
    ["if someone is pregnant we send them to a doctor first", "q060"],
    ["people feel lighter in about three weeks", "q058"],
    [
      "when they stop coming call once and ask how they are, nothing about fees",
      "q153",
    ],
    ["never say yoga cures anything", "q062"],
  ],
  "A pump maker, Hindi": [
    ["हम खेती के पंप बनाते हैं", "q022"],
    ["पाँच हॉर्सपावर का पंप बाईस हजार का है", "q097"],
    ["किसान पहले पड़ोसी से पूछता है फिर लेता है", ""],
    ["दो साल की वारंटी है मोटर पर", "q141"],
    ["फसल बिकने के बाद पैसे दे सकते हैं", "q136"],
    ["दाम पूछे तो पहले पूछो कुआँ कितना गहरा है", "q079"],
    ["जो बोले बाद में लूँगा उसको बारिश से पहले फोन करो", "q132"],
  ],
};

const bare = (text: string) => text.replace(/\s+/g, " ").trim();
const linesOf = (talk: readonly (readonly [string, string])[]) =>
  talk.map(([line]) => line);

/** Of the lines with a question, how many ended under that very one, and how
 *  many at least in its part of the brain. */
function rated(talks: typeof TALKS) {
  let all = 0;
  let right = 0;
  let near = 0;
  const wrong: string[] = [];
  /** Laid under a question that it does not answer: the one real mistake. */
  const mislaid: string[] = [];
  for (const talk of Object.values(talks)) {
    const pieces = sortTalk(linesOf(talk), brain);
    for (const [line, asked] of talk) {
      if (!asked) continue;
      all += 1;
      const found = pieces.find(({ text }) => text.includes(line));
      if (found?.asked === asked) right += 1;
      else wrong.push(`${line} -> ${found?.asked} not ${asked}`);
      if (found?.asked && found.asked !== asked) mislaid.push(line);
      const day = questions.find(({ id }) => id === asked)!.day;
      if (found?.part === day - 1) near += 1;
    }
  }
  return { all, right, near, wrong, mislaid };
}

describe("a long talk", () => {
  it("knows the guide it sorts for", () => {
    expect(questions).toHaveLength(171);
    const text = (id: string) => questions.find((one) => one.id === id)?.text;
    for (const id of RULED) expect(text(id), id).toBeTruthy();
    const about: Record<string, RegExp> = {
      q002: /start the company/,
      q004: /idea/,
      q009: /first customer/,
      q017: /values/,
      q023: /kind of customer/,
      q047: /sells the most/,
      q055: /difference/,
      q062: /never make/,
      q073: /new lead/,
      q076: /first sentence/,
      q078: /busy/,
      q097: /standard price/,
      q099: /included in that amount/,
      q100: /extra charges/,
      q101: /tax/,
      q103: /special offer/,
      q106: /quote/,
      q107: /exact words/,
      q108: /cost so much/,
      q109: /lowest price/,
      q110: /biggest discount/,
      q113: /approval/,
      q117: /instead of a discount/,
      q118: /cheaper/,
      q119: /think about it/,
      q120: /partner or family/,
      q123: /current supplier/,
      q124: /lost money/,
      q126: /message/,
      q128: /follow up/,
      q129: /no reply/,
      q131: /unanswered attempts/,
      q136: /payment plan/,
      q138: /guarantee/,
      q139: /refund/,
      q140: /cancel/,
      q141: /warranty/,
      q142: /delivery date/,
      q144: /miss the promised date/,
      q146: /payment methods/,
      q147: /sale as confirmed/,
      q148: /takes over/,
      q152: /complaint/,
      q162: /senior teammate/,
      q163: /practise next/,
    };
    for (const [id, like] of Object.entries(about))
      expect(text(id), id).toMatch(like);
  });

  it.each(
    Object.entries({
      ...TALKS,
      ...FRESH,
      ...LOOSE,
      ...SECOND,
      ...THIRD,
      ...UNSEEN,
    }),
  )("keeps every word of it: %s", (_, talk) => {
    const lines = linesOf(talk);
    const pieces = sortTalk(lines, brain);
    const said = bare(lines.join(" ")).split(" ").sort();
    const kept = bare(pieces.map(({ text }) => text).join(" "))
      .split(" ")
      .sort();
    expect(kept).toEqual(said);
    for (const piece of pieces)
      for (const paragraph of piece.text.split("\n\n"))
        expect(bare(lines.join(" "))).toContain(bare(paragraph));
  });

  it("finds the question for most of what is said", () => {
    const known = rated(TALKS);
    const fresh = rated(FRESH);
    expect(known.right / known.all).toBeGreaterThanOrEqual(0.9);
    expect(fresh.right / fresh.all).toBeGreaterThanOrEqual(0.75);
  });

  // The honest measure: talks written after the rules, and never tuned for.
  // Most of it no rule knows, and that is a card of its own; what counts is
  // that it is not laid under a wrong question.
  it("rather names none than a wrong question, for a founder it never met", () => {
    const unseen = rated(UNSEEN);
    expect(unseen.right / unseen.all).toBeGreaterThanOrEqual(0.25);
    expect(unseen.mislaid.length / unseen.all).toBeLessThanOrEqual(0.15);
  });

  it("gives what no rule knows a card of its own, named by his own words", () => {
    const [price, own] = sortTalk(
      [
        "The Classic is ₹8,400.",
        "Our warehouse stays closed on the second Saturday of every month.",
      ],
      brain,
    );
    expect(price.asked).toBe("q097");
    expect(own).toMatchObject({
      asked: null,
      question:
        "Our warehouse stays closed on the second Saturday of every month",
      text: "Our warehouse stays closed on the second Saturday of every month.",
    });
    expect(firstWords(`${"word ".repeat(60)}end`).length).toBeLessThan(91);
  });

  it("puts what he came back to under one answer, and joins what goes on", () => {
    const pieces = sortTalk(
      [
        "Five percent discount, not more.",
        "Because we already price it low.",
        "Delivery takes four days.",
        "For schools the discount is eight percent.",
      ],
      brain,
    );
    expect(pieces.map(({ asked, text }) => [asked, text])).toEqual([
      [
        "q110",
        "Five percent discount, not more. Because we already price it low.\n\nFor schools the discount is eight percent.",
      ],
      ["q142", "Delivery takes four days."],
    ]);
  });

  it("cuts one long breath where the subject turns, and never a number", () => {
    const pieces = sortTalk(
      [
        "the classic is rs. 8400 with a five year warranty and if they ask for discount give them five percent and delivery takes 4.5 days in the city",
      ],
      brain,
    );
    expect(pieces.length).toBeGreaterThanOrEqual(3);
    expect(pieces.some(({ text }) => text.includes("rs. 8400"))).toBe(true);
    expect(pieces.some(({ text }) => text.includes("4.5 days"))).toBe(true);
  });

  it("keeps what he says of the theme he was asked for there", () => {
    const [piece] = sortTalk(["We just talk about their day."], brain, 5);
    expect(piece).toMatchObject({ asked: null, part: 5 });
    expect(sortTalk([], brain)).toEqual([]);
    expect(sortTalk(["  ", "\n"], brain)).toEqual([]);
  });

  it("holds a ten-minute talk in answers short enough to keep", () => {
    const long = Array.from(
      { length: 200 },
      (_, at) => `The discount for order ${at} is five percent and no more`,
    );
    const pieces = sortTalk(long, brain);
    expect(pieces.every(({ text }) => text.length <= 4000)).toBe(true);
    expect(pieces.length).toBeLessThanOrEqual(40);
  });

  it("loses no word of one endless breath without a stop", () => {
    const endless = Array.from({ length: 1500 }, (_, at) => `shabd${at}`);
    const pieces = sortTalk([endless.join(" ")], brain);
    expect(pieces.every(({ text }) => text.length <= 4000)).toBe(true);
    expect(pieces.map(({ text }) => text).join(" ")).toBe(endless.join(" "));
    // An emoji is never cut in two.
    const faces = "🙂".repeat(3000);
    const parts = sortTalk([faces], brain);
    const joined = parts.map(({ text }) => text).join("");
    expect(joined.replace(/ /g, "") === faces).toBe(true);
    for (const { text, question } of parts)
      expect(encodeURIComponent(text + question)).toBeTruthy();
    // Not one space in it: still nothing goes.
    const solid = sortTalk(["x".repeat(9000)], brain);
    const all = solid.map(({ text }) => text).join("");
    expect(all.replace(/ /g, "")).toHaveLength(9000);
    expect(solid.every(({ text }) => text.length <= 4000)).toBe(true);
  });

  it("names the quietest themes with the time they take", () => {
    const some = {
      ...brain,
      questions: questions.map((one) =>
        one.day === 5 ? { ...one, answer: "Yes." } : one,
      ),
    };
    const quiet = stillQuiet(partsOf(some), 7);
    expect(quiet.map(({ part }) => part.name)).not.toContain("Price");
    expect(quiet).toHaveLength(6);
    expect(quiet[0].minutes).toBe(
      Math.round(quiet[0].part.questions.length / 2),
    );
  });
});
