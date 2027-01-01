"""Universal lead capture: any source's record in, one flexible lead out.

The meeting decision (15 Oct): store each lead as a flexible object, because
sources send different fields, and pull out what the desk needs in this layer.
``extract`` never drops anything: the caller stores the original record as the
lead's payload, and the pulled-out fields are only a reading of it.

Files are read with the standard library only (CSV, and Excel .xlsx as the
zip of XML it is), so capture adds no dependency.
"""

from __future__ import annotations

import csv
import io
import itertools
import json
import re
import zipfile
from collections.abc import Callable, Iterable, Mapping, Sequence
from dataclasses import dataclass, field
from decimal import Decimal, InvalidOperation
from typing import Any, Final
from xml.parsers import expat

MAX_ROWS: Final[int] = 2000
MAX_PAYLOAD_BYTES: Final[int] = 16 * 1024
MAX_FIELD: Final[int] = 500
FIELDS: Final[tuple[str, ...]] = (
    "name",
    "phone",
    "email",
    "company",
    "city",
    "language",
    "interest",
)
_LIMITS: Final[dict[str, int]] = {
    "name": 200,
    "phone": 20,
    "email": 320,
    "company": 200,
    "city": 120,
    "language": 40,
    "interest": 200,
}
# Header and form-question names each field is known by, after key().
ALIASES: Final[dict[str, tuple[str, ...]]] = {
    "name": (
        "full_name",
        "name",
        "lead_name",
        "contact_name",
        "customer_name",
        "client_name",
        "your_name",
        "prospect_name",
        "person",
        # Other CRMs' exports (universal intake, 25 Oct 2026).
        "person_name",
        "contact_person",
    ),
    "phone": (
        "phone_number",
        "phone",
        "mobile",
        "mobile_number",
        "mobile_no",
        "phone_no",
        "contact_number",
        "contact_no",
        "whatsapp_number",
        "whatsapp",
        "cell",
        "number",
        "contact",
        "telephone",
        "mobile_phone_number",
        "mobile_phone",
        "phone_numbers",
        "person_phone",
        "person_phone_mobile",
        "person_phone_work",
        "primary_phone",
        "phone_1",
        "mobile_1",
        "phone_mobile",
        "work_phone",
        "lead_phone",
        "lead_mobile",
        "customer_phone",
        "customer_mobile",
        "client_phone",
        "alternate_contact_no",
        "alternate_phone",
        "alternate_number",
        "landline",
    ),
    "email": (
        "email",
        "email_address",
        "e_mail",
        "mail",
        "email_id",
        "emails",
        "person_email",
        "person_email_work",
        "primary_email",
        "work_email",
        "email_1",
        "lead_email",
        "customer_email",
        "client_email",
        "secondary_email",
    ),
    "company": (
        "company_name",
        "company",
        "business_name",
        "business",
        "organisation",
        "organization",
        "firm",
        "firm_name",
        "brand",
        "company_account",
        "organization_name",
        "organisation_name",
        "person_organization",
        "account_name",
        "lead_company",
    ),
    "city": (
        "city",
        "town",
        "location",
        "district",
        "area",
        "locality",
        "region",
        "state",
        "mailing_city",
        "billing_city",
        "person_city",
        "lead_city",
        "city_name",
        # "City/Town", "Town/City" (owner's import study, 16 Nov 2026).
        "city_town",
        "town_city",
    ),
    "language": ("language", "preferred_language", "lang", "languages", "speaks"),
    "interest": (
        "interest",
        "interested_in",
        "product",
        "service",
        "requirement",
        "requirements",
        "course",
        "package",
        "plan",
        "need",
        "enquiry_for",
        "inquiry_for",
        "looking_for",
        "campaign_name",
        "form_name",
        "project",
        "project_name",
        "product_interest",
        "lead_title",
        "deal_title",
        "property_type",
        "course_interested",
        "service_required",
    ),
}
# The export columns only one CRM's file has (after key()): the first set a file's headers
# include names its source ("Zoho CRM export: leads.csv"). From each vendor's export as
# documented or seen; a file that matches none is just a spreadsheet, and nothing else
# depends on this (universal intake, docs/product/lead-desk/universal-intake.md).
CRM_EXPORTS: Final[tuple[tuple[str, tuple[frozenset[str], ...]], ...]] = (
    (
        "Zoho CRM",
        (
            frozenset({"lead_owner", "record_id"}),
            frozenset({"lead_owner", "lead_status", "created_time"}),
            frozenset({"lead_owner", "modified_time"}),
        ),
    ),
    ("HubSpot", (frozenset({"record_id", "contact_owner"}), frozenset({"lifecycle_stage"}))),
    (
        "Salesforce",
        (
            frozenset({"company_account"}),
            frozenset({"lead_owner", "lead_status", "created_date"}),
        ),
    ),
    (
        "Pipedrive",
        (
            frozenset({"person_name", "person_phone"}),
            frozenset({"lead_title", "person_name"}),
            frozenset({"deal_title", "person_name"}),
        ),
    ),
    (
        "LeadSquared",
        (
            frozenset({"prospect_id"}),
            frozenset({"prospectid"}),
            frozenset({"lead_stage", "owner", "created_on"}),
        ),
    ),
    (
        "Kylas",
        (frozenset({"phone_numbers", "pipeline_stage"}), frozenset({"phone_numbers", "emails"})),
    ),
    ("Freshsales", (frozenset({"sales_owner"}),)),
    (
        "LeadRat",
        (
            frozenset({"contact_no", "alternate_contact_no"}),
            frozenset({"sub_status", "assigned_to", "project"}),
        ),
    ),
)
# What separates several numbers or emails in one cell.
_SEVERAL = re.compile(r"\s*(?:[,;/|\n]|\s{2,}|\bor\b)\s*")
_FIRST = ("first_name", "firstname", "given_name")
_LAST = ("last_name", "lastname", "surname", "family_name")
_EMAIL = re.compile(r"\A[^@\s]{1,64}@[^@\s]{1,255}\.[^@\s]{2,}\Z")
_LANGUAGE_NAMES: Final[dict[str, str]] = {
    "en": "English",
    "hi": "Hindi",
    "mr": "Marathi",
    "gu": "Gujarati",
    "ta": "Tamil",
    "te": "Telugu",
    "kn": "Kannada",
    "ml": "Malayalam",
    "bn": "Bengali",
    "pa": "Punjabi",
    "or": "Odia",
    "ur": "Urdu",
}


