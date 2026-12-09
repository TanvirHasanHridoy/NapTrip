import React, { useEffect, useState, useRef } from 'react';
import {
  PanResponder,
  StyleSheet,
  Text,
  View,
  TouchableOpacity,
  SafeAreaView,
  StatusBar,
  ActivityIndicator,
  Platform,
  ScrollView,
  KeyboardAvoidingView,
  Keyboard,
  Alert,
  Share,
  AppState,
} from 'react-native';
import MapView, { Marker, Circle, Polyline } from 'react-native-maps';
import { Ionicons } from '@expo/vector-icons';
import * as Location from 'expo-location';
import AsyncStorage from '@react-native-async-storage/async-storage';

import { useTheme, ThemeProvider } from './src/theme/ThemeContext';
import { AlarmEngine, TripState, SLEEP_SOUND_OPTIONS, TripTrigger, DEFAULT_TRIGGER, describeTrigger } from './src/services/alarmEngine';
import { commutes, Commute, lineMatches } from './src/services/commutes';
import { TriggerPicker } from './src/components/TriggerPicker';
import { HistoryModal } from './src/components/HistoryModal';
import { useIsOnline } from './src/services/net/network';
import { dbApi, DBStation, DBArrival, DBNearbyStop, DBDeparture } from './src/services/dbApi';
import { StationSearch } from './src/components/StationSearch';
import { AlarmOverlay } from './src/components/AlarmOverlay';
import { SettingsModal } from './src/components/SettingsModal';
import { JourneyProgressBar } from './src/components/JourneyProgressBar';
import { OnboardingModal } from './src/components/OnboardingModal';
import { ReadinessSheet } from './src/components/ReadinessSheet';
import { SleepScreen } from './src/components/SleepScreen';
import { alarmNotification } from './src/services/alarmNotification';

const RADIUS_STORAGE_KEY = 'naptrip_wake_radius';
const TRIGGER_STORAGE_KEY = 'naptrip_wake_trigger';
/** " · 6 min ago" when live data is older than 2 minutes */
function liveAgeSuffix(at: number | null): string {
  if (!at) return '';
  const min = Math.floor((Date.now() - at) / 60000);
  return min >= 2 ? ` · ${min} min ago` : '';
}

const RADIUS_MIN = 300;
const RADIUS_MAX = 10000;
/** Typical speeds used for the "≈ N min before arrival" hint (m/s) */
const TYPICAL_SPEED_TRANSIT_MPS = 11; // ~40 km/h average incl. stops
const TYPICAL_SPEED_ROAD_MPS = 14;    // ~50 km/h


