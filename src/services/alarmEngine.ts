import { Platform, Vibration, Alert } from 'react-native';
import { Audio } from 'expo-av';
import { Asset } from 'expo-asset';
import * as Notifications from 'expo-notifications';
import * as Location from 'expo-location';
import { DBStation, dbApi } from './dbApi';
import { alarmSettings } from './alarmSettings';

export interface SleepSoundOption {
  id: string;
  label: string;
  emoji: string;
  url: string;
}

export const SLEEP_SOUND_OPTIONS: SleepSoundOption[] = [
  {
    id: 'rain',
    label: 'Gentle Rain',
    emoji: '🌧️',
    url: 'https://www.soundjay.com/nature/sounds/rain-07.mp3',
  },
  {
    id: 'ocean',
    label: 'Ocean Waves',
    emoji: '🌊',
    url: 'https://www.soundjay.com/nature/sounds/ocean-wave-1.mp3',
  },
  {
    id: 'white_noise',
    label: 'White Noise',
    emoji: '💤',
    url: 'https://www.soundjay.com/misc/sounds/fume-extractor-1.mp3',
  },
];


/** How the current distanceToDestinationMeters figure was derived */
export type DistanceMethod = 'stops' | 'schedule' | 'haversine' | null;

/** Auto-detected or inferred transport mode for the trip */
export type TransportMode = 'transit' | 'car' | null;

export interface TripState {
  destination: DBStation | null;
  wakeUpRadiusMeters: number;
  lineName: string;
  plannedArrivalTime: string | null;
  actualArrivalTime: string | null;
  delaySeconds: number;
  distanceToDestinationMeters: number | null;
  /** Distance captured at the moment the trip started — used for journey % calculation */
  startingDistanceMeters: number | null;
  /** Current GPS speed in m/s — used for speed-based ETA */
  currentSpeedMps: number | null;
  /** Current user coordinates — exposed for map polyline rendering */
  currentCoords: { latitude: number; longitude: number } | null;
  isTripRunning: boolean;
  isAlarmTriggered: boolean;
  isSnoozed: boolean;
  isGpsSignalWeak: boolean;
  lastLocationUpdateTime: number | null;

  // --- Smart Distance Fields ---
  /** Auto-detected transport mode for this trip */
  transportMode: TransportMode;
  /** Number of stops remaining before the destination (transit only, HAFAS data) */
  stopsToDestination: number | null;
  /** How the current distanceToDestinationMeters figure was derived */
  distanceMethod: DistanceMethod;
  /** The HAFAS tripId of the selected arrival, used for stop-sequence lookups */
  activeTripId: string | null;
  /** Full list of stop sequence points for the trip route polyline */
  routePoints: Array<{ latitude: number; longitude: number; name?: string; stationId?: string }> | null;
  /** Full list of stop sequence points for intermediate transit stop indicators */
  transitStops: Array<{ latitude: number; longitude: number; name: string; stationId: string }> | null;
  activeSleepSoundId: string | null;
  isSleepSoundLoading: boolean;
}

export type TripStateListener = (state: TripState) => void;

class AlarmEngineSingleton {
  private state: TripState = {
    destination: null,
    wakeUpRadiusMeters: 2000, // default 2km
    lineName: '',
    plannedArrivalTime: null,
    actualArrivalTime: null,
    delaySeconds: 0,
    distanceToDestinationMeters: null,
    startingDistanceMeters: null,
    currentSpeedMps: null,
    currentCoords: null,
    isTripRunning: false,
    isAlarmTriggered: false,
    isSnoozed: false,
    isGpsSignalWeak: false,
    lastLocationUpdateTime: null,
    transportMode: null,
    stopsToDestination: null,
    distanceMethod: null,
    activeTripId: null,
    routePoints: null,
    transitStops: null,
    activeSleepSoundId: null,
    isSleepSoundLoading: false,
  };

  private listeners: Set<TripStateListener> = new Set();
  private soundObject: Audio.Sound | null = null;
  private sleepSoundObject: Audio.Sound | null = null;
  private delayPollInterval: any = null;
  private snoozeTimer: any = null;
  private escalationInterval: any = null;
  private gpsCheckInterval: any = null;
  private isAudioConfigured = false;

