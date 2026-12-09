export interface DBStation {
  id: string;
  name: string;
  location: {
    latitude: number;
    longitude: number;
  };
  category: 'transit' | 'address' | 'poi';
  subAddress: string;
}

export interface DBArrival {
  tripId: string;
  line: {
    name: string;
    product: string;
  };
  when: string | null;         // Real-time arrival ISO string
  plannedWhen: string;        // Scheduled arrival ISO string
  delay: number | null;       // Delay in seconds
  provenance: string | null;  // Origin
}

/** A single stop/station in a HAFAS trip's stopover sequence */
export interface DBTripStop {
  stationId: string;
  name: string;
  /** Planned arrival at this stop (ISO string), null for origin */
  plannedArrival: string | null;
  /** Planned departure at this stop (ISO string), null for terminus */
  plannedDeparture: string | null;
  /** Real-time arrival (ISO string) when the operator provides live data */
  arrival: string | null;
  /** Real-time departure (ISO string) when the operator provides live data */
  departure: string | null;
  /** Stop sequence index from the HAFAS response */
  sequence: number;
  location?: {
    latitude: number;
    longitude: number;
  };
}

export interface DBNearbyStop {
  id: string;
  name: string;
  location: {
    latitude: number;
    longitude: number;
  };
  distance: number;
}

export interface DBDeparture {
  tripId: string;
  line: {
    name: string;
    product: string;
  };
  when: string | null;         // Real-time departure ISO string
  plannedWhen: string;        // Scheduled departure ISO string
  delay: number | null;       // Delay in seconds
  direction: string;          // Destination / Direction of train
  platform: string | null;    // Platform / Track
}

import { getJson } from './net/http';
import { cached, roundCoord } from './net/cache';
import { ProviderPool, Provider } from './net/providerPool';

/*
 * Provider layer (task 4.1). Each kind of data has an ordered list of providers
 * behind a ProviderPool (rate limit, circuit breaker, fallback, retries; task 4.2).
 * Adding a fallback = adding an entry here, as long as it speaks the same API.
 */

/** hafas-rest-api v6 instances: same responses and the same 9-digit Berlin stop ids */
export type TransitProvider = Provider;
const TRANSIT_PROVIDERS: TransitProvider[] = [
  { id: 'vbb', name: 'VBB', baseUrl: 'https://v6.vbb.transport.rest' },
  { id: 'bvg', name: 'BVG', baseUrl: 'https://v6.bvg.transport.rest' },
];

/** OSRM HTTP API instances (car routes) */
export type RoutingProvider = Provider;
const ROUTING_PROVIDERS: RoutingProvider[] = [
  { id: 'osrm-demo', name: 'OSRM', baseUrl: 'https://router.project-osrm.org' },
  { id: 'fossgis', name: 'FOSSGIS OSRM', baseUrl: 'https://routing.openstreetmap.de/routed-car' },
];

/** Photon instances (search and reverse geocoding). The transit API's /locations is the search fallback. */
export type GeocodingProvider = Provider;
const GEOCODING_PROVIDERS: GeocodingProvider[] = [
  { id: 'photon', name: 'Photon', baseUrl: 'https://photon.komoot.io' },
];

// transport.rest allows 100 req/min (burst 200); stay well below
const transitPool = new ProviderPool('transit', TRANSIT_PROVIDERS, { maxPerMinute: 60 });
const routingPool = new ProviderPool('routing', ROUTING_PROVIDERS, { maxPerMinute: 30 });
const geocodingPool = new ProviderPool('geocoding', GEOCODING_PROVIDERS, { maxPerMinute: 60, failureThreshold: 3 });

const MIN = 60 * 1000;
const HOUR = 60 * MIN;
/** Cache lifetimes per endpoint (task 4.2) */
const TTL = {
  stopIdByName: { ttlMs: 24 * HOUR, persist: true, staleIfErrorMs: 30 * 24 * HOUR },
  arrivals: { ttlMs: 30 * 1000 },
  departures: { ttlMs: 30 * 1000 },
  tripStops: { ttlMs: 20 * 1000 },
  tripPolyline: { ttlMs: 6 * HOUR, staleIfErrorMs: 12 * HOUR },
  nearbyStops: { ttlMs: 2 * MIN, staleIfErrorMs: 30 * MIN },
  search: { ttlMs: 10 * MIN, staleIfErrorMs: HOUR },
  carRoute: { ttlMs: 15 * MIN, staleIfErrorMs: 2 * HOUR },
  reverse: { ttlMs: HOUR, persist: true, staleIfErrorMs: 30 * 24 * HOUR },
};