class CaptureError(ValueError):
    """A file or record cannot be read; the message is safe to show."""


def key(name: object) -> str:
    """One spelling for a header or form question: lower case, underscores."""
    return re.sub(r"[^a-z0-9]+", "_", str(name).strip().lower()).strip("_")


def clean(value: object, limit: int = MAX_FIELD) -> str | None:
    if value is None or isinstance(value, (dict, list)):
        return None
    text = re.sub(r"\s+", " ", str(value)).strip()
    return text[:limit] if text else None


def normalise_phone(raw: object, *, default_country: str = "91") -> str | None:
    """A comparable phone: '+' and 8-15 digits, Indian mobiles without a code get +91.

    Returns None when the value can't be a phone number; the caller keeps the
    original text in the payload either way.
    """
    text = clean(raw, 64)
    if text is None:
        return None
    # CSV/Excel uses an apostrophe to keep an explicit international number as
    # text. Preserve that plus before national-number rules choose a country.
    if text.startswith("'+"):
        text = text[1:]
    if re.search(r"[A-Za-z]", text):
        return None
    plus = text.lstrip().startswith("+")
    digits = re.sub(r"\D", "", text)
    if set(digits) == {"0"}:
        return None
    if not plus and len(digits) == 10:
        # A national number, whatever its first digit (phone QA, 1 Nov 2026, ph2-22:
        # 0000019999 read "+00019999"): the default country's code.
        digits, plus = default_country + digits, True
    elif digits.startswith("00"):
        digits, plus = digits[2:], True
    if not plus:
        if len(digits) == 11 and digits.startswith("0"):
            # A trunk 0: a mobile (0 98765 43210) or a landline with its STD code.
            digits = default_country + digits[1:]
        elif len(digits) == 11 and digits.startswith("1") and default_country == "91":
            # India's service numbers, toll-free 1800 and shared-cost 1860 (Redmi QA
            # on production, 10 Nov 2026: "18008899999" was saved as +1, a US
            # number). Without a + or 00 a number is national: an Indian seller's
            # leading 1 is never the US code.
            digits = default_country + digits
        elif len(digits) == 10 and digits[0] in "6789":
            digits = default_country + digits
        elif len(digits) == 12 and digits.startswith(default_country) and digits[2] in "6789":
            pass
        elif not 8 <= len(digits) <= 15:
            return None
    if not 8 <= len(digits) <= 15 or set(digits) == {"0"}:
        return None
    return "+" + digits


