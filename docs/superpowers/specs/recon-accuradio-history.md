# Recon: AccuRadio History

## Channel history (VERIFIED, USED by the extension: the popup's History tab)
`GET https://www.accuradio.com/c/m/json/channel/?s=2014` (the call behind the site's /history/ page; credentials included, session cookie, no CSRF) returns JSON `{ user_channels: [Channel...] }`: 38 items for the test account, most recent first as the site shows them; `related` may be absent or empty. Each item has the same channel object shape as `/c/m/json/favorites/` (`name`, `_id:{$oid}`, `andoid`, `oldid`, `uoldid`, ...), so the extension reuses `mapChannel` and starts a history channel with the same `play {channel}` as a favorite. Read-only; the extension never writes to the site. (This supersedes the INFERRED "source of channel history list not found" note in section 1 below.)

## Song history (NOT USED by the extension)
Everything below this line describes the site's "Song History" page and `/listener/track-history/`. It is song history, not used by the extension (the History tab shows channels); kept as reference only.

## Two history concepts (VERIFIED)
1. https://www.accuradio.com/history/ ("My History", channel history): React SPA page. Its two ChannelList containers were EMPTY in the DOM for this account (0 children), no history XHR fired; only /listener/user-five-star/ and accuradio.com/demographics. It has a link "View Your Song History ->" to /track-history/. Source of channel history list not found (INFERRED: client-side/other source; not resolved).
2. https://www.accuradio.com/track-history/ ("Song History", the track list the user wants). On load it fires:

## Endpoint (VERIFIED)
`GET https://www.accuradio.com/listener/track-history/?l=<N>` (site uses l=32)
- Plain fetch from page context with credentials:'include': 200 on all variants (with and without X-Requested-With header).
- Content-Type is `text/html; charset=utf-8` but the BODY IS JSON: parse with JSON.parse(await r.text()) (r.json() also worked).
- l param: omitted => 5 items; l=5 => 5; l=32 => 32; l=100 => 32 (server caps at 32). l=abc => HTTP 500.
- No pagination/offset/cursor/"load more" observed (VERIFIED: page fires only the one call; INFERRED: no other params, I did not probe).
- Order: most recent first (INFERRED; first item matched first tile shown on the page).

## Response shape (VERIFIED) - top-level JSON array of up to 32:
```
[{
  _id: {$oid: string},            // track id
  title: string,
  track_artist: string,           // display artist (may be "A; B; C")
  artist: {$oid: string},         // artist id
  album: {_id:{$oid}, asin:string, year:string(e.g. "1974"), label:string, cdcover:string},
  composer: {_id:{$oid}, display: string|null, value:string},
  duration: number (seconds, float),
  fn: string,                     // file key e.g. "classicrock/<name>" (first path segment looks like channel/genre bucket; INFERRED)
  oldid: number                   // present on some items only
}]
```
Redacted sample (2 items): {"title":"I Shot the Sheriff","track_artist":"Eric Clapton","album":{"year":"1974","label":"RSO","cdcover":"/covers/a-f/claptoneric_461oceanboulevard.jpg"},"composer":{"value":"Marley"},"duration":260.34,"fn":"classicrock/claptoneric_crgold071_ishotthesheriff"} ; {"title":"Cello/Swan Lake...","track_artist":"Berliner Philharmoniker; ...","album":{"year":"2001","label":"Deutsche Grammophon"},"fn":"classical2/..."}
- Cover art URL (VERIFIED from DOM): `https://cdn.accuradio.com/static/images/covers155/covers` + album.cdcover  (e.g. .../covers155/covers/a-f/claptoneric_461oceanboulevard.jpg).
- Played-at timestamp: NOT PRESENT (VERIFIED, no such field). Channel name/id: NOT PRESENT per item (VERIFIED). So the site does not say which channel a track came from; only `fn` hints at a bucket (INFERRED).
- Tile display (VERIFIED): bold title, artist, (blank italic line), "year - label", composer.

## Replay / actions
- Track tiles are plain div/img/p with no href or link (VERIFIED from markup); no replay endpoint found. I did not click tiles. INFERRED: tiles are not replayable.
- The /history/ page has an "Edit" link (channel-history editing; not clicked). No clear/delete endpoint observed or called.

## Caveats
- Requests made: ~12 first-party. Nothing modified. No secrets recorded.
