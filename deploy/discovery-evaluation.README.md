# Offline Discovery evaluation

`discovery-evaluation.mjs` compares **saved ranked results** with explicit human
judgments. It does not call a catalog, a model, Navidrome, a database, or any
network endpoint. It does not infer human judgments from cosine scores, genres,
test fixtures, likes, or whether a track has an audio preview.

Run from the Navidrome Studio checkout:

```sh
node deploy/discovery-evaluation.mjs dataset.json --k 5,10,20 --out evaluation.json
node --test deploy/discovery-evaluation.test.mjs
```

Omit `--out` to print JSON to stdout. The CLI rejects an output path equal to the
input path. Inputs are limited to 20 MiB. The module also exports
`evaluateDiscovery(dataset, { ks: [5, 10], relevantGrade: 1 })`.

## Dataset contract

The example below is **illustrative**, not an evaluation of the installed models.

```json
{
  "version": 1,
  "queries": [
    { "id": "query-001", "candidateIds": ["track-a", "track-b", "track-c"] }
  ],
  "runs": {
    "baseline": {
      "query-001": [
        { "id": "track-a", "artist": "Artist A", "matchType": "audio" },
        { "id": "track-c", "artist": "Artist A", "matchType": "catalog" }
      ]
    },
    "candidate": {
      "query-001": [
        { "id": "track-b", "artist": "Artist B", "matchType": "audio" },
        { "id": "track-a", "artist": "Artist A", "matchType": "audio" }
      ]
    }
  },
  "judgments": {
    "query-001": {
      "complete": true,
      "grades": { "track-a": 2, "track-b": 3, "track-c": 0 }
    }
  }
}
```

- `queries` declares the **same query universe for every run**. A query may be a
  string ID or an object with `id` and optional `candidateIds`.
- The first run is the comparison baseline. Each query maps to an ordered array;
  input order is the saved ranking. Duplicate recording IDs are rejected.
- An omitted query means its ranking is unavailable. An explicit `[]` means the
  search ran and returned no results. These have different evaluation meanings.
- Use stable recording IDs shared across runs. Resolve duplicate catalog editions
  before creating the dataset; provider IDs alone can vary between editions.
- `candidateIds` defines a common candidate pool to judge. If omitted, the IDs in
  `grades` define that pool. Recall is **relative to this pool**, never recall over
  all music in Deezer or another external catalog.
- Grade each candidate manually for the particular query: `0` unrelated, `1`
  weakly relevant, `2` relevant, `3` a strong match. Save only integer grades.
- Set `complete: true` only after every candidate in the declared pool has been
  judged. A complete flag with missing declared candidates is rejected.
- Optional `album` and `albumArtist` metadata may be strings or objects with a
  `name` field. Album identity combines normalized album artist and title;
  `artist` is the fallback when `albumArtist` is absent. Supply the actual album
  artist for compilations to avoid counting each contributing artist separately.

For a fair comparison, freeze the queries and recorded rankings first. Form a
common evaluation pool, for example the union of candidates from every tested
run. Judge the pool without seeing model names or scores. Keep the same judgments
for every run. If a later system retrieves an unjudged recording, judge it and
re-evaluate all systems on the expanded common pool; it is not treated as
irrelevant automatically.

## Metrics and missing evidence

For each query and K:

- **Precision@K:** relevant retrieved recordings divided by **K**, even when
  fewer than K recordings were returned. Unfilled positions receive no credit:
  one relevant recording among two returned gives Precision@2 = 0.5 and
  Precision@10 = 0.1. It uses the same `relevantGrade` threshold as recall.
- **Recall@K:** relevant retrieved recordings divided by all relevant recordings
  in the declared judgment pool. Grades at least `relevantGrade` are relevant;
  default `1`. This threshold does not change graded NDCG.
- **NDCG@K:** DCG divided by the ideal DCG of the same judgment pool, using gain
  `2^grade - 1` and discount `log2(rank + 1)`.
- **Artist diversity:** distinct normalized artist names divided by returned
  recordings in the top K. Case, accents and punctuation do not create new artists.
  This is variety, not a relevance score or a reason to prefer unrelated songs.
- **Album diversity:** distinct normalized album identities divided by returned
  recordings in the top K. Missing album identity makes the ratio unknown.
- **Album metadata coverage:** fraction of returned top-K recordings with both
  album title and an album artist (or the track artist fallback). This shows how
  much metadata is available even when album diversity cannot be calculated.
- **Result coverage:** returned top-K count divided by K. Short or empty result
  lists reduce this coverage.
- **Judgment coverage:** fraction of retrieved top-K recordings with a human
  grade, including grade zero.
- **Audio coverage:** fraction of returned top-K recordings marked
  `matchType: "audio"`. `"catalog"` counts as unanalyzed; a boolean `analyzed`
  field can be supplied instead. Missing analysis metadata is unknown.
- **Query coverage:** fraction of declared queries for which the run supplied a
  ranked array, including an empty array.

Missing human judgments, incomplete judgment pools and unjudged retrieved
recordings make Precision/Recall/NDCG **`null`**, with an explicit `relevanceReason`.
No relevant recordings make Recall/NDCG undefined; Precision remains a defined
zero because its denominator is K.
A completed empty result list with a nonempty relevant judgment pool gets zero
Precision/Recall/NDCG. Missing artist names make artist diversity unknown; an
empty result list has zero distinct artists and albums but no defined diversity
ratio or album metadata coverage.

Each run's summary includes the mean, evaluated query count, total count and
unknown count. Means are macro averages over queries with known values. **Do not
compare separate run means when their evaluated query sets differ.**

Use `comparisons` for comparisons: every metric is computed on exactly the same
queries with known values in both runs. The output includes their query IDs,
paired count, paired means, and candidate-minus-baseline delta. No common judged
queries means `delta: null`; the evaluator declares no winner. Check query,
result, judgment and audio coverage alongside relevance before drawing conclusions.