def language_name(raw: object) -> str | None:
    text = clean(raw, 40)
    if text is None:
        return None
    return _LANGUAGE_NAMES.get(text.lower(), text[:1].upper() + text[1:])


# A source's own reference for the lead (Meta's leadgen id, Google's lead id, a form's
# submission id): it keeps a lead from being added twice, and is never shown to people.
REFERENCE_KEYS: tuple[str, ...] = ("leadgen_id", "lead_id", "id", "submission_id", "entry_id")


def flatten(record: Mapping[str, Any]) -> dict[str, Any]:
    """One flat reading of a record: Meta ``field_data``, nested ``data``/``fields``."""
    flat: dict[str, Any] = {}
    for name, value in record.items():
        if name == "field_data" and isinstance(value, list):
            for item in value:
                if isinstance(item, Mapping) and isinstance(item.get("name"), str):
                    values = item.get("values")
                    if isinstance(values, list):
                        flat.setdefault(
                            item["name"], ", ".join(str(v) for v in values if v is not None)
                        )
        elif name in {"data", "fields", "lead", "contact", "answers"} and isinstance(
            value, Mapping
        ):
            for inner, inner_value in value.items():
                flat.setdefault(str(inner), inner_value)
        else:
            flat.setdefault(str(name), value)
    return flat


@dataclass(frozen=True, slots=True)
class Extracted:
    name: str | None
    phone: str | None
    phone_raw: str | None
    email: str | None
    company: str | None
    city: str | None
    language: str | None
    interest: str | None
    used: dict[str, str] = field(default_factory=dict)

    def get(self, name: str) -> str | None:
        value: str | None = getattr(self, name)
        return value


def detect_crm(headers: Iterable[str]) -> str | None:
    """The CRM whose export these headers are, when only one CRM's file has them."""
    keys = {key(header) for header in headers}
    for name, signatures in CRM_EXPORTS:
        if any(signature <= keys for signature in signatures):
            return name
    return None


def first_phone(raw: object, *, default_country: str = "91") -> str | None:
    """The first usable number in a cell that may hold several ("98765 43210, 91234
    56780"); the others stay in the payload."""
    whole = normalise_phone(raw, default_country=default_country)
    text = clean(raw, 200)
    if whole is not None or text is None or not _SEVERAL.search(text):
        return whole
    for part in _SEVERAL.split(text):
        found = normalise_phone(part, default_country=default_country)
        if found is not None:
            return found
    return None


def phones_in(raw: object, *, default_country: str = "91") -> tuple[str, ...]:
    """Every usable number in a cell, each once, the first one first (``first_phone``)."""
    first = first_phone(raw, default_country=default_country)
    if first is None:
        return ()
    parts = _SEVERAL.split(clean(raw, 200) or "")
    found = (normalise_phone(part, default_country=default_country) for part in parts)
    return tuple(dict.fromkeys((first, *(one for one in found if one is not None))))


def first_email(raw: str | None) -> str | None:
    """The first valid address in a cell that may hold several, in lower case."""
    if raw is None:
        return None
    for part in re.split(r"[\s,;|/]+", raw.lower()):
        if _EMAIL.fullmatch(part):
            return part
    return None


def suggest_mapping(headers: Iterable[str]) -> dict[str, str]:
    """Which header most likely holds each field (first alias wins)."""
    by_key = {key(header): header for header in headers}
    mapping: dict[str, str] = {}
    for name, aliases in ALIASES.items():
        for alias in aliases:
            if alias in by_key and by_key[alias] not in mapping.values():
                mapping[name] = by_key[alias]
                break
    return mapping


