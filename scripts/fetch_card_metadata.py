#!/usr/bin/env python3
"""Fetch card display metadata for offline replay generation.

The primary lookup uses the requested Scryfall set. If a sibling 17Lands draft
archive is available, its pack_card_* header is treated as authoritative and
missing names are resolved individually across Scryfall. This covers bonus
sheets and cross-set inserts without making the browser call Scryfall.
"""

from __future__ import annotations

import argparse
import csv
import gzip
import json
import re
import time
import urllib.error
import urllib.parse
import urllib.request
from functools import lru_cache
from pathlib import Path
from typing import Dict, Iterable, Optional, Sequence

try:
    from card_faces import display_faces
except ModuleNotFoundError:
    from scripts.card_faces import display_faces

USER_AGENT = "DraftStudy/1.0 (https://github.com/killjoy00/mtg-ev-analyzer)"
BAD_FRAME_EFFECTS = {"showcase", "extendedart", "inverted"}
BAD_SET_TYPES = {"art_series", "funny", "memorabilia", "minigame", "token"}
NAMED_LOOKUP_ALIASES = {
    # 17Lands records this Arena-rebalanced Adventure by its front-face name,
    # while Scryfall named lookup resolves the full Adventure identity.
    "A-Monster Manual": "A-Monster Manual // A-Zoological Study",
    # The 17Lands TRK archive spaces the periods on TRK #226. Scryfall uses
    # three consecutive periods for Arena printing fe5dda31-159c-49c7-962e-a04b771256ea.
    "All Good Things . . .": "All Good Things...",
}


def face_for_alias(card: dict, alias: str) -> Optional[dict]:
    for face in card.get("card_faces") or []:
        if face.get("name") == alias or face.get("flavor_name") == alias or face.get("printed_name") == alias:
            return face
    return None


def image_url(card: dict, alias: Optional[str] = None) -> Optional[str]:
    if alias:
        face = face_for_alias(card, alias)
        if face:
            url = (face.get("image_uris") or {}).get("normal")
            if url:
                return url
    direct = card.get("image_uris") or {}
    if direct.get("normal"):
        return direct["normal"]
    for face in card.get("card_faces") or []:
        uris = face.get("image_uris") or {}
        if uris.get("normal"):
            return uris["normal"]
    return None


def metadata_for_alias(card: dict, alias: Optional[str] = None) -> dict:
    source = face_for_alias(card, alias) if alias else None
    source = source or card
    result = {
        "name": alias or card.get("name"),
        "mana_cost": source.get("mana_cost") or card.get("mana_cost") or "",
        "rarity": card.get("rarity") or "",
        "type_line": source.get("type_line") or card.get("type_line") or "",
    }
    url = image_url(card, alias)
    if url:
        result["image_url"] = url
    faces = display_faces(card, related_card)
    if faces:
        result["display_faces"] = faces
    return result


@lru_cache(maxsize=128)
def related_card(scryfall_id: str) -> dict:
    if not re.fullmatch(r"[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}", scryfall_id):
        raise ValueError("Invalid related-card identity")
    time.sleep(0.1)
    return request_json("https://api.scryfall.com/cards/" + scryfall_id)


def compact_card(card: dict) -> dict:
    return metadata_for_alias(card)


def special_flags(card: dict) -> list[str]:
    flags: list[str] = []
    if card.get("variation"):
        flags.append("variation")
    if card.get("textless"):
        flags.append("textless")
    if card.get("full_art"):
        flags.append("full_art")
    if card.get("promo"):
        flags.append("promo")
    if card.get("oversized"):
        flags.append("oversized")
    if card.get("border_color") == "borderless":
        flags.append("borderless")
    effects = set(card.get("frame_effects") or [])
    for effect in sorted(effects & BAD_FRAME_EFFECTS):
        flags.append(effect)
    if card.get("set_type") in BAD_SET_TYPES:
        flags.append(str(card.get("set_type")))
    return flags


# Draft sources beyond the main set are found from Scryfall data, not from
# hand-typed collector ranges. The draft rows come from 17Lands, which records
# MTG Arena drafts by card name, so a bonus-sheet card is shown in the printing
# that shipped on Arena with the environment's own set: released the same day,
# available on Arena, and from a set type that carries booster sheets. Among
# those, the lowest collector number wins (see printing_rank). This covers Special Guests, bonus sheets and
# Arena-only substitutions (SOS's Library of Alexandria, SPG 158a) without a
# per-set entry. Commander decks, Jumpstart, Alchemy and box products released
# the same day are excluded by set type. A new set type stays excluded until it
# is reviewed and added here. Every choice outside the environment's own set is
# checked against the reviewed record in corpus/draft-run/card-printings.json.
DRAFT_SHEET_SET_TYPES = frozenset({"masterpiece", "expansion", "core", "masters", "eternal"})

