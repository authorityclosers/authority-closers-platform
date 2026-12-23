# One pass in production: what it is, how the owner switches it, how to check it

Owner, 21 Oct 2026: "So at least get this on prod now!!!" (one pass on the standard
tier, about ₹0.50 a minute; the ₹100 real-call trial on dev keeps running as the safety
check). Design: `docs/architecture/ONE_PASS_ANALYSIS.md`.

## What production runs today, and where the saving is

Production runs C2 (ElevenLabs Scribe), C4 facts and C5 report on Gemini 3.8 Flash (C5
already with its strict schema, direct to the Gemini API) and the AI pointer review. It
runs no call data engine (`ac-call-data@` exists for development-live and staging only).

For a 14-minute call at list price (₹100 a dollar; cost research, 20 Oct 2026):

| stage                  | today           | Google-only                  |
| ---------------------- | --------------- | ---------------------------- |
| C2 transcription       | Scribe ₹5.08    | Gemini 3.1 Flash-Lite ≈ ₹3.2 |
| C4 facts               | ₹1.15           | ₹1.15                        |
| C5 report and coaching | ₹2.46           | ₹2.46                        |
| pointer review         | ₹2.13           | ₹2.13                        |
| per call (per minute)  | ₹10.8 (≈ ₹0.78) | ≈ ₹8.9 (≈ ₹0.64)             |

Flash-Lite transcription measured ₹0.233 a minute on 16 real calls (standard tier; it
writes 500–1,330 output tokens a minute), against Scribe's ₹0.367.

So in production the one-pass saving is the transcription route. The one-read analysis
(`one_pass` mode: deep call data and pointer review in one request) replaces the call
data engine's deep read, which production does not run; it is offered on development
and staging only.

## Slice 1 (8fced2da, rides v0.71): no re-seal

- The C2 / C4 / C5 routes, their configuration digests and the hosted approval bundle
  are unchanged; **every classic route stays and nothing needs sealing**.
- New on every environment: `ac-one-pass@<env>` (host wrapper and unit, inside the
  worker on staging and production, like `ac-call-data@`). With the pipeline on
  `classic` (the default) it idles.
- Root step for staging (optional, where `one_pass` is offered): install
  `infra/application/scripts/ac-one-pass` to `/usr/local/sbin/ac-one-pass` (0755) and
  `infra/application/systemd/ac-one-pass@.service`, then
  `systemctl enable --now ac-one-pass@staging`.

## Slice 2: Gemini 3.1 Flash-Lite as the sealed C2 route

**Code.** C2 operation `transcribe_gemini_audio` (`conversation_intelligence/gemini_audio.py`):
the broker child turns the admitted source into mono 16 kHz 32 kbps MP3 (ffmpeg, as C1
already does in the worker) and sends it with the research's prompt and strict schema to
`gemini-3.1-flash-lite` on the standard tier. A call up to 15 minutes is one request; a
longer one goes as 10-minute parts heard 30 seconds into each other, all sent at once
(the broker allows 180 seconds for the whole provider call, and one request answers at
most 60,000 tokens, about 45 minutes of dense speech). The parts are joined on the
call's clock, each overlap cut at its middle, voices matched across parts from the turns
both heard. The result is today's C2 contract (timebase `gemini-audio-mmss-v1`, provider
speaker labels, unverified identity). Recipe `gemini-3.1-flash-lite-audio-v1`; pricing
snapshot `ref:pricing/gemini-31-flash-lite-audio-20261021` (USD 0.0030 a minute, evidence
`docs/ops/pricing-evidence/gemini-3.1-flash-lite-audio-20261021.md`, measured on real
calls); at most two hours of audio and ₹40 a request. C4, C5 and the pointer review are
unchanged.

**Seal with v0.72 or later**, not v0.71: v0.71's route sends one request whatever the
length (calls over about 45 minutes would fail) and seals a ₹24 ceiling and the older
pricing reference.

**What gets sealed.** One more finite route set per acquisition policy, beside the classic
one (`one_pass/c2_route.py`, the exact rule; `scripts/ops/one_pass_c2_seal.py`, the tool):

