import { Platform, Vibration, Alert } from 'react-native';
import { Audio } from 'expo-av';
import { Asset } from 'expo-asset';
import * as Notifications from 'expo-notifications';
import * as Location from 'expo-location';
import { DBStation, dbApi } from './dbApi';
import { alarmSettings } from './alarmSettings';
import { tripPersistence } from './tripPersistence';
import {
  alarmNotification,
  ALARM_NOTIFICATION_ID,
  ARRIVAL_BACKUP_TRIGGER_ID,
  SNOOZE_TRIGGER_ID,
  PRE_ALARM_NOTIFICATION_ID,
} from './alarmNotification';
import { tripHistory, TripOutcome } from './tripHistory';
import { alarmVolume } from './alarmVolume';

/** Must match the task names defined in backgroundTasks.ts */
export const BACKGROUND_LOCATION_TASK = 'BACKGROUND_LOCATION_WAKEUP_TASK';
export const GEOFENCE_TASK = 'NAPTRIP_GEOFENCE_TASK';
const SNOOZE_DURATION_MS = 5 * 60 * 1000;
/** The OS-level arrival backup rings this long before the real-time arrival. */
const ARRIVAL_BACKUP_LEAD_MS = 60 * 1000;
/** Delay polling cadence: slow while far, fast in the final stretch. */
const DELAY_POLL_FAR_MS = 5 * 60 * 1000;
const DELAY_POLL_NEAR_MS = 60 * 1000;
const DELAY_POLL_NEAR_WINDOW_MS = 15 * 60 * 1000;

/**
 * GPS accuracy tiers by distance to the destination (task 1.8).
 * Far from the stop, fewer wake-ups save battery; near it, updates are frequent.
 */
type GpsTier = 'far' | 'mid' | 'near';
const GPS_TIER_OPTIONS: Record<GpsTier, Pick<Location.LocationTaskOptions, 'accuracy' | 'distanceInterval' | 'deferredUpdatesInterval'>> = {
  far: { accuracy: Location.Accuracy.High, distanceInterval: 150, deferredUpdatesInterval: 15000 },
  mid: { accuracy: Location.Accuracy.High, distanceInterval: 50, deferredUpdatesInterval: 5000 },
  near: { accuracy: Location.Accuracy.BestForNavigation, distanceInterval: 10, deferredUpdatesInterval: 2000 },
};
/** A coarser tier is only chosen once the distance is this much beyond the boundary. */
const GPS_TIER_HYSTERESIS = 1.15;

export interface SleepSoundOption {
  id: string;
  label: string;
  emoji: string;
  /** Bundled asset (require() module id): works offline */
  source: number;
}

/** Bundled, generated noise loops (see assets/sounds/LICENSES.md). */
export const SLEEP_SOUND_OPTIONS: SleepSoundOption[] = [
  {
    id: 'pink_noise',
    label: 'Soft Noise',
    emoji: '🌧️',
    source: require('../../assets/sounds/pink_noise.wav'),
  },
  {
    id: 'brown_noise',
    label: 'Deep Rumble',
    emoji: '🌊',
    source: require('../../assets/sounds/brown_noise.wav'),
  },
  {
    id: 'white_noise',
    label: 'White Noise',
    emoji: '💤',
    source: require('../../assets/sounds/white_noise.wav'),
  },
];


/** How the current distanceToDestinationMeters figure was derived */
export type DistanceMethod = 'stops' | 'schedule' | 'haversine' | null;

/** Auto-detected or inferred transport mode for the trip */
export type TransportMode = 'transit' | 'car' | null;

/** What wakes the user (task 3.1) */
export type TriggerMode = 'distance' | 'stops' | 'minutes';
export interface TripTrigger {
  mode: TriggerMode;
  /** Stops before (stops mode) or minutes before (minutes mode); unused for distance */
  value: number;
  /** Gentle buzz one step earlier than the main alarm */
  preAlarm: boolean;
}
export const DEFAULT_TRIGGER: TripTrigger = { mode: 'distance', value: 0, preAlarm: false };
/** In stops/minutes mode, GPS still rings within this distance as a safety net */
export const SAFETY_RADIUS_METERS = 400;
/** Missed-stop check: how far past the closest point counts as "moving away" */
const MISSED_STOP_MIN_RETREAT_M = 300;
/** Above this speed (m/s, ~15 km/h) the user is in a vehicle, not walking off the platform */
const VEHICLE_SPEED_MPS = 4;
/** Stop counts older than this are not trusted (stops mode falls back to time) */
const STOPS_STALE_MS = 3 * 60 * 1000;
const MINUTES_PER_STOP_ESTIMATE = 2;
/** Minimum gap between progress-notification updates */
const PROGRESS_UPDATE_MS = 20 * 1000;

