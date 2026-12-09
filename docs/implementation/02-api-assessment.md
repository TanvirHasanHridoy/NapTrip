# Naptrip: API Assessment and Fallback Options

Researched December 2026. Policies and limits change often, so re-check each provider's live terms before shipping. Anything marked *(verify)* couldn't be confirmed from an official page during research.

## 1. What the app uses today

All calls are in `src/services/dbApi.ts`. There are no API keys and no caching. Every call has an 8 s timeout and returns `[]` or `null` on failure.

| Purpose | Provider | Endpoint(s) | Used by |
|---|---|---|---|
| Place and station search (autocomplete) | **Photon** (komoot public instance) | `photon.komoot.io/api?q=` | `StationSearch` |
| Reverse geocode (map long-press / POI) | **Photon** | `photon.komoot.io/reverse` | map pin drop |
| Resolve a station name to a transit id | **VBB transport.rest v6** | `/locations?query=` | setup screen |
| Arrivals at a station | **VBB** | `/stops/:id/arrivals` | setup screen, delay polling |
| Departures board | **VBB** | `/stops/:id/departures` | "Live Board" tab |
| Nearby stops | **VBB** | `/locations/nearby` | map markers, Live Board |
| Trip stop sequence | **VBB** | `/trips/:id?stopovers=true` | stops-left, map stop dots |
| Road route polyline | **OSRM** public demo | `router.project-osrm.org/route/v1/driving` | map polyline (**both car and train trips**) |

## 2. Is it real-time?

| Provider | Real-time? | Details |
|---|---|---|
| **VBB transport.rest v6** | **Yes, partly.** It passes through whatever the VBB HAFAS backend provides. | Departures and arrivals include `when` (real-time), `plannedWhen`, `delay` (seconds), `platform`/`plannedPlatform`, `remarks` and a top-level `realtimeDataUpdatedAt`. Real-time coverage depends on the operator. Many buses and trams have it, but not every line does. If `when` or `delay` is `null`, there's **no** live data, and that is not the same as "on time". |
| **Photon** | No (not applicable) | Static OpenStreetMap geocoding data, refreshed periodically. |
| **OSRM demo** | No | Static road-network routing. No traffic. |

### How the app currently uses (or loses) the real-time data

1. **`delay: null` is shown as "On Time".** In `App.tsx`, `arr.delay ? … : 'On Time'` treats both "no real-time data" and `0` as on time. Show "No live data" or "Scheduled" when `delay === null`.
2. **Delay tracking breaks for destinations chosen through search.** `checkDBDelays()` passes the **Photon OSM id** (e.g. `N_12345`) to `/stops/:id/arrivals`. VBB rejects it, and the error is swallowed. The HAFAS id resolved on the setup screen is never stored. (Plan task 1.9.)
3. **Stops left uses planned times.** `calculateStopsRemaining` compares `plannedDeparture` with now, so a train running 8 min late shows stops as already passed. Use the stopover's real-time `departure`/`arrival` (the `/trips/:id` stopovers include them, which needs a quick live check *(verify)*), and fall back to the planned time.
4. **Polling every 5 min is too slow near the destination.** Poll every 60–90 s within the last ~15 min, while staying under the rate limit.
5. **Cancellations are ignored.** Check `cancelled` on arrivals and stopovers (hafas-client marks cancelled stopovers *(verify on live responses)*) plus `remarks`, and warn the user.
6. **Line matching is fuzzy.** `line.name.includes(lineName)` can match the wrong train, e.g. "S4" inside "S41". Match on `tripId` whenever the user picked a specific train.

## 3. Weaknesses of each current API

### VBB transport.rest v6 (`v6.vbb.transport.rest`)
- **Regional only:** Berlin & Brandenburg (VBB), plus some long-distance trains in that area. Outside that region the "transit" features (arrivals, stops left, delays, Live Board) return nothing.
- **Community-run proxy, no SLA:** it's run by a volunteer (derhuerst / public-transport org) on top of the VBB app's HAFAS API. It has had outages before, and an earlier version was IP-blocked by VBB. The sibling `v6.db.transport.rest` has been effectively dead since Deutsche Bahn **shut down its HAFAS backend**, which shows this whole family of endpoints can vanish.
- **Rate limit:** 100 requests/min (burst 200), **shared per IP**. On mobile carriers using CGNAT, many users can share one IP. The current app also polls nearby stops every 30 s **and** departures every 60 s while idle, which adds up fast.
- **Unofficial:** VBB doesn't officially offer this upstream for third-party apps, so permission and terms are unclear *(verify before a commercial release)*.
- **Ids:** HAFAS ids (e.g. `900100003`) don't match OSM or Photon ids. The app currently bridges them by fuzzy name search (`limit=1`), which can pick the wrong stop.