- profile `gemini-flash-lite-c2` for the configuration Admin prepares (today's active
  configuration with only the asr route on `gemini / gemini-3.1-flash-lite`);
- its C2 template: the classic C2 template with provider, model, recipe, the Flash-Lite
  pricing reference and evidence digest, Gemini's own credential, terms, privacy and
  permission references (as the C4/C5 Gemini stages), `paid_pricing_evidence`, 4,000
  paise, at most 7,200,000 ms, 0 completion tokens;
- its C4 and C5 templates: the classic ones with the new configuration digest;
- **every classic stage, profile, allowance and exact-source approval is kept
  byte-identical**; the tool refuses otherwise, and refuses any configuration other than
  the one it derives itself.

**Steps.**

1. _Admin (control account):_ Admin → Sales Xray → One pass → Transcription (C2) →
   **Prepare Gemini 3.1 Flash-Lite transcription**. It saves the derived configuration as a
   provider revision and shows its digest (audited `analysis_pipeline.gemini_transcription_prepared`).
   Nothing changes for calls.
2. _Root (P0 card):_ export, read-only, the active and the prepared configurations (the
   `configuration` column of `conversation_provider_configurations` for the two revisions
   the page shows) and run:

   ```
   python scripts/ops/one_pass_c2_seal.py --bundle <current hosted-approval.json> \
       --classic classic.json --configuration gemini.json --out /root/one-pass-c2-seal
   ```

   Check the summary (`classic_stages_unchanged: true`, one profile per policy), then
   install `hosted-approval.json` and its `hosted-approval.sha256` in the release metadata
   as for any re-seal, and restart the API and workers.

3. _Owner:_ the page then offers **Switch transcription to Gemini 3.1 Flash-Lite**: type
   `one_pass`, give the reason in the owner's words, signed in within ten minutes. It is
   the provider activation (`POST /v1/admin/conversation/providers/activate`), audited as
   `conversation.providers.gemini_transcription_on`. New plans quote and run C2 on Gemini;
   plans already running keep their frozen route.
4. _Fallback, one click:_ **Back to Scribe** activates the classic revision again.

## Slice 3 (v0.73): Gemini Flex as its own approved routes

The ₹0.28/min the owner saw is mostly Flex: the same models at half price, best effort.
A Flex route is a model id with the `:flex` suffix (`gemini-3.1-flash-lite:flex` for C2,
`gemini-3.8-flash:flex` for C4 and C5; `conversation_intelligence/gemini_tiers.py`): same
model, same prompt, same answer contract, the request only adds `service_tier: flex`.

- **Fallback.** A Flex request waits at most five minutes; a busy (429/5xx), lost or
  too-slow answer goes once more on standard, billed at standard. Receipts record
  `serviceTierFlex` and `flexFellBack`. The broker's limit for one provider call is now
  540 s (was 180 s; other routes still end at 180 s in the transport) and the worker's
  600 s.
- **Approval.** A second profile, `gemini-flash-lite-c2-flex`, for the Flex configuration
  (C2, C4 and C5 on Flex) beside `gemini-flash-lite-c2` and every classic route:
  `python scripts/ops/one_pass_c2_seal.py --flex ...` (same inputs, the Flex configuration
  from Admin → Prepare → Flex). Each Flex route keeps its standard per-request ceiling
  (a fallback is billed at standard). Pricing evidence
  `docs/ops/pricing-evidence/gemini-flex-20261021.md` (half of every rate).
- **Switch.** Admin → One pass → Transcription: "Gemini Flex" → Prepare → (Root seals) →
  Switch, the owner's typed confirm and reason (audited, `flex: true`). From Flex back to
  standard, or back to Scribe, is one click.
- **Pointer review.** The background review follows the same switch: when the active
  configuration runs on Flex, it asks for Flex (same five-minute window and fallback).
