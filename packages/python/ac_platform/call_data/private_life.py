"""What a caller says about their health, faith, caste or politics is theirs.

A reading of the call may note personal context that helps the next talk ("travelling next
week"). These are not that: such a note is left out before it is stored, whichever prompt
wrote it. Words in English, Hindi and Marathi, as calls are written down (Latin and
Devanagari). A person who types a note themselves is not checked here.
"""

from __future__ import annotations

import re
from typing import Final

_LATIN: Final = (
    # Health
    r"health(?!\s*(?:insurance|care|club|sector|industry|tech|business|products?|supplements?))",
    r"ill(?:ness)?|sick(?:ness)?|disease|diagnos\w*|cancer|tumou?r|diabet\w*|surger(?:y|ies)",
    r"hospitali[sz]ed|in (?:the )?hospital|pregnan\w*|miscarriage|depress(?:ion|ed)",
    r"heart (?:attack|problem|patient)|blood pressure|dialysis|disabled|disability",
    r"bim(?:a|aa)r(?:i|ee)?|beem(?:a|aa)r(?:i|ee)?|tabi?yat|aaj(?:a|aa)ri?",
    # Faith and caste
    r"caste|religio\w*|hindus?|muslims?|christians?|sikhs?|dalits?|brahmins?|brahmans?",
    r"jaati|dharm",
    # Politics
    r"politic\w*|bjp|shiv ?sena|votes? for|voted",
)
_DEVANAGARI: Final = (
    "बीमार",
    "आजारी",
    "आजार",
    "तबीयत",
    "तब्येत",
    "कैंसर",
    "कॅन्सर",
    "डायबिटीज",
    "मधुमेह",
    "गर्भवती",
    "गरोदर",
    "जातीय",
    "धार्मिक",
    "मुस्लिम",
    "राजनीति",
    "राजकारण",
)
_PRIVATE: Final = re.compile(
    rf"(?<![a-z0-9])(?:{'|'.join(_LATIN)})(?![a-z0-9])|{'|'.join(_DEVANAGARI)}"
)


def private_life(text: str) -> bool:
    """Whether the note is about health, faith, caste or politics."""
    return _PRIVATE.search(" ".join(text.casefold().split())) is not None


__all__ = ["private_life"]
