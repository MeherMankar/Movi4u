import json
import logging
import re
import sys
import unicodedata


def _title_type(kind):
    normalized = re.sub(r"[^a-z]", "", str(kind or "").lower())
    if "series" in normalized or normalized in {"tv", "tvmini"}:
        return "tv"
    if "movie" in normalized:
        return "movie"
    return None


def _normalize_title(title):
    value = unicodedata.normalize("NFKD", title).casefold()
    return "".join(char for char in value if char.isalnum())


def search_titles(request):
    query = re.sub(
        r"[^\w\s\-:.,'’&!?()]",
        " ",
        str(request.get("query") or ""),
        flags=re.UNICODE,
    )
    query = " ".join(query.split())
    if len(query) < 2 or len(query) > 120:
        raise ValueError("query must contain between 2 and 120 characters")

    from imdbkit.api import IMDBKit, TitleType
    from rapidfuzz import fuzz, process, utils

    title_types = (
        (TitleType.Series, TitleType.Movies)
        if request.get("isSeries")
        else (TitleType.Movies, TitleType.Series)
    )
    result = IMDBKit().search_movie(query, title_type=title_types)
    if result is None:
        raise RuntimeError("IMDbKit did not return search results")

    titles = [
        title
        for title in result.titles
        if str(getattr(title, "title", "") or "").strip()
    ]
    ranked = process.extract(
        query,
        [title.title for title in titles],
        scorer=fuzz.WRatio,
        processor=utils.default_process,
        limit=10,
    )

    candidates = []
    seen = set()
    for _, score, index in ranked:
        if score <= 80:
            continue
        title = titles[index]
        name = str(title.title).strip()
        year_value = getattr(title, "year", None)
        try:
            year = int(year_value) if year_value else None
        except (TypeError, ValueError):
            year = None
        kind = _title_type(getattr(title, "kind", None))
        key = (_normalize_title(name), year, kind)
        if key in seen:
            continue
        seen.add(key)
        candidates.append(
            {
                "title": name,
                "year": year,
                "type": kind,
                "imdbId": str(getattr(title, "imdbId", "") or "") or None,
                "score": float(score),
            }
        )
        if len(candidates) == 5:
            break
    return {"candidates": candidates}


def main():
    logging.basicConfig(level=logging.WARNING, stream=sys.stderr)
    try:
        request = json.load(sys.stdin)
        if not isinstance(request, dict):
            raise ValueError("request must be an object")
        json.dump(search_titles(request), sys.stdout, ensure_ascii=False)
        sys.stdout.write("\n")
    except Exception as error:
        print(f"IMDbKit search failed: {error}", file=sys.stderr)
        raise SystemExit(1)


if __name__ == "__main__":
    main()
