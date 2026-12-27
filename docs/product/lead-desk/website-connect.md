# Website connect: one line, every form a lead

Owner, 30 Oct 2026: "connecting websites matters a lot to customers, the data is crucial, and today's way of adding
websites and landing pages is a frustrating experience." This is the design behind Leads → Sources → Websites and
landing pages, migration 0145 and `apps/sales-xray-web/public/sx.js`.

## What the customer does

1. Leads → Sources → **Add website** opens one sheet with three steps. First, where the site is made: a row of marks
   (WordPress, Elementor, Shopify, Wix, Webflow, Framer, Next.js, React, Tag Manager, Other). The right one is picked by
   itself once a page of the site was seen or looked at.
2. **Copy one thing**: the line with that builder's steps, a prompt for an AI agent, a command (for sites kept as code),
   or a message for whoever runs the site (WhatsApp or email). All carry the organisation's own key
   (`app/leads/websites/install-guide.ts`).

   ```html
   <script src="https://app.salesxray.in/sx.js" data-key="sxw_…" async></script>
   ```

3. **Connected** comes by itself. They type their address and tap **Open site**: the site opens with `?sx_check=1`, which
   says "Sales XRay is connected" on the page, and the sheet says **We saw yoursite.com at 10:42 · 2 lead forms found** (it
   reads the card every 3 s while open), with **Send test lead** and the site's tracking codes beside it. With no hello
   20 s after Open site, or on **Not connected?**, the server looks at that one page and the sheet says why: the line isn't
   there, it has another key, the site's own content rules block it, the page didn't open, or the line is there and only a
   visit is missing (`lead_desk/website_check.py`).

From then on every lead form on every page with the line becomes a lead. New hosts that carry the line appear in the
list by themselves (landing pages on a subdomain, a second site). Each site opens a sheet with its pages: visits, lead
forms, new leads and how many visits filled a form over 30 days, plus **Send test lead**, **Pause** and **Remove**.

## Why one line (research)

The full note, with sources, is in the session notes (`website-connect-20261030/research.md`). In short:

- None of HubSpot, Zoho, LeadSquared or Pipedrive documents "one line, every form, click ids included". HubSpot is
  closest (tracking code plus "collect data from website forms") but skips JavaScript submits, single-page apps and
  forms added late. Zoho and Pipedrive make you build their form. LeadSquared's script tracks UTMs but not forms.
- Google's own recipe for offline conversions is the same pattern: one script on every page that reads `gclid` and
  sends it with the form. Meta documents `_fbc` as `fb.1.<ms>.<fbclid>`, built from the address bar when there is no
  pixel.
- Webhooks from Elementor, Typeform, WPForms or Google Forms carry no UTM or click ids unless hidden fields add them,
  and Zapier's catch hook is a paid plan. A hosted form is the right fallback for sites with no code box.

So the line is the primary path; an address with a secret key (for Make, Pabbly, Zapier, Elementor Pro webhooks and
developers) is the card **Your own app or CRM** on the same page.

## How it works

| Part         | Where                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| ------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The script   | `public/sx.js`: hello once per page (address, title, lead forms, builder), and each lead form's answers on submit with the visit's UTM tags, click ids (`gclid`, `gbraid`, `wbraid`, `fbclid`, `msclkid`, `ttclid`, `li_fat_id`), Google's campaign number (`gad_campaignid`, on every Google ad link) and Meta's `_fbc` / `_fbp`. It catches the `submit` event in the capture phase, `form.submit()` from a site's own script, and `window.sx("lead", {...})` for forms that aren't `<form>`s. A lead waits in the browser until Sales X-Ray has it, so a send cut off by the page closing or a release goes again on the next page. |
| Public calls | `POST /v1/lead-desk/site/hello` and `/site/lead` (`lead_desk/websites_http.py`): no session; the key (looked up by SHA-256) and the page's own Origin are the authority. JSON as `text/plain`, so the browser needs no preflight; CORS without credentials.                                                                                                                                                                                                                                                                                                                                                                            |
| Filing       | `lead_desk/websites.py` → `LeadDesk.ingest(source="webhook", kind="website")`: deduped by phone, then email; the same person on the same site within 30 minutes is one lead ("known"); the lead rules give it an owner.                                                                                                                                                                                                                                                                                                                                                                                                                |
| The record   | The form's answers at the top (shown on the lead's sheet), `Page` and `Came from` in plain words ("Google Ads · Diwali offer"), and the raw tags under `attribution` (with `first_touch`) and the site under `website`.                                                                                                                                                                                                                                                                                                                                                                                                                |
| Counters     | `lead_desk_site_pages`: per page and day, views, lead forms, form fills, new leads and bot fills turned away. No visitor id, no IP address.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| The key      | A `webhook` source with `config.website`, hidden from the generic Sources list. It is public (it sits in the page), so the generic `/capture/{id}` route refuses it, and a new key stops the old line everywhere.                                                                                                                                                                                                                                                                                                                                                                                                                      |