  constructor() {
    // Configure foreground notifications handling
    Notifications.setNotificationHandler({
      handleNotification: async () => ({
        shouldShowAlert: true, // Keep for legacy SDKs
        shouldShowBanner: true, // SDK 54+ alert replacement
        shouldShowList: true,   // SDK 54+ drawer list replacement
        shouldPlaySound: true,
        shouldSetBadge: false,
      }),
    });
    // Warm up alarm settings cache from AsyncStorage
    alarmSettings.load();
  }

  /**
   * Safe public initialization called during App component mounting
   */
  async initialize() {
    try {
      await this.setupNotificationChannel();
    } catch (e) {
      console.warn('[AlarmEngine] Safe initialization of notifications failed:', e);
    }
  }

  // Subscribe UI components to state changes
  subscribe(listener: TripStateListener): () => void {
    this.listeners.add(listener);
    listener({ ...this.state });
    return () => {
      this.listeners.delete(listener);
    };
  }

  private notify() {
    this.listeners.forEach((listener) => listener({ ...this.state }));
  }

  getState(): TripState {
    return { ...this.state };
  }

  /**
   * Initializes Expo Notification channel and requests permissions
   */
  private async setupNotificationChannel() {
    await Notifications.requestPermissionsAsync({
      ios: {
        allowAlert: true,
        allowSound: true,
        allowBadge: true,
        allowCriticalAlerts: true,
      },
    });

    if (Platform.OS === 'android') {
      await Notifications.setNotificationChannelAsync('alarm-channel', {
        name: 'Critical Commuter Alarms',
        importance: Notifications.AndroidImportance.HIGH,
        vibrationPattern: [0, 250, 250, 250],
        lightColor: '#66FCF1',
        bypassDnd: true,
      });
    }
  }

  /**
   * Configures expo-av to bypass hardware mute switch (Silent Mode)
   */
  private async configureAudioSession() {
    if (this.isAudioConfigured) return;
    try {
      await Audio.setAudioModeAsync({
        allowsRecordingIOS: false,
        playsInSilentModeIOS: true, // Key bypass for iOS silent switch
        shouldDuckAndroid: true,
        playThroughEarpieceAndroid: false,
        staysActiveInBackground: true,
      });
      this.isAudioConfigured = true;
    } catch (e) {
      console.error('Failed to configure AVAudioSession:', e);
    }
  }

