import React, { useEffect } from 'react';
import { Modal, Platform, Pressable, StatusBar, StyleSheet, Text, View } from 'react-native';
import * as Brightness from 'expo-brightness';
import { activateKeepAwakeAsync, deactivateKeepAwake } from 'expo-keep-awake';

interface SleepScreenProps {
  visible: boolean;
  /** The headline value, e.g. "3 stops" or "12 min" */
  headline: string;
  /** Label for the headline, e.g. "Stops Left" */
  label: string;
  destinationName: string;
  onExit: () => void;
}

const KEEP_AWAKE_TAG = 'naptrip-sleep-screen';
/** App-window brightness while the sleep screen is open (0–1) */
const SLEEP_BRIGHTNESS = 0.02;

/**
 * Near-black full-screen view for napping (task 2.6): one dim number, screen kept
 * on at minimum brightness so a glance shows progress. Tap anywhere to leave.
 * Only the app window's brightness is changed; the system setting is untouched.
 */
export const SleepScreen: React.FC<SleepScreenProps> = ({
  visible,
  headline,
  label,
  destinationName,
  onExit,
}) => {
  useEffect(() => {
    if (!visible) return;
    let previous: number | null = null;
    let cancelled = false;

    (async () => {
      try {
        await activateKeepAwakeAsync(KEEP_AWAKE_TAG);
        previous = await Brightness.getBrightnessAsync();
        if (!cancelled) await Brightness.setBrightnessAsync(SLEEP_BRIGHTNESS);
      } catch (e) {
        console.warn('[SleepScreen] Could not dim the screen:', e);
      }
    })();

    return () => {
      cancelled = true;
      deactivateKeepAwake(KEEP_AWAKE_TAG).catch(() => {});
      // Hand brightness back to the system on Android, or restore the old level
      const restore =
        Platform.OS === 'android'
          ? Brightness.restoreSystemBrightnessAsync()
          : previous !== null
            ? Brightness.setBrightnessAsync(previous)
            : Promise.resolve();
      restore.catch((e) => console.warn('[SleepScreen] Could not restore brightness:', e));
    };
  }, [visible]);

  return (
    <Modal visible={visible} animationType="fade" transparent={false} statusBarTranslucent onRequestClose={onExit}>
      <StatusBar hidden={visible} />
      <Pressable
        style={styles.container}
        onPress={onExit}
        accessibilityRole="button"
        accessibilityLabel={`${label}: ${headline} to ${destinationName}. Tap to leave the sleep screen`}
      >
        <View style={styles.center}>
          <Text style={styles.headline}>{headline}</Text>
          <Text style={styles.label}>{label}</Text>
          <Text style={styles.destination} numberOfLines={2}>{destinationName}</Text>
        </View>
        <Text style={styles.hint}>Naptrip will wake you. Tap anywhere to leave.</Text>
      </Pressable>
    </Modal>
  );
};

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: '#000000',
    alignItems: 'center',
    justifyContent: 'center',
    padding: 32,
  },
  center: {
    alignItems: 'center',
  },
  headline: {
    color: '#3B6E6B', // dim teal: readable in the dark without glare
    fontSize: 72,
    fontWeight: '800',
  },
  label: {
    color: '#3A4248',
    fontSize: 18,
    fontWeight: '600',
    marginTop: 4,
  },
  destination: {
    color: '#3A4248',
    fontSize: 20,
    fontWeight: '700',
    marginTop: 20,
    textAlign: 'center',
  },
  hint: {
    position: 'absolute',
    bottom: 48,
    color: '#2A3035',
    fontSize: 14,
  },
});