/** GET a transit API path from the first healthy provider. */
function transitGet(path: string): Promise<any> {
  return transitPool.run((p) => getJson(`${p.baseUrl}${path}`, p.name));
}

/** Time of the last successful transit response (epoch ms), for "live data N min ago" */
let lastTransitSuccessAt: number | null = null;
async function transitGetTracked(path: string): Promise<any> {
  const data = await transitGet(path);
  lastTransitSuccessAt = Date.now();
  return data;
}

/**
 * BVG sends some address names double-encoded ("TorstraÃŸe" for "Torstraße").
 * Re-decode strings that look like UTF-8 bytes read as Latin-1.
 */
export function fixMojibake(text: string): string {
  if (!/[ÃÂ]/.test(text)) return text;
  const bytes: number[] = [];
  for (const ch of text) {
    const code = ch.charCodeAt(0);
    // Map the Windows-1252 specials back to their byte values
    const cp1252: Record<number, number> = { 0x0178: 0x9f, 0x0152: 0x8c, 0x0153: 0x9c, 0x0160: 0x8a, 0x0161: 0x9a, 0x017d: 0x8e, 0x017e: 0x9e, 0x2013: 0x96, 0x2014: 0x97, 0x2018: 0x91, 0x2019: 0x92, 0x201c: 0x93, 0x201d: 0x94, 0x2026: 0x85, 0x20ac: 0x80 };
    const b = code <= 0xff ? code : cp1252[code];
    if (b === undefined) return text;
    bytes.push(b);
  }
  let out = '';
  for (let i = 0; i < bytes.length; ) {
    const b = bytes[i];
    let cp: number;
    let n: number;
    if (b < 0x80) { cp = b; n = 1; }
    else if (b >> 5 === 0x6) { cp = b & 0x1f; n = 2; }
    else if (b >> 4 === 0xe) { cp = b & 0x0f; n = 3; }
    else if (b >> 3 === 0x1e) { cp = b & 0x07; n = 4; }
    else return text;
    for (let k = 1; k < n; k++) {
      const c = bytes[i + k];
      if (c === undefined || c >> 6 !== 0x2) return text;
      cp = (cp << 6) | (c & 0x3f);
    }
    out += String.fromCodePoint(cp);
    i += n;
  }
  return out;
}