def extract(
    record: Mapping[str, Any],
    mapping: Mapping[str, str] | None = None,
    *,
    default_country: str = "91",
) -> Extracted:
    """Pull the desk's fields out of one record. ``mapping`` names a header per field."""
    flat = flatten(record)
    keyed = {key(name): value for name, value in flat.items()}
    chosen = dict(mapping or {})
    for name, suggested in suggest_mapping(flat.keys()).items():
        chosen.setdefault(name, suggested)
    values: dict[str, str | None] = {}
    used: dict[str, str] = {}
    for name in FIELDS:
        header = chosen.get(name)
        found = clean(flat.get(header) if header is not None else None, _LIMITS[name])
        if found is not None and header is not None:
            used[name] = header
        values[name] = found
    if values["name"] is None:
        first = next((keyed[k] for k in _FIRST if k in keyed and clean(keyed[k])), None)
        last = next((keyed[k] for k in _LAST if k in keyed and clean(keyed[k])), None)
        joined = " ".join(part for part in (clean(first), clean(last)) if part)
        values["name"] = joined[: _LIMITS["name"]] or None
    phone_raw = values["phone"]
    phone = first_phone(phone_raw, default_country=default_country)
    if phone is None:
        # The chosen column is empty or holds no number for this record: the next column
        # that holds phones does ("Phone" empty, "Mobile" filled).
        for alias in ALIASES["phone"]:
            other = next((name for name in flat if key(name) == alias), None)
            if other is None or other == chosen.get("phone"):
                continue
            text = clean(flat.get(other), _LIMITS["phone"] * 4)
            found_phone = first_phone(text, default_country=default_country)
            if found_phone is not None:
                phone, phone_raw = found_phone, text
                used["phone"] = other
                break
    email = first_email(values["email"])
    return Extracted(
        name=values["name"],
        phone=phone,
        phone_raw=phone_raw,
        email=email,
        company=values["company"],
        city=values["city"],
        language=language_name(values["language"]),
        interest=values["interest"],
        used=used,
    )


def display_name(found: Extracted) -> str:
    """A lead always has a name to show; fall back to what identifies it."""
    return (
        found.name
        or found.company
        or found.email
        or (found.phone_raw if found.phone_raw else None)
        or "Unnamed lead"
    )[:200]


def bounded_payload(record: Mapping[str, Any]) -> dict[str, Any]:
    """The original record as stored. Too large a record is refused, never cut."""
    try:
        encoded = json.dumps(record, ensure_ascii=False, default=str)
    except (TypeError, ValueError):
        raise CaptureError("This lead's fields can't be stored.") from None
    if len(encoded.encode()) > MAX_PAYLOAD_BYTES:
        raise CaptureError("This lead has too much data (16 KB at most).")
    stored: dict[str, Any] = json.loads(encoded)
    return stored


@dataclass(frozen=True, slots=True)
class Tab:
    """One worksheet of an .xlsx file: its name, and its leads and columns as read (0 when
    it has none), so the import can ask which sheet has the leads (lead import I1-B)."""

    name: str
    rows: int
    columns: int


@dataclass(frozen=True, slots=True)
class Sheet:
    headers: tuple[str, ...]
    rows: tuple[dict[str, str], ...]
    truncated: bool
    # An .xlsx file's worksheets in order, and the one read; empty for a CSV.
    tabs: tuple[Tab, ...] = ()
    tab: str | None = None
    # Each row's number in the file itself, as Excel shows it.
    numbers: tuple[int, ...] = field(default=(), compare=False)


# Where a file's own headings stand, for a reader who knows what they are looking for: an
# accounting program prints the business's name and the days above them.
Headings = Callable[[Sequence[Sequence[str]]], int]
HEADINGS_WITHIN: Final[int] = 15


class _Row(list[str]):
    """A file's row that knows its place in it."""

    at: int = 0