### Photon (`photon.komoot.io`)
- Public demo instance with **no SLA and no published quota**. komoot welcomes use "as long as request volume stays reasonable", and heavy users get throttled or banned.
- Search-as-you-type sends a request on every keystroke after 3 characters. Debouncing is needed.
- Transit stop classification uses OSM tags (`railway`, `bus_stop`…), which is inconsistent. Many stations come back as `poi`, so transit features silently don't activate.
- No coordination with the transit provider's ids.

### OSRM demo (`router.project-osrm.org`)
- A **demo server** under the FOSSGIS/OSRM policy: best effort, can be withdrawn at any time, and **heavy usage is forbidden**. A maintainer has said that an app where every user calls it repeatedly counts as heavy usage.
- **Car profile only.** The app draws a road route for **train** trips, which is wrong geometry (plan task 3.6).
- No traffic data, so its ETA isn't useful.

## 4. Fallback and replacement options

### 4a. Transit data (real-time departures, arrivals, trips)

| Option | Coverage | Real-time | Cost / terms | Fit |
|---|---|---|---|---|
| **Transitous** (`api.transitous.org`, MOTIS 2) | **Worldwide**, wherever open GTFS feeds exist (most of Europe, much of North America, more being added) | Yes, wherever operators publish GTFS-RT. MOTIS returns real-time flags per stop time *(verify on responses for your region)* | Free, **non-commercial and open-source projects only**. Requires a `User-Agent` with app name, version and contact, plus visible attribution linking to transitous.org/sources. Heavy endpoints (`/plan`) are considered high-load above about 720 requests/day per consumer. Best effort. | **Best general fallback** and the best way to go beyond Berlin. MOTIS 2 also has geocode, reverse-geocode, stop times, trip and map-stops endpoints (see its OpenAPI). One provider could replace both VBB and Photon. |
| **Self-hosted transport.rest / hafas-client** | Same as VBB, or another HAFAS operator | Same as upstream | Free software. You run it, so you get your own IP and rate limit. | Removes the shared-IP rate limit and the dependency on a volunteer server. Upstream terms still apply. |
| **Self-hosted MOTIS** with VBB GTFS + GTFS-RT | Any region with GTFS | Yes, if a GTFS-RT feed exists (VBB publishes GTFS; check the GTFS-RT availability on the VBB open-data portal *(verify)*) | Free software plus a server | The most robust long-term option, with no third-party quota. |
| **Deutsche Bahn API Marketplace: "Timetables" (IRIS)** | DB stations, Germany-wide | Yes (`/fchg` full changes, `/rchg` recent changes) | Free tier with an API key. Low rate limit, around 60 requests/min *(verify)*. Commercial use is per DB terms. | Good **official** fallback for train and S-Bahn delays in Germany. XML only, station-based, no trip geometry. |
| **HERE Public Transit API** | Global | Yes in many cities | Freemium with a monthly free quota, then paid *(verify current pricing)* | Commercial-friendly, with an SLA, if the app is ever monetised. |
| **Google Routes API (transit)** | Global | Limited, mostly schedule-based | Paid per request | Journey planning only. No departures board or trip stopovers. Poor fit. |
| **Navitia** (Hove) | Mostly France plus selected regions | Yes in covered regions | Free tier with a key | Regional only. |

### 4b. Geocoding / search

| Option | Notes |
|---|---|
| **Transitous / MOTIS `geocode` and `reverse-geocode`** | Returns **transit stops with ids that work directly** with its stop-times and trip endpoints. This fixes the id mismatch. Non-commercial terms. |
| **VBB `/locations?query=`** (already used) | Use it for stop search inside the VBB region and Photon only for addresses. This removes the fuzzy name-to-id hop. |
| **Nominatim** (OSMF public) | Max 1 request/s, and its policy **forbids autocomplete**. Only suitable for reverse geocoding on pin drop. |
| **Self-hosted Photon** | Same API, your own quota. Use a Germany-only extract to keep it small. |
| **Geoapify / LocationIQ / MapTiler / Stadia** | Commercial geocoders with free tiers and keys, all OSM-based. Pick one as the "paid fallback". |

### 4c. Road routing (car trips only)

| Option | Notes |
|---|---|
| **FOSSGIS `routing.openstreetmap.de`** (OSRM and Valhalla) | Public, best effort, light use only. Same caveats as the OSRM demo. |
| **openrouteservice** | Free key with a daily quota *(verify current limits)*. Has car, bike and walking profiles. |
| **GraphHopper Directions API** | Free tier with a key, then paid. |
| **Don't fetch it repeatedly** | The route is only drawn once at trip start, so cache it for the whole trip and never re-request it. |

## 4d. What's implemented (Dec 2026)

