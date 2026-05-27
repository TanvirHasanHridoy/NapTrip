import React, { useEffect, useRef } from 'react';
import {
  StyleSheet,
  Text,
  View,
  TouchableOpacity,
  Modal,
  Animated,
  Easing,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { AlarmEngine } from '../services/alarmEngine';
import { Theme } from '../theme/colors';

interface AlarmOverlayProps {
  visible: boolean;
  destinationName: string;
  onDismiss: () => void;
  onSnooze: () => void;
}

export const AlarmOverlay: React.FC<AlarmOverlayProps> = ({
  visible,
  destinationName,
  onDismiss,
  onSnooze,
}) => {
  const flashAnim = useRef(new Animated.Value(0)).current;
  const pulseAnim = useRef(new Animated.Value(1)).current;

  useEffect(() => {
    if (visible) {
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
    } else {
      flashAnim.setValue(0);
      pulseAnim.setValue(1);
    }
  }, [visible]);

  if (!visible) return null;

  // Compute interpolated flash color
  const flashBackgroundColor = flashAnim.interpolate({
    inputRange: [0, 1],
    outputRange: [Theme.colors.background, 'rgba(255, 61, 0, 0.45)'],
  });

  return (
    <Modal
      animationType="slide"
      transparent={false}
      visible={visible}
      statusBarTranslucent
    >
      <Animated.View style={[styles.container, { backgroundColor: flashBackgroundColor }]}>
        
        {/* Glow Top Accents */}
        <View style={styles.glowOrb} />

        <View style={styles.content}>
          
          {/* Animated Alarm Icon */}
          <Animated.View style={[styles.iconContainer, { transform: [{ scale: pulseAnim }] }]}>
            <View style={styles.iconCircleOuter}>
              <View style={styles.iconCircleInner}>
                <Ionicons name="alarm" size={70} color={Theme.colors.glowOrange} />
              </View>
            </View>
          </Animated.View>

          {/* Heading */}
          <Text style={styles.title}>WAKE UP COMMUTER</Text>
          <Text style={styles.subtitle}>You are approaching your destination station!</Text>

          {/* Destination Card */}
          <View style={styles.stationCard}>
            <Ionicons name="train" size={24} color={Theme.colors.glowCyan} style={styles.stationIcon} />
            <Text style={styles.stationName} numberOfLines={2}>
              {destinationName || 'Your Destination'}
            </Text>
          </View>

          {/* Action Buttons */}
          <View style={styles.buttonContainer}>
            
            {/* Snooze Button */}
            <TouchableOpacity 
              style={styles.snoozeButton} 
              onPress={onSnooze}
              activeOpacity={0.8}
            >
              <Ionicons name="alarm-outline" size={20} color={Theme.colors.textPrimary} style={styles.btnIcon} />
              <Text style={styles.snoozeText}>SNOOZE (5 Min)</Text>
            </TouchableOpacity>

            {/* Dismiss Button */}
            <TouchableOpacity 
              style={styles.dismissButton} 
              onPress={onDismiss}
              activeOpacity={0.85}
            >
              <Ionicons name="checkbox-outline" size={22} color={Theme.colors.background} style={styles.btnIcon} />
              <Text style={styles.dismissText}>DISMISS ALARM</Text>
            </TouchableOpacity>
            
          </View>
          
        </View>
      </Animated.View>
    </Modal>
  );
};

const styles = StyleSheet.create({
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
    backgroundColor: Theme.colors.glowOrange,
    opacity: 0.15,
    filter: 'blur(50px)',
  },
  content: {
    alignItems: 'center',
    width: '100%',
  },
  iconContainer: {
    marginBottom: 36,
  },
  iconCircleOuter: {
    width: 160,
    height: 160,
    borderRadius: 80,
    backgroundColor: 'rgba(255, 61, 0, 0.1)',
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 2,
    borderColor: 'rgba(255, 61, 0, 0.25)',
  },
  iconCircleInner: {
    width: 120,
    height: 120,
    borderRadius: 60,
    backgroundColor: 'rgba(255, 61, 0, 0.18)',
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
    borderColor: 'rgba(255, 61, 0, 0.4)',
    ...Theme.glowShadow(Theme.colors.glowOrange),
  },
  title: {
    color: Theme.colors.glowOrange,
    fontSize: 32,
    fontWeight: '900',
    letterSpacing: 2,
    textAlign: 'center',
    marginBottom: 8,
    textShadowColor: 'rgba(255, 61, 0, 0.4)',
    textShadowOffset: { width: 0, height: 4 },
    textShadowRadius: 10,
  },
  subtitle: {
    color: Theme.colors.textSecondary,
    fontSize: 15,
    fontWeight: '500',
    textAlign: 'center',
    lineHeight: 22,
    paddingHorizontal: 20,
    marginBottom: 40,
  },
  stationCard: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: 'rgba(31, 40, 51, 0.8)',
    borderWidth: 1.5,
    borderColor: 'rgba(102, 252, 241, 0.3)',
    borderRadius: 20,
    paddingVertical: 20,
    paddingHorizontal: 24,
    width: '100%',
    marginBottom: 50,
    ...Theme.glowShadow(Theme.colors.glowCyan),
  },
  stationIcon: {
    marginRight: 16,
  },
  stationName: {
    color: Theme.colors.textPrimary,
    fontSize: 20,
    fontWeight: '700',
    flex: 1,
  },
  buttonContainer: {
    width: '100%',
    gap: 16,
  },
  snoozeButton: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(255,255,255,0.08)',
    borderWidth: 1,
    borderColor: 'rgba(255, 255, 255, 0.2)',
    borderRadius: 16,
    height: 56,
  },
  snoozeText: {
    color: Theme.colors.textPrimary,
    fontSize: 16,
    fontWeight: '700',
  },
  dismissButton: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: Theme.colors.glowCyan,
    borderRadius: 16,
    height: 60,
    ...Theme.glowShadow(Theme.colors.glowCyan),
  },
  dismissText: {
    color: Theme.colors.background,
    fontSize: 18,
    fontWeight: '900',
    letterSpacing: 0.5,
  },
  btnIcon: {
    marginRight: 8,
  },
});