export const dbApi = {
  /** Name of the transit provider that answered most recently (e.g. "VBB", "BVG"). */
  getLastTransitProviderName(): string | null {
    return transitPool.lastProvider?.name ?? null;
  },

  /** Epoch ms of the last successful transit response, or null */
  getLastTransitSuccessAt(): number | null {
    return lastTransitSuccessAt;
  },

  /**
   * Sanitizes a station ID, converting Deutschland-wide Halt Identifier (DHID) 
   * format (e.g. "de:11000:900003201::9") to a clean numeric HAFAS ID.
   */
  sanitizeStationId(id: string): string {
    if (id && id.includes(':')) {
      const parts = id.split(':');
      const numericParts = parts.filter(p => /^\d+$/.test(p));
      if (numericParts.length > 0) {
        // Return the longest numeric part (e.g., "900003201" vs "11000")
        return numericParts.reduce((longest, current) => current.length > longest.length ? current : longest, '');
      }
    }
    return id;
  },

  /**
   * Resolves a named station using VBB to find its official HAFAS ID for arrival retrieval.
   */
  async resolveHafasIdByName(name: string): Promise<string | null> {
    try {
      // Only stops: an address or POI match has no departures/arrivals
      return await cached(`stopId:${name.trim().toLowerCase()}`, TTL.stopIdByName, async () => {
        const data = await transitGet(
          `/locations?query=${encodeURIComponent(name)}&results=1&stops=true&addresses=false&poi=false`
        );
        const locations: any[] = Array.isArray(data) ? data : Object.values(data);
        return locations.length > 0 && locations[0].id ? String(locations[0].id) : null;
      });
    } catch (error) {
      console.warn('Failed to resolve HAFAS ID by name:', error);
    }
    return null;
  },

  async searchStations(query: string, userCoords?: { latitude: number; longitude: number } | null): Promise<DBStation[]> {
    if (!query || query.trim().length < 3) return [];

    let locationBias = '';
    if (userCoords) {
      locationBias = `&lat=${userCoords.latitude}&lon=${userCoords.longitude}`;
    }

    const biasKey = userCoords ? `${roundCoord(userCoords.latitude, 2)},${roundCoord(userCoords.longitude, 2)}` : '';
    const key = `search:${query.trim().toLowerCase()}:${biasKey}`;
    try {
      return await cached(key, TTL.search, async () => {
        try {
          const data = await geocodingPool.run((p) =>
            getJson(`${p.baseUrl}/api/?q=${encodeURIComponent(query)}&limit=8&lang=en${locationBias}`, p.name)
          );
          return dbApi.parseStations(data);
        } catch (photonError) {
          // Fallback: the transit API's own search (stops, addresses, POIs; mainly Berlin/Brandenburg)
          console.warn('[dbApi] Photon search failed, using transit search:', (photonError as Error)?.message);
          const data = await transitGet(
            `/locations?query=${encodeURIComponent(query)}&results=8&stops=true&addresses=true&poi=true`
          );
          return dbApi.parseTransitLocations(data);
        }
      });
    } catch (error) {
      console.warn('[dbApi] Search failed:', (error as Error)?.message ?? error);
      return [];
    }
  },

  /** Maps transit-API /locations results to DBStation (search fallback) */
  parseTransitLocations(data: any): DBStation[] {
    const list: any[] = Array.isArray(data) ? data : [];
    return list
      .map((item): DBStation | null => {
        const loc = item.location ?? item;
        if (typeof loc?.latitude !== 'number' || typeof loc?.longitude !== 'number') return null;
        const isStop = item.type === 'stop' || item.type === 'station';
        const name = fixMojibake(item.name ?? item.address ?? 'Unknown Location');
        return {
          id: isStop ? String(item.id) : `transit_${item.id ?? `${loc.latitude},${loc.longitude}`}`,
          name,
          location: { latitude: loc.latitude, longitude: loc.longitude },
          category: isStop ? 'transit' : item.poi ? 'poi' : 'address',
          subAddress: isStop ? 'Public transport stop' : fixMojibake(item.address ?? name),
        };
      })
      .filter((s): s is DBStation => s !== null);
  },

  parseStations(data: any): DBStation[] {
    const features = data.features || [];
    if (!Array.isArray(features)) return [];

    const seen = new Set<string>();
    const stations: DBStation[] = [];

    for (const feature of features) {
      const props = feature.properties || {};
      const geom = feature.geometry || {};
      
      if (geom.type === 'Point' && Array.isArray(geom.coordinates) && geom.coordinates.length >= 2) {
        // NOTE: GeoJSON coordinates are [longitude, latitude]!
        const longitude = geom.coordinates[0];
        const latitude = geom.coordinates[1];
        
        // Generate a deterministic unique ID using OSM metadata
        const cleanId = props.osm_id ? `${props.osm_type || 'W'}_${props.osm_id}` : Math.random().toString();
        
        if (!seen.has(cleanId)) {
          seen.add(cleanId);
          
          // Determine the display name (fall back to street name if no POI name)
          const name = props.name || props.street || 'Unknown Location';
          
          // Classify the category to render UI icons
          let category: 'transit' | 'address' | 'poi' = 'poi';
          const osmKey = props.osm_key || '';
          const osmVal = props.osm_value || '';
          
          if (
            osmKey === 'railway' || 
            osmVal === 'station' || 
            osmVal === 'bus_stop' || 
            osmVal === 'bus_station' || 
            osmVal === 'tram_stop' || 
            osmVal === 'subway'
          ) {
            category = 'transit';
          } else if (props.housenumber || osmKey === 'highway' || osmKey === 'place') {
            category = 'address';
          }

          // Build a descriptive, pretty sub-address
          const addressParts: string[] = [];
          if (props.street) {
            addressParts.push(props.street + (props.housenumber ? ` ${props.housenumber}` : ''));
          }
          if (props.postcode || props.city) {
            addressParts.push((props.postcode ? `${props.postcode} ` : '') + (props.city || ''));
          }
          if (props.country) {
            addressParts.push(props.country);
          }
          const subAddress = addressParts.join(', ') || 'No address details available';

          stations.push({
            id: cleanId,
            name,
            location: {
              latitude,
              longitude,
            },
            category,
            subAddress,
          });
        }
      }
    }
    return stations;
  },

  /**
   * Fetch real-time arrivals for a resolved station HAFAS ID.
   */
  async getStationArrivals(stationId: string, durationMinutes = 90): Promise<DBArrival[]> {
    if (!stationId) return [];

    const cleanId = dbApi.sanitizeStationId(stationId);

    try {
      return await cached(`arrivals:${cleanId}:${durationMinutes}`, TTL.arrivals, async () =>
        dbApi.parseArrivals(await transitGetTracked(`/stops/${cleanId}/arrivals?duration=${durationMinutes}&results=15`))
      );
    } catch (error) {
      console.error(`Arrivals endpoint failed for station ${stationId}:`, error);
      return [];
    }
  },

  parseArrivals(data: any): DBArrival[] {
    const arrivalsList = data.arrivals || data || [];
    if (!Array.isArray(arrivalsList)) return [];

    return arrivalsList.map((item: any) => ({
      tripId: item.tripId || '',
      line: {
        name: item.line?.name || 'Train',
        product: item.line?.product || 'unknown',
      },
      when: item.when || null,
      plannedWhen: item.plannedWhen || item.when || '',
      delay: typeof item.delay === 'number' ? item.delay : null,
      provenance: item.provenance || '',
    }));
  },

  /**
   * Fetches the full ordered stop sequence for a HAFAS trip.
   * Uses VBB /trips/{tripId}?stopovers=true endpoint.
   * Returns an empty array if the tripId is unavailable or the request fails.
   */
  async getTripStops(tripId: string): Promise<DBTripStop[]> {
    if (!tripId) return [];
    try {
      const data = await cached(`tripStops:${tripId}`, TTL.tripStops, () =>
        transitGetTracked(`/trips/${encodeURIComponent(tripId)}?stopovers=true`)
      );

      // VBB returns { trip: { stopovers: [...] } }
      const stopovers: any[] = data?.trip?.stopovers ?? data?.stopovers ?? [];
      if (!Array.isArray(stopovers)) return [];

      return stopovers.map((s: any, idx: number) => ({
        stationId: s.stop?.id ?? s.station?.id ?? '',
        name: s.stop?.name ?? s.station?.name ?? 'Unknown',
        plannedArrival: s.plannedArrival ?? null,
        plannedDeparture: s.plannedDeparture ?? null,
        arrival: s.arrival ?? null,
        departure: s.departure ?? null,
        sequence: idx,
        location: s.stop?.location
          ? { latitude: s.stop.location.latitude, longitude: s.stop.location.longitude }
          : undefined,
      }));
    } catch (error) {
      console.warn('[dbApi] getTripStops failed — falling back gracefully:', error);
      return [];
    }
  },

  /**
   * Real track geometry of a transit trip (task 3.6), cut off at the destination stop.
   * The API returns a GeoJSON FeatureCollection of Points; points that are stops carry
   * the stop id in `properties.id`. Returns [] if unavailable.
   */
  async getTripPolyline(
    tripId: string,
    destination: { stopId?: string | null; latitude: number; longitude: number },
  ): Promise<Array<{ latitude: number; longitude: number }>> {
    if (!tripId) return [];
    try {
      const data = await cached(`tripPolyline:${tripId}`, TTL.tripPolyline, () =>
        transitGet(`/trips/${encodeURIComponent(tripId)}?polyline=true&stopovers=false&remarks=false`)
      );
      const features: any[] = (data?.trip ?? data)?.polyline?.features ?? [];
      const points: Array<{ latitude: number; longitude: number; stopId: string | null }> = features
        .filter((f) => f?.geometry?.type === 'Point' && Array.isArray(f.geometry.coordinates))
        .map((f) => ({
          longitude: f.geometry.coordinates[0],
          latitude: f.geometry.coordinates[1],
          stopId: f.properties?.id ? dbApi.sanitizeStationId(String(f.properties.id)) : null,
        }));
      if (points.length < 2) return [];

      // Cut at the destination stop (by id), else at the point nearest to it
      const wanted = destination.stopId ? dbApi.sanitizeStationId(destination.stopId) : null;
      // Last match: on circle lines the stop can appear twice, and the later one is the destination
      let endIndex = -1;
      if (wanted) for (let i = points.length - 1; i >= 0 && endIndex === -1; i--) if (points[i].stopId === wanted) endIndex = i;
      if (endIndex === -1) {
        let best = Infinity;
        points.forEach((p, i) => {
          const d = (p.latitude - destination.latitude) ** 2 + (p.longitude - destination.longitude) ** 2;
          if (d < best) {
            best = d;
            endIndex = i;
          }
        });
      }
      return points.slice(0, endIndex + 1).map(({ latitude, longitude }) => ({ latitude, longitude }));
    } catch (error) {
      console.warn('[dbApi] getTripPolyline failed:', error);
      return [];
    }
  },

  async getNearbyStops(latitude: number, longitude: number, distance = 1000, results = 15): Promise<DBNearbyStop[]> {
    try {
      // Keyed on ~100 m cells, so small GPS movements reuse the result
      const data = await cached(
        `nearby:${roundCoord(latitude)},${roundCoord(longitude)}:${distance}:${results}`,
        TTL.nearbyStops,
        () => transitGet(
          `/locations/nearby?latitude=${roundCoord(latitude)}&longitude=${roundCoord(longitude)}&distance=${distance}&results=${results}`
        ),
      );
      const list = Array.isArray(data) ? data : [];
      return list
        .filter((item: any) => item.type === 'stop' || item.type === 'station')
        .map((item: any) => ({
          id: item.id || '',
          name: item.name || '',
          location: {
            latitude: item.location?.latitude || 0,
            longitude: item.location?.longitude || 0,
          },
          distance: typeof item.distance === 'number' ? item.distance : 0,
        }));
    } catch (error) {
      console.error('[dbApi] getNearbyStops failed:', error);
      return [];
    }
  },

  async getStationDepartures(stationId: string, durationMinutes = 90, results = 15): Promise<DBDeparture[]> {
    if (!stationId) return [];
    const cleanId = dbApi.sanitizeStationId(stationId);
    try {
      const data = await cached(`departures:${cleanId}:${durationMinutes}:${results}`, TTL.departures, () =>
        transitGetTracked(`/stops/${cleanId}/departures?duration=${durationMinutes}&results=${results}`)
      );
      const departuresList = data.departures || data || [];
      if (!Array.isArray(departuresList)) return [];

      return departuresList.map((item: any) => ({
        tripId: item.tripId || '',
        line: {
          name: item.line?.name || 'Train',
          product: item.line?.product || 'unknown',
        },
        when: item.when || null,
        plannedWhen: item.plannedWhen || item.when || '',
        delay: typeof item.delay === 'number' ? item.delay : null,
        direction: item.direction || 'Unknown Direction',
        platform: item.platform || null,
      }));
    } catch (error) {
      console.error(`[dbApi] getStationDepartures failed for ${stationId}:`, error);
      return [];
    }
  },

  async getCarRoute(
    startLat: number,
    startLon: number,
    endLat: number,
    endLon: number
  ): Promise<Array<{ latitude: number; longitude: number }>> {
    const a = `${roundCoord(startLon)},${roundCoord(startLat)}`;
    const b = `${roundCoord(endLon, 5)},${roundCoord(endLat, 5)}`;
    try {
      return await cached(`carRoute:${a};${b}`, TTL.carRoute, async () => {
        const data = await routingPool.run((p) =>
          getJson(`${p.baseUrl}/route/v1/driving/${a};${b}?overview=full&geometries=geojson`, p.name)
        );
        const coords = data?.routes?.[0]?.geometry?.coordinates;
        return Array.isArray(coords) ? coords.map((c: any) => ({ latitude: c[1], longitude: c[0] })) : [];
      });
    } catch (e) {
      console.warn('[dbApi] Failed to fetch OSRM driving route:', e);
    }
    return [];
  },

  async reverseGeocode(latitude: number, longitude: number): Promise<DBStation | null> {
    try {
      const found = await cached(`reverse:${roundCoord(latitude, 4)},${roundCoord(longitude, 4)}`, TTL.reverse, async () => {
        const data = await geocodingPool.run((p) =>
          getJson(`${p.baseUrl}/reverse?lat=${latitude}&lon=${longitude}`, p.name)
        );
        return dbApi.parseStations(data)[0] ?? null;
      });
      if (found) return { ...found, location: { latitude, longitude } };
    } catch (error) {
      console.warn('[dbApi] Reverse geocoding failed:', (error as Error)?.message ?? error);
    }
    // Fallback: Return a generic "Dropped Pin" station if geocoding fails or is offline
    return {
      id: `custom_${latitude.toFixed(6)}_${longitude.toFixed(6)}`,
      name: 'Dropped Pin',
      location: { latitude, longitude },
      category: 'poi',
      subAddress: `${latitude.toFixed(6)}, ${longitude.toFixed(6)}`,
    };
  },
};
