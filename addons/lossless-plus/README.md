# ReChord Lossless+ — Unified Catalog Add-on

This directory contains a Cloudflare Worker that implements ReChord's existing
HTTP add-on protocol. It does **not** modify ReChord's playback engine.

## Providers

| Provider | Search | Playback format | Quality label |
|---|---|---|---|
| Jamendo | On-demand API search | FLAC when returned by the API | Lossless |
| Internet Archive | Audio item search, then metadata/file inspection | Original FLAC files only | Lossless |
| Audius | On-demand API search | MP3 stream endpoint | High (never lossless) |

Search results from all providers are merged. Cross-provider duplicates are
kept because same-title uploads are not necessarily the same recording or
master. FLAC results are placed before MP3 results.

**Important:** This is not a TIDAL/Qobuz replacement. Catalog availability,
regional availability, licenses, and source quality vary. The add-on does not
transcode MP3 to FLAC or infer sample rate/bit depth. ReChord's decoder
measurement remains authoritative.

## Deploy from a phone

1. Create/sign in to a Cloudflare account: https://dash.cloudflare.com/
2. Open Workers & Pages → Create → Worker.
3. Name it `rechord-lossless-plus`.
4. Open Edit Code and paste the contents of `src/index.js`, then Deploy.
5. In Worker Settings → Variables and Secrets, add:
   - `JAMENDO_CLIENT_ID` (Secret): create an app at https://devportal.jamendo.com/.
   - `AUDIUS_API_KEY` (optional): create a free key at https://api.audius.co/plans.
6. Copy the Worker URL. Its `/manifest.json` should return the add-on manifest.
7. In ReChord → Sources → Add Add-on, paste the Worker base URL and test it.

Jamendo's developer API requires a client ID. Audius read-only access may work
without a key, but a free API key provides a more reliable application identity.
Never put a Jamendo client ID or other secrets in public source code.

## ReChord add-on endpoints

- `GET /manifest.json`
- `GET /search?q=...`
- `GET /stream/{provider-track-id}`

The Worker only returns Jamendo/Internet Archive FLAC when the upstream
actually supplies a FLAC stream/file. Internet Archive results are restricted
to items whose metadata declares a Creative Commons or public-domain license.
Jamendo license identifiers are retained in the visible album metadata for
attribution. Audius is explicitly labelled MP3/high quality, not lossless.

## Current limitations

- This first implementation is a combined **track search + playback** catalog;
  it does not yet expose provider-specific album pages, playlist sync, favorites,
  or pagination.
- ReChord's add-on model does not expose a dedicated license/attribution field.
  Jamendo/Archive license labels are therefore included in the album metadata.
- Internet Archive search is title-focused and may return fewer results than
  its full catalog.
- The Worker is not deployed by this commit. You must deploy it to obtain a
  public add-on URL.
