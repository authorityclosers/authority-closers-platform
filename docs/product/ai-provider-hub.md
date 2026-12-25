# Unified AI provider hub: implementation status

Owner brief: one platform control panel for provider keys, models, routes and usage.
This change extends the existing `/sales-xray/providers` hub and key store. The
2 December Release 2 steer limits selectable routing to Call analysis and Ask
Dipak. Universal routing remains a follow-up. No staging or production deployment
is implied by the implementation or hosted fictional-provider tests.

## Release 2 behavior

- The existing Providers screen accepts Anthropic, OpenAI, Gemini, xAI, native
  Deepgram/ElevenLabs and compatible gateways including Groq. Paste a key, discover
  or enter a model, Test connection, then Save key. Saving requires the exact
  successful probe receipt. Keys clear after save; only the last four characters
  are returned. Replacing/removing retires the prior row without erasing history.
- Routing has exactly two editable features. Call analysis means the existing
  call-data fast extraction of details and follow-ups; transcription, report
  scoring and the deep pipeline keep their current defaults. Other features show
  Uses default. Only tested text connections and their model lists are selectable.
- Saving a nonempty preference applies to new requests immediately. Changing the
  provider/model requires another save before Test this feature is enabled.
  Feature tests exercise real feature prompt/schema and validation with synthetic
  input; they can incur provider charges. Choosing Uses default and saving appends
  an empty route revision and restores the original behavior.
- Both features use `provider_hub.features.Runtime` and the existing immutable
  planner/executor. Source, route revision, exact key row, model, endpoint and
  request are frozen before admission and checked again before dispatch. A
  removed key, changed source, edited route or exhausted allowance refuses; there
  is no silent provider replacement or fallback in this release.
- Call-data retains its consent, retention, erasure, newest-transcript, pipeline
  cap and result-validation checks. Its start/outcome rows record the chosen
  provider/model, usage and estimate once. Hub attempts are informational for this
  feature, avoiding a second spend settlement. Interrupted/unknown-cost work
  keeps its planning hold. Legacy numeric displays cannot overflow on hostile
  token counters; the full counters remain in the hub ledger.
- Ask Dipak 2's stored lessons, practice sequence, missions and scores remain the
  default. An explicit Ask Dipak route exposes a separate Use AI drafts choice.
  Only after the seller opts in does Send call the shared hub. The answer is
  labelled AI draft / Not reviewed by Dipak. The request includes only the
  question and seller-visible approved lesson fields; internal locks stay on the
  server. A model never writes lessons, missions, scores or private history.
  Leaving aborts the browser request and prevents stale replies from appearing.
- Ask Dipak's status/reply endpoints retain signed-in app-host and safe-origin
  admission and no-store responses. The external-side-effects hold disables this
  path. Dispatch serializes across API workers, rechecks the served library
  version, environment daily/monthly caps and a 20-attempt/minute platform limit,
  and commits its reservation before network work. Known model estimates use
  existing immutable price snapshots; missing price/usage stays unknown and keeps
  a ₹10 planning estimate. This is a budget estimate, never a customer charge.
- Migration chain is 0166 → 0167 (explicit Ask Dipak practice answers) → 0168
  (route revisions and content-free attempts, including separate reservation
  amounts). All three backup/restore parity maps recognize both new heads. The
  combined post-call check-in flag stays OFF.

### Operator requirements and acceptance