  /**
   * Starts tracking a new commuter trip
   */
  async startTrip(
    destination: DBStation,
    radiusMeters: number,
    lineName: string,
    plannedArrival: string,
    tripId?: string,
  ) {
    if (this.state.isTripRunning) {
      await this.stopTrip();
    }

    // Request permissions safely
    let foreStatus = 'denied';
    try {
      const { status } = await Location.getForegroundPermissionsAsync();
      foreStatus = status;
      if (foreStatus !== 'granted') {
        const res = await Location.requestForegroundPermissionsAsync();
        foreStatus = res.status;
      }
    } catch (e) {
      console.warn('Foreground location permission check/request failed. Using fallback...', e);
      foreStatus = 'granted'; // Fallback to let the app continue (since permission was already granted at boot in App.tsx)
    }

    if (foreStatus !== 'granted') {
      throw new Error('Foreground location access is required to view your route.');
    }

    // Background permission request (Required for terminated app wakeup/geofencing)
    if (Platform.OS === 'android' || Platform.OS === 'ios') {
      try {
        const { status: backStatus } = await Location.requestBackgroundPermissionsAsync();
        if (backStatus !== 'granted') {
          console.warn('Background location access denied. Background alerts might be limited.');
        }
      } catch (e) {
        console.warn('Background location permission request is not supported in this client. Falling back to foreground-only updates.', e);
      }
    }

    // Auto-detect transport mode from destination category:
    // transit stop → transit mode, address/POI → car passenger mode
    const transportMode: TransportMode =
      destination.category === 'transit' ? 'transit' : 'car';

    this.state = {
      destination,
      wakeUpRadiusMeters: radiusMeters,
      lineName,
      plannedArrivalTime: plannedArrival,
      actualArrivalTime: plannedArrival,
      delaySeconds: 0,
      distanceToDestinationMeters: null,
      startingDistanceMeters: null,
      currentSpeedMps: null,
      currentCoords: null,
      isTripRunning: true,
      isAlarmTriggered: false,
      isSnoozed: false,
      isGpsSignalWeak: false,
      lastLocationUpdateTime: Date.now(),
      transportMode,
      stopsToDestination: null,
      distanceMethod: null,
      activeTripId: tripId ?? null,
      routePoints: null,
      transitStops: null,
      activeSleepSoundId: null,
      isSleepSoundLoading: false,
    };
    this.notify();

    // Fetch routing coordinates asynchronously to prevent blocking the UI
    (async () => {
      try {
        // Fetch OSRM road coordinates for both transit and car modes to draw actual road polyline
        const currentLoc = await Location.getLastKnownPositionAsync() || await Location.getCurrentPositionAsync();
        if (currentLoc) {
          const points = await dbApi.getCarRoute(
            currentLoc.coords.latitude,
            currentLoc.coords.longitude,
            destination.location.latitude,
            destination.location.longitude
          );
          if (points.length > 0) {
            this.state.routePoints = points;
            this.notify();
          }
        }

        // For transit mode, also fetch station stop sequence in parallel for intermediate circles
        if (transportMode === 'transit' && (tripId || this.state.activeTripId)) {
          const tId = tripId || this.state.activeTripId || '';
          const stops = await dbApi.getTripStops(tId);
          if (stops.length > 0) {
            const pts = stops
              .filter(s => s.location)
              .map(s => ({
                latitude: s.location!.latitude,
                longitude: s.location!.longitude,
                name: s.name,
                stationId: s.stationId,
              }));
            if (pts.length > 0) {
              this.state.transitStops = pts;
              this.notify();
            }
          }
        }
      } catch (e) {
        console.warn('[AlarmEngine] Failed to fetch initial route geometry:', e);
      }
    })();

    // Start background location updates (Task registered in backgroundTasks.ts)
    try {
      const isBgAvailable = await Location.isBackgroundLocationAvailableAsync();
      if (isBgAvailable) {
        await Location.startLocationUpdatesAsync('BACKGROUND_LOCATION_WAKEUP_TASK', {
          accuracy: Location.Accuracy.High,
          distanceInterval: 10, // Update every 10 meters
          deferredUpdatesInterval: 5000, // or 5 seconds
          foregroundService: {
            notificationTitle: 'Naptrip Active Trip',
            notificationBody: `Monitoring journey to ${destination.name}...`,
            notificationColor: '#45A29E',
          },
        });
      } else {
        console.warn('[AlarmEngine] Background location updates are not available in this environment (e.g. Expo Go on iOS).');
      }
    } catch (e) {
      console.warn('Background location updates not supported or configured (expected in Expo Go):', e);
      // Fallback: request simple location watcher if startLocationUpdatesAsync fails
    }

    // Start Real-Time Delay Polling loop (every 5 minutes)
    this.startDelayMonitoring();
    this.startGpsMonitor();

    // Fetch initial location immediately to calculate distance and prevent "Calculating..." UI freeze
    (async () => {
      try {
        const initialLoc = await Location.getCurrentPositionAsync({
          accuracy: Location.Accuracy.Balanced,
        });
        this.checkLocation(initialLoc.coords.latitude, initialLoc.coords.longitude);
      } catch (e) {
        console.warn('Failed to fetch initial high-accuracy location for distance calculation:', e);
        // Fallback: Use last known position for an immediate update if GPS lock is slow indoors
        try {
          const lastLoc = await Location.getLastKnownPositionAsync();
          if (lastLoc) {
            this.checkLocation(lastLoc.coords.latitude, lastLoc.coords.longitude);
          }
        } catch {}
      }
    })();
  }

