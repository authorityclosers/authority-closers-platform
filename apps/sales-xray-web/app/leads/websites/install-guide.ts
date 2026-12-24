/**
 * How the one line gets onto a site, for each builder: the line in the shape that builder
 * keeps, the few steps there, a prompt for an AI agent, a command for a developer and a
 * message for whoever runs the site. Every one carries the organisation's own key.
 */

export type BuilderId =
  | "wordpress"
  | "elementor"
  | "shopify"
  | "wix"
  | "webflow"
  | "framer"
  | "nextjs"
  | "react"
  | "gtm"
  | "other";

export type Builder = {
  id: BuilderId;
  name: string;
  /** Its mark in the brand library (public/brands); null: a globe. */
  slug: string | null;
  hex: string;
  steps: string[];
  /** Made of code someone keeps in a project: the command works there. */
  code?: boolean;
};

export const BUILDERS: readonly Builder[] = [
  {
    id: "wordpress",
    name: "WordPress",
    slug: "wordpress",
    hex: "21759B",
    steps: [
      "Plugins → Add new → install and turn on WPCode.",
      "Code Snippets → Header & Footer.",
      "Paste the line into Header, then Save.",
    ],
  },
  {
    id: "elementor",
    name: "Elementor",
    slug: "elementor",
    hex: "92003B",
    steps: [
      "Elementor → Custom Code → Add new.",
      "Paste the line, set Location to <head>.",
      "Publish, on the entire site.",
    ],
  },
  {
    id: "shopify",
    name: "Shopify",
    slug: "shopify",
    hex: "7AB55C",
    steps: [
      "Online Store → Themes → ⋯ → Edit code.",
      "Open theme.liquid and paste the line just before </head>.",
      "Save.",
    ],
  },
  {
    id: "wix",
    name: "Wix",
    slug: "wix",
    hex: "0C6EFC",
    steps: [
      "Settings → Custom code → Add custom code.",
      "Paste the line, choose All pages and Head.",
      "Apply.",
    ],
  },
  {
    id: "webflow",
    name: "Webflow",
    slug: "webflow",
    hex: "146EF5",
    steps: [
      "Site settings → Custom code.",
      "Paste the line into Head code, then Save.",
      "Publish the site.",
    ],
  },
  {
    id: "framer",
    name: "Framer",
    slug: "framer",
    hex: "0055FF",
    steps: [
      "Site settings → General → Custom code.",
      "Paste the line into End of <head> tag.",
      "Publish.",
    ],
  },
  {
    id: "nextjs",
    name: "Next.js",
    slug: "nextdotjs",
    hex: "000000",
    code: true,
    steps: [
      "Open app/layout.tsx (or pages/_document.tsx).",
      "Paste the line just before </body>.",
      "Deploy.",
    ],
  },
  {
    id: "react",
    name: "React",
    slug: "react",
    hex: "61DAFB",
    code: true,
    steps: [
      "Open index.html (Vite) or public/index.html.",
      "Paste the line just before </head>.",
      "Build and deploy.",
    ],
  },
  {
    id: "gtm",
    name: "Tag Manager",
    slug: "googletagmanager",
    hex: "246FDB",
    steps: [
      "Tags → New → Custom HTML.",
      "Paste the code and choose the trigger All Pages.",
      "Save, then Submit → Publish.",
    ],
  },
  {
    id: "other",
    name: "Other",
    slug: null,
    hex: "000000",
    code: true,
    steps: [
      "Paste the line just before </head> on every page.",
      "If your site has one shared header, once there is enough.",
    ],
  },
];

export const builderOf = (id: string | null | undefined): Builder | undefined =>
  BUILDERS.find((item) => item.id === id);

export type Line = { key: string; scriptUrl: string; snippet: string };

/** The line as this builder keeps it. Tag Manager drops a script tag's own data-key, and
 *  a React file wants the tag closed in itself. */
export function lineFor(id: BuilderId, line: Line): string {
  if (id === "nextjs")
    return `<script src="${line.scriptUrl}" data-key="${line.key}" async />`;
  if (id === "gtm")
    return [
      "<script>",
      '(function(){var s=document.createElement("script");',
      `s.src="${line.scriptUrl}";s.async=true;`,
      `s.setAttribute("data-key","${line.key}");`,
      "document.head.appendChild(s)})();",
      "</script>",
    ].join("\n");
  return line.snippet;
}

const site = (line: Line) => new URL(line.scriptUrl).origin;