API key storage uses the environment's injected `AC_INTEGRATIONS_SEAL_KEY` and
operations workspace, as the existing hub does. The call-data orchestration
process must have the same environment/operations workspace and authorized master
key source (injected platform key, or the existing typed `provider_hub` service
entry's private master-key file). Its normalized HTTP child receives one selected
provider key and no platform key/database credentials. Legacy/native service
launchers retain their existing boundaries. Installing the approved worker
manifest and its private key-file access belongs to the release operator; it is
not performed by a route save. A route that cannot open its key fails closed.

On staging, the operator should add the existing key without printing it, verify
both feature tests, run one eligible call-data analysis and one opted-in mentor
question, check actual model/attempt/usage records, then restore defaults and
confirm the original behavior. Verify replacement/removal and stale-route refusal.
Do not claim paid-provider or staging acceptance from mocked HTTP tests. Keep
`NEXT_PUBLIC_ASK_DIPAK_COMBINED_CHECKIN` unset/zero.

## Implemented

- Providers / Models / Routing / Usage in the existing admin page; previous engine,
  approved routes, benchmarks and public catalogue remain under Advanced tools.
- Anthropic, OpenAI, Gemini, xAI, Deepgram, ElevenLabs and OpenAI-compatible endpoint kinds. Compatibility
  presets include OpenRouter, Groq, Mistral and DeepSeek; custom HTTPS endpoints are
  supported. Discovery can return “manual” when the endpoint has no list API.
- A short synthetic connection test, with a five-minute credential/actor/model/URL
  bound receipt required for save. Testing may incur provider charges. Speech
  probes send only a generated quarter-second mono silent WAV, never a recording.
  Keys clear after
  save, never return in API responses, and display only their last four characters.
- New provider-only envelope encryption, fresh data key and nonces per credential,
  authenticated row/workspace/environment binding; read compatibility for legacy
  integration secrets. No automatic credential import or master-key rotation.
- Control-account + operations workspace + admin-host admission remains in place;
  mutation requires browser origin and recent sign-in. Write audit records carry
  ids and safe outcomes only. Body validation avoids default secret echoing.
- Custom requests pin a validated public IP, keep original TLS SNI and Host, reject
  private/mixed DNS, disable redirects/proxies, and bound responses and timeouts.
- Normalized text/tools/stream adapters, deterministic fallback on explicit
  retryable rejection, and an attempt-ledger protocol. Uncertain transports do not
  fall back. Fixed-source routes require their exact approved target.
- Additive migration 0168: immutable application route revisions and content-free
  attempt accounting; empty-only downgrade and all three backup/restore maps.
- Worker bridge for the existing Gemini text transports; saved-key lookup for
  call-data/lead replies, pointer reviews, partner facts and one-pass. Legacy
  requests remain exact while routing is disabled. This requires worker access to
  its environment's injected platform key, database and operations workspace.
- Classic C2/C4/C5 can use a release-approved `ref:ai-hub/<connection UUID>`
  credential for the existing native Gemini, OpenAI, Groq, Deepgram and ElevenLabs destinations.
  Authority checks its active, tested connection/model before issuing a quote
  or reserving budget, and checks again before worker dispatch. The existing
  source approval, provider configuration, consent, recipe and price snapshot
  still decide which requests may run. Draft hub routes cannot change them.
- A strict `provider_hub` launcher in the digest-pinned worker manifest reads
  its private master-key file in the parent, decrypts only that approved row,
  and gives the bounded child only one provider key. The child receives no
  master key, database URL, other provider key or key-file reference. Temporary
  parent environment entries clear on success, error and cancellation. Legacy
  Infisical launchers retain their existing path.
- Deepgram `nova-3` and ElevenLabs `scribe_v2` share their native speech request
  contract between the hub probe and classic C2. The real worker retains its
  bounded transport, source hash, native transcript parsing, failure observations
  and canonical provider/model/price receipts. Neither model nor destination
  changes inside an accepted plan; there is no new automatic speech retry.
  Model discovery filters to implemented native speech models; a missing Scribe
  entry in ElevenLabs' primarily TTS catalogue requires manual entry and a probe.
  Speech connections cannot be saved as text-feature targets. Probe responses
  never return transcripts or invented token counts. Native child frames reject
  reflected keys even when the response encodes them with JSON Unicode escapes.
- Non-classic Gemini runners can use the same explicit `provider_hub` service
  entry: call-data fast/deep, lead replies, one-pass transcription/analysis,
  pointer review/Brain 4 and partner quote facts. The parent validates the
  release config and exact tested connection, reads its private master file,
  and execs the fixed runner module with one Gemini key. No platform key,
  master-file reference, inherited provider key or database URL is injected.
  A non-secret binding pins the config digest, operations workspace, environment,
  connection UUID, module and the worker's existing database-file path.
- Each non-classic feature checks that exact active native row and its existing
  model in its pre-start transaction, before committing a paid attempt or claiming
  lead replies. Native dispatch checks again, including before one-pass uploads
  and on native retries. Retired/replaced/untested/wrong-destination connections
  cannot resolve to a newer saved row. `--inner` requires a matching parent binding
  when the service config names a hub connection; mixed Infisical overrides fail.
  Literal/JSON-escaped key reflections and echoed key headers are refused before
  native responses reach feature parsers, including one-pass upload responses.
  Fast/deep and pointer/Brain 4 native callbacks identify their actual feature.
  Legacy service entries retain their original launch path; dry runs and erasure
  cleanup do not require hub keys.

## Remaining universal routing work (outside Release 2)

`provider_hub.plans` supplies a key-free pre-admission contract for the remaining
integrations. `resolve` snapshots one route revision and the exact connection,
provider, URL, model and credential fingerprint for every fallback. A feature
authority must grant each candidate's source, destination, capability, expiry,
request bounds and price ceiling before the caller reserves their summed ceiling.
Draft rates must match that independent authority. Source and request hashes bind
the immutable plan; the plan contains neither credentials nor content.

Its normalized text executor rechecks each exact candidate and source authority,
opens only that attempt's key and commits its ledger start before HTTP. It never
re-reads the latest route. Receipts identify the actual successful destination and
every attempted connection/model/usage/cost, including failures. Only explicit
retryable provider rejection can reach an already approved fallback. Unknown cost
remains unknown; ledger failure stops dispatch/fallback, and failure receipts keep
attempts for canonical feature settlement. Each accepted plan has a nonce and
deterministic attempt ids; the ledger primary key fences replay/concurrent starts
before credentials or HTTP. Native audio/tier plans explicitly
require native executors; they cannot acquire text capability through a model list.

This module is an integration primitive. The lead-reply queue now adopts it in the explicit release-approved route mode;
Release 2 call-data and Ask Dipak adopt it as described above; the remaining feature entrypoints have **not** adopted it; the synthetic route-storage/adapter contract matrix is not
full active feature integration evidence. There is no new runtime toggle, launcher,
activation, migration or staging deployment. The previously verified native
credential launch/admission paths are unchanged. Each real feature still needs
its source/quote/consent authority and canonical reservation/receipt integration,
preserving its native worker isolation boundaries.

Every feature must resolve and pin its route **before** consent/destination checks,
price quote/reservation, budget admission and start receipts. Its saved provider,
model and cost attribution must identify every actual attempt. Classic launchers
now support an exact approved hub credential. Non-classic native Gemini workers
also have exact-row launch/admission, preserving their current model and canonical
usage/cost records. Universal model/provider/fallback selection from draft routes
and connection/attempt attribution across changed destinations remain incomplete.

For features outside the two Release 2 preferences, prior draft route records remain inactive. The bridge defaults to the existing
feature callback. Even its internal rollout switch refuses a changed provider or
model, preventing an accidental switch from mispricing old feature records. This
switch is not an activation recipe. Do not enable it on staging or production as
an alternative to completing the pre-admission integration.

Remaining: classic and non-classic model/provider/fallback route selection;
cross-provider worker capabilities and attribution changes; full streaming cancellation
accounting; durable tests/discovery accounting; stored model refresh without
repasting a key; legacy/new ledger reconciliation; envelope rewrap/key ring;
source boundary CI enforcement; feature-specific synthetic integration and real
staging panel journeys. Ask Dipak remains the approved deterministic library,
with no additional AI call or content change.

### Classic worker configuration

An explicitly reviewed worker provider entry may use the following non-secret
shape, alongside legacy Infisical entries for other providers:

```json
{
  "mode": "provider_hub",
  "credential_ref": "ref:ai-hub/10000000-0000-4000-8000-000000000001",
  "provider_id": "gemini",
  "master_key_file": "/run/credentials/ai-hub-master"
}
```

The UUID is illustrative. Both the approved provider configuration and current
source approval must name the actual saved connection UUID. The private file
contains only this environment's base64url platform master key and is checked
with the existing bounded, no-symlink, process-private credential-file reader.
Sharing the file with multiple hub providers is allowed; aliasing database or
Infisical identity files, storing it under recording/scratch storage, combining
both launcher kinds in one entry, or inheriting it through the service environment
is refused. Merely constructing/checking the manifest reads no credential.

The native model/destination and existing price remain pinned. Retiring or
replacing a connection refuses its old reference; neither a newer connection nor
a changed draft route can substitute after admission. This opt-in seam is not
universal route activation or deployment authorization.

The non-classic launcher accepts this same service entry only for native Gemini.
Its model must also appear in the tested connection's saved model list. The
one-pass worker requires both its transcription and analysis models before it
records a paid start. Other providers/custom destinations cannot inherit native
Gemini payload, consent or price contracts through this launch path. The binding
does not activate draft routes or create a cross-provider fallback.

### AI replies: Claude beside Gemini

The AI replies runner answers with Claude once two things are true: the public privacy page
names Anthropic (`lead_desk/ai_replies/companies.py`, held to the page by tests) and the runner
has Claude's key. Until then Gemini answers alone, as before. The key comes from either place:

- the Anthropic connection saved on the Providers page. The runner's parent process opens it
  with the launcher's `master_key_file`, or with `AC_INTEGRATIONS_SEAL_KEY` in the worker's
  own environment under the Infisical launcher, and gives it to that one child only;
- `ANTHROPIC_API_KEY` in the Infisical folder the runner reads. A key made for a whole organisation
  also needs `ANTHROPIC_WORKSPACE_ID` there: it is sent with each request as `anthropic-workspace-id`.

When the saved connection changes, the runner stops with `claude_key_changed` and its service
starts it again with the new key. The models, their thinking, the share for hard chats and the
caps are Admin settings (`lead_desk_ai.*`). Calls are not part of this: their model menu has no
Claude model.

Admin shows where it stands from the last answers since the key changed: `answers` only after a
real answer by Claude, `silent` when Gemini had to stand in for all of the last ones, `not_open`
when a key is saved but the runner can't open it. A company that is silent twice running is not
asked first for two minutes. To go back to Gemini, choose its model for both levels: Claude then
only stands in. To stop Claude altogether, retire the saved connection (and take
`ANTHROPIC_API_KEY` out of Infisical if it is there).

### Speech protocol references

The existing classic options are preserved. Official endpoint, authentication,
multipart/binary payload and model catalogue contracts were checked against
[Deepgram prerecorded audio](https://developers.deepgram.com/reference/speech-to-text/listen-pre-recorded),
[Deepgram model listing](https://developers.deepgram.com/reference/manage/models/list),
[ElevenLabs transcription](https://elevenlabs.io/docs/api-reference/speech-to-text/convert)
and [ElevenLabs model listing](https://elevenlabs.io/docs/api-reference/models/list).
Only the already implemented `nova-3` / `scribe_v2` models are admitted here;
new catalogue models do not acquire an execution capability or price approval.

Migration 0167 belongs to the unmerged Ask Dipak lane. Migration 0168 currently
follows released 0166. The release operator must reconcile the two heads and
backup contracts once the final release chain is known. Do not deploy parallel
heads by guessing their order.

## Verification

All tests/builds run on hosted GitHub runners, never on the production VPS.
Synthetic fixtures exist at `/review-fixture/ai-providers` in development only,
with `tab=models|routing|usage` and `empty=1`. They never contact a provider.
Full run results and exact tested pins live in the worker's `TEST-REPORT.md`.

## Lead-reply route adoption (Next1 continuation)

The actual `thinking_pass` queue-to-draft path now has an explicit route-orchestrator
mode, reusing `plans.resolve/execute`. It does not change the native launch mode.
A release-pinned non-secret approval file must name operations environment/release,
source tenant, AI settings revision, organisation rules hash, allowed channels/modes,
and every exact connection/provider/kind/URL/model with independent rates, expiry
and bounds. Routes alone cannot grant consent or prices. No route in this explicit
mode refuses admission; the default worker mode retains its existing native defaults.

Existing lead rules run first. Source/provenance hashes, the accepted key-free plan
and summed fallback ceiling are persisted through the existing reply row and
append-only audit chain before any key/network access. Dispatch rechecks source,
settings, approval file, exact credential fingerprint and canonical reservation.
Only the parent reads the private master file; each normalized HTTP attempt runs
in the existing bounded/joined process-tree IO contract with one key over stdin
and no DB/master/provider environment. Native classic/speech/Gemini launchers
are unchanged. Unknown paid usage retains its approved ceiling; an interrupted
reservation cannot automatically replay. Canonical per-attempt audit receipts
feed provider/model spend without counting the hub informational ledger twice.
A queued reply admitted on a later day counts on admission day.

This is one feature adoption. Hosted evidence and exact source pins are recorded
in the worker/output `LEAD-ROUTE-VERIFICATION.md`.
It does not complete universal routing: all other classic/non-classic/native
features and staged journeys remain Next1. No installed approval file, route
activation, paid provider call, deployment or production change is performed.

The canonical lead-reply audit receipts also preserve usage exceeding the narrower
legacy display columns. Those columns become unknown if they cannot represent the
provider counters/cost; both the feature cap and platform spend read the complete
canonical receipt. Unresolved reservations are labelled `reserved` in spend totals,
not attributed to an actual provider. A source change/erasure during HTTP suppresses
the draft while retaining the paid attempt. The same source fingerprint brackets
preparation and is checked at dispatch and settlement.

Partner quote-facts continuation (source pin recorded in worker evidence): the real
`partner_events.pipeline.extract` can adopt the same immutable planner through
`provider_hub.partner_facts.Runtime`. A pinned approval names each tenant/endpoint,
its exact configuration hash, the checked-in facts profile hash, every destination,
independent price/cost ceiling and expiry. Prompt preparation, dispatch and
settlement fingerprint report, C2, sensitive marks (including shared revisions),
speaker maps and guest/uploader dependencies; existing consent/retention/source
admission remains mandatory. The canonical claim and summed fallback reservation
commit together before HTTP. Each actual destination settles into append-only
receipts consumed once by the existing spend ledger. Interrupted claims keep their
whole reservation; unknown paid usage keeps its target ceiling. Legacy fact rows
keep validated content and display attribution while the audit retains all attempt
costs and counters, including counts too large for legacy columns.

Explicit `partner_events.cli --route-approval ... --route-approval-sha256 ... run
--apply` is a parent-only extractor/enqueuer. It uses the existing exclusive runner
lock and attempt caps, and never runs delivery, owner alerts or native Gemini key
launchers. The existing delivery worker retains webhook signing credentials.
Native/default behavior is preserved; no approval is installed or route activated.
This is one real feature integration, not universal routing or staging acceptance.