  /**
   * Stops the current active trip and clean up sensors/timers
   */
  async stopTrip() {
    this.state.isTripRunning = false;
    this.state.isAlarmTriggered = false;
    this.state.isSnoozed = false;
    this.state.distanceToDestinationMeters = null;
    this.state.startingDistanceMeters = null;
    this.state.currentSpeedMps = null;
    this.state.currentCoords = null;
    this.state.transportMode = null;
    this.state.stopsToDestination = null;
    this.state.distanceMethod = null;
    this.state.activeTripId = null;
    this.state.routePoints = null;
    this.state.transitStops = null;
    this.notify();

    // Stop audio & vibration
    await this.stopAudioAndVibration();
    await this.stopSleepSound(0);

    // Stop location updates
    try {
      const isRegistered = await Location.hasStartedLocationUpdatesAsync('BACKGROUND_LOCATION_WAKEUP_TASK');
      if (isRegistered) {
        await Location.stopLocationUpdatesAsync('BACKGROUND_LOCATION_WAKEUP_TASK');
      }
    } catch (e) {
      console.warn('Error stopping background location task (expected in Expo Go):', e);
    }

    // Stop delay timers
    if (this.delayPollInterval) {
      clearInterval(this.delayPollInterval);
      this.delayPollInterval = null;
    }
    if (this.snoozeTimer) {
      clearTimeout(this.snoozeTimer);
      this.snoozeTimer = null;
    }
    if (this.gpsCheckInterval) {
      clearInterval(this.gpsCheckInterval);
      this.gpsCheckInterval = null;
    }
  }

  /**
   * Checks current device coordinates against destination to trigger alarm.
   * Applies mode-specific Haversine multiplier:
   *   transit → ×1.2 (routes curve ~20% more than straight line)
   *   car     → ×1.35 (road networks add ~35% vs crow-fly distance)
   */
  checkLocation(latitude: number, longitude: number, speedMps?: number | null) {
    if (!this.state.isTripRunning || !this.state.destination || this.state.isAlarmTriggered) return;

    const dest = this.state.destination.location;
    const rawDistance = this.calculateDistance(
      latitude,
      longitude,
      dest.latitude,
      dest.longitude
    );

    // Apply per-mode correction multiplier
    const multiplier = this.state.transportMode === 'car' ? 1.35 : 1.2;
    const correctedDistance = rawDistance * multiplier;
    const roundedDistance = Math.round(correctedDistance);

    // Capture the starting distance once on the first valid location update
    if (this.state.startingDistanceMeters === null && roundedDistance > 0) {
      this.state.startingDistanceMeters = roundedDistance;
    }

    this.state.distanceToDestinationMeters = roundedDistance;
    // Only set distanceMethod here if stops haven't already been resolved
    if (this.state.distanceMethod !== 'stops' && this.state.distanceMethod !== 'schedule') {
      this.state.distanceMethod = 'haversine';
    }
    this.state.currentCoords = { latitude, longitude };
    this.state.isGpsSignalWeak = false;
    this.state.lastLocationUpdateTime = Date.now();

    // Update speed (m/s) — clamp negatives from GPS to null
    if (speedMps !== undefined && speedMps !== null && speedMps >= 0) {
      this.state.currentSpeedMps = speedMps;
    }

    this.notify();

    // Geofence Trigger Condition: use raw Haversine distance for the physical radius check
    // (the corrected distance is for display only — the geofence circle on the map is still Haversine-based)
    if (rawDistance <= this.state.wakeUpRadiusMeters && !this.state.isSnoozed) {
      this.triggerAlarm('Entered Target Wakeup Radius');
    }
  }