Observed on 2026-12-09: `v6.vbb.transport.rest` accepted connections but **every data endpoint timed out** (its upstream HAFAS was down). `photon.komoot.io` returned **HTTP 403** to React Native's default `okhttp/x.y` user agent.

- **Transit fallback:** `transitGet()` in `src/services/dbApi.ts` tries **VBB, then BVG** (`v6.bvg.transport.rest`). Both run hafas-rest-api v6 with the same response format, and Berlin stop ids match (`900100003` = Alexanderplatz on both). A provider that times out, fails at the network level or returns 5xx/429 is skipped for 5 minutes. A 4xx also falls through, because a trip id from one provider may be unknown to the other. The trip screen shows which provider answered ("Live from BVG: +2 min Delay").
- **Measured during the outage:** the first request waits for VBB's 8 s timeout, then later requests go straight to BVG in about 120–180 ms. Alexanderplatz had live delay data on 17 of 17 arrivals, and 38 of 39 stopovers on a trip had real-time times.
- **User agent:** every request sends `User-Agent: Naptrip/1.0.0 (Android)`, which fixes the Photon 403. No contact URL is included yet; the maintainer decides whether to add one (Transitous requires it).
- **Stop lookup by name** now asks for stops only (`results=1&stops=true&addresses=false&poi=false`). The old `limit=1` isn't a hafas-rest-api parameter and was ignored.
- **Coverage limit:** BVG mainly covers Berlin. Outside Berlin, during a VBB outage, the app falls back to GPS-only.
- **Not done yet:** Transitous as a third provider. It uses different ids and a different API (MOTIS), so it needs an adapter. Its usage policy also requires a `User-Agent` with contact details and visible attribution.

### Phase 4 additions (Dec 2026)
- Car routes fall back from `router.project-osrm.org` to FOSSGIS (`routing.openstreetmap.de/routed-car`). Same OSRM API; identical routes in testing.
- Search falls back from Photon to the transit API's `/locations` (stops, addresses, POIs). It mainly covers Berlin/Brandenburg. BVG returns some address names double-encoded ("TorstraÃŸe"); `fixMojibake` repairs them.
- Responses are cached per endpoint. A provider is skipped after one timeout or two 5xx/429 (60 s, doubling to 10 min). Requests are rate-limited to 60/min per provider.

## 5. Recommendation

1. **Fix the bugs in §2 first** (id mismatch, `null` delay treated as on time, real-time stopovers, faster polling near the end). Most of the real-time value is already in the VBB data and is being lost.
2. **Add the provider abstraction and caching** (plan Phase 4) so a provider can be swapped without touching the UI.
3. **Primary and fallback chain** (assuming the project stays open-source and non-commercial):
   - Transit: **VBB** (inside Berlin/Brandenburg), then **Transitous**, then **GPS-only mode**.
   - Geocoding: **Photon** for addresses plus **VBB `/locations`** for stops, then **Transitous geocode**, then a "Dropped pin" with coordinates.
   - Road route: **OSRM demo**, then **FOSSGIS Valhalla**, then a straight dashed line (already implemented).
   - Train geometry: **VBB `/trips/:id?polyline=true`**, then Transitous trip legs, then dots between stops.
4. **If the app ever becomes commercial:** Transitous and the public demo servers are off the table. Budget for self-hosting (MOTIS, Photon and OSRM on one small VPS covers Berlin/Germany) or for HERE plus a commercial geocoder.
5. **The alarm must never depend on any of these APIs.** GPS, the OS geofence and locally scheduled backups are what wake the user. Network data only improves accuracy and the UI.

## Sources
- VBB transport.rest v6 docs: https://v6.vbb.transport.rest/ and https://v6.vbb.transport.rest/api.html
- vbb-rest README (history of the IP block): https://raw.githubusercontent.com/derhuerst/vbb-rest/6/README.md
- DB transport.rest status (DB HAFAS shut down): https://v6.db.transport.rest
- db-vendo-client (DB's replacement client, stricter limits): https://www.npmjs.com/package/db-vendo-client
- Transitous API and usage policy: https://transitous.org/api/ and https://transitous.org
- MOTIS project: https://github.com/motis-project/motis
- Photon README (public instance fair use): https://raw.githubusercontent.com/komoot/photon/master/README.md
- OSRM API usage policy: https://github.com/Project-OSRM/osrm-backend/wiki/API%20Usage%20Policy
- OSRM heavy-usage discussion: https://community.openstreetmap.org/t/osrm-route-api-rate-limit/114082
- FOSSGIS routing server: https://routing.openstreetmap.de/about.html
- Nominatim usage policy: https://operations.osmfoundation.org/policies/nominatim/
- openrouteservice terms: https://openrouteservice.org/?p=940
