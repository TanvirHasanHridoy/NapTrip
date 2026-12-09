import React, { useEffect, useRef, useState } from 'react';
import {
  StyleSheet,
  Text,
  View,
  TouchableOpacity,
  Modal,
  Animated,
  Easing,
  PanResponder,
  LayoutChangeEvent,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { activateKeepAwakeAsync, deactivateKeepAwake } from 'expo-keep-awake';
import { useTheme } from '../theme/ThemeContext';

interface AlarmOverlayProps {
  visible: boolean;
  destinationName: string;
  /** The alarm is the "you may have passed your stop" warning (task 3.2) */
  missedStop?: boolean;
  onDismiss: () => void;
  onSnooze: (minutes: number) => void;
}

const SNOOZE_CHOICES = [2, 5, 10];
const KEEP_AWAKE_TAG = 'naptrip-alarm';
const KNOB_SIZE = 60;
const TRACK_PADDING = 4;

/**
 * Slide-to-dismiss control: a half-asleep tap can't turn the alarm off.
 * Screen readers get an "activate" action instead of the drag.
 */
const SlideToDismiss: React.FC<{ label: string; onComplete: () => void; colors: any }> = ({
  label,
  onComplete,
  colors,
}) => {
  const styles = getSlideStyles(colors);
  const x = useRef(new Animated.Value(0)).current;
  const [trackWidth, setTrackWidth] = useState(0);
  const maxXRef = useRef(0);
  maxXRef.current = Math.max(0, trackWidth - KNOB_SIZE - TRACK_PADDING * 2);
  const onCompleteRef = useRef(onComplete);
  onCompleteRef.current = onComplete;

  const pan = useRef(
    PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onMoveShouldSetPanResponder: () => true,
      onPanResponderMove: (_, g) => {
        x.setValue(Math.min(Math.max(0, g.dx), maxXRef.current));
      },
      onPanResponderRelease: (_, g) => {
        if (maxXRef.current > 0 && g.dx >= maxXRef.current * 0.85) {
          Animated.timing(x, { toValue: maxXRef.current, duration: 120, useNativeDriver: true }).start(() => {
            onCompleteRef.current();
            x.setValue(0);
          });
        } else {
          Animated.spring(x, { toValue: 0, useNativeDriver: true, bounciness: 8 }).start();
        }
      },
      onPanResponderTerminate: () => {
        Animated.spring(x, { toValue: 0, useNativeDriver: true }).start();
      },
    })
  ).current;

  const labelOpacity = x.interpolate({
    inputRange: [0, 120],
    outputRange: [1, 0],
    extrapolate: 'clamp',
  });

  return (
    <View
      style={styles.track}
      onLayout={(e: LayoutChangeEvent) => setTrackWidth(e.nativeEvent.layout.width)}
      accessible
      accessibilityRole="adjustable"
      accessibilityLabel={label}
      accessibilityHint="Slide right to turn off the alarm and end the trip"
      accessibilityActions={[{ name: 'activate', label: 'Turn off alarm' }]}
      onAccessibilityAction={(e) => {
        if (e.nativeEvent.actionName === 'activate') onComplete();
      }}
    >
      <Animated.Text style={[styles.label, { opacity: labelOpacity }]}>{label}  ›››</Animated.Text>
      <Animated.View style={[styles.knob, { transform: [{ translateX: x }] }]} {...pan.panHandlers}>
        <Ionicons name="checkmark" size={30} color={colors.background} />
      </Animated.View>
    </View>
  );
};