  /**
   * Triggers the physical high-priority alarm override
   */
  async triggerAlarm(reason: string) {
    if (this.state.isAlarmTriggered) return;

    console.log(`[ALARM ENGINE] 🚨 triggerAlarm() TRIGGERED! Reason: "${reason}"`);

    // Fade out sleep sound asynchronously to transition smoothly to alarm
    this.stopSleepSound(1500).catch(err => console.warn('Fade out sleep sound failed:', err));

    this.state.isAlarmTriggered = true;
    this.state.isSnoozed = false;
    this.notify();

    // 1. Trigger Notification using Expo-Notifications
    try {
      await Notifications.scheduleNotificationAsync({
        content: {
          title: '⏰ Wake Up, Commuter!',
          body: `${reason}: Approaching ${this.state.destination?.name || 'your stop'}`,
          sound: true,
          data: { destinationName: this.state.destination?.name || '' },
        },
        trigger: null, // deliver immediately
      });
    } catch (e) {
      console.error('Failed to trigger Expo Notification:', e);
    }

    // 2. Play Audio — use chosen ringtone, starting at escalated or full volume
    await this.configureAudioSession();
    try {
      if (this.soundObject) {
        await this.soundObject.unloadAsync();
      }

      const settings = alarmSettings.get();
      const ringtoneSource = alarmSettings.getRingtoneSource();
      const startVolume = settings.escalateVolume ? 0.5 : 1.0;

      // Use expo-asset for local require() sources to get a file:// URI (bypasses iOS ATS)
      let resolvedSource = ringtoneSource;
      if (typeof ringtoneSource === 'number') {
        // It's a require() module number
        const asset = Asset.fromModule(ringtoneSource);
        await asset.downloadAsync();
        resolvedSource = asset.localUri ? { uri: asset.localUri } : ringtoneSource;
      }

      const { sound } = await Audio.Sound.createAsync(
        resolvedSource,
        { shouldPlay: true, isLooping: true, volume: startVolume }
      );
      this.soundObject = sound;

      // Escalation: increase volume by 10% every 10 seconds until max
      if (settings.escalateVolume) {
        let currentVolume = startVolume;
        this.escalationInterval = setInterval(async () => {
          if (!this.soundObject || currentVolume >= 1.0) {
            clearInterval(this.escalationInterval);
            this.escalationInterval = null;
            return;
          }
          currentVolume = Math.min(1.0, currentVolume + 0.1);
          try {
            await this.soundObject.setVolumeAsync(currentVolume);
          } catch {
            clearInterval(this.escalationInterval);
            this.escalationInterval = null;
          }
        }, 10_000);
      }
    } catch (e) {
      console.error('Failed to play alarm audio:', e);
    }

    // 3. Keep Vibrating persistently
    this.startVibrationLoop();
  }

  private startVibrationLoop() {
    const pattern = [500, 500, 500, 500]; // Active, Idle, Active, Idle
    Vibration.vibrate(pattern, true); // Loop set to true
  }

  private async stopAudioAndVibration() {
    Vibration.cancel();

    // Stop escalation ramp
    if (this.escalationInterval) {
      clearInterval(this.escalationInterval);
      this.escalationInterval = null;
    }

    if (this.soundObject) {
      try {
        await this.soundObject.stopAsync();
        await this.soundObject.unloadAsync();
        this.soundObject = null;
      } catch (e) {
        console.error('Error stopping sound:', e);
      }
    }
  }

  /**
   * Snoozes the alarm for 5 minutes
   */
  async snoozeAlarm() {
    if (!this.state.isAlarmTriggered) return;

    this.state.isAlarmTriggered = false;
    this.state.isSnoozed = true;
    this.notify();

    await this.stopAudioAndVibration();

    // Re-trigger alarm in 5 minutes
    if (this.snoozeTimer) clearTimeout(this.snoozeTimer);
    this.snoozeTimer = setTimeout(() => {
      if (this.state.isTripRunning && this.state.isSnoozed) {
        this.triggerAlarm('Snooze Expired');
      }
    }, 5 * 60 * 1000);
  }

  /**
   * Dismisses alarm, completes trip
   */
  async dismissAlarm() {
    await this.stopTrip();
  }

  /**
   * Polling delay stats from DB API
   */
  private startDelayMonitoring() {
    if (this.delayPollInterval) clearInterval(this.delayPollInterval);

    // Check immediately, then every 5 minutes
    this.checkDBDelays();
    this.delayPollInterval = setInterval(() => {
      this.checkDBDelays();
    }, 5 * 60 * 1000);
  }

