# Sales Xray public homepage — design QA

Date: 2026-10-09
Implementation: https://salesxray-dev.authorityclosers.com/
Selected target: option 2 from the most recent light/dark ideation set.

## Visual evidence

Source visual truth: /Users/authoritycloser/.codex/generated_images/01a11ead-cbb8-72d3-ab5e-0d85049a786e/exec-0724e56a-5f09-4c7d-b176-1755d428ee46.png

Evidence directory on the verification Mac: /Users/authoritycloser/Documents/Codex/2026-10-09/se/work/

- landing-reference-light.png and landing-reference-dark.png
- landing-light-final.png and landing-dark-final.png
- landing-comparison-light-initial.png
- landing-comparison-light-final.png and landing-comparison-dark-final.png
- landing-mobile-light.png, landing-mobile-dark.png, landing-mobile-lower.png
- landing-desktop-1440.png

Source is 1866 × 843 pixels, containing two theme panels. Each panel was cropped below the outside theme label to a 934 × 806 comparison canvas; the right panel has a 2px padded edge. Implementation captures are 934 × 806 CSS pixels at DPR 1, signed out at `/`, in matching light and dark states. Source and rendered screenshots were combined side by side in each comparison image and visually inspected. Additional responsive checks: 1440 × 1100, 390 × 844, and 320 × 740. The first full-page capture had a browser capture scaling artifact and was excluded; viewport screenshots were used instead.

## Findings and comparison history

1. Initial browser check found the public page nested in an old app shell because cached client scripts disagreed with current HTML. Root routing now excludes the public page from AppSession; legacy call/fixture root entries explicitly retain StandaloneStudio. The dev server received a new NEXT_DEPLOYMENT_ID so static URLs fetch a consistent version. Fresh reloads show no app sidebar, mobile navigation or policy footer on the public homepage.
2. Initial normalized comparison found excessive space before the hero and supporting section; the closing line extended below the reference viewport (P2). Reduced compact-desktop hero spacing, tightened the sample question, aligned CTA sizing and reduced supporting-section gaps. Final paired comparisons show the complete composition at 934 × 806 without clipping. No actionable P0/P1/P2 differences remain.

## Required fidelity surfaces

- Typography: existing Bricolage Grotesque display and Plus Jakarta Sans UI fonts are loaded. Headline stays on two lines; body and quote text are readable, with appropriate mobile wrapping. Minor glyph/weight differences from the raster concept are accepted to preserve the actual brand typefaces.
- Spacing/layout: matched two-column hero, thin divider, flat report excerpt, three-step section and quiet closing sentence. Phone layout stacks the excerpt and steps, keeps primary actions accessible and has no horizontal overflow at 390px or 320px.
- Colors/tokens: near-white/charcoal light mode; charcoal, soft white and mint dark mode. Verified computed light accent is #087f74. No decorative gradients were added. Theme choice persists through navigation and reload.
- Assets: reused the existing Sales Xray BrandMark instead of replacing the product logo with the mock's illustrative mark. Existing Lucide sun/moon/arrow icons match the restrained UI treatment. No raster hero artwork, placeholder art or newly drawn logo is required by this design.
- Copy: selected headline, explanatory text, illustrative transcript and next question retained. Upload step says “Bring in a recorded sales call” to avoid the mock's unsupported “in seconds” claim. The example is clearly labeled; no invented customers, scores, prices or outcome metrics.

A separate focused crop was unnecessary: the normalized 934px captures and combined input kept all text and controls legible. Wide-desktop and phone captures were inspected separately for adaptation, not treated as an exact mobile reference match.

## Behavior and validation

- Browser: Analyse a call opens `/analysis/new` and its upload control; Sign in opens `/login` and its existing account form. No credentials were entered and no call was uploaded.
- Browser: signed-out `/dashboard` redirects to `/` and shows the new landing page.
- Browser: theme switches both ways, persists across reload, and works at phone width.
- Browser: Explore a sample and How it works navigate to their visible sections.
- Fresh-load console check after asset version refresh: no new warnings or errors.
- 186 relevant tests passed across final focused runs: 77 homepage/session/dashboard/config/shell tests, plus all 109 acquisition-studio tests after adapting their entry fixture to the new public/app route separation.
- TypeScript and ESLint passed. Git diff whitespace check passed.
- Signed-in redirect is covered by the server-identity unit test; live browser verification used the existing signed-out session.

## Implementation checklist

- [x] Public homepage outside app frame
- [x] Light/dark themes and responsive layout
- [x] Real analysis/sign-in destinations and anchor links
- [x] Existing signed-out dashboard redirect preserved
- [x] Legacy root call and review entries preserved
- [x] Visual comparison repeated after fixes
- [x] Tests, typecheck, lint and browser checks

Follow-up polish: no blocking items. Existing animated brand mark intentionally differs from the generic concept logo.

Dev-only operational change: `/home/acdev/.config/systemd/user/acdev-xray-dev.service.d/30-asset-version.conf` sets `NEXT_DEPLOYMENT_ID=sales-xray-home-20261009-0433`. Only `acdev-xray-dev.service` was reloaded/restarted; no production service, data, access settings or CDN rule was changed.

final result: passed
