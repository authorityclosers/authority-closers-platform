/** One made-up answer for each card an Ask Dipak answer can end with. */
const card = (kind: string, value: unknown) =>
  `\n\n\`\`\`sx-${kind}\n${JSON.stringify(value)}\n\`\`\``;

export const sampleCards: Readonly<Record<string, string>> = {
  choices:
    "Before you call him again, one thing decides what you say." +
    card("choices", {
      question: "Who takes the final decision?",
      options: ["He does", "His partner", "The whole family", "I don’t know"],
    }),
  message:
    "Don’t chase. Make the reply easy for him." +
    card("message", {
      title: "After a no-show",
      text: "Hi [name], we missed each other today.\nShall we speak on [day] at [time]? It takes ten minutes.",
    }),
  cards:
    "Four calm steps, one after the other." +
    card("cards", {
      title: "Your first call",
      cards: [
        { title: "Say who you are", text: "Your name, your firm, why today." },
        {
          title: "Ask one question",
          text: "“What made you look for this now?”",
        },
        { title: "Repeat it back", text: "Use the buyer’s own words." },
        { title: "Fix the next step", text: "A day and a time, not “later”." },
      ],
    }),
  objection:
    "He is not saying no. He is comparing." +
    card("objection", {
      objection: "Another company is cheaper",
      answer:
        "“Fair point. Which part are you comparing, the price or what you get for it?”",
      why: "Ask before you defend the price.",
    }),
  price:
    "Settle the instalment first, then the discount." +
    card("price", { price: 45000, discount: 10, months: 3 }),
  lesson:
    "Dipak has a whole lesson on this one." +
    card("lesson", {
      id: "PB03",
      title: "What should I say when a buyer says my price is too high?",
    }),
  quiz:
    "Two quick ones, then your score." +
    card("quiz", {
      title: "Price talk",
      questions: [
        {
          question: "“Your price is too high.” What comes first?",
          options: [
            { text: "Offer 10% off", why: "He learns that pushing works." },
            {
              text: "Ask what he compares it with",
              correct: true,
              why: "Now you know the real comparison.",
            },
            { text: "List every feature", why: "He asked about the price." },
          ],
        },
        {
          question: "He says “I will think about it.” And you?",
          options: [
            {
              text: "Ask what is still open",
              correct: true,
              why: "One honest question finds the real worry.",
            },
            { text: "Call every day", why: "That is pressure, not help." },
          ],
        },
      ],
    }),
  table:
    "Both work. It depends on what you need from him." +
    card("table", {
      columns: ["Call", "WhatsApp"],
      rows: [
        { label: "Best for", cells: ["A real worry", "A quick yes or no"] },
        { label: "When", cells: ["The same day", "After the call"] },
        { label: "Risk", cells: ["He is busy", "It goes unread"] },
      ],
    }),
  script:
    "Say it slowly, then wait." +
    card("script", {
      title: "Say it like this",
      lines: [
        { who: "buyer", text: "I will get back to you." },
        {
          who: "you",
          text: "Of course. What would you like to be sure of first?",
        },
      ],
    }),
  new:
    "A card from a newer app still says its words." +
    card("hologram", { title: "Ask first", text: "Then listen." }),
};