- **Cost** (14-minute call, list price, today's production stages): ≈ ₹0.64/min standard
  → ≈ ₹0.33/min on Flex. Measured on 16 real calls on development: no Flex request fell
  back; transcription 54 s median, analysis requests 33–131 s.

## Slice B1: one pass inside the sealed plan (off until Root seals and the owner switches)

Owner, 21 Oct 2026: "build B together with the Luna route (one-pass in the sealed plan,
beta-labelled calibrated scores, call data written in production)". Today C4 reads the
transcript in fact chunks and the pointer review reads it again. With one pass, **C4 is
one request over the whole call** (`one_pass/stage.py`). It answers the call data, notes
and the pointer review together, and its C4 fact packet passes C4's own parser. Today's
C5 then reads that packet as before.

- **How a configuration says so.** Its facts route's recipe is `one-pass-facts-v1` (prompt
  revision `one-pass-v1`). A plan made under it asks one C4 request at the one-pass bound
  (16,000 output tokens on Gemini) and today's C5. Everything else is unchanged: C2, C5,
  receipts, budget and the 24-hour plan.
- **Bounds.** The activation contract's per-stage output bound is now 20,000 (it was
  8,000); only the one-pass C4 route uses more than 4,000 (`completion_limits`). The
  request is today's C4 envelope (one chunk covering every segment, plus the call's
  date), so every envelope, coverage and receipt check applies. The broker admits it only
  inside its paid cap: the whole input at one byte per token plus the full output, at
  standard rates (`require_one_pass_cost_approval`). The Gemini 3.8 Flash entry's
  per-request ceiling is ₹30 in this configuration, enough for a two-hour call; C5 on the
  same entry shares it.
- **Approval.** Two more profiles: `gemini-one-pass` and `gemini-one-pass-flex`
  (Flash-Lite C2, the one-pass C4 and today's C5, standard or Flex), built with
  `python scripts/ops/one_pass_c2_seal.py --one-pass [--flex] ...`. The inputs are the
  same as before, using the configuration from Admin → One pass → Transcription →
  "One pass" → Prepare. Every classic route and earlier profile stays.
- **Switch.** It is the owner's action, as before: typed confirm, reason and fresh sign-in.
  The audit records `one_pass: true`. Going back (to plain Flash-Lite, or to Scribe) is
  one click.
- **What waits for later slices.** Slice B3 adds calibrated "beta" pointer scores, and
  slice L adds the Luna route.

## Slice B2: the review, call data and lead fills from that same read (every environment)

Owner, 21 Oct 2026: "call data written in production". The pointer review's background job
(`ac-pointer-review@<env>`, which already runs in production inside the worker container)
publishes a one-pass plan's results once its report is saved. It does not read the
transcript again (`one_pass/plan_publish.py`):

- It finds the plan's one-pass C4 task behind the report (report run → C5 → complete facts
  → the single one-pass chunk) and reads that task's saved provider response from storage,
  checked against its receipt's digest.
- **Pointer review:** the answer's review part, parsed against the report's own transcript
  and withheld segments, is saved through the review's own admission
  (`created_by automatic:one-pass-plan`, prompt digest = the C4 input's). No Gemini call,
  no tokens or rupees: the read was paid once, as C4.
- **Call data and lead fills:** the call data part is saved as the call's deep call data
  run through the deep pipeline's own merge: call objects, prospect facts and the lead's
  auto-filled fields, with the deep pipeline's audio measurements. **This now happens in
  production too**, for one-pass plans only.
- **Fallback:** a review part that does not parse goes to today's pointer review (one
  Gemini read), so nothing is lost. Where the call data engine runs (development and
  staging), its deep read skips calls whose newest plan is one pass.
- **Check after the switch:** for the first one-pass call, the report shows its 27
  pointers within the timer's next run. Admin → AI spend shows no `pointer_review` spend
  for that call. The call's lead shows the filled fields, and `call_data_runs` has one
  `deep` run by `automatic:one-pass-plan`.

## Slice B3: calibrated pointer scores, shown as a beta

Owner, 21 Oct 2026: "beta-labelled calibrated scores". The trial compared 16 real calls
(395 pointers scored by both). One pass scored each pointer **4.6 points higher** than
today's pointer review (sd 8.8), and the overall score 4.3 higher. A published one-pass
review is therefore calibrated before it is saved (`one_pass/calibration.py`, version
`one-pass-pointer-calibration/1`). Each pointer's score drops by that pointer's measured
lean, shrunk toward the 4.64 mean with a prior of 8 pairs. The overall is the mean of the
calibrated scores, as the review computes it. Statuses, evidence and words are unchanged.

