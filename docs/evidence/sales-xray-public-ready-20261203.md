# Public entry and Android privacy repair (issue 688)

Source base: 07fe63b67bb7b8bad2e73c6b1d4cfd7089038dfd. Live audit and receipts:
`/home/acdev/orch/out/sx-public-ready/AUDIT.md` on ac.

Before: public signup aliases and /download returned 404; privacy dated 28 Oct
omitted Android call log/phone state/dialer recordings; staging still used trial
v1 with no end while public copy promised 15 days or 3 hours.

After: five 308 signup aliases share /login?intent=signup and /download shares
/apps. Next preserves incoming query parameters. Privacy names optional
organisation-only background call logging, lead-call filtering, saved recordings,
separately consented automatic folder upload, processing terms, revocation and
deletion. Staging uses production's reviewed trial switch dates; grandfathered
policy remains unchanged. Login explicitly states whichever ends first.

Validation: 85 focused existing web tests, TypeScript and focused ESLint pass;
53 existing Python trial tests pass. `local-browser.json` proves real Next 308s
for all six aliases with UTM encoding and next preserved; phone/desktop privacy
screenshots render without horizontal overflow. Policy snapshot updated only
because the required Android disclosure and public update date changed. No
assertion/gate/baseline weakened. Other existing policy paragraphs are unchanged.

Android source checked: sales-xray-apps main AndroidManifest/Play override,
AutoCapture disclosure and docs/play/{call-log-declaration,auto-capture-compliance}.
Some old Play web setup words predate READ_CALL_LOG's Enterprise CRM declaration;
the audit records a separate capability-gated copy follow-up.

Scope limits: no provider/key/store/account activation, no customer data or live
payment, no live configuration edit/deployment. Signup reached email verification;
workspace/onboarding acceptance remains blocked on access to the fictional QA
mailbox. Payments are disabled and all public plans coming_soon/prices:null. This
repair does not make self-serve payment available. Companion marketing patch
lives in authorityclosers/salesxray-landing issue 1; app must deploy first.

Driver review/merge is required by the owner's 2 Dec amendment. Release only after
the current ASK-DIPAK-CHAT release completes, through the ordinary release tool.
