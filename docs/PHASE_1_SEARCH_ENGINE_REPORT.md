# Phase 1 Search Engine Report

## 1. Existing implementation

Movi4u already had MongoDB-backed indexed media, media sources, Telegram indexing, `/browse`, indexed-media API routes, and a shared filename parser. Search was primarily Mongo regex/title matching with a small similarity helper and did not provide a complete filter/ranking/suggestion flow.

## 2. New implementation

The existing MongoDB collections and Express, grammY, and MTProto architecture are preserved. Indexed media search now shares one Mongo search function for API and Telegram browse flows.

New behavior includes normalized title matching, alternate titles, bounded typo tolerance, transparent relevance ordering, filters, stable pagination metadata, and real indexed-title suggestions.

## 3. Search algorithm

Search is limited to media IDs associated with available sources, then candidate media items are bounded to 500 documents. Query text is normalized to lowercase alphanumeric words.

Ranking stages:

1. Exact normalized title or exact alternate-title match
2. Contained/partial title match
3. Bounded Levenshtein similarity

Fuzzy matching is enabled for queries of at least four characters at a 0.58 threshold; shorter queries use a stricter 0.75 threshold. Source count is only a secondary tie-breaker. Ranking and title text should remain consistent with `updatedAt`/title tie-breaking for pagination.

## 4. Metadata schema

The parser now preserves `originalFilename` and emits normalized fields including `normalizedTitle`, `alternateTitles`, `releaseYear`, `mediaType`, `videoQuality`, `audioLanguage`, `subtitleLanguages`, `season`, `episode`, `part`, `fileExtension`, `fileSize`, `releaseType`, `detectionConfidence`, `metadataSource`, and `verified`.

Original/verified metadata is not overwritten by this phase. Parser output remains pure and idempotent; verified metadata is represented by `metadataSource` and `verified` fields rather than by destructive parser updates.

## 5. MongoDB indexes

The shared Mongo indexes should be used for media/source lookup and should include media source activity/availability/media ID, media item type/year/title/update fields, and Telegram media semantic/file fields. This implementation adds bounded `_id`-set candidate queries rather than requiring a full collection scan.

Recommended compound indexes:

- `mediaSources`: `{ isActive: 1, isAvailable: 1, mediaId: 1 }`
- `mediaSources`: `{ mediaId: 1, quality: 1, language: 1, sourceType: 1 }`
- `mediaItems`: `{ mediaType: 1, releaseYear: 1, updatedAt: -1 }`
- `mediaItems`: `{ title: 1 }`
- `telegramMedia`: `{ semanticKey: 1, telegramChatId: 1 }`

## 6. API changes

`GET /indexed-media` accepts `type`, `query`, `quality`, `language`, `year`, `season`, `episode`, `sourceType`, `releaseType`, `page`, and `limit`.

`GET /indexed-media/suggestions?query=...` returns suggestions derived from real indexed titles and alternate titles. Query length is bounded to 120 characters.

## 7. Telegram callback changes

Browse callbacks accept filter and page payloads such as `browse_1080p:2`. Telegram keyboards include previous/next controls and bounded, validated callback payloads. Public callbacks do not contain private Telegram channel or message references.

## 8. Performance considerations

Mongo source and media-ID sets bound candidate collection work. Source and item queries are limited. Full-collection scans and unbounded regular expressions are avoided. Fuzzy comparison is performed against a bounded 500-item candidate set. Live Mongo integration and realistic-data query plans still require `MONGO_TEST_URI`.

## 9. Test results

- API typecheck: PASS
- API tests: PASS (10 tests)
- API production build: PASS
- Telegram bot/parser tests: PASS (6 tests)
- Bot syntax check: PASS
- MongoDB integration tests: BLOCKED (`MONGO_TEST_URI` unset)
- Frontend/Playwright tests: not run in this phase

## 10. Remaining limitations

- MongoDB live integration/query-plan verification is blocked without `MONGO_TEST_URI`.
- Fuzzy search is bounded and in-process rather than Atlas Search.
- Token-based and TMDB/IMDb identifier search are not yet complete.
- Season/episode fields may live in media item metadata or Telegram/source metadata and need a migration/unification pass.
- Search suggestions have no persistent popularity signal and currently reflect real indexed title relevance/presence only.
- Callback expiration handling and signed callback state can be added for high-security/public deployments.