export const AlarmOverlay: React.FC<AlarmOverlayProps> = ({
  visible,
  destinationName,
  missedStop = false,
  onDismiss,
  onSnooze,
}) => {
  const { colors, glowShadow } = useTheme();
  const styles = getStyles(colors, glowShadow);

  const flashAnim = useRef(new Animated.Value(0)).current;
  const pulseAnim = useRef(new Animated.Value(1)).current;

  useEffect(() => {
    if (visible) {
      // Keep the display on while the alarm rings
      activateKeepAwakeAsync(KEEP_AWAKE_TAG).catch(() => {});

      // 1. Red warning flash animation
      Animated.loop(
        Animated.sequence([
          Animated.timing(flashAnim, {
            toValue: 0.6,
            duration: 800,
            useNativeDriver: false,
          }),
          Animated.timing(flashAnim, {
            toValue: 0,
            duration: 800,
            useNativeDriver: false,
          }),
        ])
      ).start();

      // 2. Pulse icon animation
      Animated.loop(
        Animated.sequence([
          Animated.timing(pulseAnim, {
            toValue: 1.2,
            duration: 1000,
            easing: Easing.out(Easing.ease),
            useNativeDriver: true,
          }),
          Animated.timing(pulseAnim, {
            toValue: 1.0,
            duration: 800,
            easing: Easing.in(Easing.ease),
            useNativeDriver: true,
          }),
        ])
      ).start();
      return () => {
        deactivateKeepAwake(KEEP_AWAKE_TAG).catch(() => {});
      };
    } else {
      flashAnim.setValue(0);
      pulseAnim.setValue(1);
    }
  }, [visible]);

  if (!visible) return null;

  // Compute interpolated flash color
  const flashBackgroundColor = flashAnim.interpolate({
    inputRange: [0, 1],
    outputRange: [colors.background, 'rgba(255, 61, 0, 0.45)'],
  });

  return (
    <Modal
      animationType="slide"
      transparent={false}
      visible={visible}
      statusBarTranslucent
      onRequestClose={() => onSnooze(5)} // Android back button snoozes, never dismisses
    >
      <Animated.View style={[styles.container, { backgroundColor: flashBackgroundColor }]}>
        <View style={styles.glowOrb} />

        <View style={styles.content}>
          {/* Animated Alarm Icon */}
          <Animated.View style={[styles.iconContainer, { transform: [{ scale: pulseAnim }] }]}>
            <View style={styles.iconCircleOuter}>
              <View style={styles.iconCircleInner}>
                <Ionicons name="alarm" size={60} color={colors.glowOrange} />
              </View>
            </View>
          </Animated.View>

          <Text style={styles.title} accessibilityRole="header">{missedStop ? 'Check your stop!' : 'Wake up!'}</Text>
          <Text style={styles.subtitle}>
            {missedStop ? 'You may have passed it. Get off at the next stop.' : 'Your stop is coming up'}
          </Text>

          {/* Destination: the most important line on the screen */}
          <View style={styles.stationCard}>
            <Ionicons name="location" size={26} color={colors.glowCyan} style={styles.stationIcon} />
            <Text style={styles.stationName} numberOfLines={3}>
              {destinationName || 'Your destination'}
            </Text>
          </View>

          {/* Snooze choices */}
          <Text style={styles.snoozeLabel}>Snooze for</Text>
          <View style={styles.snoozeRow}>
            {SNOOZE_CHOICES.map((minutes) => (
              <TouchableOpacity
                key={minutes}
                style={styles.snoozeButton}
                onPress={() => onSnooze(minutes)}
                activeOpacity={0.8}
                accessibilityRole="button"
                accessibilityLabel={`Snooze for ${minutes} minutes`}
              >
                <Text style={styles.snoozeText}>{minutes} min</Text>
              </TouchableOpacity>
            ))}
          </View>

          {/* Dismiss needs a deliberate slide */}
          <SlideToDismiss label="Slide: I'm awake" onComplete={onDismiss} colors={colors} />
        </View>
      </Animated.View>
    </Modal>
  );
};

const getSlideStyles = (colors: any) => StyleSheet.create({
  track: {
    width: '100%',
    height: KNOB_SIZE + TRACK_PADDING * 2,
    borderRadius: (KNOB_SIZE + TRACK_PADDING * 2) / 2,
    backgroundColor: 'rgba(102, 252, 241, 0.12)',
    borderWidth: 1.5,
    borderColor: colors.glowCyan,
    justifyContent: 'center',
    padding: TRACK_PADDING,
  },
  label: {
    position: 'absolute',
    alignSelf: 'center',
    color: colors.glowCyan,
    fontSize: 18,
    fontWeight: '800',
  },
  knob: {
    width: KNOB_SIZE,
    height: KNOB_SIZE,
    borderRadius: KNOB_SIZE / 2,
    backgroundColor: colors.glowCyan,
    alignItems: 'center',
    justifyContent: 'center',
  },
});

const getStyles = (colors: any, glowShadow: any) => StyleSheet.create({
  container: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    padding: 24,
  },
  glowOrb: {
    position: 'absolute',
    top: -100,
    width: 300,
    height: 300,
    borderRadius: 150,
    backgroundColor: colors.glowOrange,
    opacity: 0.15,
  },
  content: {
    alignItems: 'center',
    width: '100%',
  },
  iconContainer: {
    marginBottom: 24,
  },
  iconCircleOuter: {
    width: 132,
    height: 132,
    borderRadius: 66,
    backgroundColor: 'rgba(255, 61, 0, 0.1)',
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 2,
    borderColor: 'rgba(255, 61, 0, 0.25)',
  },
  iconCircleInner: {
    width: 100,
    height: 100,
    borderRadius: 50,
    backgroundColor: 'rgba(255, 61, 0, 0.18)',
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
    borderColor: 'rgba(255, 61, 0, 0.4)',
    ...glowShadow(colors.glowOrange),
  },
  title: {
    color: colors.glowOrange,
    fontSize: 40,
    fontWeight: '900',
    textAlign: 'center',
    marginBottom: 4,
  },
  subtitle: {
    color: colors.textSecondary,
    fontSize: 17,
    fontWeight: '500',
    textAlign: 'center',
    marginBottom: 24,
  },
  stationCard: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: colors.cardBg,
    borderWidth: 1.5,
    borderColor: colors.glowCyan + '4D', // 30% opacity
    borderRadius: 20,
    paddingVertical: 20,
    paddingHorizontal: 20,
    width: '100%',
    marginBottom: 28,
    ...glowShadow(colors.glowCyan),
  },
  stationIcon: {
    marginRight: 14,
  },
  stationName: {
    color: colors.textPrimary,
    fontSize: 28,
    fontWeight: '800',
    flex: 1,
  },
  snoozeLabel: {
    color: colors.textSecondary,
    fontSize: 14,
    fontWeight: '600',
    alignSelf: 'flex-start',
    marginBottom: 8,
  },
  snoozeRow: {
    flexDirection: 'row',
    gap: 10,
    width: '100%',
    marginBottom: 28,
  },
  snoozeButton: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(255,255,255,0.08)',
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 16,
    height: 56,
  },
  snoozeText: {
    color: colors.textPrimary,
    fontSize: 17,
    fontWeight: '700',
  },
});