  private startGpsMonitor() {
    if (this.gpsCheckInterval) clearInterval(this.gpsCheckInterval);
    this.state.isGpsSignalWeak = false;
    this.state.lastLocationUpdateTime = Date.now();

    this.gpsCheckInterval = setInterval(() => {
      if (!this.state.isTripRunning) {
        clearInterval(this.gpsCheckInterval);
        this.gpsCheckInterval = null;
        return;
      }

      const lastUpdate = this.state.lastLocationUpdateTime;
      if (lastUpdate && Date.now() - lastUpdate > 30000) {
        if (!this.state.isGpsSignalWeak) {
          this.state.isGpsSignalWeak = true;
          this.notify();
          console.warn('[AlarmEngine] ⚠️ GPS signal lost for more than 30s. Displaying weak signal warning and enabling schedule fallback.');
        }
      }
    }, 5000);
  }

  private async checkDBDelays() {
    if (!this.state.isTripRunning || !this.state.destination) return;

    // Skip delay monitoring and backup alarms if no specific train is selected (rely on GPS geofence)
    if (!this.state.lineName) return;

    const dest = this.state.destination;
    const arrivals = await dbApi.getStationArrivals(dest.id);

    // Try to match our train line (e.g. ICE 78, S3, RE1)
    const matchingArrival = arrivals.find((arr) => {
      return arr.line.name.toLowerCase().includes(this.state.lineName.toLowerCase());
    });

    if (matchingArrival) {
      const delay = matchingArrival.delay || 0;
      this.state.delaySeconds = delay;

      const plannedTime = new Date(matchingArrival.plannedWhen);
      const actualTime = new Date(plannedTime.getTime() + delay * 1000);

      this.state.actualArrivalTime = actualTime.toISOString();

      // --- Stop-count update (piggybacked on delay poll, no extra API budget) ---
      // Use the activeTripId if stored, otherwise fall back to the matched arrival's tripId
      const tripId = this.state.activeTripId || matchingArrival.tripId;
      if (tripId && this.state.transportMode === 'transit') {
        const stops = await this.calculateStopsRemaining(tripId, dest.name);
        if (stops !== null) {
          this.state.stopsToDestination = stops;
          this.state.distanceMethod = 'stops';
        } else if (this.state.distanceMethod !== 'haversine') {
          // Fall back to schedule-based time remaining as secondary signal
          const timeRemainingMs = actualTime.getTime() - Date.now();
          if (timeRemainingMs > 0) {
            this.state.stopsToDestination = null;
            this.state.distanceMethod = 'schedule';
          }
        }
      } else if (this.state.transportMode === 'transit' && this.state.distanceMethod !== 'stops') {
        // No tripId available but we have schedule data → use time-based fallback
        const timeRemainingMs = actualTime.getTime() - Date.now();
        if (timeRemainingMs > 0) {
          this.state.distanceMethod = 'schedule';
        }
      }

      this.notify();

      // HYBRID FALLBACK CHECK
      // If we are within 3 minutes of scheduled real-time arrival, and GPS hasn't triggered yet, wake them up!
      // ONLY trigger this backup if we are within 10 km of the station (so we don't trigger when 100 km away!)
      // ALSO trigger if we are in a tunnel (GPS signal weak) and reach estimated arrival time, regardless of distance.
      const timeRemainingMs = actualTime.getTime() - Date.now();
      const isCloseEnough = 
        (this.state.distanceToDestinationMeters !== null && this.state.distanceToDestinationMeters <= 10000) ||
        this.state.isGpsSignalWeak;

      if (timeRemainingMs <= 3 * 60 * 1000 && isCloseEnough && !this.state.isAlarmTriggered && !this.state.isSnoozed) {
        this.triggerAlarm(
          this.state.isGpsSignalWeak 
            ? 'Backup GPS Offline Tunnel Timer Expired' 
            : 'Backup Hybrid Arrival Timer Expired'
        );
      }
    }
  }

