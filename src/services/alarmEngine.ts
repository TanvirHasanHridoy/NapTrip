import { Platform, Vibration } from 'react-native';
import { Audio } from 'expo-av';
import { Asset } from 'expo-asset';
import * as Notifications from 'expo-notifications';
import * as Location from 'expo-location';
import { DBStation, dbApi } from './dbApi';
import { alarmSettings } from './alarmSettings';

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
  };

  private listeners: Set<TripStateListener> = new Set();
  private soundObject: Audio.Sound | null = null;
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
    plannedArrival: string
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
    };
    this.notify();

    // Start background location updates (Task registered in backgroundTasks.ts)
    try {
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
    this.notify();

    // Stop audio & vibration
    await this.stopAudioAndVibration();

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
   * Checks current device coordinates against destination to trigger alarm
   */
  checkLocation(latitude: number, longitude: number, speedMps?: number | null) {
    if (!this.state.isTripRunning || !this.state.destination || this.state.isAlarmTriggered) return;

    const dest = this.state.destination.location;
    const distance = this.calculateDistance(
      latitude,
      longitude,
      dest.latitude,
      dest.longitude
    );

    const roundedDistance = Math.round(distance);

    // Capture the starting distance once on the first valid location update
    if (this.state.startingDistanceMeters === null && roundedDistance > 0) {
      this.state.startingDistanceMeters = roundedDistance;
    }

    this.state.distanceToDestinationMeters = roundedDistance;
    this.state.currentCoords = { latitude, longitude };
    this.state.isGpsSignalWeak = false;
    this.state.lastLocationUpdateTime = Date.now();

    // Update speed (m/s) — clamp negatives from GPS to null
    if (speedMps !== undefined && speedMps !== null && speedMps >= 0) {
      this.state.currentSpeedMps = speedMps;
    }

    this.notify();

    // Geofence Trigger Condition: sound the alarm when inside the chosen wake-up radius
    if (distance <= this.state.wakeUpRadiusMeters && !this.state.isSnoozed) {
      this.triggerAlarm('Entered Target Wakeup Radius');
    }
  }

  /**
   * Triggers the physical high-priority alarm override
   */
  async triggerAlarm(reason: string) {
    if (this.state.isAlarmTriggered) return;

    console.log(`[ALARM ENGINE] 🚨 triggerAlarm() TRIGGERED! Reason: "${reason}"`);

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
