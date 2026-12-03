# Ask Dipak: Gemini source and short transactions (issue 696)

Base: merged private memory PR695, main `2c981b551c2f20e395686a2aeb6475188d541a7b`.
Authority: driver 3 December 2026 16:23Z steer in ASK-DIPAK-AI.md. One isolated
sales-xray task, unchanged single-track and required CI, PR-READY then driver review.
No activation, identity-content reads, provider requests, outbound notices or deployment.

The private chat plans under its existing authentication/person lock, commits the
accepted user turn and a server-owned pending marker, calls the provider without
an API DB transaction, then reauthenticates and locks only to append. Source
admission rechecks the accepted turn before dispatch. Duplicate request IDs never
dispatch twice; other conversations and reads remain available during provider
latency. Deletion is never undone by a late answer. An interrupted request renders
a deterministic stored fallback after its 240-second lease; a subsequent send
persists that recovery. No retry resumes uncertain paid work. Pending metadata is
excluded from public messages and bounded model memory. The API adds `pending`;
the consumer now retains accepted requests/drafts and polls private reads to completion.

`AC_ASK_DIPAK_GEMINI_ENABLED` defaults false. With the switch off, existing routing
and stored-first answers continue. The opt-in source reads only the nonsecret
service manifest designated by `AC_ASK_DIPAK_GEMINI_SERVICE_CONFIG` and its exact
`AC_ASK_DIPAK_GEMINI_SERVICE_SHA256`. It checks release, operations workspace,
environment, non-bootstrap posture and a single native Gemini launcher. No API
Settings or database/master credentials enter the fixed child environment. The
child reuses call analysis' token-file validator and sterile Infisical launcher;
only it opens the existing Gemini identity and receives GEMINI_API_KEY. Output
is bounded, credential-reflection checked (including nested JSON/tools), and
process trees join under a 60-second hard deadline. No API key goes into the
provider panel, parent process, DB or new file. The existing ledger FK points to
an immutable nonsecret reference row, marked `tested=false`; it cannot be used
for other features/models, is excluded from panel-key selection and cannot replace
call analysis' existing identity. No route revision is automatically written.

Model: `gemini-4-hydrogen`, standard paid text generation with `thinkingLevel=low`,
1,024 total output/thinking tokens, no tools, search, caching request or failover.
Google's official current catalogue lists it as the speed/efficiency successor
to 3.8 Flash; both GenerateContent and streaming are supported. This PR retains
the JSON chat response; real SSE/Stop/Markdown remains the next reviewed PR.

Official sources checked 3 December 2026:
- https://aistudio.google.com/docs/models
- https://aistudio.google.com/docs/models/gemini-4-hydrogen
- https://aistudio.google.com/docs/whats-new-gemini-4-hydrogen
- https://aistudio.google.com/docs/pricing#gemini-4-hydrogen

Standard text input **$1.50/1M**, output including thinking **$7.50/1M**. Source
rates bind the actual grant and settlement; cached input is conservatively charged
at the full input rate. At the existing planning FX ₹100/USD: 1,024 input + 256
output tokens estimates **₹0.3456/request**. The reservation uses serialized UTF-8
bytes +2,048 protocol bytes as a conservative input-token bound and all1,024 output
tokens. Unknown/missing usage retains this full hold, never ₹0. Actual invoices
and FX may differ; these are planning estimates.

Ask Dipak now has its own cap under Admin → AI spend, default and hard ceiling
**₹500/calendar day in Asia/Kolkata**. Existing environment daily/monthly caps still
apply. Admission and committed starts share advisory lock725907; settled usage plus
unresolved attempt holds plus the new request ceiling must fit. At exhaustion the
answer is the stored lesson with “Detailed AI answers are paused for today; here's
Dipak's lesson”. Admin's existing alerts include the IST-day threshold; request
finalization/refusal also appends deduplicated80/100% content-free operator audit
notice records. No email, push, Telegram or outbox event is created. A running
reservation is visible in Admin immediately; the persisted notice is recorded on
finalization or the next refusal, including after interrupted requests.

Grounding remains the approved seller-visible retrieved lessons + PR695's bounded
private thread context + existing no-invented-facts/prices/guarantees rules. Every
AI result retains “AI guidance based on Dipak's material, not reviewed by Dipak”.
No call/lead grounding, navigation, canonical lesson or mobile-style change.

Verification targets: blocked-provider real PostgreSQL commit/read/retry/other-chat/
delete behavior; mocked identity source committed reservation, immutable replay fence,
actual settlement and native-credential selection; IST midnight/ceiling/unknown holds;
80% audit deduplication; real synthetic child isolation; reflected credentials;
release/environment/workspace/path mismatch and off-by-default refusals. All provider
and identity values are fictional. CI evidence is retained outside Git under
`/home/acdev/orch/out/ask-dipak-ai/gemini-source/`; no production readiness claim
until required checks pass and driver reviews the exact head.

Activation remains OFF. The release operator must bind the existing nonsecret
service manifest to the new API release and provide only the Gemini identity leaf
and Infisical executable to the child runtime through the reviewed release path.
This source change does not install mounts, alter deployed service configuration,
probe the identity or enable a route. A real staging request needs explicit driver
go; production requires the driver's AI-GO.md. OWNER-SWITCH.md in the worker output
records the handoff and supersedes the earlier Claude/panel-key instructions.


Driver17:36/17:38Z recovery correction in the same PR: a successful pending response
keeps the exact saved request and draft; the accepted request ID is reconciled only
when its following assistant turn arrives. The user bubble remains visible across
a failed write. EN/HI/MR connection-loss actions replace the waiting status; retry
reuses the original request until acceptance is known, then uses private GET only.
Polling backs off from750ms to5s, at most65 reads (each15s timeout), stops on
completion/stored fallback/deletion/navigation, and offers retry on network loss.
The original write has a75s client deadline. New sends stay disabled with a calm
wait note during pending work. Deletion clears recovery and keeps the draft;
changed drafts survive completion. A history-refresh failure cannot turn a completed
answer into a failed send. The240s server fallback and paid dispatch fence remain
unchanged. True streaming/partial-token rendering and Stop are the next PR.

New verification: component tests cover lost write→same-ID retry→pending→GET
completion, interrupted→240s fallback contract, saved pending remount, deletion,
changed-draft retention, a second lost poll→read-only retry, and localized loss text.
A real migrated-PostgreSQL interruption test advances only the chat clock beyond
240s and verifies GET + same-ID retry return the stored fallback after one mock
provider dispatch. The existing compiled acquisition browser gate also runs a
separate390×844 synthetic chat context, toggles network offline mid-request and
back online, verifies the question/draft/pending/completed states and exact retry,
and retains screenshots as the `ask_dipak_recovery` JUnit property. That additional
context explicitly mocks chat responses; the acquisition journey keeps its original
zero-interception contract. No real provider is called. The release phone check
must include airplane mode mid-answer (driver-owned).


Admin cap recovery: the existing one-click raise request accepts `ask_dipak`.
Its implicit preset is clamped to₹500, and explicit requests above₹500 are rejected
without a settings revision/audit change. Disabled/lowered Ask Dipak caps can be
restored through the same authorized, revision-checked, audited endpoint. At the
ceiling another raise is refused. Migrated PostgreSQL coverage verifies0→50,
50→100,100→300,300→500,499→500, explicit restoration to500, oversize/stale refusals,
unchanged environment/background settings and exact old/new audit records.