_SET_RELEASES: Dict[str, str] = {}


def register_set_releases(releases: Dict[str, str], *, complete: bool = False) -> None:
    """Record Scryfall set release dates (set code -> YYYY-MM-DD).

    complete=True marks the list as the whole catalogue, so unknown set codes
    are not looked up on Scryfall (used by offline tests).
    """
    _SET_RELEASES.update({str(code).lower(): str(date) for code, date in releases.items() if code and date})
    if complete:
        _SET_RELEASES["__loaded__"] = "1"


def set_release_date(set_code: str) -> Optional[str]:
    code = str(set_code or "").lower()
    if code not in _SET_RELEASES and not _SET_RELEASES.get("__loaded__"):
        payload = request_json("https://api.scryfall.com/sets")
        if payload.get("has_more"):
            raise ValueError("Scryfall set list is paginated; expected one page.")
        register_set_releases({item.get("code"): item.get("released_at") for item in payload.get("data") or []})
        _SET_RELEASES["__loaded__"] = "1"
    return _SET_RELEASES.get(code)


def is_same_release_draft_printing(card: dict, draft_set: str) -> bool:
    """A printing that shipped on Arena alongside the environment's set."""
    if "arena" not in (card.get("games") or []):
        return False
    if card.get("set_type") not in DRAFT_SHEET_SET_TYPES:
        return False
    released = set_release_date(draft_set)
    return bool(released) and card.get("released_at") == released


def draft_printing_priority(card: dict, draft_set: Optional[str]) -> int:
    """0: main set, 1: same-release Arena draft printing, 2: other printing.

    17Lands' draft rows identify pack cards by name, not the exact art variant.
    Within the appropriate source set we therefore still prefer readable/base
    art. An unrecognized printing never wins just because it is newer.
    """
    if not draft_set:
        return 0  # Powered Cube/global lookup retains the original-art policy.
    if card.get("set_type") in BAD_SET_TYPES:
        return 2  # Token, art-series and playtest names are not draft cards.
    # A source-set promo or known variant is not its base printing, even if a
    # publisher omitted ordinary-card cosmetic flags from the art metadata.
    # Do not exclude borderless/showcase here: OTP's *base* frame uses both.
    if any(card.get(flag) for flag in ("variation", "promo", "textless", "oversized")):
        return 2
    source = str(card.get("set") or "").lower()
    intended = draft_set.lower()
    if source == intended:
        return 0
    if is_same_release_draft_printing(card, intended):
        return 1
    return 2


def collector_number_rank(value: object) -> tuple[int, int, str]:
    text = str(value or "")
    match = re.fullmatch(r"(\d+)(.*)", text)
    if match:
        return (0, int(match.group(1)), match.group(2).lower())
    return (1, 1_000_000_000, text.lower())


def printing_rank(card: dict, alias: Optional[str] = None, preferred_set: Optional[str] = None) -> tuple:
    """Lower is better: draft-source printing, base treatment, then earliest art."""
    if not image_url(card, alias):
        return (1_000_000, 1_000_000, 1, 1, 99_999_999, (9, 1_000_000_000, ""), "")
    language_penalty = 0 if card.get("lang") in (None, "en") else 1_000_000
    penalty = 0
    if card.get("variation"):
        penalty += 250_000
    if card.get("textless"):
        penalty += 200_000
    if card.get("full_art"):
        penalty += 100_000
    if card.get("set_type") in BAD_SET_TYPES:
        penalty += 80_000
    if card.get("oversized"):
        penalty += 60_000
    if card.get("promo"):
        penalty += 40_000
    if card.get("border_color") == "borderless":
        penalty += 20_000
    if set(card.get("frame_effects") or []) & BAD_FRAME_EFFECTS:
        penalty += 10_000
    set_rank = draft_printing_priority(card, preferred_set)
    digital_rank = 1 if card.get("digital") else 0
    released = str(card.get("released_at") or "9999-99-99").replace("-", "")
    try:
        release_rank = int(released)
    except ValueError:
        release_rank = 99_999_999
    # A bonus sheet's base printings come first in collector order and their
    # default frame is often borderless or showcase; collector variants of the
    # same card (etched, schematic, anime) are numbered after the sheet. Within
    # same-release draft printings, collector order therefore decides before
    # cosmetic flags do.
    sheet_order = collector_number_rank(card.get("collector_number")) if set_rank == 1 else (0, 0, "")
    return (
        language_penalty,
        set_rank,
        sheet_order,
        penalty,
        digital_rank,
        release_rank,
        collector_number_rank(card.get("collector_number")),
        str(card.get("id") or ""),
    )