def _placed(raw_rows: Iterable[list[str]], numbers: Sequence[int] | None) -> Iterable[_Row]:
    for index, cells in enumerate(raw_rows):
        row = _Row(cells)
        row.at = numbers[index] if numbers else index + 1
        yield row


def _from_headings(raw_rows: Iterable[list[str]], find: Headings) -> Iterable[list[str]]:
    """The rows from the headings on, those as wide as the widest row near them."""
    rows = iter(raw_rows)
    top = list(itertools.islice(rows, HEADINGS_WITHIN))
    top = top[find(top) :]
    if top:
        top[0] = top[0] + [""] * (max(len(row) for row in top) - len(top[0]))
    return itertools.chain(top, rows)


def _rows_to_sheet(
    raw_rows: Iterable[list[str]],
    max_rows: int | None = None,
    find: Headings | None = None,
    numbers: Sequence[int] | None = None,
) -> Sheet:
    limit = MAX_ROWS if max_rows is None else max_rows
    placed = _placed(raw_rows, numbers)
    rows_iter = iter(placed if find is None else _from_headings(placed, find))
    headers: list[str] | None = None
    for row in rows_iter:
        if any(cell.strip() for cell in row):
            headers = [cell.strip() for cell in row]
            break
    if not headers:
        raise CaptureError("The file has no header row.")
    seen: dict[str, int] = {}
    unique: list[str] = []
    for index, header in enumerate(headers):
        name = header or f"Column {index + 1}"
        seen[name] = seen.get(name, 0) + 1
        unique.append(name if seen[name] == 1 else f"{name} ({seen[name]})")
    rows: list[dict[str, str]] = []
    places: list[int] = []
    truncated = False
    for row in rows_iter:
        if not any(cell.strip() for cell in row):
            continue
        if len(rows) >= limit:
            truncated = True
            break
        rows.append(
            {unique[i]: cell.strip() for i, cell in enumerate(row[: len(unique)]) if cell.strip()}
        )
        places.append(row.at if isinstance(row, _Row) else 0)
    if not rows:
        raise CaptureError("The file has a header row but no leads under it.")
    return Sheet(tuple(unique), tuple(rows), truncated, numbers=tuple(places))


def read_csv(data: bytes, max_rows: int | None = None, find: Headings | None = None) -> Sheet:
    """A CSV file's leads, the first ``max_rows`` of them (none: ``MAX_ROWS``);
    ``truncated`` says there are more."""
    for encoding in ("utf-8-sig", "cp1252"):
        try:
            text = data.decode(encoding)
            break
        except UnicodeDecodeError:
            continue
    else:  # pragma: no cover - cp1252 decodes nearly anything
        raise CaptureError("The file isn't readable text.")
    sample = text[:8192]
    try:
        dialect: type[csv.Dialect] | csv.Dialect = csv.Sniffer().sniff(sample, ",;\t|")
    except csv.Error:
        dialect = csv.excel
    return _rows_to_sheet(csv.reader(io.StringIO(text), dialect), max_rows, find)


_MAIN = "http://schemas.openxmlformats.org/spreadsheetml/2006/main"
_REL = "{http://schemas.openxmlformats.org/officeDocument/2006/relationships}id"
# Worksheets read from one workbook: more are left off the list.
_MAX_TABS: Final[int] = 30
# Every worksheet's XML together, unpacked: a workbook of many big sheets is refused.
_MAX_BOOK: Final[int] = 40 * 1024 * 1024
_MAX_PART = 20 * 1024 * 1024

# Spreadsheet bounds, checked while reading so nothing is built past them. A
# cell's reference (say ZZZZZZ2) is never trusted to size a row: a leads file
# uses at most MAX_COLUMNS columns, a row is built only from its own cells, and
# reading stops at MAX_ROWS leads.
MAX_COLUMNS: Final[int] = 200
_MAX_COLUMN_LETTERS: Final[int] = 3  # Excel's last column is XFD
_MAX_CELL_TEXT: Final[int] = 4096  # far beyond any field the desk keeps
_MAX_SHARED: Final[int] = 500_000  # distinct texts in one workbook
_MAX_SHEET_ELEMENTS: Final[int] = 2_000_000  # cells, values and rows read
_MAX_ELEMENTS: Final[int] = 10_000  # the workbook and its relationships are small
_TOO_LARGE: Final[str] = (
    "The spreadsheet is too large to read. Save just the leads as .xlsx or .csv."
)
_TOO_WIDE: Final[str] = (
    f"The spreadsheet uses more than {MAX_COLUMNS} columns. "
    f"Keep the leads' details in columns A to GR and try again."
)


