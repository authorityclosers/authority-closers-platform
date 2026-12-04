# Home and Growth placement repair (issue 723)

The v1.104.0 visual gate found that the new Work queue preceded the established Home overview and that recording coverage preceded Growth's period switch. The driver requested this bounded repair on 4 December 2026 at 12:50 UTC, following the merged Calls repair #721.

Home now mounts the personal Work queue after the existing seller sections, including Done today. Team Home continues to omit it. Site visits and Hot appear only with positive server counts. Keyboard Home/End/arrows follow the visible tabs; a saved or refreshed optional tab whose count becomes zero displays Priority with a valid selected tab and panel label.

Growth and Performance now mount recording coverage after the existing performance view, including Needs attention on Growth. The compact variant is opt-in for Growth/Performance; Organisation keeps its existing coverage presentation unchanged. The existing Panel and colour/type tokens remain. Each period has one compact list row, e.g. `Recording found · 7 days 0% (0 of 4)`, followed by a short quality line. The no-answered-calls distinction, recording-found versus upload distinction, stale-sync warning and truncation warning remain explicit.

Coverage words support English, Hindi and Marathi using the browser locale, react to `languagechange`, and default to English during server rendering and for other locales. The existing shell has no global app-language selector; this does not add one or change report-language preferences. Coverage reads retain the existing authenticated tenant/person lifetime and endpoint.

## Verification

The focused run passed 45 of 47 cases; the two new Growth composition tests initially selected a radiogroup instead of the existing kit group. After correcting that selector, both pass. All 47 focused cases therefore pass, without changing product code for the selector correction. Seven selected new page-order/zero-count cases fail against the original main composition and tab implementation (both Home personas, both performance routes, three saved-tab variants). Baseline selection intentionally excludes other tests; its 21 unselected cases are not a production-test skip claim.

Tests cover actual Home composition for a seller and an owner's Me view; Team omission; actual Growth and Performance composition with the real coverage panel and mocked authorised data reads; visible-tab keyboard focus/wrap and live refresh; compact EN/HI/MR rows, numerator order, no-call semantics and quality caveats; browser-language updates without another data read. The initial hosted run exposed that Organisation also renders the shared view; its unchanged regression correctly rejected the unintended format change. The compact variant is now opt-in on Growth/Performance, preserving Organisation and its original test assertions. All 35 focused isolation cases pass, including the 14 unchanged Organisation cases. Normal required hosted CI remains the review gate; exact-head results are recorded in the placement PR and operator evidence.

No schema, permissions, five-tab navigation, dependencies, workflow, release, provider or Ask Dipak changes. Driver review and merge precede staging revalidation and production release.
