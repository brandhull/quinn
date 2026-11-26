# Quinn

Private, plain-language search over your own Baserow tables: short facts and memories, and anything else
Quinn has a profile for. Built for content that must never reach an AI service: **nothing is sent to any
LLM, embedding API, or server-side function.** The page is static and the browser talks to Baserow directly.

## How search works

- **Exact mode** — keywords with stemming, prefix and typo tolerance, ranked by rarity of the matched words.
- **Smart mode** (default) — the same, fused with *semantic* matches from a small sentence-embedding model
  (all-MiniLM-L6-v2) that runs **in your browser**. Only the model weights are downloaded (~25 MB, cached);
  vectors are cached in IndexedDB on the device. Matches found by meaning but not wording show `≈ related`.
- Plain-language filters are parsed locally: `last month`, `this week`, `in october`, `in 2025`,
  `last 3 weeks`, `source:name`, `#tag`, `"exact phrase"`, `-excluded`.
- Collection chips choose what is searched (Quinn by default; the choice is remembered on the device).
- Source chips filter by capturing app (whatever you set up as options in the `Source` select). Empty search
  shows the newest entries.

## Setup

1. In Baserow, create a token with **read** permission only, for the databases you want to search.
2. Deploy to your own Cloudflare account with `npm run deploy` (a Worker serving static assets, no server
   code), or run it locally with `npm run dev` (http://localhost:8800).
3. First launch: paste the token and choose a passphrase. The token is encrypted on this device
   (PBKDF2 -> AES-GCM) and only held in memory once unlocked; reloading locks the app. To change the token
   later, use "Reset setup" on the lock screen.

## Protecting the site itself

Put the deployed site behind **Cloudflare Access** (Zero Trust, free for one user; email one-time code)
so the page isn't reachable at all without signing in. The passphrase above is a second layer.

## Collections

There are no table IDs to configure. Quinn lists the tables the token can read and recognises each one by
its field names, using the profiles in [public/collections.js](public/collections.js). Unrecognised tables
are ignored. To search a new kind of table, add a profile there.

The basic `Quinn` shape: `Text` (long text, primary) · `Created` (created on) · `Archived` (boolean) ·
`Source` (single select). Archived rows are hidden. Inline `#tags` in the text become filterable.

- Rows are fetched only for collections that are switched on.
- The same quote saved in two collections is shown once.
- Profiles can opt out of semantic search (short structured records such as domain lists).
- Date filters skip collections that have no date field.

## Tests

`npm test` covers query parsing, stemming, fuzzy matching, filters, rank fusion, collection profiles and
duplicate merging.

## Known limits

- Loads each switched-on table in full on every unlock; fine for thousands of rows. The first semantic pass
  over a large table takes a while on each new device.
- Baserow still stores the text in plaintext. Row-level encryption at capture is possible later
  (every capture path would need the key) but makes Baserow's own search useless for this table.