class _Enough(Exception):
    """Every lead the importer can take has been read; stop parsing."""


class _Node:
    """A tiny element tree for the few spreadsheet parts the importer reads."""

    __slots__ = ("attrib", "children", "tag", "text")

    def __init__(self, tag: str, attrib: dict[str, str]) -> None:
        self.tag = tag
        self.attrib = attrib
        self.children: list[_Node] = []
        self.text = ""

    def get(self, name: str, default: str | None = None) -> str | None:
        return self.attrib.get(name, default)

    def kids(self, local: str, namespace: str = _MAIN) -> list[_Node]:
        tag = f"{{{namespace}}}{local}"
        return [child for child in self.children if child.tag == tag]

    def first(self, local: str) -> _Node | None:
        found = self.kids(local)
        return found[0] if found else None


def _parser() -> expat.XMLParserType:
    """An expat parser for untrusted spreadsheet XML.

    Any DTD or entity declaration is refused outright (as defusedxml's
    forbid_dtd does), so entity expansion and external entities can't happen.
    """

    def refuse(*_: object) -> None:
        raise CaptureError("The spreadsheet can't be read.")

    parser = expat.ParserCreate(namespace_separator="}")
    parser.SetParamEntityParsing(expat.XML_PARAM_ENTITY_PARSING_NEVER)
    parser.StartDoctypeDeclHandler = refuse
    parser.EntityDeclHandler = refuse
    parser.UnparsedEntityDeclHandler = refuse
    parser.ExternalEntityRefHandler = refuse  # type: ignore[assignment]
    return parser


def _run(parser: expat.XMLParserType, raw: bytes) -> None:
    try:
        parser.Parse(raw, True)
    except expat.ExpatError:
        raise CaptureError("The spreadsheet can't be read.") from None
    except _Enough:
        pass


def _parse_xml(raw: bytes) -> _Node:
    """A small part (the workbook or its relationships) as a tree."""
    parser = _parser()
    root = _Node("", {})
    stack = [root]
    count = 0

    def start(name: str, attrib: dict[str, str]) -> None:
        nonlocal count
        count += 1
        if count > _MAX_ELEMENTS:
            raise CaptureError(_TOO_LARGE)
        node = _Node(
            "{" + name if "}" in name else name,
            {("{" + key if "}" in key else key): value for key, value in attrib.items()},
        )
        stack[-1].children.append(node)
        stack.append(node)

    def end(_: str) -> None:
        stack.pop()

    def data(text: str) -> None:
        stack[-1].text += text

    parser.StartElementHandler = start
    parser.EndElementHandler = end
    parser.CharacterDataHandler = data
    _run(parser, raw)
    if not root.children:
        raise CaptureError("The spreadsheet can't be read.")
    return root.children[0]


class _Text:
    """Text gathered from one cell or shared string, cut at _MAX_CELL_TEXT."""

    __slots__ = ("parts", "size")

    def __init__(self) -> None:
        self.parts: list[str] = []
        self.size = 0

    def add(self, text: str) -> None:
        room = _MAX_CELL_TEXT - self.size
        if room > 0:
            self.parts.append(text[:room])
            self.size += min(len(text), room)

    def value(self) -> str:
        return "".join(self.parts)


