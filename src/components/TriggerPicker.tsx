import React from 'react';
import { StyleSheet, Switch, Text, TouchableOpacity, View } from 'react-native';
import Slider from '@react-native-community/slider';
import { Ionicons } from '@expo/vector-icons';
import { useTheme } from '../theme/ThemeContext';
import { TripTrigger, TriggerMode, SAFETY_RADIUS_METERS } from '../services/alarmEngine';

export const STOPS_CHOICES = [1, 2, 3, 4, 5];
export const MINUTES_MIN = 2;
export const MINUTES_MAX = 20;

interface TriggerPickerProps {
  trigger: TripTrigger;
  onChange: (trigger: TripTrigger) => void;
  /** Wake-up radius for distance mode */
  radiusMeters: number;
  radiusMin: number;
  radiusMax: number;
  onRadiusChange: (meters: number) => void;
  onRadiusCommit: (meters: number) => void;
  /** Stops mode needs a selected train */
  stopsAvailable: boolean;
  /** Approximate minutes the radius stands for, shown under the slider */
  radiusMinutesHint: number;
}

const MODES: { mode: TriggerMode; label: string; icon: string }[] = [
  { mode: 'distance', label: 'Distance', icon: 'expand' },
  { mode: 'stops', label: 'Stops', icon: 'git-commit-outline' },
  { mode: 'minutes', label: 'Minutes', icon: 'time-outline' },
];

const DEFAULT_VALUE: Record<TriggerMode, number> = { distance: 0, stops: 2, minutes: 5 };

function formatRadius(m: number) {
  return m >= 1000 ? `${(m / 1000).toFixed(1)} km` : `${Math.round(m)} m`;
}

/**
 * Chooses what wakes the user (task 3.1): distance, stops before, or minutes before,
 * plus an optional gentle pre-alarm one step earlier.
 */