def choose_main_printing(cards: Iterable[dict], alias: str, preferred_set: Optional[str] = None) -> Optional[dict]:
    options = [card for card in cards if alias in set(aliases(card)) and image_url(card, alias)]
    if not options:
        return None
    return min(options, key=lambda card: printing_rank(card, alias, preferred_set))


def is_preparation_card(card: dict) -> bool:
    keywords = {str(value).lower() for value in card.get("keywords") or []}
    if "prepared" in keywords or "prepare" in keywords:
        return True
    return any("prepared" in str(face.get("oracle_text") or "").lower() for face in card.get("card_faces") or [])


def aliases(card: dict) -> Iterable[str]:
    """Yield Oracle, face, and alternate printed/flavor names for a card.

    Preparation cards are a special case: their embedded spell name is not the
    identity of the creature card. Treating it as a generic face alias can make
    a newer Prepare card steal display metadata from a distinct standalone card
    with the same name (for example Harmonized Trio // Brainstorm). Keep the
    creature face alias, but do not expose the prepared spell face as an alias.
    """
    seen: set[str] = set()
    for value in (card.get("name"), card.get("flavor_name"), card.get("printed_name")):
        name = str(value or "").strip()
        if name and name not in seen:
            seen.add(name)
            yield name
    for source_name, canonical_name in NAMED_LOOKUP_ALIASES.items():
        if card.get("name") == canonical_name and source_name not in seen:
            seen.add(source_name)
            yield source_name
    faces = card.get("card_faces") or []
    if is_preparation_card(card) and faces:
        faces = faces[:1]
    for face in faces:
        for value in (face.get("name"), face.get("flavor_name"), face.get("printed_name")):
            name = str(value or "").strip()
            if name and name not in seen:
                seen.add(name)
                yield name


def request_json(url: str, retries: int = 7) -> dict:
    last_error = None
    for attempt in range(retries):
        try:
            request = urllib.request.Request(url, headers={"User-Agent": USER_AGENT, "Accept": "application/json"})
            with urllib.request.urlopen(request, timeout=45) as response:
                return json.load(response)
        except urllib.error.HTTPError as exc:
            last_error = exc
            retryable = exc.code == 429 or 500 <= exc.code < 600
            if not retryable or attempt + 1 >= retries:
                break
            retry_after = exc.headers.get("Retry-After") if exc.headers else None
            try:
                delay = float(retry_after) if retry_after is not None else 0.0
            except ValueError:
                delay = 0.0
            time.sleep(max(delay, min(2.0 ** attempt, 30.0)))
        except (urllib.error.URLError, TimeoutError) as exc:
            last_error = exc
            if attempt + 1 >= retries:
                break
            time.sleep(min(2.0 ** attempt, 30.0))
        except Exception as exc:
            last_error = exc
            if attempt + 1 >= retries:
                break
            time.sleep(min(2.0 ** attempt, 30.0))
    raise RuntimeError(f"Could not fetch Scryfall metadata: {last_error}")


def fetch_set(set_code: str) -> Dict[str, dict]:
    query = urllib.parse.quote(f"e:{set_code.lower()}")
    url = f"https://api.scryfall.com/cards/search?q={query}&unique=prints&order=set"
    candidates: Dict[str, list[dict]] = {}
    while url:
        page = request_json(url)
        for card in page.get("data", []):
            for name in aliases(card):
                candidates.setdefault(name, []).append(card)
        url = page.get("next_page") if page.get("has_more") else None
        if url:
            time.sleep(0.2)
    records: Dict[str, dict] = {}
    for name, options in candidates.items():
        chosen = choose_main_printing(options, name, set_code)
        if chosen:
            records[name] = metadata_for_alias(chosen, name)
    if not records:
        raise RuntimeError(f"Scryfall returned no cards for set {set_code}.")
    return records


def draft_candidate_names(path: Path) -> set[str]:
    opener = gzip.open if str(path).endswith(".gz") else open
    with opener(path, "rt", encoding="utf-8", newline="") as handle:
        reader = csv.reader(handle)
        header = next(reader, [])
    return {
        column[len("pack_card_"):]
        for column in header
        if column.startswith("pack_card_") and column[len("pack_card_"):]
    }


def discover_draft_data(output: Path, set_code: str) -> Optional[Path]:
    """Find import_sets.py's sibling raw archive without changing its CLI contract."""
    parent = output.parent
    patterns = [
        f"draft_data_public.{set_code.upper()}.*.csv.gz",
        f"draft_data_public.{set_code.lower()}.*.csv.gz",
        f"draft_data_public.{set_code.upper()}.*.csv",
        f"draft_data_public.{set_code.lower()}.*.csv",
    ]
    for pattern in patterns:
        matches = sorted(parent.glob(pattern))
        if matches:
            return matches[0]
    return None