def _shared_strings(raw: bytes) -> list[str]:
    """The workbook's shared texts, read as a stream (no tree is built)."""
    item, text_tag = f"{_MAIN}}}si", f"{_MAIN}}}t"
    strings: list[str] = []
    current: _Text | None = None
    inside = 0  # open <t> elements in the current item

    def start(name: str, _attrib: dict[str, str]) -> None:
        nonlocal current, inside
        if name == item:
            if len(strings) >= _MAX_SHARED:
                raise CaptureError(_TOO_LARGE)
            current, inside = _Text(), 0
        elif name == text_tag and current is not None:
            inside += 1

    def end(name: str) -> None:
        nonlocal current, inside
        if name == item and current is not None:
            strings.append(current.value())
            current = None
        elif name == text_tag and inside:
            inside -= 1

    def data(text: str) -> None:
        if current is not None and inside:
            current.add(text)

    parser = _parser()
    parser.StartElementHandler = start
    parser.EndElementHandler = end
    parser.CharacterDataHandler = data
    _run(parser, raw)
    return strings


def _part(archive: zipfile.ZipFile, name: str) -> bytes | None:
    try:
        info = archive.getinfo(name)
    except KeyError:
        return None
    if info.file_size > _MAX_PART:
        raise CaptureError("The spreadsheet is too large to read.")
    return archive.read(info)


def _column(reference: str) -> int:
    """A cell reference's zero-based column; MAX_COLUMNS or more when out of bounds."""
    letters = re.match(r"[A-Z]+", reference or "")
    if not letters:
        return -1
    if len(letters.group(0)) > _MAX_COLUMN_LETTERS:
        return MAX_COLUMNS
    number = 0
    for letter in letters.group(0):
        number = number * 26 + (ord(letter) - 64)
    return number - 1


def _number(text: str) -> str:
    try:
        value = Decimal(text)
    except InvalidOperation:
        return text
    if value == value.to_integral_value() and abs(value) < Decimal(10) ** 16:
        return str(int(value))
    return text


def _cell_text(kind: str | None, text: str, shared: list[str]) -> str:
    if kind == "s":
        index = int(text) if text.isdigit() and len(text) <= 9 else -1
        return shared[index] if 0 <= index < len(shared) else ""
    if kind in {"str", "e", "inlineStr"}:
        return text
    if kind == "b":
        return "TRUE" if text == "1" else "FALSE"
    return _number(text)


def _sheet_rows(raw: bytes, shared: list[str], numbers: list[int] | None = None) -> list[list[str]]:
    """The worksheet's rows of text, read as a stream and bounded as it goes.

    Each row is built from the cells it actually has, after every one of them
    is known to sit within MAX_COLUMNS; reading stops once enough leads are in.
    """
    row_tag, cell_tag = f"{_MAIN}}}row", f"{_MAIN}}}c"
    value_tag, text_tag = f"{_MAIN}}}v", f"{_MAIN}}}t"
    rows: list[list[str]] = []
    cells: dict[int, str] = {}
    cell: dict[str, str] | None = None
    text: _Text | None = None  # the open cell's value, once it has one
    reading = 0
    elements = 0
    place = 0  # the open row's number

    def start(name: str, attrib: dict[str, str]) -> None:
        nonlocal cell, text, reading, elements, place
        elements += 1
        if elements > _MAX_SHEET_ELEMENTS:
            raise CaptureError(_TOO_LARGE)
        if name == row_tag:
            cells.clear()
            # A row may leave its number out: it is the next one then.
            said = attrib.get("r", "")
            place = int(said) if said.isdecimal() and len(said) < 8 else place + 1
        elif name == cell_tag:
            cell, text, reading = attrib, None, 0
        elif cell is not None and (
            name == text_tag if cell.get("t") == "inlineStr" else name == value_tag
        ):
            text = text or _Text()
            reading += 1

    def end(name: str) -> None:
        nonlocal cell, text, reading
        if name in (value_tag, text_tag) and reading:
            reading -= 1
        elif name == cell_tag and cell is not None:
            kind = cell.get("t")
            found = text.value() if text is not None else None
            reference = cell.get("r", "") or ""
            cell, text = None, None
            # An inline text cell counts even when empty; any other needs a value.
            if found is None or (not found and kind != "inlineStr"):
                return
            column = _column(reference)
            if column < 0:
                column = len(cells)
            if column >= MAX_COLUMNS:
                raise CaptureError(_TOO_WIDE)
            cells[column] = _cell_text(kind, found, shared)
        elif name == row_tag:
            if cells:
                rows.append([cells.get(i, "") for i in range(max(cells) + 1)])
                if numbers is not None:
                    numbers.append(place)
                cells.clear()
            if len(rows) > MAX_ROWS + 1:
                raise _Enough

    def data(chunk: str) -> None:
        if reading and text is not None:
            text.add(chunk)

    parser = _parser()
    parser.StartElementHandler = start
    parser.EndElementHandler = end
    parser.CharacterDataHandler = data
    _run(parser, raw)
    return rows