- **What it fixes, checked leave-one-call-out on the same calls:** the overall lean goes
  from +4.3 to −0.5. The per-call disagreement stays: the overall mean absolute difference
  goes from 5.7 to 5.5, and per pointer from 7.3 to 7.1. Calibration removes the bias, not
  the noise between two AI reads.
- **What people see:** the Report's overall score keeps its "AI draft · not reviewed by
  Dipak" badge and adds a **Beta** chip, whose tooltip names the calibration version. It
  is never an official score (AC-SVAL gates).
- **Versioned:** the saved review carries `calibration: {version, label: "beta"}`. A later
  calibration is a new version and never rewrites a saved review.

## Slice L: the Luna route (the cheapest choice)

The cost research (21 Oct 2026, luna-route-spec) found this the cheapest configuration:
Flash-Lite C2 on Gemini Flex, with the one-pass C4 request and C5 on OpenAI **GPT-6 Luna**
on OpenAI's Flex tier.

- **Request:** the one-pass C4 request on Luna is the measured one. It uses the
  Responses API with its own JSON schema (not strict), the provider's default
  reasoning, up to 20,000 output tokens, and `store: false`. C5 on Luna is today's
  OpenAI C5 adapter, one-shot with no repair.
- **Flex:** `gpt-6-luna:flex` sends the same request with `service_tier: flex`. It waits
  up to ten minutes, then retries once on the default tier, billed there. The receipt
  records `serviceTierFlex` and `flexFellBack`. The broker's limit for one provider call
  is now 800 s and the worker's 860 s. Prices are half of every Luna rate (evidence
  `docs/ops/pricing-evidence/openai-luna-flex-20261021.md`). Admin verifies costs
  against the model Luna reports.
- **Configuration:** derived only from a configuration that already carries an OpenAI
  GPT-6 Luna entry. An admin adds OpenAI in Providers with its credential, terms, privacy
  and permission references; nothing here invents them. Without that entry, Admin shows
  "Add OpenAI GPT-6 Luna in Providers first".
- **Approval:** profiles `luna-one-pass` and `luna-one-pass-flex`, built with
  `python scripts/ops/one_pass_c2_seal.py --one-pass --luna [--flex] --openai-governance
FILE ...`. FILE is Root's JSON of the OpenAI stages' `privacy_revision`,
  `privacy_notice`, `retention_ref` and `professional_gate_ref`. The consent wording is
  governance, never inferred.
- **Switch:** onto any OpenAI route, the owner types `openai_dpa_signed`, confirming the
  OpenAI DPA is signed, and gives the reason, per environment. This is audited twice:
  the switch (`openai: true`) and `conversation.providers.openai_dpa_confirmed`. Off
  OpenAI is one click. The owner confirmed the DPA on 21 Oct 2026 (relayed by the
  orchestrator); the privacy page names OpenAI since v0.71.

## Slice L2: Luna on production, the hybrid (no owner clicks)

The orchestrator chose the hybrid on 21 Oct 2026, after the real-call trial. On those calls, Luna's own
coaching read worse than Gemini's, while its one-pass facts request held up. So only the one-pass C4
request (call data, notes, the pointer review) goes to GPT-6 Luna. C5 stays on Gemini 3.8 Flash, on
Flex with the Flex tier.

- **Configuration:**
  - `c2_route.derive_configuration(classic, one_pass=True, luna=True, luna_report=False,
openai=<entry>)`, with Root profiles `luna-c4-one-pass` and `luna-c4-one-pass-flex`.
  - Whole Luna (`luna_report=True`, profiles `luna-one-pass`/`-flex`) stays available.
- **Where the OpenAI entry lives:**
  - It is built from existing records and saved inside the Luna configuration only.
  - Today's classic (Scribe) configuration keeps its digest. Its sealed Gemini profiles and the `back`
    fallback stay valid, and Root's existing seals don't need redoing.
  - The seal script takes that entry from `--configuration` when the classic configuration has none, and
    prints its references for Root to check.