  /**
   * Calculates how many stops remain before the destination on a given HAFAS trip.
   * Walks the trip's stopover sequence, finds stops whose departure time is in the future
   * (i.e., not yet passed), then counts from the first future stop up to and including
   * the destination stop.
   *
   * Returns null if stop data is unavailable or the destination can't be matched.
   */
  private async calculateStopsRemaining(
    tripId: string,
    destinationName: string,
  ): Promise<number | null> {
    try {
      const stops = await dbApi.getTripStops(tripId);
      if (!stops || stops.length === 0) return null;

      const now = Date.now();
      const destNameLower = destinationName.toLowerCase();

      // Find the index of our destination stop
      const destIndex = stops.findIndex((s) =>
        s.name.toLowerCase().includes(destNameLower) ||
        destNameLower.includes(s.name.toLowerCase())
      );
      if (destIndex === -1) return null;

      // Find the first stop that hasn't departed yet (its planned departure is in the future)
      // This represents where the train currently is / next stop
      const firstFutureIndex = stops.findIndex((s, i) => {
        if (i >= destIndex) return false; // Don't look past destination
        const dep = s.plannedDeparture ? new Date(s.plannedDeparture).getTime() : null;
        return dep !== null && dep > now;
      });

      if (firstFutureIndex === -1) {
        // All intermediate stops may have already been passed, or the train is at/near dest
        // Check if destination stop itself is still upcoming
        const destArr = stops[destIndex].plannedArrival;
        if (destArr && new Date(destArr).getTime() > now) {
          return 1; // Just the destination stop left
        }
        return 0; // Already arrived
      }

      // Count = destination index - first future index (inclusive of destination)
      return destIndex - firstFutureIndex + 1;
    } catch (e) {
      console.warn('[AlarmEngine] calculateStopsRemaining failed:', e);
      return null;
    }
  }

  async playSleepSound(soundId: string) {
    // Stop current sleep sound if any
    await this.stopSleepSound(0);

    this.state.isSleepSoundLoading = true;
    this.state.activeSleepSoundId = soundId;
    this.notify();

    const option = SLEEP_SOUND_OPTIONS.find((s) => s.id === soundId);
    if (!option) {
      this.state.isSleepSoundLoading = false;
      this.state.activeSleepSoundId = null;
      this.notify();
      return;
    }

    try {
      await this.configureAudioSession();
      const { sound } = await Audio.Sound.createAsync(
        { uri: option.url },
        { shouldPlay: true, isLooping: true, volume: 0.4 }
      );
      this.sleepSoundObject = sound;
      this.state.isSleepSoundLoading = false;
      this.notify();
    } catch (e) {
      console.warn('[AlarmEngine] Failed to play sleep sound:', e);
      this.state.isSleepSoundLoading = false;
      this.state.activeSleepSoundId = null;
      this.notify();
      Alert.alert('Playback Error', 'Unable to stream ambient sleep sound. Please verify your internet connection.');
    }
  }

  async stopSleepSound(fadeMs = 1500) {
    if (this.sleepSoundObject) {
      const sound = this.sleepSoundObject;
      this.sleepSoundObject = null; // Clear reference immediately

      try {
        if (fadeMs > 0) {
          const steps = 10;
          const stepTime = fadeMs / steps;
          let currentVol = 0.4;
          for (let i = 0; i < steps; i++) {
            currentVol -= 0.4 / steps;
            if (currentVol < 0) currentVol = 0;
            try {
              await sound.setVolumeAsync(currentVol);
            } catch {}
            await new Promise((resolve) => setTimeout(resolve, stepTime));
          }
        }
        await sound.stopAsync();
        await sound.unloadAsync();
      } catch (e) {
        console.warn('[AlarmEngine] Error unloading sleep sound:', e);
      }
    }
    this.state.activeSleepSoundId = null;
    this.state.isSleepSoundLoading = false;
    this.notify();
  }

  // Haversine formula to calculate distance in meters between coordinates
  private calculateDistance(lat1: number, lon1: number, lat2: number, lon2: number): number {
    const R = 6371e3; // metres
    const phi1 = (lat1 * Math.PI) / 180;
    const phi2 = (lat2 * Math.PI) / 180;
    const deltaPhi = ((lat2 - lat1) * Math.PI) / 180;
    const deltaLambda = ((lon2 - lon1) * Math.PI) / 180;

    const a =
      Math.sin(deltaPhi / 2) * Math.sin(deltaPhi / 2) +
      Math.cos(phi1) * Math.cos(phi2) * Math.sin(deltaLambda / 2) * Math.sin(deltaLambda / 2);
    const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));

    return R * c; // in meters
  }
}

export const AlarmEngine = new AlarmEngineSingleton();