/** One command for a project's own folder. The package is a file on our own site. */
export const commandFor = (line: Line): string =>
  `npx --yes ${site(line)}/developers/connect-website.tgz ${line.key}`;

/** The WordPress plugin, and nothing to paste but the key. */
export const pluginFor = (line: Line): string =>
  `${site(line)}/developers/sales-xray-wordpress.zip`;

const WHERE: Record<BuilderId, string> = {
  wordpress:
    "This is a WordPress site. Add the line to the <head> of every page through a header-code plugin that is already there (WPCode or similar) or, in a child theme, with a wp_head action in functions.php. Don't edit a parent theme: an update would remove it.",
  elementor:
    "This is a WordPress site made with Elementor. Use Elementor → Custom Code with Location <head> on the entire site. Without Elementor Pro, use a header-code plugin such as WPCode.",
  shopify:
    "This is a Shopify store. Put the line in layout/theme.liquid of the live theme, just before </head>.",
  wix: "This is a Wix site. Use Settings → Custom code: all pages, load in Head.",
  webflow:
    "This is a Webflow site. Use Site settings → Custom code → Head code, then publish the site.",
  framer:
    "This is a Framer site. Use Site settings → General → Custom code → End of <head> tag, then publish.",
  nextjs:
    "This is a Next.js project. With the App Router, put the line in the root app/layout (inside <body>, just before </body>). With the Pages Router, put it in pages/_document inside <Head>. Use this plain script tag, not next/script.",
  react:
    "This is a React project. Put the line in the HTML file the app starts from (index.html with Vite, public/index.html with Create React App), just before </head>. Don't load it from a component.",
  gtm: "This site uses Google Tag Manager. Make one Custom HTML tag with this code on the All Pages trigger, then publish the container. Keep the code as it is: Tag Manager drops data-key from a plain script tag.",
  other:
    "First find out how this site is made. Put the line just before </head> in the one shared header, layout or template every page uses; if there is none, on every page.",
};

/** Everything an AI agent needs to do it in one go. */
export function promptFor(id: BuilderId, line: Line): string {
  const origin = site(line);
  return [
    "Connect this website to Sales XRay, our CRM, so every enquiry form on it becomes a lead.",
    "",
    "Add exactly this, once per page:",
    "",
    lineFor(id, line),
    "",
    `Where: ${WHERE[id]}`,
    "",
    "Rules:",
    "- Keep the address and the data-key exactly as they are. The key is public, like a pixel ID: no environment variable is needed.",
    "- If a line with /sx.js is already there, replace it, and keep a data-forms or data-consent it has. Never add a second one.",
    "- Don't change any form, its fields, its action or its handlers, and don't touch other tracking codes.",
    "- Don't add a package or any other script.",
    `- If the site has a Content-Security-Policy, allow ${origin} in script-src and connect-src. Change nothing else in it.`,
    '- Only if a form is not a real <form> element, call this when it was sent: window.sx && window.sx("lead", { name, phone, email, message })',
    '- If the site asks visitors for cookie consent, add data-consent="wait" to the script and call window.sx("consent", true) after a yes. Only tracking codes wait for it; leads still arrive.',
    "",
    "Check it:",
    "1. Publish or start the site and open a page with ?sx_check=1 at the end of its address.",
    '2. A small note in the corner must say "Sales XRay is connected" and how many lead forms the page has.',
    "3. If it doesn't, look in the browser's console and network tab for sx.js and /v1/lead-desk/site/hello, and fix what stops them.",
    "",
    "When it works, tell me which file or setting you changed.",
  ].join("\n");
}

/** What a business owner sends whoever runs the site. */
export function messageFor(id: BuilderId, line: Line): string {
  return [
    "Hi,",
    "",
    "Please add this to our website, just before </head> on every page (the shared header is enough):",
    "",
    lineFor(id === "nextjs" ? "other" : id, line),
    "",
    "It sends every enquiry form to our CRM (Sales XRay) with the page and the ad it came from. The forms keep working as they do now.",
    "",
    'To check, open any page with ?sx_check=1 at the end of its address. It says "Sales XRay is connected".',
    "",
    "Thank you",
  ].join("\n");
}

export const mailFor = (message: string): string =>
  `mailto:?subject=${encodeURIComponent("One line for our website")}&body=${encodeURIComponent(message)}`;

export const whatsappFor = (message: string): string =>
  `https://wa.me/?text=${encodeURIComponent(message)}`;
