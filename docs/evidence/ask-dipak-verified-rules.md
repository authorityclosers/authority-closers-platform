# Ask Dipak verified prompt rules (issue 742)

Base: released main `ea7f33de9ce51cd1be87512c6cfb37c0ef79dd87`.

Source: [2 December rules](https://docs.google.com/document/d/1eVfbwGKmrsd4FJE1Gk5OSIWGYT0sZ9NULm41-503hWU/edit).
Public text export returned 401; authenticated read-only Drive fetch succeeded on
5 December 2026. The source calls itself ASK DIPAK 2.0, 33 sections. Its reported
modified time is 1 December 21:08:11.641Z. SHA-256 of the exact fetched content's
UTF-8 bytes: `c749d38bcbee542a12cafb39af6379e51e5173015fdcd9f470ae7be6cc6bcc01`.

This small prompt change applies only verified missing instructions:

| Source | Prompt requirement |
| --- | --- |
| Sections 1, 9 | Practical answer before exercises; roughly 2-5 sentences and concrete advice. |
| Sections 6, 8, 9, 15 | Support mixed Hindi/English questions in simple sales language; honor the requested reply language. |
| Sections 9, 10 | One useful follow-up at a time; respect stopping, skipping and topic changes. |
| Sections 12, 21 | No inferred hidden emotions or character judgments; practice reports do not establish observed skill or mastery. |
| Section 15 | Refer unclear product/regulatory claims to the owner or authorized expert; this route does not contact them. |

The existing private-context, no-invented-facts/guarantees, AI-draft identity and
seller-visible approved-lesson boundaries stay in the same shared prompt builder.
Canonical content, retrieval, memory bounds, provider choice and spend admission
are unchanged. Both the server Gemini source and provider-panel route use this
builder. This is a prompt instruction, not a guaranteed model-output validator.

`test_mentor_rules.py` checks the actual Anthropic, OpenAI, Gemini, xAI and
compatible-provider payloads with hostile Hinglish/private context, plus hostile
lesson/question/prior-draft data. It asserts rule propagation, policy separation,
metadata exclusion and canonical-input preservation without a provider request.
It does not claim live answer quality, human handoff, streaming or staging proof.

The two documents called "ASK DIPAK Final design" dated 3 December were not found
in the connected Drive metadata searches or the specified local source roots.
Their IDs and contents remain unknown. A separate local ASK DIPAK 2.1 rulebook is
not a verified substitute. All 11 direct documents in the specified knowledge-base
folder were readable via Drive; originals were archived for source review, not
reimported or used to overwrite approved lesson records.

Worker evidence: `/home/acdev/orch/out/askdipak-1206/`. No activation, credential
read, paid provider request, deployment or production switch is part of this PR.