- **Production data change:** `scripts/data-changes/one-pass-flex-production.py --tier standard
--one-pass --luna --openai-credential-ref R --openai-permission-ref P`, then `prepare`, `export target`
  and `switch`.
  - The terms, privacy and endpoint-approval references default to the ones the OpenAI C5 adapter's
    entry already carries (25 Sep 2026).
  - A fictional-benchmark permission is refused.
  - Onto OpenAI, the script gives Admin's word `openai_dpa_signed` (the owner confirmed the DPA).
  - `status --one-pass --luna ...` prints a draft of Root's `--openai-governance` JSON from the pinned
    approval's own classic C4 stage, and whether its notice names OpenAI.
- **Luna's own calibration (beta):**
  - Version `one-pass-pointer-calibration-luna/1`.
  - Fitted on production's own Luna C4 request over the 15 AC trial calls (13 with a usable review, 301
    pointer pairs). Luna scored 8.2 points per pointer lower than today's review.
  - Leaving one call out at a time, the overall lean goes from -8.5 to -0.4. The overall gap goes from
    8.5 to 3.0 points, and per pointer from 10.1 to 7.2 (Gemini v1: 7.1).
  - `plan_publish` picks the table by the model that answered C4.
- **A missing review is covered:**
  - Luna's schema is not strict, and on 2 of 15 calls it left out the review part
    (`pointer_review_missing`).
  - The pointer review job then runs today's review for that call, so no report goes without one; it
    costs one more Gemini review call.

## Slice L3: only the hearing at half price (the report stays fast)

One more choice beside whole Luna, with one route changed. The hearing (C2) runs on
`gemini-3.1-flash-lite:flex`; the one-pass C4 request and C5 stay on GPT-6 Luna at standard speed.
Root profile `luna-one-pass-listening-flex` (`luna-one-pass-v2-listening-flex` with `--brain4`).

- **Who never waits in the queue.**
  - A call somebody added by hand, started with a tap or tried again is heard on standard at once
    (`conversation_intelligence/waiting_person.py`). So is every request under three minutes of speech.
    A call whose upload names no capture source counts as added by hand.
  - Only a longer call that the phone sent, and that started without a tap, is asked on Flex.
  - The worker reads this from existing records when it sends the request. Nothing is stored for it, and
    calls already in the queue need nothing.
- **What a phone call's report may wait.**
  - Up to five minutes more for one round of requests (`gemini_tiers.FLEX_WINDOW_SECONDS`): at most 470
    seconds for a call heard in one piece and 450 for one heard in parts, a second send included. The
    whole hearing step still ends within 790 seconds.
  - A busy or refused Flex answer is asked once more on standard, billed at standard.
  - A Flex request that gets no answer goes once more on standard by itself, in the same attempt. The
    receipt counts both: the lost one as possibly charged, at half price, and the standard one in full.
    The rest of that call's hearing then stays on standard.
  - That second send needs room under the call's cost ceiling for the whole round sent both ways: a call
    of up to about 84 minutes. Without that room, or when the second send fails too, the call shows
    **Try again** as before, and that one is heard on standard. Nothing is ever sent a third time.
  - A request that got no answer on standard is still never sent again.
  - A request whose connection never opened was not sent: it goes again by itself after 2 and then 10
    seconds, at the same speed, while the step has time. Text requests do the same, and so does a text
    request the provider plainly refused.
  - When some parts of a call are answered and the others are plainly refused, their own second send
    included, only those go once more after ten seconds. The answers already there stay.
  - A stretch of a call that has sound but came back without words is heard once more: an end, a whole
    part (in halves), or a minute or more before a turn. Each round takes at most as long as the first.
  - The call needs its missing end. A wordless part and a gap before a turn are extras: they are heard
    again while the call's time and cost ceiling allow, and whatever comes of it, the call goes on with
    the answers it has. A half that can't be read stays without words beside the other.
  - A gap takes only the turns that were missing in it. Every other turn and every speaker stays as in
    the first answer, so such a call can still get its speaker names by itself. Music, a song or an
    announcement in a gap adds nothing.
  - An extra that gets no answer follows the rules above for a second send, and is then left out. The
    receipt counts audio that got no answer as possibly charged: at half price on Flex, in full on
    standard.