def read_xlsx(data: bytes, tab: str | None = None, find: Headings | None = None) -> Sheet:
    """An .xlsx file's worksheet as text cells: the one named ``tab``, else the first that
    has leads; every worksheet is listed with its rows and columns (lead import I1-B)."""
    try:
        archive = zipfile.ZipFile(io.BytesIO(data))
    except zipfile.BadZipFile:
        raise CaptureError("That isn't an Excel .xlsx file. Save it as .xlsx or .csv.") from None
    with archive:
        workbook = _parse_xml(_part(archive, "xl/workbook.xml") or b"")
        rels = _parse_xml(_part(archive, "xl/_rels/workbook.xml.rels") or b"")
        sheets = workbook.first("sheets")
        listed = sheets.kids("sheet") if sheets else []
        if not listed:
            raise CaptureError("The spreadsheet has no sheets.")
        targets = {rel.get("Id"): rel.get("Target", "") for rel in rels.children}
        strings = _part(archive, "xl/sharedStrings.xml")
        shared = _shared_strings(strings) if strings else []
        read: list[tuple[str, Sheet | None, CaptureError | None]] = []
        unpacked = 0
        for item in listed[:_MAX_TABS]:
            name = (item.get("name") or "").strip()[:100] or f"Sheet {len(read) + 1}"
            target = targets.get(item.get(_REL)) or ""
            path = target.lstrip("/") if target.startswith("/") else f"xl/{target}"
            try:
                sheet_xml = _part(archive, path) if target else None
                if sheet_xml is None:
                    raise CaptureError("The spreadsheet's sheet is missing.")
                unpacked += len(sheet_xml)
                if unpacked > _MAX_BOOK:
                    raise CaptureError(_TOO_LARGE)
                numbers: list[int] = []
                rows = _sheet_rows(sheet_xml, shared, numbers)
                read.append((name, _rows_to_sheet(rows, find=find, numbers=numbers), None))
            except CaptureError as error:
                # A sheet that can't be read shows with no leads; picking it says why.
                read.append((name, None, error))
    tabs = tuple(
        Tab(name, len(found.rows), len(found.headers)) if found else Tab(name, 0, 0)
        for name, found, _ in read
    )
    if tab is not None:
        chosen = next((entry for entry in read if entry[0] == tab), None)
        if chosen is None:
            raise CaptureError(f"This file has no sheet called {tab[:100]}.")
    else:
        # The sheet that looks like leads: one whose columns name a name or a phone, the
        # most rows first; else the first sheet with any; none: the first sheet's reason.
        def looks_like_leads(entry: tuple[str, Sheet | None, CaptureError | None]) -> int:
            found = entry[1]
            if found is None:
                return -1
            named = suggest_mapping(found.headers)
            return len(found.rows) if ("name" in named or "phone" in named) else 0

        best = max(read, key=looks_like_leads)
        chosen = (
            best
            if looks_like_leads(best) > 0
            else next((entry for entry in read if entry[1] is not None), read[0])
        )
    name, found, problem = chosen
    if found is None:
        raise problem or CaptureError("The spreadsheet's first sheet is missing.")
    return Sheet(
        found.headers, found.rows, found.truncated, tabs=tabs, tab=name, numbers=found.numbers
    )


def read_file(
    name: str, data: bytes, tab: str | None = None, find: Headings | None = None
) -> Sheet:
    lowered = name.lower()
    if lowered.endswith(".xlsx") or data[:4] == b"PK\x03\x04":
        return read_xlsx(data, tab, find)
    if lowered.endswith(".xls"):
        raise CaptureError("Old .xls files aren't supported. Save it as .xlsx or .csv.")
    return read_csv(data, find=find)