function MainApp() {
  const { colors, isDark, glassmorphism, glowShadow } = useTheme();
  const styles = getStyles(colors, isDark, glassmorphism, glowShadow);
  const [tripState, setTripState] = useState<TripState>(AlarmEngine.getState());
  // Connectivity and foreground state (task 4.3 / 4.2: no polling in the background)
  const isOnline = useIsOnline();
  const [appActive, setAppActive] = useState(AppState.currentState === 'active');
  useEffect(() => {
    const sub = AppState.addEventListener('change', (s) => setAppActive(s === 'active'));
    return () => sub.remove();
  }, []);
  // Re-render once a minute so "live data N min ago" stays current
  const [, setClockTick] = useState(0);
  useEffect(() => {
    if (!tripState.isTripRunning) return;
    const t = setInterval(() => setClockTick((n) => n + 1), 60 * 1000);
    return () => clearInterval(t);
  }, [tripState.isTripRunning]);
  const [currentLocation, setCurrentLocation] = useState<Location.LocationObject | null>(null);
  /** Tracks the software keyboard height on Android for manual bottom-card lift */
  const [keyboardHeight, setKeyboardHeight] = useState(0);

  // Selection workflow states
  const [selectedStation, setSelectedStation] = useState<DBStation | null>(null);
  const [upcomingArrivals, setUpcomingArrivals] = useState<DBArrival[]>([]);
  const [loadingArrivals, setLoadingArrivals] = useState(false);
  const [selectedArrival, setSelectedArrival] = useState<DBArrival | null>(null);
  /** VBB stop id resolved for the selected destination (Photon ids don't work with VBB) */
  const [resolvedStopId, setResolvedStopId] = useState<string | null>(null);
  /** Id of the station whose arrivals finished loading (for one-tap commutes) */
  const [arrivalsLoadedFor, setArrivalsLoadedFor] = useState<string | null>(null);
  /** Pre-trip readiness checklist */
  const [showReadiness, setShowReadiness] = useState(false);
  /** Dimmed full-screen "sleep screen" during a trip */
  const [showSleepScreen, setShowSleepScreen] = useState(false);

  /** Bottom panel collapsed to a one-line summary so the map is visible */
  const [sheetCollapsed, setSheetCollapsed] = useState(false);
  const sheetPan = useRef(
    PanResponder.create({
      onMoveShouldSetPanResponder: (_, g) => Math.abs(g.dy) > 8 && Math.abs(g.dy) > Math.abs(g.dx),
      onPanResponderRelease: (_, g) => {
        if (g.dy > 30) setSheetCollapsed(true);
        else if (g.dy < -30) setSheetCollapsed(false);
      },
    })
  ).current;

  // Interactive map pin-drop and POI click states
  const [tempMapPin, setTempMapPin] = useState<DBStation | null>(null);
  const [resolvingMapPin, setResolvingMapPin] = useState(false);

  // Nearby stops & Departures states
  const [nearbyStops, setNearbyStops] = useState<DBNearbyStop[]>([]);
  const [selectedDeparturesStop, setSelectedDeparturesStop] = useState<DBNearbyStop | null>(null);
  const [departuresList, setDeparturesList] = useState<DBDeparture[]>([]);
  const [loadingDepartures, setLoadingDepartures] = useState(false);
  const [idleTab, setIdleTab] = useState<'search' | 'departures'>('search');
  const [departuresError, setDeparturesError] = useState<string | null>(null);

  // Map reference and smooth re-center handler
  const mapRef = useRef<MapView | null>(null);
  /** Latest location without re-running effects that read it */
  const currentLocationRef = useRef<Location.LocationObject | null>(null);
  currentLocationRef.current = currentLocation;
  /** The map auto-centres on the user only once; after that the user is free to pan */
  const hasCenteredOnUser = useRef(false);
  // Suppress the map onPress that fires alongside onPoiClick / onLongPress on Android
  const suppressNextMapPress = useRef(false);

  /** Frames both the user and the destination (used while a trip runs). */
  const fitTripOnMap = () => {
    const dest = AlarmEngine.getState().destination;
    const here = AlarmEngine.getState().currentCoords ?? currentLocationRef.current?.coords;
    if (!mapRef.current || !dest) return;
    const points = here
      ? [{ latitude: here.latitude, longitude: here.longitude }, dest.location]
      : [dest.location];
    mapRef.current.fitToCoordinates(points, {
      edgePadding: { top: 120, right: 60, bottom: 360, left: 60 },
      animated: true,
    });
  };

  const handleRecenter = () => {
    if (AlarmEngine.getState().isTripRunning) {
      fitTripOnMap();
      return;
    }
    if (currentLocation && mapRef.current) {
      mapRef.current.animateToRegion({
        latitude: currentLocation.coords.latitude,
        longitude: currentLocation.coords.longitude,
        latitudeDelta: 0.015,
        longitudeDelta: 0.015,
      }, 1000);
    } else {
      Alert.alert(
        'GPS Signal Acquiring',
        'Acquiring your current GPS coordinates. Please ensure Location Services are enabled on your device.',
        [{ text: 'OK' }]
      );
    }
  };

  // Settings and Modals
  const [showSettings, setShowSettings] = useState(false);
  const [wakeUpRadius, setWakeUpRadius] = useState(2000); // in meters

  // Remember the last wake-up radius between launches (task 2.3)
  useEffect(() => {
    AsyncStorage.getItem(RADIUS_STORAGE_KEY)
      .then((raw) => {
        const saved = raw ? Number(raw) : NaN;
        if (Number.isFinite(saved) && saved >= RADIUS_MIN && saved <= RADIUS_MAX) setWakeUpRadius(saved);
      })
      .catch(() => {});
  }, []);

  const saveWakeUpRadius = (meters: number) => {
    setWakeUpRadius(meters);
    AsyncStorage.setItem(RADIUS_STORAGE_KEY, String(meters)).catch((e) =>
      console.warn('Failed to save wake-up radius:', e)
    );
  };
  const [lineFilter, setLineFilter] = useState('');

  // What wakes the user (task 3.1), remembered between trips
  const [trigger, setTrigger] = useState<TripTrigger>(DEFAULT_TRIGGER);
  useEffect(() => {
    AsyncStorage.getItem(TRIGGER_STORAGE_KEY)
      .then((raw) => { if (raw) setTrigger({ ...DEFAULT_TRIGGER, ...JSON.parse(raw) }); })
      .catch(() => {});
  }, []);
  const updateTrigger = (t: TripTrigger) => {
    setTrigger(t);
    AsyncStorage.setItem(TRIGGER_STORAGE_KEY, JSON.stringify(t)).catch(() => {});
  };

  // Saved commutes (task 3.4) and trip history (task 3.7)
  const [savedCommutes, setSavedCommutes] = useState<Commute[]>([]);
  const [pendingCommute, setPendingCommute] = useState<Commute | null>(null);
  const [showHistory, setShowHistory] = useState(false);
  useEffect(() => {
    commutes.list().then(setSavedCommutes);
  }, []);

  // Recent Destinations
  const [recentDestinations, setRecentDestinations] = useState<DBStation[]>([]);

  // Load recent destinations from AsyncStorage on mount
  useEffect(() => {
    AsyncStorage.getItem('naptrip_recent_destinations')
      .then((raw) => {
        if (raw) setRecentDestinations(JSON.parse(raw));
      })
      .catch(() => {});
  }, []);

  // Track keyboard visibility on Android to lift the bottom card above the keyboard
  useEffect(() => {
    if (Platform.OS !== 'android') return;
    const showSub = Keyboard.addListener('keyboardDidShow', (e) => {
      setKeyboardHeight(e.endCoordinates.height);
    });
    const hideSub = Keyboard.addListener('keyboardDidHide', () => {
      setKeyboardHeight(0);
    });
    return () => {
      showSub.remove();
      hideSub.remove();
    };
  }, []);

  /** Prepend destination to recents list, deduplicate by id, cap at 5 */
  const saveRecentDestination = async (station: DBStation) => {
    try {
      const updated = [
        station,
        ...recentDestinations.filter((s) => s.id !== station.id),
      ].slice(0, 5);
      setRecentDestinations(updated);
      await AsyncStorage.setItem('naptrip_recent_destinations', JSON.stringify(updated));
    } catch (e) {
      console.warn('Failed to save recent destination:', e);
    }
  };

  // Favourites
  const [favourites, setFavourites] = useState<DBStation[]>([]);

  useEffect(() => {
    AsyncStorage.getItem('naptrip_favourites')
      .then((raw) => { if (raw) setFavourites(JSON.parse(raw)); })
      .catch(() => {});
  }, []);

  const isFavourite = (station: DBStation) => favourites.some((f) => f.id === station.id);

  const toggleFavourite = async (station: DBStation) => {
    let updated: DBStation[];
    if (isFavourite(station)) {
      updated = favourites.filter((f) => f.id !== station.id);
    } else {
      updated = [station, ...favourites];
    }
    setFavourites(updated);
    try {
      await AsyncStorage.setItem('naptrip_favourites', JSON.stringify(updated));
    } catch (e) {
      console.warn('Failed to save favourites:', e);
    }
  };

  // Onboarding: null = loading, false = not done, true = done
  const [hasOnboarded, setHasOnboarded] = useState<boolean | null>(null);

  // Check AsyncStorage for onboarding completion on first mount
  useEffect(() => {
    AsyncStorage.getItem('naptrip_onboarded')
      .then((value) => setHasOnboarded(value === 'true'))
      .catch(() => setHasOnboarded(false));
  }, []);

  // Fetch nearby stops periodically when idle (not running trip)
  // Rounded to ~100 m so every GPS update doesn't restart the polling
  const nearbyLat = currentLocation ? Math.round(currentLocation.coords.latitude * 1000) / 1000 : null;
  const nearbyLon = currentLocation ? Math.round(currentLocation.coords.longitude * 1000) / 1000 : null;
  useEffect(() => {
    if (tripState.isTripRunning || nearbyLat === null || nearbyLon === null || !appActive || !isOnline) return;

    let active = true;
    const fetchStops = async () => {
      try {
        const stops = await dbApi.getNearbyStops(
          nearbyLat,
          nearbyLon,
          1000, // 1km
          10    // max 10 stops
        );
        if (active) {
          setNearbyStops(stops);
          // Auto-detect closest stop if none selected yet
          if (stops.length > 0 && !selectedDeparturesStop) {
            setSelectedDeparturesStop(stops[0]);
          }
        }
      } catch (e) {
        console.warn('[App] Failed to fetch nearby stops:', e);
      }
    };

    fetchStops();
    const timer = setInterval(fetchStops, 2 * 60 * 1000); // stops rarely change; matches the cache TTL

    return () => {
      active = false;
      clearInterval(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tripState.isTripRunning, nearbyLat, nearbyLon, appActive, isOnline]);

  // Fetch departures for selected stop
  const fetchDepartures = async () => {
    if (!selectedDeparturesStop) return;
    setLoadingDepartures(true);
    setDeparturesError(null);
    try {
      const deps = await dbApi.getStationDepartures(selectedDeparturesStop.id, 90, 15);
      setDeparturesList(deps);
    } catch (e) {
      setDeparturesError('Failed to load departures');
      console.warn('[App] Departures fetch error:', e);
    } finally {
      setLoadingDepartures(false);
    }
  };

  useEffect(() => {
    if (!selectedDeparturesStop || tripState.isTripRunning || !appActive || !isOnline) return;

    fetchDepartures();

    // Auto-refresh every 60s
    const timer = setInterval(fetchDepartures, 60000);
    return () => clearInterval(timer);
  }, [selectedDeparturesStop, tripState.isTripRunning, appActive, isOnline]);

  const renderDepartureItem = (dep: DBDeparture, index: number) => {
    let iconName: React.ComponentProps<typeof Ionicons>['name'] = 'train-outline';
    const prod = dep.line.product || '';
    if (prod === 'bus') iconName = 'bus-outline';
    else if (prod === 'subway' || prod === 'tram') iconName = 'subway-outline';

    const plannedMs = new Date(dep.plannedWhen).getTime();
    const actualMs = dep.when ? new Date(dep.when).getTime() : plannedMs;
    const minutesLeft = Math.ceil((actualMs - Date.now()) / 60000);
    const timeDisplay = minutesLeft <= 0 ? 'Now' : `${minutesLeft}m`;

    return (
      <View key={index} style={styles.departureItem}>
        <View style={styles.depLineAndIcon}>
          <Ionicons name={iconName} size={15} color={colors.glowCyan} style={{ marginRight: 6 }} />
          <View style={styles.depLineBadge}>
            <Text style={styles.depLineText}>{dep.line.name}</Text>
          </View>
        </View>

        <View style={{ flex: 1, marginLeft: 10 }}>
          <Text style={styles.depDirection} numberOfLines={1}>{dep.direction}</Text>
          <View style={{ flexDirection: 'row', alignItems: 'center', marginTop: 2 }}>
            {dep.platform && (
              <Text style={styles.depPlatform}>Pl. {dep.platform} • </Text>
            )}
            <Text style={styles.depScheduledTime}>{formatTime(dep.plannedWhen)}</Text>
          </View>
        </View>

        <View style={{ alignItems: 'flex-end' }}>
          <Text style={styles.depCountdown}>{timeDisplay}</Text>
          {dep.delay === null ? (
            <Text style={styles.depPlatform}>Scheduled</Text>
          ) : dep.delay > 0 ? (
            <Text style={styles.depDelayText}>+{Math.round(dep.delay / 60)}m delay</Text>
          ) : (
            <Text style={styles.depOnTime}>On Time</Text>
          )}
        </View>
      </View>
    );
  };

  const handleOnboardingComplete = async () => {
    try {
      await AsyncStorage.setItem('naptrip_onboarded', 'true');
    } catch (e) {
      console.warn('Failed to save onboarding state:', e);
    }
    setHasOnboarded(true);
  };


  // 1. Subscribe to the AlarmEngine singleton state
  useEffect(() => {
    // Safely configure notification channels & request permissions after component mounts
    AlarmEngine.initialize();

    const unsubscribe = AlarmEngine.subscribe((state) => {
      setTripState(state);
    });

    // Restore a trip that was running before the app process was killed,
    // and re-sync the OS background location task with it.
    AlarmEngine.resumeAfterLaunch().catch((e) =>
      console.warn('[App] Failed to resume persisted trip:', e)
    );

    // Notification action buttons (Snooze) pressed while the app is open
    const unsubscribeActions = alarmNotification.onForegroundAction((actionId) => {
      AlarmEngine.handleNotificationAction(actionId);
    });

    return () => {
      unsubscribe();
      unsubscribeActions();
    };
  }, []);

  // 2. Fetch User location for initial map centering and updates (leak-free)
  useEffect(() => {
    let watcher: Location.LocationSubscription | null = null;

    (async () => {
      const { status } = await Location.requestForegroundPermissionsAsync();
      if (status !== 'granted') return;

      const loc = await Location.getCurrentPositionAsync({
        accuracy: Location.Accuracy.Balanced,
      });
      setCurrentLocation(loc);

      // Simple periodic foreground location updates for map tracking
      watcher = await Location.watchPositionAsync(
        {
          accuracy: Location.Accuracy.High,
          distanceInterval: 10,
        },
        (newLoc) => {
          setCurrentLocation(newLoc);
          // Pipe current coordinates + speed to alarm engine if trip is active
          if (AlarmEngine.getState().isTripRunning) {
            AlarmEngine.checkLocation(
              newLoc.coords.latitude,
              newLoc.coords.longitude,
              newLoc.coords.speed,
            );
          }
        }
      );
    })();

    return () => {
      if (watcher) {
        watcher.remove();
      }
    };
  }, []);

  // Expand the panel whenever there's something new to look at
  useEffect(() => {
    if (tempMapPin || resolvingMapPin || selectedStation) setSheetCollapsed(false);
  }, [tempMapPin, resolvingMapPin, selectedStation]);

  // The sleep screen only makes sense during a trip that isn't ringing
  useEffect(() => {
    if (!tripState.isTripRunning || tripState.isAlarmTriggered) setShowSleepScreen(false);
  }, [tripState.isTripRunning, tripState.isAlarmTriggered]);

  // Camera: centre on the user once, when the first GPS fix arrives
  useEffect(() => {
    if (!currentLocation || hasCenteredOnUser.current || !mapRef.current) return;
    if (AlarmEngine.getState().isTripRunning || selectedStation) return;
    hasCenteredOnUser.current = true;
    mapRef.current.animateToRegion({
      latitude: currentLocation.coords.latitude,
      longitude: currentLocation.coords.longitude,
      latitudeDelta: 0.04,
      longitudeDelta: 0.04,
    }, 800);
  }, [currentLocation, selectedStation]);

  // Camera: show a newly selected destination
  useEffect(() => {
    if (!selectedStation || !mapRef.current) return;
    hasCenteredOnUser.current = true;
    mapRef.current.animateToRegion({
      latitude: selectedStation.location.latitude,
      longitude: selectedStation.location.longitude,
      latitudeDelta: 0.04,
      longitudeDelta: 0.04,
    }, 800);
  }, [selectedStation]);

  // Camera: frame user + destination when a trip starts (or is restored)
  useEffect(() => {
    if (!tripState.isTripRunning) return;
    hasCenteredOnUser.current = true;
    const t = setTimeout(fitTripOnMap, 300); // let the map lay out the new markers first
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tripState.isTripRunning, tripState.destination?.id]);

  // 3. Fetch live arrivals once a station is selected
  useEffect(() => {
    if (selectedStation) {
      setLoadingArrivals(true);
      setUpcomingArrivals([]);
      setSelectedArrival(null);
      setResolvedStopId(null);
      setArrivalsLoadedFor(null);
      const stationId = selectedStation.id;

      const isTransitName = (name: string) => {
        const n = name.toLowerCase();
        return (
          n.includes('bahnhof') ||
          n.includes('station') ||
          n.includes('bus') ||
          n.includes('tram') ||
          n.includes('haltestelle') ||
          n.includes('s+') ||
          n.includes('u+') ||
          n.includes('u-bhf') ||
          n.includes('s-bhf')
        );
      };

      // Resolve VBB transit schedules if category is transit OR name matches standard transit keywords
      if (selectedStation.category === 'transit' || isTransitName(selectedStation.name)) {
        dbApi.resolveHafasIdByName(selectedStation.name)
          .then((hafasId) => {
            if (hafasId) {
              setResolvedStopId(hafasId);
              return dbApi.getStationArrivals(hafasId, 120);
            }
            return [];
          })
          .then((arrivals) => {
            setUpcomingArrivals(arrivals);
            setLoadingArrivals(false);
            setArrivalsLoadedFor(stationId);
          })
          .catch((err) => {
            console.warn('Failed to fetch VBB arrivals for selected stop:', err);
            setLoadingArrivals(false);
            setArrivalsLoadedFor(stationId);
          });
      } else {
        setLoadingArrivals(false);
        setArrivalsLoadedFor(stationId);
      }
    }
  }, [selectedStation]);

  // One-tap commute (task 3.4): once arrivals are in, pick the next train on the
  // saved line and go straight to the pre-trip checklist
  useEffect(() => {
    if (!pendingCommute || !selectedStation || selectedStation.id !== pendingCommute.station.id) return;
    if (arrivalsLoadedFor !== selectedStation.id) return;
    if (pendingCommute.lineName) {
      const now = Date.now();
      const next = upcomingArrivals.find(
        (a) => lineMatches(a.line.name, pendingCommute.lineName) &&
          new Date(a.when ?? a.plannedWhen).getTime() > now
      );
      if (next) setSelectedArrival(next);
    }
    setPendingCommute(null);
    setShowReadiness(true);
  }, [pendingCommute, selectedStation, arrivalsLoadedFor, upcomingArrivals]);

  const startCommute = (c: Commute) => {
    setWakeUpRadius(c.radiusMeters);
    updateTrigger(c.trigger);
    setPendingCommute(c);
    setSelectedStation(c.station);
  };

  const saveCurrentAsCommute = async () => {
    if (!selectedStation) return;
    const lineName = selectedArrival?.line.name ?? (lineFilter || null);
    const updated = await commutes.save({
      name: selectedStation.name,
      station: selectedStation,
      lineName,
      trigger,
      radiusMeters: wakeUpRadius,
    });
    setSavedCommutes(updated);
    Alert.alert(
      'Commute saved',
      `${selectedStation.name}${lineName ? ` · ${lineName}` : ''}\nWakes you ${describeTrigger(trigger, wakeUpRadius)}. Start it with one tap from the home screen.`
    );
  };

  const confirmRemoveCommute = (c: Commute) =>
    Alert.alert('Remove commute?', c.name, [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Remove',
        style: 'destructive',
        onPress: async () => setSavedCommutes(await commutes.remove(c.id)),
      },
    ]);


  const handleStartTrip = async () => {
    if (!selectedStation) return;

    try {
      // Determine arrival time
      const arrivalTime = selectedArrival
        ? selectedArrival.plannedWhen
        : new Date(Date.now() + 30 * 60 * 1000).toISOString(); // fallback 30m

      const finalLine = selectedArrival ? selectedArrival.line.name : lineFilter;

      await AlarmEngine.startTrip(
        selectedStation,
        wakeUpRadius,
        finalLine,
        arrivalTime,
        selectedArrival?.tripId, // Pass tripId for stop-sequence lookups
        resolvedStopId,          // VBB stop id for live delay polling
        trigger,
      );

      // Save to recents after a successful trip start
      await saveRecentDestination(selectedStation);
    } catch (err: any) {
      console.warn('Failed to start sleep mode:', err);
      Alert.alert(
        'Permission Required',
        err.message || 'Make sure to grant Location Permissions (set to "Always Allow" in iOS Settings) to enable background sleep alarms.',
        [{ text: 'OK' }]
      );
    }
  };

  const handleStopTrip = () => {
    AlarmEngine.stopTrip();
    setSelectedStation(null);
    setSelectedArrival(null);
  };

  /** Composes and opens a native share sheet with the current ETA */
  const handleShareEta = async () => {
    const destName = tripState.destination?.name || 'my stop';
    const scheduledTime = formatTime(tripState.actualArrivalTime);
    const etaLine = speedEtaLabel !== '--:--'
      ? `Speed ETA: ${speedEtaLabel}`
      : `Scheduled arrival: ${scheduledTime}`;

    // Build distance line using the smarter distance signal
    let distLine = '';
    if (tripState.stopsToDestination !== null) {
      const s = tripState.stopsToDestination;
      distLine = `${s} stop${s === 1 ? '' : 's'} remaining`;
    } else if (tripState.distanceToDestinationMeters !== null) {
      distLine = `${formatDistance(tripState.distanceToDestinationMeters)} remaining`;
    }

    const message = [
      `📍 I'm on my way to ${destName} and using Naptrip to wake me up.`,
      distLine,
      etaLine,
      '',
      '— Sent via Naptrip (Smart Commuter Alarms)',
    ]
      .filter(Boolean)
      .join('\n');

    try {
      await Share.share({ message });
    } catch (e: any) {
      console.warn('Share failed:', e);
    }
  };

  /**
   * Formats the remaining distance for display (km/m).
   * The stopsToDestination display is handled separately via distanceStatValue.
   */
  const formatDistance = (meters: number | null): string => {
    if (meters === null) return 'Calculating...';
    if (meters >= 1000) {
      return `${(meters / 1000).toFixed(1)} km`;
    }
    return `${Math.round(meters)} m`;
  };

  // Helper to slice upcoming route points for active glowing overlay polyline
  const activeRouteSegment = (() => {
    const coords = tripState.currentCoords;
    const points = tripState.routePoints;
    if (!coords || !points || points.length === 0) return null;

    let closestIndex = 0;
    let minDistance = Infinity;

    for (let i = 0; i < points.length; i++) {
      const p = points[i];
      const d = Math.pow(p.latitude - coords.latitude, 2) + Math.pow(p.longitude - coords.longitude, 2);
      if (d < minDistance) {
        minDistance = d;
        closestIndex = i;
      }
    }

    return [coords, ...points.slice(closestIndex)];
  })();

  /**
   * Returns the primary value for the 'Distance Left' stat box.
   * Priority: stops (transit HAFAS) > schedule time > corrected Haversine distance.
   */
  const distanceStatValue = (() => {
    if (tripState.stopsToDestination !== null) {
      const s = tripState.stopsToDestination;
      return s === 0 ? 'Arriving!' : `${s} stop${s === 1 ? '' : 's'}`;
    }
    if (tripState.distanceMethod === 'schedule' && tripState.actualArrivalTime) {
      const msLeft = new Date(tripState.actualArrivalTime).getTime() - Date.now();
      if (msLeft > 0) {
        const minsLeft = Math.ceil(msLeft / 60000);
        return `~${minsLeft} min`;
      }
    }
    return formatDistance(tripState.distanceToDestinationMeters);
  })();

  /** Dynamic label for the distance stat box */
  const distanceStatLabel = (() => {
    if (tripState.stopsToDestination !== null) return 'Stops Left';
    if (tripState.distanceMethod === 'schedule') return 'Est. Time Left';
    return 'Distance Left';
  })();

  /** Ionicon for the auto-detected transport mode shown next to the distance stat */
  const distanceModeIcon: React.ComponentProps<typeof Ionicons>['name'] =
    tripState.transportMode === 'car' ? 'car-outline' : 'train-outline';

  const formatDelay = (seconds: number): string => {
    if (seconds <= 0) return 'On Time';
    const mins = Math.round(seconds / 60);
    return `+${mins} min Delay`;
  };

  const formatTime = (isoString: string | null): string => {
    if (!isoString) return '--:--';
    const date = new Date(isoString);
    return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  };

  /** Journey completion: 0–100 based on starting vs current distance */
  const journeyProgressPercent = (() => {
    const start = tripState.startingDistanceMeters;
    const current = tripState.distanceToDestinationMeters;
    if (!start || start === 0 || current === null) return 0;
    return Math.min(100, Math.max(0, ((start - current) / start) * 100));
  })();

  /** Speed-based ETA: now + (distance / speed) */
  const speedEtaLabel = (() => {
    const speed = tripState.currentSpeedMps;
    const dist = tripState.distanceToDestinationMeters;
    if (!speed || speed < 0.5 || dist === null || dist === 0) return '--:--';
    const etaMs = Date.now() + (dist / speed) * 1000;
    return new Date(etaMs).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  })();

  /** Show walking hint when very close: within 500m OR on the very last stop */
  const showWalkingHint =
    tripState.isTripRunning &&
    (
      (tripState.distanceToDestinationMeters !== null && tripState.distanceToDestinationMeters <= 500) ||
      tripState.stopsToDestination === 1
    ) &&
    !tripState.isAlarmTriggered;

  /** Ending a trip turns the alarm off, so confirm first (task 2.4). */
  const confirmEndTrip = () => {
    Alert.alert(
      'End this trip?',
      `Naptrip will stop watching your trip to ${tripState.destination?.name ?? 'your stop'} and won't wake you.`,
      [
        { text: 'Keep watching', style: 'cancel' },
        { text: 'End trip', style: 'destructive', onPress: handleStopTrip },
      ]
    );
  };

  /** One-line panel shown when the sheet is collapsed (task 2.2). */
  const renderCollapsedSheet = () => {
    if (tripState.isTripRunning) {
      return (
        <View style={styles.collapsedRow}>
          <TouchableOpacity
            style={{ flex: 1 }}
            onPress={() => setSheetCollapsed(false)}
            accessibilityRole="button"
            accessibilityLabel={`${distanceStatLabel}: ${distanceStatValue} to ${tripState.destination?.name}. Expand panel`}
          >
            <Text style={styles.collapsedHeadline}>{distanceStatValue}</Text>
            <Text style={styles.collapsedSub} numberOfLines={1}>
              {distanceStatLabel} · {tripState.destination?.name}
            </Text>
          </TouchableOpacity>
          <TouchableOpacity
            style={styles.collapsedIconBtn}
            onPress={() => setShowSleepScreen(true)}
            accessibilityRole="button"
            accessibilityLabel="Open dim sleep screen"
          >
            <Ionicons name="moon" size={20} color={colors.glowCyan} />
          </TouchableOpacity>
          <TouchableOpacity
            style={[styles.collapsedIconBtn, { borderColor: colors.glowOrange }]}
            onPress={confirmEndTrip}
            accessibilityRole="button"
            accessibilityLabel="End trip"
          >
            <Ionicons name="power" size={20} color={colors.glowOrange} />
          </TouchableOpacity>
        </View>
      );
    }
    return (
      <TouchableOpacity
        style={styles.collapsedRow}
        onPress={() => setSheetCollapsed(false)}
        accessibilityRole="button"
        accessibilityLabel="Expand panel"
      >
        <Ionicons name="search" size={18} color={colors.glowCyan} style={{ marginRight: 10 }} />
        <Text style={styles.collapsedSub}>
          {selectedStation ? selectedStation.name : 'Where should we wake you?'}
        </Text>
      </TouchableOpacity>
    );
  };

  // Center coordinate calculation
  const mapCenter = tripState.isTripRunning && tripState.destination
    ? tripState.destination.location
    : selectedStation
      ? selectedStation.location
      : currentLocation
        ? currentLocation.coords
        : { latitude: 52.520008, longitude: 13.404954 }; // Fallback Berlin Hbf

  return (
    <SafeAreaView style={styles.container}>
      <StatusBar barStyle={isDark ? 'light-content' : 'dark-content'} backgroundColor={colors.background} />

      {/* Map Section */}
      <MapView
        ref={mapRef}
        showsMyLocationButton={false}
        style={styles.map}
        // Uncontrolled map: the camera is moved imperatively (see the effects
        // above), so GPS updates no longer snap it back while the user pans.
        initialRegion={{
          latitude: mapCenter.latitude,
          longitude: mapCenter.longitude,
          latitudeDelta: 0.05,
          longitudeDelta: 0.05,
        }}
        customMapStyle={isDark ? DARK_MAP_STYLE : undefined}
        showsUserLocation
        onLongPress={async (e) => {
          if (tripState.isTripRunning) return; // Disable long-press when a trip is active
          suppressNextMapPress.current = true; // Prevent onPress from clearing the pin
          const coords = e.nativeEvent.coordinate;

          // Set immediately to a generic dropped pin as a placeholder while geocoding
          const placeholderPin: DBStation = {
            id: `temp_${coords.latitude.toFixed(6)}_${coords.longitude.toFixed(6)}`,
            name: 'Resolving address...',
            location: coords,
            category: 'poi',
            subAddress: `${coords.latitude.toFixed(6)}, ${coords.longitude.toFixed(6)}`,
          };
          setTempMapPin(placeholderPin);
          setResolvingMapPin(true);
          setSelectedStation(null); // Clear selected if they drop a new pin

          try {
            const station = await dbApi.reverseGeocode(coords.latitude, coords.longitude);
            if (station) {
              setTempMapPin(station);
            }
          } catch (err) {
            console.warn('Map long-press geocoding failed:', err);
            setTempMapPin({
              ...placeholderPin,
              name: 'Dropped Pin',
            });
          } finally {
            setResolvingMapPin(false);
          }
        }}
        onPoiClick={async (e) => {
          if (tripState.isTripRunning) return; // Disable POI click when active
          suppressNextMapPress.current = true; // Prevent onPress from clearing the pin
          const poi = e.nativeEvent;

          const placeholderPin: DBStation = {
            id: poi.placeId || `poi_${poi.coordinate.latitude.toFixed(6)}_${poi.coordinate.longitude.toFixed(6)}`,
            name: poi.name || 'Resolving landmark...',
            location: poi.coordinate,
            category: 'poi',
            subAddress: 'Resolving address details...',
          };
          setTempMapPin(placeholderPin);
          setResolvingMapPin(true);
          setSelectedStation(null);

          try {
            const station = await dbApi.reverseGeocode(poi.coordinate.latitude, poi.coordinate.longitude);
            if (station) {
              setTempMapPin({
                ...station,
                name: poi.name || station.name, // Keep the official POI name
              });
            }
          } catch (err) {
            console.warn('POI geocoding failed:', err);
            setTempMapPin({
              ...placeholderPin,
              name: poi.name || 'Selected Landmark',
              subAddress: `${poi.coordinate.latitude.toFixed(6)}, ${poi.coordinate.longitude.toFixed(6)}`,
            });
          } finally {
            setResolvingMapPin(false);
          }
        }}
        onPress={() => {
          // If a POI click or long-press just fired, skip this press to avoid clearing the pin
          if (suppressNextMapPress.current) {
            suppressNextMapPress.current = false;
            return;
          }
          // Tap empty map space to dismiss temp pin
          if (tempMapPin) {
            setTempMapPin(null);
          }
        }}
      >
        {/* Destination Station Marker */}
        {(tripState.destination || selectedStation) && (
          <>
            <Marker
              coordinate={(tripState.destination || selectedStation)!.location}
              title={(tripState.destination || selectedStation)!.name}
              description={(tripState.destination || selectedStation)!.category === 'transit' ? 'Destination Stop' : 'Target Destination'}
            >
              <View style={styles.markerWrapper}>
                <View style={styles.markerContainer}>
                  <Ionicons
                    name={
                      (tripState.destination || selectedStation)!.category === 'transit'
                        ? 'train'
                        : (tripState.destination || selectedStation)!.category === 'address'
                          ? 'location'
                          : 'pin'
                    }
                    size={20}
                    color={colors.glowCyan}
                  />
                </View>
              </View>
            </Marker>

            {/* Geofence circular overlay */}
            <Circle
              center={(tripState.destination || selectedStation)!.location}
              radius={tripState.isTripRunning ? tripState.wakeUpRadiusMeters : wakeUpRadius}
              fillColor="rgba(102, 252, 241, 0.08)"
              strokeColor={colors.glowCyan}
              strokeWidth={1.5}
            />
          </>
        )}

        {/* Temporary Target Marker (glowing, pulsing dropped pin) */}
        {tempMapPin && (
          <Marker
            coordinate={tempMapPin.location}
            anchor={{ x: 0.5, y: 0.5 }}
          >
            <View style={styles.targetMarkerContainer}>
              <View style={styles.targetMarkerPulse} />
              <View style={styles.targetMarkerDot} />
            </View>
          </Marker>
        )}

        {/* Route Geometry Polylines (Transit Stop Sequence or OSRM road coordinates) */}
        {tripState.isTripRunning && tripState.routePoints && tripState.routePoints.length > 0 ? (
          <>
            {/* 1. Dim whole-trip underlay polyline */}
            <Polyline
              coordinates={tripState.routePoints}
              strokeColor="rgba(102, 252, 241, 0.22)"
              strokeWidth={3}
            />

            {/* 2. Bold neon glowing active overlay polyline starting from user live position */}
            {activeRouteSegment && activeRouteSegment.length > 0 && (
              <Polyline
                coordinates={activeRouteSegment}
                strokeColor={colors.glowCyan}
                strokeWidth={3.8}
                lineDashPattern={Platform.OS === 'android' ? [12, 8] : undefined}
              />
            )}

            {/* 3. Subtle intermediate transit station indicators (Transit mode only) */}
            {tripState.transportMode === 'transit' && tripState.transitStops && tripState.transitStops.map((pt, idx) => {
              return (
                <Marker
                  key={`stop-node-${idx}`}
                  coordinate={pt}
                  title={pt.name}
                  anchor={{ x: 0.5, y: 0.5 }}
                >
                  <View style={styles.routeNodeCircleOuter}>
                    <View style={styles.routeNodeCircleInner} />
                  </View>
                </Marker>
              );
            })}
          </>
        ) : (
          /* Fallback: straight-line dashed polyline if route coordinates are unavailable */
          tripState.isTripRunning && tripState.currentCoords && tripState.destination && (
            <Polyline
              coordinates={[
                tripState.currentCoords,
                tripState.destination.location,
              ]}
              strokeColor={colors.glowCyan}
              strokeWidth={2.5}
              lineDashPattern={[8, 6]}
            />
          )
        )}

        {/* Nearby Stops Radar Markers (Idle/Pre-trip only) */}
        {!tripState.isTripRunning && nearbyStops.map((stop) => (
          <Marker
            key={stop.id}
            coordinate={stop.location}
            title={stop.name}
            description={`${stop.distance}m away`}
            onPress={() => {
              setSelectedDeparturesStop(stop);
              setIdleTab('departures');
            }}
          >
            <View style={styles.nearbyStopMarkerWrapper}>
              <View style={[
                styles.nearbyStopMarker,
                selectedDeparturesStop?.id === stop.id && styles.nearbyStopMarkerActive
              ]}>
                <Ionicons
                  name="bus"
                  size={12}
                  color={selectedDeparturesStop?.id === stop.id ? colors.background : colors.glowCyan}
                />
              </View>
            </View>
          </Marker>
        ))}
      </MapView>

      {/* Interface Panel Overlay */}
      <KeyboardAvoidingView
        style={styles.uiContainer}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        pointerEvents="box-none"
      >

        {/* Floating Top Header bar */}
        <View style={styles.topHeader}>
          <View>
            <Text style={styles.brandTitle}>Naptrip</Text>
            <Text style={styles.brandSubtitle}>Smart Commuter Alarms</Text>
          </View>
          <View style={{ flexDirection: 'row', gap: 10 }}>
            <TouchableOpacity
              style={styles.settingsIcon}
              accessibilityRole="button"
              accessibilityLabel="Trip history"
              onPress={() => setShowHistory(true)}
              activeOpacity={0.7}
            >
              <Ionicons name="time-outline" size={24} color={colors.glowCyan} />
            </TouchableOpacity>
            <TouchableOpacity
              style={styles.settingsIcon}
              accessibilityRole="button"
              accessibilityLabel="Settings"
              onPress={() => setShowSettings(true)}
              activeOpacity={0.7}
            >
              <Ionicons name="options-outline" size={24} color={colors.glowCyan} />
            </TouchableOpacity>
          </View>
        </View>
        {/* Floating Locate/GPS Button */}
        <View style={styles.floatingButtonContainer}>
          <TouchableOpacity
            style={styles.locateButton}
            accessibilityRole="button"
            accessibilityLabel={tripState.isTripRunning ? 'Show my trip on the map' : 'Centre map on my location'}
            onPress={handleRecenter}
            activeOpacity={0.85}
          >
            <Ionicons name="navigate" size={20} color={colors.glowCyan} />
          </TouchableOpacity>
        </View>

        {/* Dynamic Card Area */}
        <View style={[
          styles.bottomCard,
          // On Android, manually push the card above the software keyboard.
          // keyboardHeight is 0 when the keyboard is hidden (no visual change).
          Platform.OS === 'android' && keyboardHeight > 0
            ? { marginBottom: keyboardHeight + 8 }
            : null,
        ]}>

          {/* Drag handle: swipe down to collapse to one line, up (or tap) to expand */}
          <View {...sheetPan.panHandlers} style={styles.sheetHandleArea}>
            <TouchableOpacity
              onPress={() => setSheetCollapsed((c) => !c)}
              style={styles.sheetHandleTouch}
              accessibilityRole="button"
              accessibilityLabel={sheetCollapsed ? 'Expand panel' : 'Collapse panel'}
              hitSlop={{ top: 10, bottom: 10, left: 40, right: 40 }}
            >
              <View style={styles.sheetHandle} />
            </TouchableOpacity>
          </View>

          {/* COLLAPSED: one-line summary (a dropped pin always shows in full) */}
          {sheetCollapsed && !(tempMapPin || resolvingMapPin) ? renderCollapsedSheet()

          /* STATE 4: MAP PIN DROPPED - PREVIEW CARD */
          : (tempMapPin || resolvingMapPin) ? (
            <View style={styles.previewPanel}>
              <View style={styles.panelHeaderRow}>
                <Text style={styles.selectionTitle}>Selected Location</Text>
                <TouchableOpacity onPress={() => setTempMapPin(null)} accessibilityRole="button">
                  <Text style={styles.cancelText}>Dismiss</Text>
                </TouchableOpacity>
              </View>

              {resolvingMapPin ? (
                <View style={styles.previewLoading}>
                  <ActivityIndicator color={colors.glowCyan} style={{ marginBottom: 12 }} />
                  <Text style={styles.previewLoadingText}>Resolving location details...</Text>
                </View>
              ) : tempMapPin ? (
                <View style={styles.previewInfo}>
                  <View style={styles.previewNameRow}>
                    <Ionicons
                      name={
                        tempMapPin.category === 'transit'
                          ? 'train-outline'
                          : tempMapPin.category === 'address'
                            ? 'location-outline'
                            : 'pin-outline'
                      }
                      size={20}
                      color={colors.glowCyan}
                      style={{ marginRight: 8 }}
                    />
                    <Text style={styles.selectedStationName} numberOfLines={1}>
                      {tempMapPin.name}
                    </Text>
                  </View>
                  <Text style={styles.previewSubAddress}>{tempMapPin.subAddress}</Text>

                  <View style={styles.previewButtonsRow}>
                    <TouchableOpacity
                      style={styles.previewCancelBtn}
                      onPress={() => setTempMapPin(null)}
                      activeOpacity={0.7}
                    >
                      <Text style={styles.previewCancelBtnText}>Cancel</Text>
                    </TouchableOpacity>

                    <TouchableOpacity
                      style={styles.previewConfirmBtn}
                      onPress={() => {
                        setSelectedStation(tempMapPin);
                        setTempMapPin(null);
                      }}
                      activeOpacity={0.8}
                    >
                      <Ionicons name="checkmark-circle-outline" size={16} color={colors.background} style={{ marginRight: 6 }} />
                      <Text style={styles.previewConfirmBtnText}>Set destination</Text>
                    </TouchableOpacity>
                  </View>
                </View>
              ) : null}
            </View>
          )

          /* STATE 1: ACTIVE TRIP IN PROGRESS */
          : tripState.isTripRunning ? (
            <View style={styles.activePanel}>

              <View style={styles.activeHeader}>
                <View style={styles.activeStatusDot} />
                <Text style={styles.activeStatusText}>Watching your trip</Text>
              </View>

              <Text style={styles.destinationName}>{tripState.destination?.name}</Text>

              {/* Headline: the one number that matters (stops → minutes → distance) */}
              <View
                style={styles.heroBlock}
                accessible
                accessibilityLabel={`${distanceStatLabel}: ${distanceStatValue}`}
              >
                <Text style={styles.heroValue}>{distanceStatValue}</Text>
                <View style={{ flexDirection: 'row', alignItems: 'center' }}>
                  <Ionicons name={distanceModeIcon} size={15} color={colors.textSecondary} style={{ marginRight: 6 }} />
                  <Text style={styles.heroLabel}>{distanceStatLabel}</Text>
                </View>
              </View>

              {/* Journey Progress Bar */}
              <JourneyProgressBar progressPercent={journeyProgressPercent} />

              {/* Offline: quiet banner, no pop-ups during a trip (task 4.3) */}
              {!isOnline && (
                <View style={styles.offlineBanner} accessibilityRole="alert">
                  <Ionicons name="cloud-offline-outline" size={16} color={colors.textSecondary} style={{ marginRight: 8 }} />
                  <Text style={styles.offlineText}>
                    Offline. The alarm still works by GPS{tripState.arrivalSource !== 'none' ? ' and the last known arrival time' : ''}.
                  </Text>
                </View>
              )}

              {/* GPS lost banner (e.g. tunnels): tell the user what's covering for it */}
              {tripState.isGpsSignalWeak && (
                <View style={styles.gpsLostBanner} accessibilityRole="alert">
                  <Ionicons name="cellular-outline" size={16} color={colors.glowOrange} style={{ marginRight: 8 }} />
                  <Text style={styles.gpsLostText}>
                    {tripState.arrivalSource !== 'none'
                      ? 'GPS signal lost (tunnel?). Using the timetable backup.'
                      : 'GPS signal lost. The alarm resumes when the signal returns.'}
                  </Text>
                </View>
              )}

              {/* Walking hint when very close to stop */}
              {showWalkingHint && (
                <View style={styles.walkingHintBanner}>
                  <Ionicons name="walk" size={16} color={colors.glowGreen} style={{ marginRight: 8 }} />
                  <Text style={styles.walkingHintText}>
                    {tripState.stopsToDestination === 1
                      ? 'Next stop is yours — get ready to disembark!'
                      : `You're ${formatDistance(tripState.distanceToDestinationMeters)} away — head to the platform!`}
                  </Text>
                </View>
              )}

              <View style={styles.statGrid}>

                {/* Without a selected train the arrival time is only a placeholder, so hide it */}
                {tripState.arrivalSource !== 'none' && (
                  <View style={styles.statBox}>
                    <Ionicons name="time-outline" size={16} color={colors.glowGreen} />
                    <Text style={styles.statLabel}>
                      {tripState.arrivalSource === 'live' ? 'Arrives (live)' : 'Arrives (timetable)'}
                    </Text>
                    <Text style={styles.statVal}>{formatTime(tripState.actualArrivalTime)}</Text>
                  </View>
                )}

                <View style={styles.statBox}>
                  <Ionicons name="speedometer-outline" size={16} color={colors.glowCyan} />
                  <Text style={styles.statLabel}>Speed ETA</Text>
                  <Text style={styles.statVal}>{speedEtaLabel}</Text>
                </View>

              </View>

              <View style={styles.delayStatusRow}>
                <Ionicons
                  name={tripState.arrivalSource === 'live' ? 'radio-outline' : 'navigate-circle-outline'}
                  size={16}
                  color={
                    tripState.arrivalSource !== 'live'
                      ? colors.textSecondary
                      : tripState.delaySeconds > 0 ? colors.glowOrange : colors.glowGreen
                  }
                />
                <Text style={[
                  styles.delayText,
                  {
                    color: tripState.arrivalSource !== 'live'
                      ? colors.textSecondary
                      : tripState.delaySeconds > 0 ? colors.glowOrange : colors.glowGreen,
                  },
                ]}>
                  {tripState.arrivalSource === 'live'
                    ? `Live${tripState.arrivalProvider ? ` from ${tripState.arrivalProvider}` : ''}: ${formatDelay(tripState.delaySeconds)}${liveAgeSuffix(tripState.lastLiveUpdateAt)}`
                    : tripState.arrivalSource === 'schedule'
                      ? 'Timetable only (no live data)'
                      : 'GPS estimate (no train selected)'}
                </Text>
                {tripState.lineName ? (
                  <Text style={styles.lineTag}>Line: {tripState.lineName}</Text>
                ) : null}
              </View>

              {/* Ambient Sleep Sound Section */}
              <View style={styles.sleepSoundSection}>
                <View style={styles.sleepSoundHeader}>
                  <Ionicons name="headset-outline" size={16} color={colors.glowCyan} style={{ marginRight: 6 }} />
                  <Text style={styles.sleepSoundTitle}>Ambient Sleep Aid</Text>
                  {tripState.isSleepSoundLoading && (
                    <ActivityIndicator size="small" color={colors.glowCyan} style={{ marginLeft: 'auto' }} />
                  )}
                </View>
                <ScrollView
                  horizontal
                  showsHorizontalScrollIndicator={false}
                  contentContainerStyle={{ gap: 8, paddingVertical: 4 }}
                >
                  {SLEEP_SOUND_OPTIONS.map((option) => {
                    const isActive = tripState.activeSleepSoundId === option.id;
                    return (
                      <TouchableOpacity
                        key={option.id}
                        style={[styles.sleepSoundChip, isActive && styles.sleepSoundChipActive]}
                        accessibilityRole="button"
                        accessibilityLabel={isActive ? `Stop ${option.label}` : `Play ${option.label}`}
                        accessibilityState={{ selected: isActive }}
                        onPress={() => {
                          if (isActive) {
                            AlarmEngine.stopSleepSound(300);
                          } else {
                            AlarmEngine.playSleepSound(option.id);
                          }
                        }}
                        activeOpacity={0.75}
                      >
                        <Text style={styles.sleepSoundChipIcon}>{option.emoji}</Text>
                        <Text style={[styles.sleepSoundChipText, isActive && styles.sleepSoundChipTextActive]}>
                          {option.label}
                        </Text>
                        {isActive && (
                          <Ionicons name="stop-circle" size={14} color={colors.background} style={{ marginLeft: 4 }} />
                        )}
                      </TouchableOpacity>
                    );
                  })}
                </ScrollView>
              </View>

              {/* Sleep screen + Share ETA + End trip row */}
              <View style={styles.shareRow}>
                <TouchableOpacity
                  style={styles.shareBtn}
                  onPress={() => setShowSleepScreen(true)}
                  activeOpacity={0.75}
                  accessibilityRole="button"
                  accessibilityLabel="Open dim sleep screen"
                >
                  <Ionicons name="moon-outline" size={16} color={colors.glowCyan} style={{ marginRight: 6 }} />
                  <Text style={styles.shareBtnText}>Sleep</Text>
                </TouchableOpacity>

                <TouchableOpacity
                  style={styles.shareBtn}
                  onPress={handleShareEta}
                  activeOpacity={0.75}
                  accessibilityRole="button"
                  accessibilityLabel="Share your arrival time"
                >
                  <Ionicons name="share-social-outline" size={16} color={colors.glowCyan} style={{ marginRight: 6 }} />
                  <Text style={styles.shareBtnText}>Share ETA</Text>
                </TouchableOpacity>

                <TouchableOpacity
                  style={styles.abortBtn}
                  onPress={confirmEndTrip}
                  activeOpacity={0.8}
                  accessibilityRole="button"
                  accessibilityLabel="End trip"
                >
                  <Ionicons name="power" size={18} color={colors.background} style={{ marginRight: 6 }} />
                  <Text style={styles.abortBtnText}>End trip</Text>
                </TouchableOpacity>
              </View>

            </View>
          )

          /* STATE 2: STATION SELECTED - PRE-TRIP SELECTION SCREEN */
          : selectedStation ? (
            <View style={styles.selectionPanel}>

              <View style={styles.panelHeaderRow}>
                <Text style={styles.selectionTitle}>Setup Destination</Text>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
                  {/* Favourite star toggle */}
                  <TouchableOpacity
                    onPress={() => toggleFavourite(selectedStation)}
                    accessibilityRole="button"
                    accessibilityLabel={isFavourite(selectedStation) ? 'Remove from favourites' : 'Add to favourites'}
                    hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                  >
                    <Ionicons
                      name={isFavourite(selectedStation) ? 'star' : 'star-outline'}
                      size={20}
                      color={isFavourite(selectedStation) ? '#FFD700' : colors.textSecondary}
                    />
                  </TouchableOpacity>
                  <TouchableOpacity onPress={() => setSelectedStation(null)}>
                    <Text style={styles.cancelText}>Cancel</Text>
                  </TouchableOpacity>
                </View>
              </View>

              <Text style={styles.selectedStationName}>{selectedStation.name}</Text>

              {/* What wakes the user: distance / stops / minutes (task 3.1) */}
              <TriggerPicker
                trigger={trigger}
                onChange={updateTrigger}
                radiusMeters={wakeUpRadius}
                radiusMin={RADIUS_MIN}
                radiusMax={RADIUS_MAX}
                onRadiusChange={setWakeUpRadius}
                onRadiusCommit={saveWakeUpRadius}
                stopsAvailable={!!selectedArrival}
                radiusMinutesHint={Math.max(1, Math.round(
                  wakeUpRadius /
                  (selectedStation.category === 'transit' ? TYPICAL_SPEED_TRANSIT_MPS : TYPICAL_SPEED_ROAD_MPS) /
                  60
                ))}
              />

              {/* Train List / Delayed Schedules for Station (Only shown for Transit Stops) */}
              {selectedStation.category === 'transit' && (
                <>
                  <Text style={styles.listHeader}>Select Your Upcoming Train (for Delay Checks):</Text>

                  <View style={styles.arrivalsContainer}>
                    {loadingArrivals ? (
                      <ActivityIndicator color={colors.glowCyan} style={{ padding: 20 }} />
                    ) : upcomingArrivals.length === 0 ? (
                      <Text style={styles.emptyArrivals}>No upcoming arrivals found. Start trip anyway?</Text>
                    ) : (
                      <ScrollView style={styles.arrivalsScroll} nestedScrollEnabled>
                        {upcomingArrivals.map((arr, idx) => (
                          <TouchableOpacity
                            key={idx}
                            style={[
                              styles.arrivalItem,
                              selectedArrival?.tripId === arr.tripId && styles.arrivalItemActive
                            ]}
                            onPress={() => setSelectedArrival(arr)}
                          >
                            <Ionicons
                              name="train-outline"
                              size={16}
                              color={selectedArrival?.tripId === arr.tripId ? colors.glowCyan : colors.textSecondary}
                              style={{ marginRight: 10 }}
                            />
                            <View style={{ flex: 1 }}>
                              <Text style={styles.arrLineName}>{arr.line.name}</Text>
                              <Text style={styles.arrProv}>from {arr.provenance}</Text>
                            </View>
                            <View style={{ alignItems: 'flex-end' }}>
                              <Text style={styles.arrTime}>{formatTime(arr.plannedWhen)}</Text>
                              {arr.delay === null ? (
                                <Text style={styles.arrProv}>Scheduled</Text>
                              ) : arr.delay > 0 ? (
                                <Text style={styles.arrDelay}>{formatDelay(arr.delay)}</Text>
                              ) : (
                                <Text style={styles.arrOnTime}>On Time</Text>
                              )}
                            </View>
                          </TouchableOpacity>
                        ))}
                      </ScrollView>
                    )}
                  </View>
                </>
              )}

              <TouchableOpacity
                style={styles.saveCommuteBtn}
                onPress={saveCurrentAsCommute}
                accessibilityRole="button"
                accessibilityLabel="Save as commute"
              >
                <Ionicons name="bookmark-outline" size={16} color={colors.glowCyan} style={{ marginRight: 6 }} />
                <Text style={styles.saveCommuteText}>
                  Save as commute{selectedArrival ? ` (${selectedArrival.line.name})` : ''}
                </Text>
              </TouchableOpacity>

              <TouchableOpacity
                style={styles.startBtn}
                onPress={() => setShowReadiness(true)}
                activeOpacity={0.8}
              >
                <Ionicons name="bed" size={20} color={colors.background} style={{ marginRight: 8 }} />
                <Text style={styles.startBtnText}>Start sleep mode</Text>
              </TouchableOpacity>

            </View>
          )

          /* STATE 3: IDLE TRIP - SEARCH / DEPARTURES TABS */
          : (
            <View style={styles.idlePanel}>

              <Text style={styles.welcomeTitle}>Where should we wake you?</Text>
              <Text style={styles.welcomeSubtitle}>We'll wake you before your stop, even on silent.</Text>

              {/* Tab Switcher */}
              <View style={styles.idleTabRow}>
                <TouchableOpacity
                  style={[styles.idleTab, idleTab === 'search' && styles.idleTabActive]}
                  onPress={() => setIdleTab('search')}
                >
                  <Ionicons name="search-outline" size={14} color={idleTab === 'search' ? colors.background : colors.glowCyan} style={{ marginRight: 5 }} />
                  <Text style={[styles.idleTabText, idleTab === 'search' && styles.idleTabTextActive]}>Search</Text>
                </TouchableOpacity>
                <TouchableOpacity
                  style={[styles.idleTab, idleTab === 'departures' && styles.idleTabActive]}
                  onPress={() => setIdleTab('departures')}
                >
                  <Ionicons name="bus-outline" size={14} color={idleTab === 'departures' ? colors.background : colors.glowCyan} style={{ marginRight: 5 }} />
                  <Text style={[styles.idleTabText, idleTab === 'departures' && styles.idleTabTextActive]}>Live Board</Text>
                </TouchableOpacity>
              </View>

              {idleTab === 'search' ? (
                <>
                  {!isOnline && (
                    <View style={[styles.offlineBanner, { marginTop: 10, marginBottom: 0 }]} accessibilityRole="alert">
                      <Ionicons name="cloud-offline-outline" size={16} color={colors.textSecondary} style={{ marginRight: 8 }} />
                      <Text style={styles.offlineText}>
                        No connection. Saved commutes, favourites and recent stops still work.
                      </Text>
                    </View>
                  )}
                  <View style={{ marginVertical: 10, zIndex: 100 }}>
                    <StationSearch
                      onSelectStation={setSelectedStation}
                      userCoords={currentLocation ? currentLocation.coords : null}
                    />
                  </View>

                  {/* Saved commutes: one tap starts the trip (task 3.4) */}
                  {savedCommutes.length > 0 && (
                    <View style={styles.recentsSection}>
                      <View style={styles.recentsHeaderRow}>
                        <Ionicons name="bookmark" size={13} color={colors.glowCyan} style={{ marginRight: 5 }} />
                        <Text style={styles.recentsLabel}>MY COMMUTES</Text>
                      </View>
                      {savedCommutes.map((c) => (
                        <TouchableOpacity
                          key={c.id}
                          style={styles.favouriteRow}
                          accessibilityRole="button"
                          accessibilityLabel={`Start commute to ${c.name}${c.lineName ? ` on ${c.lineName}` : ''}`}
                          accessibilityHint="Long press to remove"
                          onPress={() => startCommute(c)}
                          onLongPress={() => confirmRemoveCommute(c)}
                          activeOpacity={0.75}
                        >
                          <View style={styles.favouriteIconWrap}>
                            <Ionicons name="play" size={15} color={colors.glowCyan} />
                          </View>
                          <View style={{ flex: 1 }}>
                            <Text style={styles.favouriteRowText} numberOfLines={1}>{c.name}</Text>
                            <Text style={styles.commuteSub} numberOfLines={1}>
                              {[c.lineName, `wake ${describeTrigger(c.trigger, c.radiusMeters)}`].filter(Boolean).join(' · ')}
                            </Text>
                          </View>
                        </TouchableOpacity>
                      ))}
                    </View>
                  )}

                  {/* Favourites Section */}
                  {favourites.length > 0 && (
                    <View style={styles.recentsSection}>
                      <View style={styles.recentsHeaderRow}>
                        <Ionicons name="star" size={13} color="#FFD700" style={{ marginRight: 5 }} />
                        <Text style={styles.recentsLabel}>FAVOURITES</Text>
                      </View>
                      {favourites.map((dest) => {
                        const iconName =
                          dest.category === 'transit'
                            ? 'train-outline'
                            : dest.category === 'address'
                            ? 'home-outline'
                            : 'location-outline';
                        return (
                          <TouchableOpacity
                            key={dest.id}
                            style={styles.favouriteRow}
                            accessibilityRole="button"
                            accessibilityLabel={`Favourite: ${dest.name}`}
                            onPress={() => setSelectedStation(dest)}
                            activeOpacity={0.75}
                          >
                            <View style={styles.favouriteIconWrap}>
                              <Ionicons name={iconName as any} size={15} color={colors.glowCyan} />
                            </View>
                            <Text style={styles.favouriteRowText} numberOfLines={1}>
                              {dest.name}
                            </Text>
                            <TouchableOpacity
                              onPress={() => toggleFavourite(dest)}
                              accessibilityRole="button"
                              accessibilityLabel={`Remove ${dest.name} from favourites`}
                              hitSlop={{ top: 8, bottom: 8, left: 12, right: 12 }}
                            >
                              <Ionicons name="star" size={15} color="#FFD700" />
                            </TouchableOpacity>
                          </TouchableOpacity>
                        );
                      })}
                    </View>
                  )}

                  {/* Recent Destinations Row */}
                  {recentDestinations.length > 0 && (
                    <View style={styles.recentsSection}>
                      <View style={styles.recentsHeaderRow}>
                        <Ionicons name="time-outline" size={13} color={colors.textSecondary} style={{ marginRight: 5 }} />
                        <Text style={styles.recentsLabel}>RECENT</Text>
                      </View>
                      <ScrollView
                        horizontal
                        showsHorizontalScrollIndicator={false}
                        style={styles.recentsScroll}
                        contentContainerStyle={{ gap: 8 }}
                      >
                        {recentDestinations.map((dest) => {
                          const iconName =
                            dest.category === 'transit'
                              ? 'train-outline'
                              : dest.category === 'address'
                              ? 'home-outline'
                              : 'location-outline';
                          return (
                            <TouchableOpacity
                              key={dest.id}
                              style={styles.recentChip}
                              accessibilityRole="button"
                              accessibilityLabel={`Recent: ${dest.name}`}
                              onPress={() => setSelectedStation(dest)}
                              activeOpacity={0.75}
                            >
                              <Ionicons
                                name={iconName as any}
                                size={13}
                                color={colors.glowCyan}
                                style={{ marginRight: 6 }}
                              />
                              <Text style={styles.recentChipText} numberOfLines={1}>
                                {dest.name}
                              </Text>
                            </TouchableOpacity>
                          );
                        })}
                      </ScrollView>
                    </View>
                  )}

                  <View style={styles.quickSettingsRow}>
                    <TouchableOpacity style={styles.quickConfigBtn} onPress={() => setShowSettings(true)}>
                      <Ionicons name="expand" size={16} color={colors.glowCyan} style={{ marginRight: 6 }} />
                      <Text style={styles.quickConfigText}>Radius: {(wakeUpRadius / 1000).toFixed(1)} km</Text>
                    </TouchableOpacity>

                    <TouchableOpacity style={styles.quickConfigBtn} onPress={() => setShowSettings(true)}>
                      <Ionicons name="git-branch" size={16} color={colors.glowCyan} style={{ marginRight: 6 }} />
                      <Text style={styles.quickConfigText}>
                        Line: {lineFilter ? lineFilter : 'Any Train'}
                      </Text>
                    </TouchableOpacity>
                  </View>
                </>
              ) : (
                /* DEPARTURES TAB */
                <View style={styles.departuresTabContent}>
                  {/* Nearby Stop Selector */}
                  {nearbyStops.length > 0 && (
                    <ScrollView
                      horizontal
                      showsHorizontalScrollIndicator={false}
                      contentContainerStyle={{ gap: 8, marginBottom: 10 }}
                    >
                      {nearbyStops.map((stop) => (
                        <TouchableOpacity
                          key={stop.id}
                          style={[
                            styles.nearbyStopChip,
                            selectedDeparturesStop?.id === stop.id && styles.nearbyStopChipActive,
                          ]}
                          onPress={() => setSelectedDeparturesStop(stop)}
                        >
                          <Ionicons
                            name="bus-outline"
                            size={12}
                            color={selectedDeparturesStop?.id === stop.id ? colors.background : colors.glowCyan}
                            style={{ marginRight: 5 }}
                          />
                          <Text style={[
                            styles.nearbyStopChipText,
                            selectedDeparturesStop?.id === stop.id && styles.nearbyStopChipTextActive,
                          ]} numberOfLines={1}>
                            {stop.name}
                          </Text>
                          <Text style={styles.nearbyStopDistance}> {stop.distance}m</Text>
                        </TouchableOpacity>
                      ))}
                    </ScrollView>
                  )}

                  {/* Departures list */}
                  <View style={styles.departuresListContainer}>
                    {loadingDepartures ? (
                      <ActivityIndicator color={colors.glowCyan} style={{ padding: 20 }} />
                    ) : departuresError ? (
                      <Text style={styles.emptyArrivals}>{departuresError}</Text>
                    ) : departuresList.length === 0 ? (
                      <Text style={styles.emptyArrivals}>No departures found for this stop.</Text>
                    ) : (
                      <ScrollView nestedScrollEnabled>
                        {departuresList.map((dep, i) => renderDepartureItem(dep, i))}
                      </ScrollView>
                    )}
                  </View>

                  <TouchableOpacity
                    style={styles.refreshBtn}
                    onPress={fetchDepartures}
                    activeOpacity={0.75}
                  >
                    <Ionicons name="refresh-outline" size={14} color={colors.glowCyan} style={{ marginRight: 6 }} />
                    <Text style={styles.refreshBtnText}>Refresh</Text>
                  </TouchableOpacity>
                </View>
              )}

            </View>
          )}

        </View>

      </KeyboardAvoidingView>

      {/* Fullscreen ringing overlay */}
      <AlarmOverlay
        visible={tripState.isAlarmTriggered}
        destinationName={tripState.destination?.name || ''}
        missedStop={tripState.alarmKind === 'missed'}
        onDismiss={() => AlarmEngine.dismissAlarm()}
        onSnooze={(minutes) => AlarmEngine.snoozeAlarm(minutes)}
      />

      {/* Dim sleep screen during a trip */}
      <SleepScreen
        visible={showSleepScreen && tripState.isTripRunning && !tripState.isAlarmTriggered}
        headline={distanceStatValue}
        label={distanceStatLabel}
        destinationName={tripState.destination?.name ?? ''}
        onExit={() => setShowSleepScreen(false)}
      />

      {/* Pre-trip readiness checklist */}
      <ReadinessSheet
        visible={showReadiness}
        onCancel={() => setShowReadiness(false)}
        onConfirm={() => {
          setShowReadiness(false);
          handleStartTrip();
        }}
      />

      <HistoryModal visible={showHistory} onClose={() => setShowHistory(false)} />

      {/* Global Configuration settings */}
      <SettingsModal
        visible={showSettings}
        onClose={() => setShowSettings(false)}
        radius={wakeUpRadius}
        onSaveRadius={saveWakeUpRadius}
        lineFilter={lineFilter}
        onSaveLineFilter={setLineFilter}
      />

      {/* First-launch onboarding — shown until user completes or skips */}
      <OnboardingModal
        visible={hasOnboarded === false}
        onComplete={handleOnboardingComplete}
      />

    </SafeAreaView>
  );
}

export default function App() {
  return (
    <ThemeProvider>
      <MainApp />
    </ThemeProvider>
  );
}

// Minimalist custom Dark Map Style definition
const DARK_MAP_STYLE = [
  { "elementType": "geometry", "stylers": [{ "color": "#0b0c10" }] },
  { "elementType": "labels.text.stroke", "stylers": [{ "color": "#0b0c10" }] },
  { "elementType": "labels.text.fill", "stylers": [{ "color": "#8c949e" }] },
  {
    "featureType": "administrative.locality",
    "elementType": "labels.text.fill",
    "stylers": [{ "color": "#a8b5c4" }]
  },
  {
    "featureType": "poi",
    "elementType": "labels.text.fill",
    "stylers": [{ "color": "#45a29e" }]
  },
  {
    "featureType": "poi.park",
    "elementType": "geometry",
    "stylers": [{ "color": "#1b2d2f" }]
  },
  {
    "featureType": "road",
    "elementType": "geometry",
    "stylers": [{ "color": "#1f2833" }]
  },
  {
    "featureType": "road",
    "elementType": "geometry.stroke",
    "stylers": [{ "color": "#2c3539" }]
  },
  {
    "featureType": "road",
    "elementType": "labels.text.fill",
    "stylers": [{ "color": "#7a8795" }]
  },
  {
    "featureType": "transit",
    "elementType": "geometry",
    "stylers": [{ "color": "#1f2833" }]
  },
  {
    "featureType": "transit.station",
    "elementType": "labels.text.fill",
    "stylers": [{ "color": "#66fcf1" }]
  },
  {
    "featureType": "water",
    "elementType": "geometry",
    "stylers": [{ "color": "#000000" }]
  }
];

function getStyles(
  colors: any,
  isDark: boolean,
  glassmorphism: (opacity?: number) => object,
  glowShadow: (color: string) => object,
) {
  return StyleSheet.create({
    container: {
      flex: 1,
      backgroundColor: colors.background,
    },
    map: {
      flex: 1,
    },
    markerWrapper: {
      padding: 10,
      alignItems: 'center',
      justifyContent: 'center',
    },
    markerContainer: {
      backgroundColor: colors.background,
      borderWidth: 2,
      borderColor: colors.glowCyan,
      borderRadius: 20,
      width: 38,
      height: 38,
      alignItems: 'center',
      justifyContent: 'center',
      ...glowShadow(colors.glowCyan),
    },
    uiContainer: {
      position: 'absolute',
      top: 0,
      left: 0,
      right: 0,
      bottom: 0,
      justifyContent: 'space-between',
      padding: 16,
      pointerEvents: 'box-none',
    },
    topHeader: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      ...glassmorphism(0.85),
      borderRadius: 16,
      borderWidth: 1,
      borderColor: colors.border,
      paddingVertical: 12,
      paddingHorizontal: 16,
      marginTop: Platform.OS === 'android' ? 30 : 10,
      pointerEvents: 'auto',
    },
    brandTitle: {
      color: colors.glowCyan,
      fontSize: 20,
      fontWeight: '900',
      letterSpacing: 0.5,
    },
    brandSubtitle: {
      color: colors.textSecondary,
      fontSize: 13,
      fontWeight: '500',
      marginTop: 2,
    },
    settingsIcon: {
      padding: 6,
      backgroundColor: 'rgba(255,255,255,0.05)',
      borderRadius: 10,
    },
    bottomCard: {
      ...glassmorphism(0.95),
      borderRadius: 24,
      borderWidth: 1.5,
      borderColor: colors.border,
      padding: 20,
      shadowColor: '#000',
      shadowOffset: { width: 0, height: 12 },
      shadowOpacity: 0.5,
      shadowRadius: 16,
      elevation: 10,
      pointerEvents: 'auto',
      marginBottom: Platform.OS === 'ios' ? 10 : 0,
    },
    // Collapsible sheet
    sheetHandleArea: {
      alignItems: 'center',
      marginTop: -12,
      marginBottom: 6,
      paddingVertical: 6,
    },
    sheetHandleTouch: {
      paddingVertical: 6,
      paddingHorizontal: 24,
    },
    sheetHandle: {
      width: 44,
      height: 5,
      borderRadius: 3,
      backgroundColor: colors.muted,
    },
    collapsedRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 10,
      minHeight: 48,
    },
    collapsedHeadline: {
      color: colors.glowCyan,
      fontSize: 24,
      fontWeight: '800',
    },
    collapsedSub: {
      color: colors.textSecondary,
      fontSize: 14,
      fontWeight: '600',
      flexShrink: 1,
    },
    collapsedIconBtn: {
      width: 48,
      height: 48,
      borderRadius: 14,
      borderWidth: 1,
      borderColor: colors.glowCyan,
      alignItems: 'center',
      justifyContent: 'center',
    },
    // STATE 1 styles
    activePanel: {
      width: '100%',
    },
    activeHeader: {
      flexDirection: 'row',
      alignItems: 'center',
      marginBottom: 8,
    },
    activeStatusDot: {
      width: 8,
      height: 8,
      borderRadius: 4,
      backgroundColor: colors.glowGreen,
      marginRight: 6,
      ...glowShadow(colors.glowGreen),
    },
    activeStatusText: {
      color: colors.glowGreen,
      fontSize: 13,
      fontWeight: '800',
      letterSpacing: 0.8,
    },
    destinationName: {
      color: colors.textPrimary,
      fontSize: 22,
      fontWeight: '800',
      marginBottom: 10,
    },
    heroBlock: {
      alignItems: 'flex-start',
      marginBottom: 12,
    },
    heroValue: {
      color: colors.glowCyan,
      fontSize: 44,
      fontWeight: '900',
      lineHeight: 50,
    },
    heroLabel: {
      color: colors.textSecondary,
      fontSize: 14,
      fontWeight: '600',
    },
    offlineBanner: {
      flexDirection: 'row',
      alignItems: 'center',
      borderWidth: 1,
      borderColor: colors.border,
      borderRadius: 12,
      paddingVertical: 10,
      paddingHorizontal: 14,
      marginBottom: 14,
    },
    offlineText: {
      color: colors.textSecondary,
      fontSize: 13,
      fontWeight: '600',
      flex: 1,
    },
    gpsLostBanner: {
      flexDirection: 'row',
      alignItems: 'center',
      backgroundColor: 'rgba(255, 61, 0, 0.08)',
      borderWidth: 1,
      borderColor: colors.glowOrange,
      borderRadius: 12,
      paddingVertical: 10,
      paddingHorizontal: 14,
      marginBottom: 14,
    },
    gpsLostText: {
      color: colors.glowOrange,
      fontSize: 13,
      fontWeight: '600',
      flex: 1,
    },
    walkingHintBanner: {
      flexDirection: 'row',
      alignItems: 'center',
      backgroundColor: 'rgba(0, 230, 118, 0.08)',
      borderWidth: 1,
      borderColor: colors.glowGreen,
      borderRadius: 12,
      paddingVertical: 10,
      paddingHorizontal: 14,
      marginBottom: 14,
      ...glowShadow(colors.glowGreen),
    },
    walkingHintText: {
      color: colors.glowGreen,
      fontSize: 13,
      fontWeight: '700',
      flex: 1,
    },
    statGrid: {
      flexDirection: 'row',
      gap: 8,
      marginBottom: 12,
    },
    statBox: {
      flex: 1,
      backgroundColor: 'rgba(0,0,0,0.2)',
      borderWidth: 1,
      borderColor: colors.border,
      borderRadius: 12,
      padding: 10,
    },
    statLabel: {
      color: colors.textSecondary,
      fontSize: 13,
      fontWeight: '500',
      marginTop: 5,
    },
    statVal: {
      color: colors.textPrimary,
      fontSize: 13,
      fontWeight: '800',
      marginTop: 3,
    },
    delayStatusRow: {
      flexDirection: 'row',
      alignItems: 'center',
      backgroundColor: 'rgba(0,0,0,0.15)',
      borderRadius: 10,
      paddingVertical: 8,
      paddingHorizontal: 12,
      marginBottom: 10,
    },
    delayText: {
      fontSize: 13,
      fontWeight: '700',
      marginLeft: 6,
      flex: 1,
    },
    lineTag: {
      color: colors.glowCyan,
      fontSize: 13,
      fontWeight: '800',
      backgroundColor: 'rgba(102, 252, 241, 0.1)',
      paddingVertical: 2,
      paddingHorizontal: 8,
      borderRadius: 6,
    },
    // Sleep Sound styles
    sleepSoundSection: {
      marginBottom: 10,
    },
    sleepSoundHeader: {
      flexDirection: 'row',
      alignItems: 'center',
      marginBottom: 8,
    },
    sleepSoundTitle: {
      color: colors.textSecondary,
      fontSize: 13,
      fontWeight: '700',
      letterSpacing: 0.5,
    },
    sleepSoundChip: {
      flexDirection: 'row',
      alignItems: 'center',
      backgroundColor: 'rgba(255,255,255,0.04)',
      borderWidth: 1,
      borderColor: colors.border,
      borderRadius: 20,
      paddingVertical: 6,
      paddingHorizontal: 12,
    },
    sleepSoundChipActive: {
      backgroundColor: colors.glowCyan,
      borderColor: colors.glowCyan,
    },
    sleepSoundChipIcon: {
      fontSize: 14,
      marginRight: 5,
    },
    sleepSoundChipText: {
      color: colors.textPrimary,
      fontSize: 13,
      fontWeight: '600',
    },
    sleepSoundChipTextActive: {
      color: colors.background,
    },
    shareRow: {
      flexDirection: 'row',
      gap: 10,
      marginTop: 2,
    },
    shareBtn: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      borderWidth: 1.5,
      borderColor: colors.glowCyan,
      borderRadius: 14,
      height: 50,
      paddingHorizontal: 12,
      backgroundColor: 'rgba(102, 252, 241, 0.06)',
    },
    shareBtnText: {
      color: colors.glowCyan,
      fontSize: 14,
      fontWeight: '800',
      letterSpacing: 0.5,
    },
    abortBtn: {
      flex: 1,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: colors.glowOrange,
      borderRadius: 14,
      height: 50,
      ...glowShadow(colors.glowOrange),
    },
    abortBtnText: {
      color: colors.background,
      fontSize: 14,
      fontWeight: '900',
      letterSpacing: 0.5,
    },
    // STATE 2 styles
    selectionPanel: {
      width: '100%',
    },
    panelHeaderRow: {
      flexDirection: 'row',
      justifyContent: 'space-between',
      alignItems: 'center',
      marginBottom: 6,
    },
    selectionTitle: {
      color: colors.textSecondary,
      fontSize: 13,
      fontWeight: '700',
      letterSpacing: 0.5,
    },
    cancelText: {
      color: colors.glowOrange,
      fontSize: 13,
      fontWeight: '600',
    },
    selectedStationName: {
      color: colors.textPrimary,
      fontSize: 22,
      fontWeight: '800',
      marginBottom: 10,
    },
    radiusBlock: {
      marginBottom: 14,
    },
    radiusRow: {
      flexDirection: 'row',
      alignItems: 'center',
    },
    radiusDetails: {
      color: colors.glowCyan,
      fontSize: 15,
      fontWeight: '700',
    },
    radiusHint: {
      color: colors.textSecondary,
      fontSize: 13,
    },
    radiusEditBtn: {
      marginLeft: 10,
      backgroundColor: 'rgba(102, 252, 241, 0.1)',
      paddingHorizontal: 8,
      paddingVertical: 2,
      borderRadius: 6,
    },
    radiusEditBtnText: {
      color: colors.glowCyan,
      fontSize: 13,
      fontWeight: '700',
    },
    listHeader: {
      color: colors.textSecondary,
      fontSize: 13,
      fontWeight: '600',
      marginBottom: 8,
    },
    arrivalsContainer: {
      height: 160,
      backgroundColor: 'rgba(0,0,0,0.25)',
      borderRadius: 14,
      borderWidth: 1,
      borderColor: colors.border,
      padding: 8,
      marginBottom: 16,
    },
    arrivalsScroll: {
      flex: 1,
    },
    emptyArrivals: {
      color: colors.textSecondary,
      fontSize: 13,
      textAlign: 'center',
      padding: 20,
    },
    arrivalItem: {
      flexDirection: 'row',
      alignItems: 'center',
      backgroundColor: 'rgba(255,255,255,0.02)',
      borderRadius: 10,
      padding: 10,
      marginBottom: 6,
      borderWidth: 1,
      borderColor: 'transparent',
    },
    arrivalItemActive: {
      borderColor: colors.glowCyan,
      backgroundColor: 'rgba(102, 252, 241, 0.05)',
    },
    arrLineName: {
      color: colors.textPrimary,
      fontSize: 13,
      fontWeight: '700',
    },
    arrProv: {
      color: colors.textSecondary,
      fontSize: 13,
      marginTop: 2,
    },
    arrTime: {
      color: colors.textPrimary,
      fontSize: 13,
      fontWeight: '700',
    },
    arrDelay: {
      color: colors.glowOrange,
      fontSize: 13,
      fontWeight: '600',
      marginTop: 2,
    },
    arrOnTime: {
      color: colors.glowGreen,
      fontSize: 13,
      fontWeight: '600',
      marginTop: 2,
    },
    saveCommuteBtn: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      paddingVertical: 10,
      marginTop: 4,
    },
    saveCommuteText: {
      color: colors.glowCyan,
      fontSize: 14,
      fontWeight: '600',
    },
    commuteSub: {
      color: colors.textSecondary,
      fontSize: 13,
      marginTop: 1,
    },
    startBtn: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: colors.glowCyan,
      borderRadius: 14,
      height: 52,
      ...glowShadow(colors.glowCyan),
    },
    startBtnText: {
      color: colors.background,
      fontSize: 16,
      fontWeight: '900',
      letterSpacing: 0.5,
    },
    // STATE 3 styles
    idlePanel: {
      width: '100%',
    },
    welcomeTitle: {
      color: colors.textPrimary,
      fontSize: 20,
      fontWeight: '900',
      marginBottom: 4,
    },
    welcomeSubtitle: {
      color: colors.textSecondary,
      fontSize: 13,
      lineHeight: 16,
      marginBottom: 10,
    },
    idleTabRow: {
      flexDirection: 'row',
      gap: 8,
      marginBottom: 4,
    },
    idleTab: {
      flex: 1,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      borderWidth: 1,
      borderColor: colors.glowCyan,
      borderRadius: 10,
      paddingVertical: 7,
      backgroundColor: 'rgba(102, 252, 241, 0.04)',
    },
    idleTabActive: {
      backgroundColor: colors.glowCyan,
    },
    idleTabText: {
      color: colors.glowCyan,
      fontSize: 13,
      fontWeight: '700',
    },
    idleTabTextActive: {
      color: colors.background,
    },
    departuresTabContent: {
      marginTop: 8,
    },
    departuresListContainer: {
      height: 180,
      backgroundColor: 'rgba(0,0,0,0.2)',
      borderRadius: 12,
      borderWidth: 1,
      borderColor: colors.border,
      padding: 6,
      marginBottom: 8,
    },
    departureItem: {
      flexDirection: 'row',
      alignItems: 'center',
      paddingVertical: 8,
      paddingHorizontal: 8,
      borderBottomWidth: 1,
      borderBottomColor: colors.border,
    },
    depLineAndIcon: {
      flexDirection: 'row',
      alignItems: 'center',
      minWidth: 60,
    },
    depLineBadge: {
      backgroundColor: 'rgba(102, 252, 241, 0.12)',
      borderRadius: 6,
      paddingHorizontal: 6,
      paddingVertical: 2,
    },
    depLineText: {
      color: colors.glowCyan,
      fontSize: 13,
      fontWeight: '800',
    },
    depDirection: {
      color: colors.textPrimary,
      fontSize: 13,
      fontWeight: '600',
    },
    depPlatform: {
      color: colors.textSecondary,
      fontSize: 13,
    },
    depScheduledTime: {
      color: colors.textSecondary,
      fontSize: 13,
    },
    depCountdown: {
      color: colors.glowCyan,
      fontSize: 14,
      fontWeight: '900',
    },
    depDelayText: {
      color: colors.glowOrange,
      fontSize: 13,
      fontWeight: '600',
      marginTop: 2,
    },
    depOnTime: {
      color: colors.glowGreen,
      fontSize: 13,
      fontWeight: '600',
      marginTop: 2,
    },
    nearbyStopChip: {
      flexDirection: 'row',
      alignItems: 'center',
      backgroundColor: 'rgba(102, 252, 241, 0.05)',
      borderWidth: 1,
      borderColor: colors.glowCyan,
      borderRadius: 16,
      paddingVertical: 5,
      paddingHorizontal: 10,
      maxWidth: 160,
    },
    nearbyStopChipActive: {
      backgroundColor: colors.glowCyan,
    },
    nearbyStopChipText: {
      color: colors.glowCyan,
      fontSize: 13,
      fontWeight: '600',
      flexShrink: 1,
    },
    nearbyStopChipTextActive: {
      color: colors.background,
    },
    nearbyStopDistance: {
      color: colors.textSecondary,
      fontSize: 13,
    },
    refreshBtn: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      borderWidth: 1,
      borderColor: colors.border,
      borderRadius: 10,
      paddingVertical: 6,
    },
    refreshBtnText: {
      color: colors.textSecondary,
      fontSize: 13,
      fontWeight: '600',
    },
    quickSettingsRow: {
      flexDirection: 'row',
      gap: 8,
      marginTop: 12,
    },
    quickConfigBtn: {
      flex: 1,
      flexDirection: 'row',
      alignItems: 'center',
      backgroundColor: 'rgba(255,255,255,0.03)',
      borderWidth: 1,
      borderColor: colors.border,
      borderRadius: 10,
      paddingVertical: 10,
      paddingHorizontal: 12,
    },
    quickConfigText: {
      color: colors.textPrimary,
      fontSize: 13,
      fontWeight: '600',
    },
    // Recent Destinations styles
    recentsSection: {
      marginBottom: 4,
    },
    recentsHeaderRow: {
      flexDirection: 'row',
      alignItems: 'center',
      marginBottom: 8,
    },
    recentsLabel: {
      color: colors.textSecondary,
      fontSize: 13,
      fontWeight: '700',
      letterSpacing: 1,
    },
    recentsScroll: {
      flexGrow: 0,
    },
    recentChip: {
      flexDirection: 'row',
      alignItems: 'center',
      backgroundColor: 'rgba(102, 252, 241, 0.06)',
      borderWidth: 1,
      borderColor: 'rgba(102, 252, 241, 0.2)',
      borderRadius: 20,
      paddingVertical: 7,
      paddingHorizontal: 13,
      maxWidth: 160,
    },
    recentChipText: {
      color: colors.textPrimary,
      fontSize: 13,
      fontWeight: '600',
      flexShrink: 1,
    },
    favouriteRow: {
      flexDirection: 'row',
      alignItems: 'center',
      backgroundColor: 'rgba(255,255,255,0.03)',
      borderWidth: 1,
      borderColor: colors.border,
      borderRadius: 12,
      paddingVertical: 10,
      paddingHorizontal: 12,
      marginBottom: 8,
    },
    favouriteIconWrap: {
      width: 28,
      height: 28,
      borderRadius: 14,
      backgroundColor: 'rgba(102, 252, 241, 0.1)',
      alignItems: 'center',
      justifyContent: 'center',
      marginRight: 10,
    },
    favouriteRowText: {
      color: colors.textPrimary,
      fontSize: 13,
      fontWeight: '600',
      flex: 1,
    },
    // STATE 4 (Preview) styles
    previewPanel: {
      width: '100%',
      paddingBottom: 4,
    },
    previewLoading: {
      alignItems: 'center',
      justifyContent: 'center',
      paddingVertical: 30,
    },
    previewLoadingText: {
      color: colors.textSecondary,
      fontSize: 13,
      fontWeight: '500',
    },
    previewInfo: {
      marginTop: 8,
    },
    previewNameRow: {
      flexDirection: 'row',
      alignItems: 'center',
      marginBottom: 6,
    },
    previewSubAddress: {
      color: colors.textSecondary,
      fontSize: 13,
      lineHeight: 18,
      marginBottom: 20,
      paddingLeft: 28,
    },
    previewButtonsRow: {
      flexDirection: 'row',
      gap: 12,
      width: '100%',
    },
    previewCancelBtn: {
      flex: 1,
      alignItems: 'center',
      justifyContent: 'center',
      borderWidth: 1.5,
      borderColor: colors.border,
      borderRadius: 12,
      height: 48,
    },
    previewCancelBtnText: {
      color: colors.textSecondary,
      fontSize: 13,
      fontWeight: '800',
      letterSpacing: 0.5,
    },
    previewConfirmBtn: {
      flex: 1.5,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: colors.glowCyan,
      borderRadius: 12,
      height: 48,
      ...glowShadow(colors.glowCyan),
    },
    previewConfirmBtnText: {
      color: colors.background,
      fontSize: 13,
      fontWeight: '900',
      letterSpacing: 0.5,
    },
    targetMarkerContainer: {
      alignItems: 'center',
      justifyContent: 'center',
      width: 40,
      height: 40,
    },
    targetMarkerDot: {
      width: 14,
      height: 14,
      borderRadius: 7,
      backgroundColor: colors.glowCyan,
      borderWidth: 2,
      borderColor: colors.background,
      position: 'absolute',
      ...glowShadow(colors.glowCyan),
    },
    targetMarkerPulse: {
      width: 32,
      height: 32,
      borderRadius: 16,
      backgroundColor: 'rgba(102, 252, 241, 0.25)',
      borderWidth: 1.5,
      borderColor: colors.glowCyan,
      position: 'absolute',
    },
    floatingButtonContainer: {
      alignSelf: 'flex-end',
      marginRight: 16,
      marginBottom: 12,
      pointerEvents: 'auto',
    },
    locateButton: {
      width: 48,
      height: 48,
      borderRadius: 24,
      ...glassmorphism(0.9),
      borderWidth: 1.5,
      borderColor: colors.border,
      alignItems: 'center',
      justifyContent: 'center',
      ...glowShadow(colors.glowCyan),
    },
    // Route node markers for transit stops along polyline
    routeNodeCircleOuter: {
      width: 14,
      height: 14,
      borderRadius: 7,
      backgroundColor: 'rgba(102, 252, 241, 0.2)',
      alignItems: 'center',
      justifyContent: 'center',
      borderWidth: 1,
      borderColor: colors.glowCyan,
    },
    routeNodeCircleInner: {
      width: 6,
      height: 6,
      borderRadius: 3,
      backgroundColor: colors.glowCyan,
    },
    // Nearby stop markers on map
    nearbyStopMarkerWrapper: {
      alignItems: 'center',
      justifyContent: 'center',
    },
    nearbyStopMarker: {
      width: 24,
      height: 24,
      borderRadius: 12,
      backgroundColor: 'rgba(31, 40, 51, 0.9)',
      borderWidth: 1.5,
      borderColor: colors.glowCyan,
      alignItems: 'center',
      justifyContent: 'center',
    },
    nearbyStopMarkerActive: {
      backgroundColor: colors.glowCyan,
    },
  });
}
