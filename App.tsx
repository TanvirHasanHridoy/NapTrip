import React, { useEffect, useState, useRef } from 'react';
import {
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
  Alert,
  Share,
} from 'react-native';
import MapView, { Marker, Circle, Polyline } from 'react-native-maps';
import { Ionicons } from '@expo/vector-icons';
import * as Location from 'expo-location';
import AsyncStorage from '@react-native-async-storage/async-storage';

import { Theme } from './src/theme/colors';
import { AlarmEngine, TripState } from './src/services/alarmEngine';
import { dbApi, DBStation, DBArrival } from './src/services/dbApi';
import { StationSearch } from './src/components/StationSearch';
import { AlarmOverlay } from './src/components/AlarmOverlay';
import { SettingsModal } from './src/components/SettingsModal';
import { JourneyProgressBar } from './src/components/JourneyProgressBar';
import { OnboardingModal } from './src/components/OnboardingModal';

export default function App() {
  const [tripState, setTripState] = useState<TripState>(AlarmEngine.getState());
  const [currentLocation, setCurrentLocation] = useState<Location.LocationObject | null>(null);
  
  // Selection workflow states
  const [selectedStation, setSelectedStation] = useState<DBStation | null>(null);
  const [upcomingArrivals, setUpcomingArrivals] = useState<DBArrival[]>([]);
  const [loadingArrivals, setLoadingArrivals] = useState(false);
  const [selectedArrival, setSelectedArrival] = useState<DBArrival | null>(null);

  // Interactive map pin-drop and POI click states
  const [tempMapPin, setTempMapPin] = useState<DBStation | null>(null);
  const [resolvingMapPin, setResolvingMapPin] = useState(false);

  // Map reference and smooth re-center handler
  const mapRef = useRef<MapView | null>(null);

  const handleRecenter = () => {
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
  const [lineFilter, setLineFilter] = useState('');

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
    return unsubscribe;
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

  // 3. Fetch live arrivals once a station is selected
  useEffect(() => {
    if (selectedStation) {
      setLoadingArrivals(true);
      setUpcomingArrivals([]);
      setSelectedArrival(null);
      
      // Only resolve VBB transit schedules if the OSM item is categorized as a stop/station
      if (selectedStation.category === 'transit') {
        dbApi.resolveHafasIdByName(selectedStation.name)
          .then((hafasId) => {
            if (hafasId) {
              return dbApi.getStationArrivals(hafasId, 120);
            }
            return [];
          })
          .then((arrivals) => {
            setUpcomingArrivals(arrivals);
            setLoadingArrivals(false);
          })
          .catch((err) => {
            console.warn('Failed to fetch VBB arrivals for selected stop:', err);
            setLoadingArrivals(false);
          });
      } else {
        setLoadingArrivals(false);
      }
    }
  }, [selectedStation]);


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
        arrivalTime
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
    const distLine = tripState.distanceToDestinationMeters !== null
      ? `${formatDistance(tripState.distanceToDestinationMeters)} remaining`
      : '';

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

  const formatDistance = (meters: number | null): string => {
    if (meters === null) return 'Calculating...';
    if (meters >= 1000) {
      return `${(meters / 1000).toFixed(1)} km`;
    }
    return `${meters} m`;
  };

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

  /** Show walking hint when within 500m */
  const showWalkingHint =
    tripState.isTripRunning &&
    tripState.distanceToDestinationMeters !== null &&
    tripState.distanceToDestinationMeters <= 500 &&
    !tripState.isAlarmTriggered;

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
      <StatusBar barStyle="light-content" backgroundColor={Theme.colors.background} />

      {/* Map Section */}
      <MapView
        ref={mapRef}
        showsMyLocationButton={false}
        style={styles.map}
        initialRegion={{
          latitude: mapCenter.latitude,
          longitude: mapCenter.longitude,
          latitudeDelta: 0.05,
          longitudeDelta: 0.05,
        }}
        region={{
          latitude: mapCenter.latitude,
          longitude: mapCenter.longitude,
          latitudeDelta: 0.04,
          longitudeDelta: 0.04,
        }}
        customMapStyle={DARK_MAP_STYLE}
        showsUserLocation
        onLongPress={async (e) => {
          if (tripState.isTripRunning) return; // Disable long-press when a trip is active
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
          // Tap empty map space to dismiss temp pin (if not actively geocoding)
          if (!resolvingMapPin && tempMapPin) {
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
                    color={Theme.colors.glowCyan}
                  />
                </View>
              </View>
            </Marker>

            {/* Geofence circular overlay */}
            <Circle
              center={(tripState.destination || selectedStation)!.location}
              radius={tripState.isTripRunning ? tripState.wakeUpRadiusMeters : wakeUpRadius}
              fillColor="rgba(102, 252, 241, 0.08)"
              strokeColor={Theme.colors.glowCyan}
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

        {/* Route Polyline: dashed line from user → destination (active trip only) */}
        {tripState.isTripRunning && tripState.currentCoords && tripState.destination && (
          <Polyline
            coordinates={[
              tripState.currentCoords,
              tripState.destination.location,
            ]}
            strokeColor={Theme.colors.glowCyan}
            strokeWidth={2.5}
            lineDashPattern={[8, 6]}
          />
        )}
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
          <TouchableOpacity 
            style={styles.settingsIcon} 
            onPress={() => setShowSettings(true)}
            activeOpacity={0.7}
          >
            <Ionicons name="options-outline" size={24} color={Theme.colors.glowCyan} />
          </TouchableOpacity>
        </View>
        {/* Floating Locate/GPS Button */}
        <View style={styles.floatingButtonContainer}>
          <TouchableOpacity
            style={styles.locateButton}
            onPress={handleRecenter}
            activeOpacity={0.85}
          >
            <Ionicons name="navigate" size={20} color={Theme.colors.glowCyan} />
          </TouchableOpacity>
        </View>

        {/* Dynamic Card Area */}
        <View style={styles.bottomCard}>

          {/* STATE 4: MAP PIN DROPPED - PREVIEW CARD */}
          {(tempMapPin || resolvingMapPin) ? (
            <View style={styles.previewPanel}>
              <View style={styles.panelHeaderRow}>
                <Text style={styles.selectionTitle}>Selected Location</Text>
                <TouchableOpacity onPress={() => setTempMapPin(null)}>
                  <Text style={styles.cancelText}>Dismiss</Text>
                </TouchableOpacity>
              </View>

              {resolvingMapPin ? (
                <View style={styles.previewLoading}>
                  <ActivityIndicator color={Theme.colors.glowCyan} style={{ marginBottom: 12 }} />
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
                      color={Theme.colors.glowCyan}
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
                      <Text style={styles.previewCancelBtnText}>CANCEL</Text>
                    </TouchableOpacity>

                    <TouchableOpacity
                      style={styles.previewConfirmBtn}
                      onPress={() => {
                        setSelectedStation(tempMapPin);
                        setTempMapPin(null);
                      }}
                      activeOpacity={0.8}
                    >
                      <Ionicons name="checkmark-circle-outline" size={16} color={Theme.colors.background} style={{ marginRight: 6 }} />
                      <Text style={styles.previewConfirmBtnText}>SET DESTINATION</Text>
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
                <Text style={styles.activeStatusText}>SLEEP MONITORING RUNNING</Text>
              </View>

              <Text style={styles.destinationName}>{tripState.destination?.name}</Text>

              {/* Journey Progress Bar */}
              <JourneyProgressBar progressPercent={journeyProgressPercent} />

              {/* Walking hint when very close to stop */}
              {showWalkingHint && (
                <View style={styles.walkingHintBanner}>
                  <Ionicons name="walk" size={16} color={Theme.colors.glowGreen} style={{ marginRight: 8 }} />
                  <Text style={styles.walkingHintText}>
                    You're {formatDistance(tripState.distanceToDestinationMeters)} away — head to the platform!
                  </Text>
                </View>
              )}
              
              <View style={styles.statGrid}>
                
                <View style={styles.statBox}>
                  <Ionicons name="navigate-outline" size={16} color={Theme.colors.glowCyan} />
                  <Text style={styles.statLabel}>Distance Left</Text>
                  <Text style={styles.statVal}>{formatDistance(tripState.distanceToDestinationMeters)}</Text>
                </View>

                <View style={styles.statBox}>
                  <Ionicons name="time-outline" size={16} color={Theme.colors.glowGreen} />
                  <Text style={styles.statLabel}>Scheduled Arrival</Text>
                  <Text style={styles.statVal}>{formatTime(tripState.actualArrivalTime)}</Text>
                </View>

                <View style={styles.statBox}>
                  <Ionicons name="speedometer-outline" size={16} color={Theme.colors.glowCyan} />
                  <Text style={styles.statLabel}>Speed ETA</Text>
                  <Text style={styles.statVal}>{speedEtaLabel}</Text>
                </View>

              </View>

              <View style={styles.delayStatusRow}>
                <Ionicons 
                  name="alert-circle-outline" 
                  size={16} 
                  color={tripState.delaySeconds > 0 ? Theme.colors.glowOrange : Theme.colors.glowGreen} 
                />
                <Text style={[
                  styles.delayText,
                  { color: tripState.delaySeconds > 0 ? Theme.colors.glowOrange : Theme.colors.glowGreen }
                ]}>
                  Live: {formatDelay(tripState.delaySeconds)}
                </Text>
                {tripState.lineName ? (
                  <Text style={styles.lineTag}>Line: {tripState.lineName}</Text>
                ) : null}
              </View>

              {/* Share ETA + Abort row */}
              <View style={styles.shareRow}>
                <TouchableOpacity
                  style={styles.shareBtn}
                  onPress={handleShareEta}
                  activeOpacity={0.75}
                >
                  <Ionicons name="share-social-outline" size={16} color={Theme.colors.glowCyan} style={{ marginRight: 6 }} />
                  <Text style={styles.shareBtnText}>SHARE ETA</Text>
                </TouchableOpacity>

                <TouchableOpacity
                  style={styles.abortBtn}
                  onPress={handleStopTrip}
                  activeOpacity={0.8}
                >
                  <Ionicons name="power" size={18} color={Theme.colors.background} style={{ marginRight: 6 }} />
                  <Text style={styles.abortBtnText}>ABORT</Text>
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
                    hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                  >
                    <Ionicons
                      name={isFavourite(selectedStation) ? 'star' : 'star-outline'}
                      size={20}
                      color={isFavourite(selectedStation) ? '#FFD700' : Theme.colors.textSecondary}
                    />
                  </TouchableOpacity>
                  <TouchableOpacity onPress={() => setSelectedStation(null)}>
                    <Text style={styles.cancelText}>Cancel</Text>
                  </TouchableOpacity>
                </View>
              </View>

              <Text style={styles.selectedStationName}>{selectedStation.name}</Text>

              {/* Radius Detail Tag */}
              <View style={styles.radiusRow}>
                <Ionicons name="expand" size={16} color={Theme.colors.glowCyan} style={{ marginRight: 6 }} />
                <Text style={styles.radiusDetails}>Radius Trigger: {(wakeUpRadius / 1000).toFixed(1)} km</Text>
                <TouchableOpacity style={styles.radiusEditBtn} onPress={() => setShowSettings(true)}>
                  <Text style={styles.radiusEditBtnText}>Edit</Text>
                </TouchableOpacity>
              </View>

              {/* Train List / Delayed Schedules for Station (Only shown for Transit Stops) */}
              {selectedStation.category === 'transit' && (
                <>
                  <Text style={styles.listHeader}>Select Your Upcoming Train (for Delay Checks):</Text>
                  
                  <View style={styles.arrivalsContainer}>
                    {loadingArrivals ? (
                      <ActivityIndicator color={Theme.colors.glowCyan} style={{ padding: 20 }} />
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
                              color={selectedArrival?.tripId === arr.tripId ? Theme.colors.glowCyan : Theme.colors.textSecondary} 
                              style={{ marginRight: 10 }}
                            />
                            <View style={{ flex: 1 }}>
                              <Text style={styles.arrLineName}>{arr.line.name}</Text>
                              <Text style={styles.arrProv}>from {arr.provenance}</Text>
                            </View>
                            <View style={{ alignItems: 'flex-end' }}>
                              <Text style={styles.arrTime}>{formatTime(arr.plannedWhen)}</Text>
                              {arr.delay ? (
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
                style={styles.startBtn} 
                onPress={handleStartTrip}
                activeOpacity={0.8}
              >
                <Ionicons name="bed" size={20} color={Theme.colors.background} style={{ marginRight: 8 }} />
                <Text style={styles.startBtnText}>START SLEEP MODE</Text>
              </TouchableOpacity>

            </View>
          ) 
          
          /* STATE 3: IDLE TRIP - SEARCH STATION SCREEN */
          : (
            <View style={styles.idlePanel}>
              
              <Text style={styles.welcomeTitle}>Where are you sleeping to?</Text>
              <Text style={styles.welcomeSubtitle}>We will alarm you louder than silent mode as you approach.</Text>

              <View style={{ marginVertical: 10, zIndex: 100 }}>
                <StationSearch 
                  onSelectStation={setSelectedStation} 
                  userCoords={currentLocation ? currentLocation.coords : null}
                />
              </View>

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
                        onPress={() => setSelectedStation(dest)}
                        activeOpacity={0.75}
                      >
                        <View style={styles.favouriteIconWrap}>
                          <Ionicons name={iconName} size={15} color={Theme.colors.glowCyan} />
                        </View>
                        <Text style={styles.favouriteRowText} numberOfLines={1}>
                          {dest.name}
                        </Text>
                        <TouchableOpacity
                          onPress={() => toggleFavourite(dest)}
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
                    <Ionicons name="time-outline" size={13} color={Theme.colors.textSecondary} style={{ marginRight: 5 }} />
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
                          onPress={() => setSelectedStation(dest)}
                          activeOpacity={0.75}
                        >
                          <Ionicons
                            name={iconName}
                            size={13}
                            color={Theme.colors.glowCyan}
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
                  <Ionicons name="expand" size={16} color={Theme.colors.glowCyan} style={{ marginRight: 6 }} />
                  <Text style={styles.quickConfigText}>Radius: {(wakeUpRadius / 1000).toFixed(1)} km</Text>
                </TouchableOpacity>

                <TouchableOpacity style={styles.quickConfigBtn} onPress={() => setShowSettings(true)}>
                  <Ionicons name="git-branch" size={16} color={Theme.colors.glowCyan} style={{ marginRight: 6 }} />
                  <Text style={styles.quickConfigText}>
                    Line: {lineFilter ? lineFilter : 'Any Train'}
                  </Text>
                </TouchableOpacity>
              </View>

            </View>
          )}

        </View>

      </KeyboardAvoidingView>

      {/* Fullscreen ringing overlay */}
      <AlarmOverlay
        visible={tripState.isAlarmTriggered}
        destinationName={tripState.destination?.name || ''}
        onDismiss={() => AlarmEngine.dismissAlarm()}
        onSnooze={() => AlarmEngine.snoozeAlarm()}
      />

      {/* Global Configuration settings */}
      <SettingsModal
        visible={showSettings}
        onClose={() => setShowSettings(false)}
        radius={wakeUpRadius}
        onSaveRadius={setWakeUpRadius}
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

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: Theme.colors.background,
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
    backgroundColor: Theme.colors.background,
    borderWidth: 2,
    borderColor: Theme.colors.glowCyan,
    borderRadius: 20,
    width: 38,
    height: 38,
    alignItems: 'center',
    justifyContent: 'center',
    ...Theme.glowShadow(Theme.colors.glowCyan),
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
    backgroundColor: 'rgba(31, 40, 51, 0.85)',
    borderRadius: 16,
    borderWidth: 1,
    borderColor: Theme.colors.border,
    paddingVertical: 12,
    paddingHorizontal: 16,
    marginTop: Platform.OS === 'android' ? 30 : 10,
    pointerEvents: 'auto',
  },
  brandTitle: {
    color: Theme.colors.glowCyan,
    fontSize: 20,
    fontWeight: '900',
    letterSpacing: 0.5,
  },
  brandSubtitle: {
    color: Theme.colors.textSecondary,
    fontSize: 10,
    fontWeight: '500',
    marginTop: 2,
  },
  settingsIcon: {
    padding: 6,
    backgroundColor: 'rgba(255,255,255,0.05)',
    borderRadius: 10,
  },
  bottomCard: {
    backgroundColor: 'rgba(31, 40, 51, 0.95)',
    borderRadius: 24,
    borderWidth: 1.5,
    borderColor: Theme.colors.border,
    padding: 20,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 12 },
    shadowOpacity: 0.5,
    shadowRadius: 16,
    elevation: 10,
    pointerEvents: 'auto',
    marginBottom: Platform.OS === 'ios' ? 10 : 0,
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
    backgroundColor: Theme.colors.glowGreen,
    marginRight: 6,
    ...Theme.glowShadow(Theme.colors.glowGreen),
  },
  activeStatusText: {
    color: Theme.colors.glowGreen,
    fontSize: 11,
    fontWeight: '800',
    letterSpacing: 0.8,
  },
  destinationName: {
    color: Theme.colors.textPrimary,
    fontSize: 22,
    fontWeight: '800',
    marginBottom: 10,
  },
  walkingHintBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: 'rgba(0, 230, 118, 0.08)',
    borderWidth: 1,
    borderColor: Theme.colors.glowGreen,
    borderRadius: 12,
    paddingVertical: 10,
    paddingHorizontal: 14,
    marginBottom: 14,
    ...Theme.glowShadow(Theme.colors.glowGreen),
  },
  walkingHintText: {
    color: Theme.colors.glowGreen,
    fontSize: 12,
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
    borderColor: Theme.colors.border,
    borderRadius: 12,
    padding: 10,
  },
  statLabel: {
    color: Theme.colors.textSecondary,
    fontSize: 9,
    fontWeight: '500',
    marginTop: 5,
  },
  statVal: {
    color: Theme.colors.textPrimary,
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
    marginBottom: 16,
  },
  delayText: {
    fontSize: 12,
    fontWeight: '700',
    marginLeft: 6,
    flex: 1,
  },
  lineTag: {
    color: Theme.colors.glowCyan,
    fontSize: 11,
    fontWeight: '800',
    backgroundColor: 'rgba(102, 252, 241, 0.1)',
    paddingVertical: 2,
    paddingHorizontal: 8,
    borderRadius: 6,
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
    borderColor: Theme.colors.glowCyan,
    borderRadius: 14,
    height: 50,
    paddingHorizontal: 16,
    backgroundColor: 'rgba(102, 252, 241, 0.06)',
  },
  shareBtnText: {
    color: Theme.colors.glowCyan,
    fontSize: 12,
    fontWeight: '800',
    letterSpacing: 0.5,
  },
  abortBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: Theme.colors.glowOrange,
    borderRadius: 14,
    height: 50,
    ...Theme.glowShadow(Theme.colors.glowOrange),
  },
  abortBtnText: {
    color: Theme.colors.background,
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
    color: Theme.colors.textSecondary,
    fontSize: 12,
    fontWeight: '700',
    letterSpacing: 0.5,
  },
  cancelText: {
    color: Theme.colors.glowOrange,
    fontSize: 13,
    fontWeight: '600',
  },
  selectedStationName: {
    color: Theme.colors.textPrimary,
    fontSize: 22,
    fontWeight: '800',
    marginBottom: 10,
  },
  radiusRow: {
    flexDirection: 'row',
    alignItems: 'center',
    marginBottom: 16,
  },
  radiusDetails: {
    color: Theme.colors.glowCyan,
    fontSize: 13,
    fontWeight: '700',
  },
  radiusEditBtn: {
    marginLeft: 10,
    backgroundColor: 'rgba(102, 252, 241, 0.1)',
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: 6,
  },
  radiusEditBtnText: {
    color: Theme.colors.glowCyan,
    fontSize: 11,
    fontWeight: '700',
  },
  listHeader: {
    color: Theme.colors.textSecondary,
    fontSize: 12,
    fontWeight: '600',
    marginBottom: 8,
  },
  arrivalsContainer: {
    height: 160,
    backgroundColor: 'rgba(0,0,0,0.25)',
    borderRadius: 14,
    borderWidth: 1,
    borderColor: Theme.colors.border,
    padding: 8,
    marginBottom: 16,
  },
  arrivalsScroll: {
    flex: 1,
  },
  emptyArrivals: {
    color: Theme.colors.textSecondary,
    fontSize: 12,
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
    borderColor: Theme.colors.glowCyan,
    backgroundColor: 'rgba(102, 252, 241, 0.05)',
  },
  arrLineName: {
    color: Theme.colors.textPrimary,
    fontSize: 13,
    fontWeight: '700',
  },
  arrProv: {
    color: Theme.colors.textSecondary,
    fontSize: 10,
    marginTop: 2,
  },
  arrTime: {
    color: Theme.colors.textPrimary,
    fontSize: 13,
    fontWeight: '700',
  },
  arrDelay: {
    color: Theme.colors.glowOrange,
    fontSize: 10,
    fontWeight: '600',
    marginTop: 2,
  },
  arrOnTime: {
    color: Theme.colors.glowGreen,
    fontSize: 10,
    fontWeight: '600',
    marginTop: 2,
  },
  startBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: Theme.colors.glowCyan,
    borderRadius: 14,
    height: 52,
    ...Theme.glowShadow(Theme.colors.glowCyan),
  },
  startBtnText: {
    color: Theme.colors.background,
    fontSize: 16,
    fontWeight: '900',
    letterSpacing: 0.5,
  },
  // STATE 3 styles
  idlePanel: {
    width: '100%',
  },
  welcomeTitle: {
    color: Theme.colors.textPrimary,
    fontSize: 20,
    fontWeight: '900',
    marginBottom: 4,
  },
  welcomeSubtitle: {
    color: Theme.colors.textSecondary,
    fontSize: 11,
    lineHeight: 16,
    marginBottom: 16,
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
    borderColor: Theme.colors.border,
    borderRadius: 10,
    paddingVertical: 10,
    paddingHorizontal: 12,
  },
  quickConfigText: {
    color: Theme.colors.textPrimary,
    fontSize: 11,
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
    color: Theme.colors.textSecondary,
    fontSize: 10,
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
    color: Theme.colors.textPrimary,
    fontSize: 12,
    fontWeight: '600',
    flexShrink: 1,
  },
  favouriteRow: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: 'rgba(255,255,255,0.03)',
    borderWidth: 1,
    borderColor: Theme.colors.border,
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
    color: Theme.colors.textPrimary,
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
    color: Theme.colors.textSecondary,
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
    color: Theme.colors.textSecondary,
    fontSize: 12,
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
    borderColor: Theme.colors.border,
    borderRadius: 12,
    height: 48,
  },
  previewCancelBtnText: {
    color: Theme.colors.textSecondary,
    fontSize: 13,
    fontWeight: '800',
    letterSpacing: 0.5,
  },
  previewConfirmBtn: {
    flex: 1.5,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: Theme.colors.glowCyan,
    borderRadius: 12,
    height: 48,
    ...Theme.glowShadow(Theme.colors.glowCyan),
  },
  previewConfirmBtnText: {
    color: Theme.colors.background,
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
    backgroundColor: Theme.colors.glowCyan,
    borderWidth: 2,
    borderColor: Theme.colors.background,
    position: 'absolute',
    ...Theme.glowShadow(Theme.colors.glowCyan),
  },
  targetMarkerPulse: {
    width: 32,
    height: 32,
    borderRadius: 16,
    backgroundColor: 'rgba(102, 252, 241, 0.25)',
    borderWidth: 1.5,
    borderColor: Theme.colors.glowCyan,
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
    backgroundColor: 'rgba(31, 40, 51, 0.9)',
    borderWidth: 1.5,
    borderColor: Theme.colors.border,
    alignItems: 'center',
    justifyContent: 'center',
    ...Theme.glowShadow(Theme.colors.glowCyan),
  },
});