### Tracking codes

Each site keeps its IDs in its source's JSON config (`config.website.tags`): a Google Tag Manager container `GTM-…`, a Meta
pixel, a Google Analytics `G-…`, a Google Ads `AW-…` and its conversion label, a Microsoft Clarity project, and a LinkedIn
partner ID with its conversion ID (these last three kinds, Tag Manager, Clarity and LinkedIn, under `more_tags`, so a
version that doesn't know them leaves them alone). IDs only, checked for their shape in the browser, on the server and again in
`sx.js`; script text is never accepted. A save names only the tags that change and the rest stay, so two people can work on
one site; a conversion label goes with the Ads ID it belongs to. The hello of that site's own pages answers them, and only then does `sx.js` load
anything:

| Entered                | Loaded, after the hello's answer                                | On a sent lead form                                                         |
| ---------------------- | --------------------------------------------------------------- | --------------------------------------------------------------------------- |
| Meta pixel             | `connect.facebook.net/en_US/fbevents.js`, `init` and `PageView` | `Lead` with an `eventID`; the server's event for that lead uses the same id |
| Google Analytics       | `googletagmanager.com/gtag/js`, `config`                        | `generate_lead` with the same id                                            |
| Google Ads (and label) | the same one `gtag/js`, `config`                                | `conversion` with the same id as `transaction_id`, only with a label        |
| Tag Manager            | `googletagmanager.com/gtm.js`, before all others                | `{event: "sales_xray_lead", event_id}` in the `dataLayer`                   |
| Clarity                | `clarity.ms/tag/…`                                              | nothing                                                                     |
| LinkedIn               | `snap.licdn.com/…/insight.min.js`                               | `track` with the same id, only with a conversion ID                         |
| Nothing                | nothing                                                         | nothing                                                                     |

- A page that has its own pixel or Google tag keeps it, and ours stays off there.
- Google consent mode is respected: a denied state waits. With `data-consent="wait"` on the line nothing starts until
  `window.sx("consent", true)`. Both are about tracking codes; leads arrive as before.
- Nothing starts on a page whose address, or the address before it, holds a phone or email (a plain form sends its
  answers that way): a tag reports the address it runs on.
- No name, phone or email goes to these tags. The same person within 30 minutes is one event. Bots cause none.
- Tag Manager can carry any of the others. It starts first; the others wait until it has loaded and settled, and a tag it
  carries is not started again. Its lead event has a name of our own, so a rule the container already has for
  `generate_lead` doesn't fire twice. In Tag Manager, a trigger on the custom event `sales_xray_lead` counts leads; pass
  `event_id` on to Meta and Google to count each once.
- A lead sent while Tag Manager is still starting: the tags we start hear of it once they run, on this page or the next
  one within 30 minutes, with the same id. A visitor's no drops it.
- Tag Manager waits while the visitor refuses advertising or analytics storage, because it can hold either kind.
- `?sx_check=1` says on the page which codes run.
- **One Pixel for the company** (`config.website.pixel`, 26 Dec 2026): picked or typed once on Results → Campaigns → "Is
  tracking working?". Every site without an ID of its own takes it, new ones too.
- **Is it running?** Up to four times a day a visitor's browser says which Meta pixel runs on the page (`px`: ours, the
  page's own with its ID, blocked, or waiting for a yes). The page's own ID differing from where the stages go is shown as
  a fault: Meta joins a visit to its lead, and counts one event once, only inside one dataset.
- **A page's own Pixel** has no event id we could share. Most only tell Meta of visits, so the server still tells it the
  lead. Once the page was seen sending Meta a `Lead` (`px.l`, kept for 30 days), the server leaves that first event out.
  `sx.js` hears that `Lead` at the call itself, also on a page that is left right after it. The very first lead of a site,
  sent before we knew, can still be counted twice.
- **A visitor's no** (`cs: "no"`, from the site's own banner) is kept with the lead, and no ad platform hears about it. Said on a later
  visit it holds from then on, and what still waits to be sent is dropped. A banner that denies until it is answered counts
  as a no while it stands unanswered.