@lru_cache(maxsize=1)
def stardates_by_name() -> dict:
    source = Path(__file__).resolve().parents[1] / "corpus/stardates-printings.json"
    return {alias: row for row in json.loads(source.read_text())
            for alias in (row["name"], row["printed_name"])}


def verify_stardates_art(names, metadata) -> None:
    """Check the actual source art independently of public display formatting."""
    by_name = stardates_by_name()
    by_image = {row["image_url"].split("?")[0]: row for row in by_name.values()}
    for name in names:
        card = metadata.get(name) or {}
        expected = by_name.get(name)
        actual = by_image.get((card.get("image_url") or "").split("?")[0])
        if expected != actual or (expected and card.get("display_faces")):
            raise ValueError(f"TRK Stardates printing mismatch for {name}")


def fetch_named(name: str, preferred_set: Optional[str] = None) -> Optional[dict]:
    """Resolve a name, then choose its base readable printing rather than Scryfall's default printing."""
    resolved = None
    is_trk = (preferred_set or "").lower() == "trk"
    query_name = NAMED_LOOKUP_ALIASES.get(name, name)
    if is_trk and name in stardates_by_name():
        query_name = stardates_by_name()[name]["name"]
    exact = "https://api.scryfall.com/cards/named?exact=" + urllib.parse.quote(query_name)
    try:
        resolved = request_json(exact)
    except RuntimeError as exc:
        if is_trk:
            raise ValueError(f"TRK needs an exact card identity for {name}") from exc
        fuzzy = "https://api.scryfall.com/cards/named?fuzzy=" + urllib.parse.quote(query_name)
        try:
            resolved = request_json(fuzzy)
        except RuntimeError:
            print(f"warning: unresolved Scryfall card name {name!r}: {exc}")
            return None
    resolved_aliases = set(aliases(resolved))
    if is_trk and query_name not in resolved_aliases:
        raise ValueError(f"Unexpected Scryfall identity for {name}")
    lookup_alias = name if name in resolved_aliases else str(resolved.get("name") or "")
    prints_url = str(resolved.get("prints_search_uri") or "")
    if lookup_alias and prints_url.startswith("https://api.scryfall.com/cards/search"):
        # Use Scryfall's own printing-search URI for this card identity instead
        # of reconstructing query syntax. Throttle between API requests.
        time.sleep(0.1)
        printings: list[dict] = []
        url = prints_url
        while url:
            page = request_json(url)
            printings.extend(page.get("data", []))
            url = page.get("next_page") if page.get("has_more") else None
            if url:
                time.sleep(0.2)
        chosen = choose_main_printing(printings, lookup_alias, preferred_set)
        if chosen:
            return chosen
    return resolved if lookup_alias and image_url(resolved, lookup_alias) else None


def enrich_for_draft_names(records: Dict[str, dict], names: Iterable[str], set_code: Optional[str] = None) -> tuple[Dict[str, dict], list[str]]:
    wanted = {str(name) for name in names if str(name).strip()}
    missing = sorted(wanted - records.keys())
    for name in missing:
        card = fetch_named(name, set_code)
        if card:
            metadata = metadata_for_alias(card, name)
            records.setdefault(name, metadata)
            for alias in aliases(card):
                records.setdefault(alias, metadata_for_alias(card, alias))
        time.sleep(0.2)
    unresolved = sorted(wanted - records.keys())
    return records, unresolved


def parse_args(argv: Optional[Sequence[str]] = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--set", required=True, dest="set_code")
    parser.add_argument("--output", required=True)
    parser.add_argument("--draft-data", help="Optional 17Lands draft_data CSV(.gz) whose pack-card names must be covered.")
    return parser.parse_args(argv)


def main(argv: Optional[Sequence[str]] = None) -> int:
    args = parse_args(argv)
    path = Path(args.output)
    records = fetch_set(args.set_code)
    draft_data = Path(args.draft_data) if args.draft_data else discover_draft_data(path, args.set_code)
    unresolved: list[str] = []
    wanted_count = 0
    if draft_data and draft_data.exists():
        names = draft_candidate_names(draft_data)
        wanted_count = len(names)
        records, unresolved = enrich_for_draft_names(records, names, args.set_code)
        if args.set_code.lower() == "trk":
            verify_stardates_art(names, records)

    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(records, indent=2) + "\n", encoding="utf-8")
    if wanted_count:
        coverage = (wanted_count - len(unresolved)) / max(1, wanted_count)
        print(
            f"wrote {len(records)} card aliases to {path}; "
            f"draft-name coverage {coverage:.1%} ({wanted_count - len(unresolved)}/{wanted_count})"
        )
        if unresolved:
            print(f"warning: {len(unresolved)} draft card names remain unresolved: {unresolved[:12]}")
    else:
        print(f"wrote {len(records)} card aliases to {path}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