/** Human-readable trigger, e.g. "2 stops before" */
export function describeTrigger(trigger: TripTrigger, radiusMeters: number): string {
  if (trigger.mode === 'stops') return `${trigger.value} stop${trigger.value === 1 ? '' : 's'} before`;
  if (trigger.mode === 'minutes') return `${trigger.value} min before`;
  return radiusMeters >= 1000 ? `${(radiusMeters / 1000).toFixed(1)} km before` : `${Math.round(radiusMeters)} m before`;
}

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
  /** VBB/HAFAS stop id of the destination (differs from the Photon/OSM destination.id) */
  transitStopId: string | null;
  /** Where the arrival time / delay comes from, for display */
  arrivalSource: 'live' | 'schedule' | 'none';
  /** Transit provider that supplied the latest arrival data (e.g. "VBB", "BVG") */
  arrivalProvider: string | null;
  /** Full list of stop sequence points for the trip route polyline */
  routePoints: Array<{ latitude: number; longitude: number; name?: string; stationId?: string }> | null;
  /** Full list of stop sequence points for intermediate transit stop indicators */
  transitStops: Array<{ latitude: number; longitude: number; name: string; stationId: string }> | null;
  activeSleepSoundId: string | null;
  isSleepSoundLoading: boolean;
  /** What wakes the user */
  trigger: TripTrigger;
  /** True once the gentle pre-alarm has buzzed */
  preAlarmFired: boolean;
  /** Why the alarm is ringing: approaching the stop, or a probably-missed stop */
  alarmKind: 'arrival' | 'missed' | null;
  /** Estimated minutes to the destination (live arrival, else GPS speed) */
  minutesToDestination: number | null;
  /** When live train data last arrived (epoch ms); shows "N min ago" when offline */
  lastLiveUpdateAt: number | null;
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
    transitStopId: null,
    arrivalSource: 'none',
    arrivalProvider: null,
    routePoints: null,
    transitStops: null,
    activeSleepSoundId: null,
    isSleepSoundLoading: false,
    trigger: DEFAULT_TRIGGER,
    preAlarmFired: false,
    alarmKind: null,
    minutesToDestination: null,
    lastLiveUpdateAt: null,
  };

  private listeners: Set<TripStateListener> = new Set();
  private soundObject: Audio.Sound | null = null;
  private sleepSoundObject: Audio.Sound | null = null;
  private delayPollInterval: any = null;
  private snoozeTimer: any = null;
  private escalationInterval: any = null;
  private gpsCheckInterval: any = null;
  private isAudioConfigured = false;

  // --- Persistence (survives JS process death) ---
  /** Epoch ms when the current trip started */
  private startedAt: number | null = null;
  /** Epoch ms at which a snoozed alarm rings again */
  private snoozeUntil: number | null = null;
  /** Once true, in-memory state is authoritative and storage is never re-read */
  private hydrated = false;
  private hydratePromise: Promise<void> | null = null;

  /** Currently applied GPS accuracy tier (null = background updates not running) */
  private gpsTier: GpsTier | null = null;
  private isChangingGpsTier = false;
  /** Epoch ms of the last delay API poll */
  private lastDelayPollAt = 0;
  /** Arrival time the OS backup alarm is currently scheduled for */
  private scheduledBackupFor: number | null = null;
  /** Latest straight-line GPS distance (m) to the destination */
  private lastRawDistance: number | null = null;
  /** Closest straight-line distance reached so far (missed-stop detection) */
  private minRawDistance: number | null = null;
  /** First GPS distance of this trip: missed-stop needs real progress towards the stop */
  private firstRawDistance: number | null = null;
  private missedStopFired = false;
  /** History bookkeeping */
  private alarmFiredAt: number | null = null;
  private snoozeCount = 0;
  private lastProgressUpdateAt = 0;
  /** When the stop count was last refreshed from live data */
  private lastStopsUpdateAt: number | null = null;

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

  /** Writes the resumable part of the running trip to storage. */
  private async persist() {
    if (!this.state.isTripRunning || !this.state.destination) return;
    await tripPersistence.save({
      startedAt: this.startedAt ?? Date.now(),
      destination: this.state.destination,
      wakeUpRadiusMeters: this.state.wakeUpRadiusMeters,
      lineName: this.state.lineName,
      plannedArrivalTime: this.state.plannedArrivalTime,
      actualArrivalTime: this.state.actualArrivalTime,
      delaySeconds: this.state.delaySeconds,
      startingDistanceMeters: this.state.startingDistanceMeters,
      transportMode: this.state.transportMode,
      activeTripId: this.state.activeTripId,
      transitStopId: this.state.transitStopId,
      isAlarmTriggered: this.state.isAlarmTriggered,
      isSnoozed: this.state.isSnoozed,
      snoozeUntil: this.snoozeUntil,
      trigger: this.state.trigger,
      preAlarmFired: this.state.preAlarmFired,
      alarmKind: this.state.alarmKind,
      alarmFiredAt: this.alarmFiredAt,
      snoozeCount: this.snoozeCount,
    });
  }

  /**
   * Restores a trip saved before the JS process was killed. Safe to call many
   * times and from both the background task and the UI: it reads storage only
   * once per process, and never overrides a trip already running in memory.
   */
  hydrate(): Promise<void> {
    if (this.hydrated) return Promise.resolve();
    if (!this.hydratePromise) {
      this.hydratePromise = this.restoreFromStorage().finally(() => {
        this.hydrated = true;
      });
    }
    return this.hydratePromise;
  }

  private async restoreFromStorage() {
    const saved = await tripPersistence.load();
    // A trip started while we were reading storage wins.
    if (!saved || this.state.isTripRunning) return;

    console.log(`[AlarmEngine] Restoring persisted trip to "${saved.destination.name}"`);
    this.startedAt = saved.startedAt;
    this.snoozeUntil = saved.snoozeUntil;
    // The OS updates are usually still running, but in an unknown tier. Assume the
    // coarsest so the first fix re-applies the right one (safe from the background:
    // expo-location only swaps the location request, not the foreground service).
    this.gpsTier = 'far';
    this.state = {
      ...this.state,
      destination: saved.destination,
      wakeUpRadiusMeters: saved.wakeUpRadiusMeters,
      lineName: saved.lineName,
      plannedArrivalTime: saved.plannedArrivalTime,
      actualArrivalTime: saved.actualArrivalTime,
      delaySeconds: saved.delaySeconds,
      distanceToDestinationMeters: null,
      startingDistanceMeters: saved.startingDistanceMeters,
      currentSpeedMps: null,
      currentCoords: null,
      isTripRunning: true,
      isAlarmTriggered: false,
      isSnoozed: saved.isSnoozed,
      isGpsSignalWeak: false,
      lastLocationUpdateTime: Date.now(),
      transportMode: saved.transportMode,
      stopsToDestination: null,
      distanceMethod: null,
      activeTripId: saved.activeTripId,
      transitStopId: saved.transitStopId ?? null,
      arrivalSource: saved.activeTripId ? 'schedule' : 'none',
      arrivalProvider: null,
      routePoints: null,
      transitStops: null,
      activeSleepSoundId: null,
      isSleepSoundLoading: false,
      trigger: saved.trigger ?? DEFAULT_TRIGGER,
      preAlarmFired: saved.preAlarmFired ?? false,
      alarmKind: null,
      minutesToDestination: null,
      lastLiveUpdateAt: null,
    };
    this.alarmFiredAt = saved.alarmFiredAt ?? null;
    this.snoozeCount = saved.snoozeCount ?? 0;
    this.lastRawDistance = null;
    this.minRawDistance = null;
    this.firstRawDistance = null;
    this.missedStopFired = saved.alarmKind === 'missed';
    this.notify();

    this.startDelayMonitoring();
    this.startGpsMonitor();
    // OS-scheduled backups (AlarmManager) survive process death, so they are
    // normally still pending; re-scheduling is idempotent and covers a reboot.
    if (saved.isSnoozed && saved.snoozeUntil) {
      alarmNotification.scheduleAt(SNOOZE_TRIGGER_ID, saved.snoozeUntil, saved.destination.name, 'Snooze ended');
    }
    this.scheduleArrivalBackup();
    this.loadRouteGeometry();

    if (saved.isAlarmTriggered) {
      // The alarm was ringing and never dismissed when the process died: ring again.
      await this.triggerAlarm('Alarm restored after app restart', saved.alarmKind ?? 'arrival');
    } else if (saved.isSnoozed) {
      const remaining = (saved.snoozeUntil ?? 0) - Date.now();
      if (remaining <= 0) {
        await this.triggerAlarm('Snooze Expired');
      } else {
        this.scheduleSnoozeTimer(remaining);
      }
    }
  }

  /**
   * Call once when the UI launches. Restores any persisted trip and makes the
   * OS location task match it: restarts updates for a restored trip whose
   * updates were stopped, and stops orphaned updates when no trip is running.
   */
  async resumeAfterLaunch() {
    await this.hydrate();
    let started = false;
    let geofenceStarted = false;
    try {
      started = await Location.hasStartedLocationUpdatesAsync(BACKGROUND_LOCATION_TASK);
      geofenceStarted = await Location.hasStartedGeofencingAsync(GEOFENCE_TASK);
    } catch (e) {
      console.warn('[AlarmEngine] Could not query background location task state:', e);
      return;
    }

    if (this.state.isTripRunning && this.state.destination) {
      if (!started) {
        await this.startBackgroundUpdates(this.state.destination.name, 'near');
      }
      if (!geofenceStarted && !this.state.isAlarmTriggered && !this.state.isSnoozed) {
        await this.startGeofence();
      }
    } else {
      if (started) {
        try {
          await Location.stopLocationUpdatesAsync(BACKGROUND_LOCATION_TASK);
        } catch (e) {
          console.warn('[AlarmEngine] Failed to stop orphaned location updates:', e);
        }
      }
      if (geofenceStarted) await this.stopGeofence();
      await alarmNotification.cancelAll();
    }
  }

  /**
   * Starts (or re-configures) OS background location updates that feed the
   * background task. Calling it again while running only swaps the location
   * request options; expo-location never restarts the foreground service then.
   */
  private async startBackgroundUpdates(destinationName: string, tier: GpsTier) {
    try {
      const isBgAvailable = await Location.isBackgroundLocationAvailableAsync();
      if (!isBgAvailable) {
        console.warn('[AlarmEngine] Background location updates are not available in this environment (e.g. Expo Go on iOS).');
        return;
      }
      await Location.startLocationUpdatesAsync(BACKGROUND_LOCATION_TASK, {
        ...GPS_TIER_OPTIONS[tier],
        foregroundService: {
          notificationTitle: 'Naptrip Active Trip',
          notificationBody: `Monitoring journey to ${destinationName}...`,
          notificationColor: '#45A29E',
          // Keep tracking when the user swipes the app away from Recents
          killServiceOnDestroy: false,
        },
      });
      this.gpsTier = tier;
    } catch (e) {
      console.warn('Background location updates not supported or configured (expected in Expo Go):', e);
    }
  }

  /** Picks the GPS tier for a raw distance, with hysteresis toward coarser tiers. */
  private desiredGpsTier(rawDistance: number): GpsTier {
    const radius = this.state.wakeUpRadiusMeters;
    const nearLimit = Math.max(3000, radius * 2);
    const midLimit = Math.max(20000, radius * 4);
    const target: GpsTier = rawDistance <= nearLimit ? 'near' : rawDistance <= midLimit ? 'mid' : 'far';

    const order: GpsTier[] = ['near', 'mid', 'far'];
    const current = this.gpsTier;
    if (!current || order.indexOf(target) <= order.indexOf(current)) return target; // finer: switch now
    // Coarser: only once clearly past the boundary, to avoid flapping at the edge
    const boundary = current === 'near' ? nearLimit : midLimit;
    return rawDistance > boundary * GPS_TIER_HYSTERESIS ? target : current;
  }

  private async maybeChangeGpsTier(rawDistance: number) {
    if (this.gpsTier === null || this.isChangingGpsTier || !this.state.destination) return;
    const tier = this.desiredGpsTier(rawDistance);
    if (tier === this.gpsTier) return;
    this.isChangingGpsTier = true;
    try {
      console.log(`[AlarmEngine] GPS tier ${this.gpsTier} → ${tier} (${Math.round(rawDistance)} m away)`);
      await this.startBackgroundUpdates(this.state.destination.name, tier);
    } finally {
      this.isChangingGpsTier = false;
    }
  }

  /**
   * Loads the line drawn on the map (task 3.6): the real track of the selected
   * train when there is one, a road route for car trips. Transit trips without a
   * selected train get no route, and the map shows a straight dashed line instead.
   */
  private async loadRouteGeometry() {
    const dest = this.state.destination;
    if (!dest) return;
    const tripId = this.state.activeTripId;
    try {
      let points: Array<{ latitude: number; longitude: number }> = [];
      let stopsOnRoute: NonNullable<TripState['transitStops']> | null = null;

      if (this.state.transportMode === 'transit' && tripId) {
        const stopId = await this.resolveTransitStopId();
        points = await dbApi.getTripPolyline(tripId, { stopId, ...dest.location });

        // Intermediate stop markers, up to and including the destination
        const stops = await dbApi.getTripStops(tripId);
        const wanted = stopId ? dbApi.sanitizeStationId(stopId) : null;
        let destIndex = -1; // last match (circle lines can list a stop twice)
        if (wanted) {
          for (let i = stops.length - 1; i >= 0 && destIndex === -1; i--) {
            if (dbApi.sanitizeStationId(stops[i].stationId) === wanted) destIndex = i;
          }
        }
        if (destIndex === -1) destIndex = stops.length - 1;
        stopsOnRoute = stops
          .slice(0, destIndex + 1)
          .filter((s) => s.location)
          .map((s) => ({
            latitude: s.location!.latitude,
            longitude: s.location!.longitude,
            name: s.name,
            stationId: s.stationId,
          }));
      } else if (this.state.transportMode === 'car') {
        const here = await Location.getLastKnownPositionAsync() || await Location.getCurrentPositionAsync();
        if (here) {
          points = await dbApi.getCarRoute(
            here.coords.latitude,
            here.coords.longitude,
            dest.location.latitude,
            dest.location.longitude,
          );
        }
      }

      // Ignore the result if the trip changed while we were loading
      if (this.state.destination !== dest || !this.state.isTripRunning) return;
      this.state.routePoints = points.length > 1 ? points : null;
      if (stopsOnRoute && stopsOnRoute.length > 0) this.state.transitStops = stopsOnRoute;
      this.notify();
    } catch (e) {
      console.warn('[AlarmEngine] Failed to fetch route geometry:', e);
    }
  }

  /** OS geofence around the destination: a second trigger independent of the JS location stream (task 1.4). */
  private async startGeofence() {
    const dest = this.state.destination;
    if (!dest) return;
    try {
      await Location.startGeofencingAsync(GEOFENCE_TASK, [
        {
          identifier: 'naptrip-destination',
          latitude: dest.location.latitude,
          longitude: dest.location.longitude,
          radius: this.state.wakeUpRadiusMeters,
          notifyOnEnter: true,
          notifyOnExit: false,
        },
      ]);
    } catch (e) {
      console.warn('[AlarmEngine] Native geofence unavailable (needs background location):', e);
    }
  }

  private async stopGeofence() {
    try {
      if (await Location.hasStartedGeofencingAsync(GEOFENCE_TASK)) {
        await Location.stopGeofencingAsync(GEOFENCE_TASK);
      }
    } catch (e) {
      console.warn('[AlarmEngine] Failed to stop geofence:', e);
    }
  }

  /** Called by the geofence task when the device enters the destination radius. */
  async onGeofenceEnter() {
    if (!this.state.isTripRunning || this.state.isAlarmTriggered || this.state.isSnoozed) return;
    await this.triggerAlarm(
      this.state.trigger.mode === 'distance'
        ? 'Entered Target Wakeup Radius (geofence)'
        : 'Very close to your stop (geofence)'
    );
  }

  /** Called when the user taps a notification action (foreground or background). */
  async handleNotificationAction(actionId: string) {
    if (actionId === 'snooze') {
      await this.snoozeAlarm();
    }
  }

  /**
   * Schedules (or moves) an exact OS alarm shortly before the real-time arrival of the
   * selected train, so the user is woken even if GPS and the app process both fail.
   * Only used when the user picked a specific train; the "no train" fallback arrival
   * time is a guess and must not ring an alarm.
   */
  private scheduleArrivalBackup() {
    const arrival = this.state.actualArrivalTime ? new Date(this.state.actualArrivalTime).getTime() : null;
    if (!this.state.isTripRunning || !this.state.activeTripId || !arrival || !this.state.destination) return;
    // While ringing or snoozed the live alarm / snooze alarm is in charge
    if (this.state.isAlarmTriggered || this.state.isSnoozed) return;
    // In minutes mode the OS backup rings at the chosen lead time
    const lead = this.state.trigger.mode === 'minutes'
      ? this.state.trigger.value * 60 * 1000
      : ARRIVAL_BACKUP_LEAD_MS;
    const fireAt = arrival - lead;
    if (fireAt <= Date.now() || this.scheduledBackupFor === fireAt) return;
    this.scheduledBackupFor = fireAt;
    alarmNotification.scheduleAt(
      ARRIVAL_BACKUP_TRIGGER_ID,
      fireAt,
      this.state.destination.name,
      'Train arriving soon (timetable backup)',
    );
  }

  /**
   * Requests notification permission and creates the alarm channel.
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
    await alarmNotification.init();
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
    transitStopId?: string | null,
    trigger: TripTrigger = DEFAULT_TRIGGER,
  ) {
    if (this.state.isTripRunning) {
      await this.stopTrip();
    }
    // Waking by stops needs a selected train; otherwise fall back to distance
    const effectiveTrigger: TripTrigger =
      trigger.mode === 'stops' && !tripId ? { ...trigger, mode: 'distance' } : trigger;
    // In stops/minutes mode the radius is only the close-range GPS safety net
    const effectiveRadius = effectiveTrigger.mode === 'distance' ? radiusMeters : SAFETY_RADIUS_METERS;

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
      wakeUpRadiusMeters: effectiveRadius,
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
      transitStopId: transitStopId ?? null,
      // Without a selected train the arrival time is only a placeholder guess
      arrivalSource: tripId ? 'schedule' : 'none',
      arrivalProvider: null,
      routePoints: null,
      transitStops: null,
      activeSleepSoundId: null,
      isSleepSoundLoading: false,
      trigger: effectiveTrigger,
      preAlarmFired: false,
      alarmKind: null,
      minutesToDestination: null,
      lastLiveUpdateAt: null,
    };
    this.lastRawDistance = null;
    this.minRawDistance = null;
    this.firstRawDistance = null;
    this.missedStopFired = false;
    this.alarmFiredAt = null;
    this.snoozeCount = 0;
    this.lastProgressUpdateAt = 0;
    this.lastStopsUpdateAt = null;
    this.hydrated = true; // An explicitly started trip always beats stored state
    this.startedAt = Date.now();
    this.snoozeUntil = null;
    this.scheduledBackupFor = null;
    this.lastDelayPollAt = 0;
    this.notify();
    await this.persist();
    await alarmNotification.cancelAll(); // leftovers from a previous trip
    this.scheduleArrivalBackup();

    // Fetch route geometry asynchronously to prevent blocking the UI
    this.loadRouteGeometry();

    // Start background location updates (Task registered in backgroundTasks.ts).
    // Start in the mid tier; the first location fix moves it to the right tier.
    await this.startBackgroundUpdates(destination.name, 'mid');
    // Second, independent trigger: the OS geofence
    await this.startGeofence();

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
  async stopTrip(outcome: TripOutcome = 'ended') {
    // Log the finished trip (task 3.7) before its state is cleared
    if (this.state.isTripRunning && this.state.destination && this.startedAt) {
      tripHistory.record({
        destinationName: this.state.destination.name,
        category: this.state.destination.category,
        startedAt: this.startedAt,
        endedAt: Date.now(),
        outcome,
        triggerLabel: describeTrigger(this.state.trigger, this.state.wakeUpRadiusMeters),
        alarmFiredAt: this.alarmFiredAt,
        snoozeCount: this.snoozeCount,
        missedStop: this.missedStopFired,
      });
    }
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
    this.state.transitStopId = null;
    this.state.arrivalSource = 'none';
    this.state.arrivalProvider = null;
    this.state.routePoints = null;
    this.state.transitStops = null;
    this.startedAt = null;
    this.snoozeUntil = null;
    this.scheduledBackupFor = null;
    this.notify();
    await tripPersistence.clear();
    await alarmNotification.cancelAll();

    // Stop audio & vibration
    await this.stopAudioAndVibration();
    await this.stopSleepSound(0);

    // Stop location updates and the geofence
    try {
      const isRegistered = await Location.hasStartedLocationUpdatesAsync(BACKGROUND_LOCATION_TASK);
      if (isRegistered) {
        await Location.stopLocationUpdatesAsync(BACKGROUND_LOCATION_TASK);
      }
    } catch (e) {
      console.warn('Error stopping background location task (expected in Expo Go):', e);
    }
    this.gpsTier = null;
    await this.stopGeofence();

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
      this.persist(); // so journey progress survives a restart
    }

    this.state.distanceToDestinationMeters = roundedDistance;
    // Only set distanceMethod here if stops haven't already been resolved
    if (this.state.distanceMethod !== 'stops' && this.state.distanceMethod !== 'schedule') {
      this.state.distanceMethod = 'haversine';
    }
    this.state.currentCoords = { latitude, longitude };
    this.state.isGpsSignalWeak = false;
    this.state.lastLocationUpdateTime = Date.now();

    // Battery: adjust GPS accuracy to how far away the destination is
    this.maybeChangeGpsTier(rawDistance).catch((e) =>
      console.warn('[AlarmEngine] GPS tier change failed:', e)
    );

    // Update speed (m/s) — clamp negatives from GPS to null
    if (speedMps !== undefined && speedMps !== null && speedMps >= 0) {
      this.state.currentSpeedMps = speedMps;
    }

    this.lastRawDistance = rawDistance;
    this.state.minutesToDestination = this.computeMinutesLeft();
    this.notify();

    // Decide whether to ring (uses the raw Haversine distance for the physical radius;
    // the corrected distance is for display only)
    this.evaluateTriggers();
    this.updateProgressNotification();
  }

  /**
   * Minutes to the destination: from the selected train's (live) arrival time when
   * there is one, else from GPS distance and current speed. Null when unknown.
   */
  private computeMinutesLeft(): number | null {
    if (this.state.arrivalSource !== 'none' && this.state.actualArrivalTime) {
      return Math.max(0, (new Date(this.state.actualArrivalTime).getTime() - Date.now()) / 60000);
    }
    const speed = this.state.currentSpeedMps;
    const dist = this.state.distanceToDestinationMeters;
    if (speed !== null && speed >= 2 && dist !== null) return dist / speed / 60;
    return null;
  }

  /**
   * Checks every wake-up condition (tasks 3.1, 3.2): the chosen trigger, the GPS
   * safety net, missed-stop detection, and the gentle pre-alarm.
   */
  private evaluateTriggers() {
    if (!this.state.isTripRunning || this.state.isAlarmTriggered) return;
    const raw = this.lastRawDistance;
    const { trigger, wakeUpRadiusMeters: radius } = this.state;
    const stops = this.state.stopsToDestination;
    const minutes = this.state.minutesToDestination;

    // 1. Missed stop: got close, now moving away at vehicle speed
    if (raw !== null) {
      if (this.firstRawDistance === null) this.firstRawDistance = raw;
      if (this.minRawDistance === null || raw < this.minRawDistance) this.minRawDistance = raw;
      const closest = this.minRawDistance;
      // Must have actually approached (or already been woken), so starting next to
      // the stop and heading off the other way is not a "missed stop"
      const approached = this.firstRawDistance - closest >= 1000 || this.alarmFiredAt !== null;
      const wasClose = approached && closest <= Math.max(1000, radius * 1.5);
      const retreat = raw - closest;
      const speed = this.state.currentSpeedMps;
      const inVehicle = speed !== null ? speed >= VEHICLE_SPEED_MPS : retreat >= 2 * MISSED_STOP_MIN_RETREAT_M;
      if (
        !this.missedStopFired &&
        wasClose &&
        retreat >= Math.max(MISSED_STOP_MIN_RETREAT_M, closest * 0.2) &&
        inVehicle
      ) {
        this.missedStopFired = true;
        this.triggerAlarm('You may have passed your stop', 'missed');
        return;
      }
    }

    if (this.state.isSnoozed) return; // the snooze timer decides when to ring again

    // 2. Main trigger
    let reason: string | null = null;
    if (trigger.mode === 'distance') {
      if (raw !== null && raw <= radius) reason = 'Entered Target Wakeup Radius';
    } else if (trigger.mode === 'stops') {
      if (stops !== null && stops <= trigger.value) reason = `${stops} stop${stops === 1 ? '' : 's'} to go`;
      // Stop count gone stale (offline, API down): estimate from the arrival time instead,
      // at roughly 2 minutes per stop, so a frozen count can't delay the alarm
      const stopsStale = this.lastStopsUpdateAt === null || Date.now() - this.lastStopsUpdateAt > STOPS_STALE_MS;
      if (!reason && stopsStale && this.state.arrivalSource !== 'none' && minutes !== null &&
          minutes <= trigger.value * MINUTES_PER_STOP_ESTIMATE) {
        reason = `About ${Math.max(1, Math.round(minutes))} min to go`;
      }
    } else if (minutes !== null && minutes <= trigger.value) {
      reason = `About ${Math.max(1, Math.round(minutes))} min to go`;
    }
    // GPS safety net for stops/minutes mode (wakeUpRadiusMeters is the safety radius there)
    if (!reason && trigger.mode !== 'distance' && raw !== null && raw <= radius) {
      reason = 'Very close to your stop';
    }
    if (reason) {
      this.triggerAlarm(reason);
      return;
    }

    // 3. Gentle pre-alarm one step earlier
    if (trigger.preAlarm && !this.state.preAlarmFired) {
      let text: string | null = null;
      if (trigger.mode === 'distance' && raw !== null && raw <= radius * 2) {
        text = 'Your stop is coming up soon.';
      } else if (trigger.mode === 'stops' && stops !== null && stops <= trigger.value + 1) {
        text = `${stops} stops to go. The alarm rings at ${trigger.value}.`;
      } else if (trigger.mode === 'minutes' && minutes !== null && minutes <= trigger.value + 5) {
        text = `About ${Math.max(1, Math.round(minutes))} min to go.`;
      }
      if (text) this.firePreAlarm(text);
    }
  }

  private firePreAlarm(text: string) {
    this.state.preAlarmFired = true;
    this.notify();
    this.persist();
    Vibration.vibrate([0, 400, 250, 400]);
    alarmNotification.showPreAlarm(this.state.destination?.name ?? '', text);
  }

  /** Short headline for notifications, e.g. "3 stops" / "~12 min" / "4.2 km". */
  private headlineText(): string {
    const stops = this.state.stopsToDestination;
    if (stops !== null) return stops === 0 ? 'Arriving' : `${stops} stop${stops === 1 ? '' : 's'}`;
    const minutes = this.state.minutesToDestination;
    if (minutes !== null) return `~${Math.max(1, Math.round(minutes))} min`;
    const d = this.state.distanceToDestinationMeters;
    if (d !== null) return d >= 1000 ? `${(d / 1000).toFixed(1)} km` : `${Math.round(d)} m`;
    return 'On the way';
  }

  /** Quiet ongoing notification with live progress (task 3.3), throttled. */
  private updateProgressNotification(force = false) {
    if (!this.state.isTripRunning || this.state.isAlarmTriggered || !this.state.destination) return;
    const now = Date.now();
    if (!force && now - this.lastProgressUpdateAt < PROGRESS_UPDATE_MS) return;
    this.lastProgressUpdateAt = now;
    const parts: string[] = [];
    if (this.state.arrivalSource !== 'none' && this.state.actualArrivalTime) {
      const t = new Date(this.state.actualArrivalTime).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
      parts.push(`Arrives ${t}${this.state.arrivalSource === 'live' ? ' (live)' : ''}`);
    }
    parts.push(`Wakes you ${describeTrigger(this.state.trigger, this.state.wakeUpRadiusMeters)}`);
    if (this.state.isSnoozed) parts.push('Snoozed');
    alarmNotification.showProgress(`${this.headlineText()} to ${this.state.destination.name}`, parts.join(' · '));
  }

  /**
   * Triggers the physical high-priority alarm override
   */
  async triggerAlarm(reason: string, kind: 'arrival' | 'missed' = 'arrival') {
    if (this.state.isAlarmTriggered) return;

    console.log(`[ALARM ENGINE] 🚨 triggerAlarm() TRIGGERED! Reason: "${reason}"`);

    // Fade out sleep sound asynchronously to transition smoothly to alarm
    this.stopSleepSound(1500).catch(err => console.warn('Fade out sleep sound failed:', err));

    this.state.isAlarmTriggered = true;
    this.state.isSnoozed = false;
    this.state.alarmKind = kind;
    this.snoozeUntil = null;
    if (this.alarmFiredAt === null) this.alarmFiredAt = Date.now();
    this.notify();
    await this.persist(); // if the process dies now, the alarm rings again on restore

    // 1. Alarm notification: full-screen intent turns the screen on over the lock screen.
    //    Pending OS backups are no longer needed; the live alarm replaces them.
    await Promise.all([
      alarmNotification.cancel(SNOOZE_TRIGGER_ID),
      alarmNotification.cancel(ARRIVAL_BACKUP_TRIGGER_ID),
      alarmNotification.cancel(PRE_ALARM_NOTIFICATION_ID),
    ]);
    this.scheduledBackupFor = null;
    await alarmNotification.showAlarm(this.state.destination?.name || '', reason);

    // 2. Make sure the ringtone is audible: media volume at 0 would silence it
    await alarmVolume.raiseForAlarm();

    // 3. Play Audio — use chosen ringtone, starting at escalated or full volume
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

    // 4. Keep Vibrating persistently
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

    await alarmVolume.restore();
  }

  /**
   * Snoozes the alarm (default 5 minutes)
   */
  async snoozeAlarm(minutes?: number) {
    if (!this.state.isAlarmTriggered) return;

    const durationMs = minutes && minutes > 0 ? minutes * 60 * 1000 : SNOOZE_DURATION_MS;
    this.state.isAlarmTriggered = false;
    this.state.isSnoozed = true;
    this.state.alarmKind = null;
    this.snoozeCount += 1;
    this.snoozeUntil = Date.now() + durationMs;
    this.notify();
    await this.persist();

    await this.stopAudioAndVibration();
    await alarmNotification.cancel(ALARM_NOTIFICATION_ID);

    // Re-trigger when the snooze ends. The exact OS alarm rings even if this
    // process is killed or the phone dozes; the JS timer handles the common case
    // where the app is alive and replaces the OS notification with the live alarm.
    await alarmNotification.scheduleAt(
      SNOOZE_TRIGGER_ID,
      this.snoozeUntil,
      this.state.destination?.name || '',
      'Snooze ended',
    );
    this.scheduleSnoozeTimer(durationMs);
  }

  private scheduleSnoozeTimer(delayMs: number) {
    if (this.snoozeTimer) clearTimeout(this.snoozeTimer);
    this.snoozeTimer = setTimeout(() => {
      if (this.state.isTripRunning && this.state.isSnoozed) {
        this.triggerAlarm('Snooze Expired');
      }
    }, delayMs);
  }

  /**
   * Dismisses alarm, completes trip
   */
  async dismissAlarm() {
    await this.stopTrip('woken');
  }

  /**
   * Polling delay stats from DB API
   */
  private startDelayMonitoring() {
    if (this.delayPollInterval) clearInterval(this.delayPollInterval);

    // Check immediately, then every 5 minutes, or every minute in the final stretch
    this.lastDelayPollAt = 0;
    this.pollDelaysIfDue();
    this.delayPollInterval = setInterval(() => this.pollDelaysIfDue(), DELAY_POLL_NEAR_MS);
  }

  private pollDelaysIfDue() {
    const arrival = this.state.actualArrivalTime ? new Date(this.state.actualArrivalTime).getTime() : null;
    const inFinalStretch = arrival !== null && arrival - Date.now() <= DELAY_POLL_NEAR_WINDOW_MS;
    // Stop counts change every couple of minutes, so stops mode always polls fast
    const fast = inFinalStretch || this.state.trigger.mode === 'stops';
    const interval = fast ? DELAY_POLL_NEAR_MS : DELAY_POLL_FAR_MS;
    if (Date.now() - this.lastDelayPollAt < interval - 1000) return;
    this.lastDelayPollAt = Date.now();
    this.checkDBDelays().catch((e) => console.warn('[AlarmEngine] Delay check failed:', e));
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
    try {
      await this.refreshLiveArrival();
    } catch (e) {
      console.warn('[AlarmEngine] Live arrival refresh failed:', e);
    } finally {
      // Runs from the last known arrival time even when offline (task 4.3)
      this.runTimeBasedChecks();
    }
  }

  /** Fetches the selected train's live arrival and stop count. No-op without a train or network. */
  private async refreshLiveArrival() {
    if (!this.state.isTripRunning || !this.state.destination) return;

    // Skip delay monitoring and backup alarms if no specific train is selected (rely on GPS geofence)
    if (!this.state.lineName && !this.state.activeTripId) return;

    const dest = this.state.destination;
    // The destination id usually comes from Photon (OSM ids like "N_123"), which VBB
    // rejects; use the resolved VBB stop id instead.
    const stopId = await this.resolveTransitStopId();
    if (!stopId) return;
    const arrivals = await dbApi.getStationArrivals(stopId);

    // Match the exact train the user picked; fall back to the line name.
    const norm = (s: string) => s.toLowerCase().replace(/\s+/g, '');
    const wantedLine = norm(this.state.lineName);
    const matchingArrival =
      (this.state.activeTripId && arrivals.find((arr) => arr.tripId === this.state.activeTripId)) ||
      (wantedLine && arrivals.find((arr) => norm(arr.line.name) === wantedLine)) ||
      (wantedLine && arrivals.find((arr) => norm(arr.line.name).startsWith(wantedLine))) ||
      undefined;

    if (matchingArrival) {
      // delay === null means the operator sends no live data for this train
      const hasLiveData = matchingArrival.delay !== null || matchingArrival.when !== null;
      const delay = matchingArrival.delay ?? 0;
      this.state.delaySeconds = delay;
      this.state.arrivalSource = hasLiveData ? 'live' : 'schedule';
      if (hasLiveData) this.state.lastLiveUpdateAt = Date.now();
      this.state.arrivalProvider = dbApi.getLastTransitProviderName();

      const plannedTime = new Date(matchingArrival.plannedWhen);
      const actualTime = matchingArrival.when
        ? new Date(matchingArrival.when)
        : new Date(plannedTime.getTime() + delay * 1000);

      this.state.actualArrivalTime = actualTime.toISOString();
      // Move the OS backup alarm along with any delay
      this.scheduleArrivalBackup();

      // --- Stop-count update (piggybacked on delay poll, no extra API budget) ---
      // Use the activeTripId if stored, otherwise fall back to the matched arrival's tripId
      const tripId = this.state.activeTripId || matchingArrival.tripId;
      if (tripId && this.state.transportMode === 'transit') {
        const stops = await this.calculateStopsRemaining(tripId, dest.name, stopId);
        if (stops !== null) {
          this.state.stopsToDestination = stops;
          this.state.distanceMethod = 'stops';
          this.lastStopsUpdateAt = Date.now();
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
      this.persist(); // keep the latest real-time arrival for restore
    }
  }

  /**
   * Time-based checks from the last known arrival time (live or timetable). Runs after
   * every delay poll, including when the poll failed or the phone is offline.
   */
  private runTimeBasedChecks() {
    if (!this.state.isTripRunning || this.state.isAlarmTriggered) return;
    this.state.minutesToDestination = this.computeMinutesLeft();
    this.notify();
    this.evaluateTriggers(); // stops/minutes triggers depend on this data
    this.updateProgressNotification(true);

    if (this.state.arrivalSource === 'none' || !this.state.actualArrivalTime) return;
    // HYBRID FALLBACK: within 3 minutes of the (live) arrival and GPS hasn't triggered.
    // Only within 10 km of the stop (so it can't ring 100 km away), or when GPS is
    // lost (tunnel), regardless of distance.
    const timeRemainingMs = new Date(this.state.actualArrivalTime).getTime() - Date.now();
    const isCloseEnough =
      (this.state.distanceToDestinationMeters !== null && this.state.distanceToDestinationMeters <= 10000) ||
      this.state.isGpsSignalWeak;
    if (timeRemainingMs <= 3 * 60 * 1000 && isCloseEnough && !this.state.isSnoozed) {
      this.triggerAlarm(
        this.state.isGpsSignalWeak
          ? 'Backup GPS Offline Tunnel Timer Expired'
          : 'Backup Hybrid Arrival Timer Expired'
      );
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
  /**
   * Returns the VBB/HAFAS stop id for the destination, resolving and caching it
   * (by name) when the destination came from Photon/OSM search.
   */
  private async resolveTransitStopId(): Promise<string | null> {
    if (this.state.transitStopId) return this.state.transitStopId;
    const dest = this.state.destination;
    if (!dest) return null;
    const sanitized = dbApi.sanitizeStationId(dest.id);
    let stopId: string | null = /^\d+$/.test(sanitized) ? sanitized : null;
    if (!stopId) {
      stopId = await dbApi.resolveHafasIdByName(dest.name);
    }
    if (stopId && this.state.isTripRunning && this.state.destination === dest) {
      this.state.transitStopId = stopId;
      this.persist();
    }
    return stopId;
  }

  private async calculateStopsRemaining(
    tripId: string,
    destinationName: string,
    destinationStopId: string | null,
  ): Promise<number | null> {
    try {
      const stops = await dbApi.getTripStops(tripId);
      if (!stops || stops.length === 0) return null;

      const now = Date.now();
      const destNameLower = destinationName.toLowerCase();
      const wantedId = destinationStopId ? dbApi.sanitizeStationId(destinationStopId) : null;

      // Find our destination stop: by stop id first, then by name
      let destIndex = wantedId
        ? stops.findIndex((s) => dbApi.sanitizeStationId(s.stationId) === wantedId)
        : -1;
      if (destIndex === -1) {
        destIndex = stops.findIndex((s) =>
          s.name.toLowerCase().includes(destNameLower) ||
          destNameLower.includes(s.name.toLowerCase())
        );
      }
      if (destIndex === -1) return null;

      // Find the first stop the train hasn't left yet, using real-time departures
      // when available so a delayed train doesn't count stops as already passed.
      const firstFutureIndex = stops.findIndex((s, i) => {
        if (i >= destIndex) return false; // Don't look past destination
        const depIso = s.departure ?? s.plannedDeparture;
        const dep = depIso ? new Date(depIso).getTime() : null;
        return dep !== null && dep > now;
      });

      if (firstFutureIndex === -1) {
        // All intermediate stops may have already been passed, or the train is at/near dest
        // Check if destination stop itself is still upcoming
        const destArr = stops[destIndex].arrival ?? stops[destIndex].plannedArrival;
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
      const asset = Asset.fromModule(option.source);
      await asset.downloadAsync();
      const { sound } = await Audio.Sound.createAsync(
        asset.localUri ? { uri: asset.localUri } : option.source,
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
      Alert.alert('Playback Error', 'Unable to play the sleep sound.');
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
