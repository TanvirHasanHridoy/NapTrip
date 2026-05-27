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

// Route all transit requests to the fast and highly stable VBB HAFAS API
const VBB_BASE_URL = 'https://v6.vbb.transport.rest';
// Route global address/autocomplete requests to the Photon OSM API
const PHOTON_BASE_URL = 'https://photon.komoot.io/api';

export const dbApi = {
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
      const response = await fetch(`${VBB_BASE_URL}/locations?query=${encodeURIComponent(name)}&limit=1`);
      if (response.ok) {
        const data = await response.json();
        const locations = Array.isArray(data) ? data : Object.values(data);
        if (locations.length > 0 && locations[0].id) {
          return locations[0].id;
        }
      }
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

    try {
      // Fetch autocomplete results with location bias prioritized
      const response = await fetch(`${PHOTON_BASE_URL}/?q=${encodeURIComponent(query)}&limit=8&lang=en${locationBias}`);
      if (!response.ok) throw new Error(`HTTP error! status: ${response.status}`);
      
      const data = await response.json();
      return dbApi.parseStations(data);
    } catch (error) {
      console.error('OSM/Photon search failed:', error);
      return [];
    }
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
      const response = await fetch(`${VBB_BASE_URL}/stops/${cleanId}/arrivals?duration=${durationMinutes}&results=15`);
      if (!response.ok) throw new Error(`HTTP error! status: ${response.status}`);
      
      const data = await response.json();
      return dbApi.parseArrivals(data);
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

  async reverseGeocode(latitude: number, longitude: number): Promise<DBStation | null> {
    try {
      const response = await fetch(`${PHOTON_BASE_URL.replace('/api', '')}/reverse?lat=${latitude}&lon=${longitude}`);
      if (!response.ok) throw new Error(`HTTP error! status: ${response.status}`);
      const data = await response.json();
      const stations = dbApi.parseStations(data);
      if (stations.length > 0) {
        return stations[0];
      }
    } catch (error) {
      console.error('OSM/Photon reverse geocoding failed:', error);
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