### Test my tags

`lead_desk/website_tags.py`, and `tag-verdicts.ts` for the words. Three facts per tag, from two kinds of proof:

- **On page**: `POST /websites/{id}/tags/look` opens the last page a visitor was on, or the home page when that one is gone
  (the rules of `website_check.py`), and the
  public file of the Tag Manager container on it, and names the IDs written there. It also says when the site's own content
  rules stop a tag, and when Google has no such container or Microsoft no such project. Google and Meta don't say whether
  their other IDs exist, so neither do we.
- **Loaded** and **Last lead**: only from real visits. `sx.js` tells `POST /site/tags` which tags run on its page (kind and
  public ID) once their files had time to load, again only when that changes or after six hours, and once with each lead
  event. Kept per site and kind as the last time of each (`config.website.seen`); nothing of the visitor.

A tag the site starts by itself never hears of a lead from the line, and its card says who has to count leads then. A
paused site starts no tag, so it has no test.

**Open my site** opens that same page with `?sx_check=1`; the card reads itself for three minutes, until that visit has
reported, and then says that none came. What a platform
counted in the end only its own screens show, and the card says so.

### The command and the WordPress plugin

`apps/sales-xray-web/site-kit/` holds their source and `node scripts/build-site-kit.mjs` writes the two files our site
serves (`site-kit.test.ts` fails when they are older than the source):

- `npx --yes https://app.salesxray.in/developers/connect-website.tgz sxw_…` finds the one file every page comes from,
  shows the change, asks, and writes only that file. `--yes`, `--dry`, `--file <path>`.
- `/developers/sales-xray-wordpress.zip`: Plugins → Add new → Upload, then the key under Settings → Sales XRay.

Neither needs an account. The npm registry and WordPress.org would only make them easier to find.

### Ad platforms

The stage senders (`journey/providers`) read click ids from the lead's record, including its `attribution` part
(`click_ids`). So website leads with a `gclid`, `gbraid` or `wbraid` (or a hashed email/phone, for enhanced conversions
for leads) already reach Google Ads offline conversions, and Microsoft, TikTok and LinkedIn the same way, through the
existing connectors. Meta's sender takes only Meta lead-form leads today (Conversions API for CRM needs Meta's
`lead_id`); website leads with `fbc` / `fbp` need a website event without `lead_id`. That change is agreed with the
Meta/Google session rather than duplicated here.

### Spam and bots

- The browser must send an Origin that matches the page it names.
- Turned away and counted (the bot is told nothing): a headless browser (`navigator.webdriver`), a form sent in under
  3 s with no key press or tap, a link in a name or phone field.
- Per address: 60 hellos a minute and 8 leads per 10 minutes (`http/rate_limits.py`). Per site: 30 leads per 10 minutes.
- Places: 50 sites that people added, and 50 more that appeared by themselves. Naming one of those makes it an added one.
- Never kept: passwords, card numbers (also by shape), OTPs, identity numbers, captcha tokens and form plumbing.
- A form needs a phone or an email to become a lead.

## Not in this slice (follow-ups)

- Meta website events for website leads with `fbc` / `fbp` (with the Meta/Google session).
- A hosted form for sites without a code box (bio links, iframe-only builders).
- The release spool for `/site/lead` (the browser keeps and resends, so a hold delays leads but doesn't lose them).
- "Website" as a pipeline source choice (the route already passes `kind="website"`).
- Pruning page counters older than 400 days.