export const TriggerPicker: React.FC<TriggerPickerProps> = ({
  trigger,
  onChange,
  radiusMeters,
  radiusMin,
  radiusMax,
  onRadiusChange,
  onRadiusCommit,
  stopsAvailable,
  radiusMinutesHint,
}) => {
  const { colors } = useTheme();
  const styles = getStyles(colors);
  // Stops mode chosen earlier but no train selected now: show it as distance
  const mode: TriggerMode = trigger.mode === 'stops' && !stopsAvailable ? 'distance' : trigger.mode;

  const setMode = (m: TriggerMode) => {
    if (m === 'stops' && !stopsAvailable) return;
    const value = m === trigger.mode ? trigger.value : DEFAULT_VALUE[m];
    onChange({ ...trigger, mode: m, value });
  };

  return (
    <View style={styles.block}>
      <Text style={styles.heading}>Wake me</Text>

      <View style={styles.segment} accessibilityRole="radiogroup">
        {MODES.map(({ mode: m, label, icon }) => {
          const active = m === mode;
          const disabled = m === 'stops' && !stopsAvailable;
          return (
            <TouchableOpacity
              key={m}
              style={[styles.segmentBtn, active && styles.segmentBtnActive, disabled && styles.segmentBtnDisabled]}
              onPress={() => setMode(m)}
              disabled={disabled}
              accessibilityRole="radio"
              accessibilityState={{ selected: active, disabled }}
              accessibilityLabel={disabled ? `${label} (select a train first)` : label}
            >
              <Ionicons name={icon as any} size={14} color={active ? colors.background : colors.textSecondary} />
              <Text style={[styles.segmentText, active && styles.segmentTextActive]}>{label}</Text>
            </TouchableOpacity>
          );
        })}
      </View>

      {mode === 'distance' && (
        <>
          <Text style={styles.valueText}>{formatRadius(radiusMeters)} before my stop</Text>
          <Slider
            style={{ width: '100%', height: 40 }}
            minimumValue={radiusMin}
            maximumValue={radiusMax}
            step={100}
            value={radiusMeters}
            onValueChange={onRadiusChange}
            onSlidingComplete={onRadiusCommit}
            minimumTrackTintColor={colors.glowCyan}
            maximumTrackTintColor={colors.muted}
            thumbTintColor={colors.glowCyan}
            accessibilityLabel="Wake-up distance"
            accessibilityValue={{ text: formatRadius(radiusMeters) }}
          />
          <Text style={styles.hint}>≈ {radiusMinutesHint} min before you arrive, at typical speed</Text>
        </>
      )}

      {mode === 'stops' && (
        <>
          <Text style={styles.valueText}>
            {trigger.value} stop{trigger.value === 1 ? '' : 's'} before my stop
          </Text>
          <View style={styles.chipRow}>
            {STOPS_CHOICES.map((n) => (
              <TouchableOpacity
                key={n}
                style={[styles.chip, trigger.value === n && styles.chipActive]}
                onPress={() => onChange({ ...trigger, value: n })}
                accessibilityRole="button"
                accessibilityState={{ selected: trigger.value === n }}
                accessibilityLabel={`${n} stops before`}
              >
                <Text style={[styles.chipText, trigger.value === n && styles.chipTextActive]}>{n}</Text>
              </TouchableOpacity>
            ))}
          </View>
          <Text style={styles.hint}>Counted on your selected train. GPS still rings within {SAFETY_RADIUS_METERS} m.</Text>
        </>
      )}

      {mode === 'minutes' && (
        <>
          <Text style={styles.valueText}>{trigger.value} min before I arrive</Text>
          <Slider
            style={{ width: '100%', height: 40 }}
            minimumValue={MINUTES_MIN}
            maximumValue={MINUTES_MAX}
            step={1}
            value={trigger.value}
            onValueChange={(v) => onChange({ ...trigger, value: Math.round(v) })}
            minimumTrackTintColor={colors.glowCyan}
            maximumTrackTintColor={colors.muted}
            thumbTintColor={colors.glowCyan}
            accessibilityLabel="Minutes before arrival"
            accessibilityValue={{ text: `${trigger.value} minutes` }}
          />
          <Text style={styles.hint}>
            {stopsAvailable
              ? 'Uses the live arrival time of your train.'
              : 'Estimated from your speed. Selecting a train is more accurate.'}{' '}
            GPS still rings within {SAFETY_RADIUS_METERS} m.
          </Text>
        </>
      )}

      <View style={styles.preAlarmRow}>
        <View style={{ flex: 1 }}>
          <Text style={styles.preAlarmTitle}>Gentle heads-up first</Text>
          <Text style={styles.hint}>A short buzz one step before the alarm</Text>
        </View>
        <Switch
          value={trigger.preAlarm}
          onValueChange={(v) => onChange({ ...trigger, preAlarm: v })}
          trackColor={{ true: colors.glowCyan, false: colors.muted }}
          thumbColor={colors.textPrimary}
          accessibilityLabel="Gentle heads-up before the alarm"
        />
      </View>
    </View>
  );
};

const getStyles = (colors: any) =>
  StyleSheet.create({
    block: { marginTop: 10, marginBottom: 6 },
    heading: { color: colors.textSecondary, fontSize: 13, fontWeight: '600', marginBottom: 6 },
    segment: {
      flexDirection: 'row',
      backgroundColor: colors.background,
      borderRadius: 12,
      padding: 3,
      borderWidth: 1,
      borderColor: colors.border,
    },
    segmentBtn: {
      flex: 1,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: 5,
      paddingVertical: 8,
      borderRadius: 9,
    },
    segmentBtnActive: { backgroundColor: colors.glowCyan },
    segmentBtnDisabled: { opacity: 0.4 },
    segmentText: { color: colors.textSecondary, fontSize: 13, fontWeight: '600' },
    segmentTextActive: { color: colors.background },
    valueText: { color: colors.textPrimary, fontSize: 16, fontWeight: '700', marginTop: 10 },
    hint: { color: colors.textSecondary, fontSize: 13, marginTop: 2 },
    chipRow: { flexDirection: 'row', gap: 8, marginVertical: 8 },
    chip: {
      width: 44,
      height: 44,
      borderRadius: 22,
      alignItems: 'center',
      justifyContent: 'center',
      borderWidth: 1,
      borderColor: colors.border,
      backgroundColor: colors.background,
    },
    chipActive: { backgroundColor: colors.glowCyan, borderColor: colors.glowCyan },
    chipText: { color: colors.textPrimary, fontSize: 16, fontWeight: '700' },
    chipTextActive: { color: colors.background },
    preAlarmRow: { flexDirection: 'row', alignItems: 'center', marginTop: 10 },
    preAlarmTitle: { color: colors.textPrimary, fontSize: 14, fontWeight: '600' },
  });