- **The background pointer review** stays on standard: it follows the report's steps, not the hearing.
- **Cost.** Each receipt says how much audio went at which rate, so Admin prices each part correctly.

**Steps, in this order.**

1. _Admin (control account):_ Admin → Sales Xray → One pass → Transcription (C2) → line **Hear long phone
   calls at half price (report stays fast)** → **Prepare**. It saves a provider revision, and the line
   shows its number and digest. Nothing changes for calls.
2. _Root:_ export, read-only, the `configuration` column of two `conversation_provider_configurations`
   rows: the Scribe configuration last in use (`classic.json`) and the revision Prepare saved
   (`listening-flex.json`). Then run:

   ```
   python scripts/ops/one_pass_c2_seal.py --one-pass --luna --listening-flex \
       --openai-governance openai-governance.json \
       --bundle <current hosted-approval.json> \
       --classic classic.json --configuration listening-flex.json \
       --out /root/one-pass-c2-seal
   ```

   - `openai-governance.json` is the file that sealed `luna-one-pass`: `privacy_revision`,
     `privacy_notice`, `retention_ref`, `professional_gate_ref` and `gemini_privacy_notice`.
   - A policy holds at most eight profiles. When it is full, add `--retire PROFILE` for one that is no
     longer used, never the profile in use or the one to go back to.
   - Check the summary (`classic_stages_unchanged: true`, the new profile once per policy). Install
     `hosted-approval.json` and `hosted-approval.sha256` as for any re-seal, and restart the API and
     workers.

3. _Owner:_ the line now offers **Switch to this**. Give the reason (at least ten characters), type
   `one_pass`, press **Switch**, signed in within ten minutes. New calls follow it; plans already running
   keep their frozen route.

**Going back** is one click, without the word: line **One pass and report on OpenAI GPT-6 Luna (the
cheapest)** → **Switch back to this**. That needs `luna-one-pass` to be still sealed, so never retire it
in step 2.

## Renewing the approval (every 90 days)

The sealed approval has an end. After it no call is analysed and the hosted worker can't start; in
its last 24 hours the release engine puts out no release. `ac-release status` shows the days left,
and `ac-budget-alerts` tells the owner two weeks and three days before.

1. The owner says yes: the same providers, models and caps for 90 days more.
2. Root, on the host, for each environment, from a checkout of main:

   ```sh
   python scripts/ops/one_pass_c2_seal.py --renew-days 90 \
     --bundle <approval_file of the newest activation> --out /root/renewal-<environment>
   ```

   Only the end moves; anything else is refused. Read `end_after` and see that `other_ends` is
   empty. The output can be the `--bundle` of another seal in the same go.

3. Put `hosted-approval.json` at `operator-inputs/<environment>/next-approval.json` (root, group
   `acops`, mode 0640). The next core release checks it with its own contract and carries it.
4. `ac-release status` shows the new end. Calls under way carry on: their approval ids don't change.

## A good first production analysis (after the C2 switch)

Read-only checks, on the first real call after the switch:

1. **Contracts pass.** The call's processing plan reaches `completed`; the C2 task's
   provider receipt says `gemini` / `gemini-3.1-flash-lite`; the C4 and C5 tasks complete
   and a report draft exists for the C5 run (no `held` plan, no C5 repair).
2. **The report renders.** The person's Report shows summary, coaching and the 27
   pointers (pointer review saved); the transcript view shows speakers and times.
3. **Cost per minute.** Admin → AI spend → by feature: `call_transcription` for that
   call ≈ ₹0.15–0.28 a minute (vs ≈ ₹0.37 on Scribe); all stages together ≤ ₹0.70 a
   minute for a call over 10 minutes.
4. **Time.** Transcription under 2 minutes, whatever the length (parts run at once).
5. **The canary.** Each release's canary now records `active_transcription_route` and
   `transcription_route` and fails with `c2_route_mismatch` when the call was not
   transcribed by the active route; after the switch both read
   `gemini/gemini-3.1-flash-lite`.

Fallback at any doubt: activate the previous (Scribe) revision in Admin → Providers.
