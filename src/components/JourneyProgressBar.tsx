import React, { useEffect, useRef } from 'react';
import { View, Text, Animated, StyleSheet } from 'react-native';
import { useTheme } from '../theme/ThemeContext';

interface JourneyProgressBarProps {
  /** 0–100 percentage value */
  progressPercent: number;
}

export const JourneyProgressBar: React.FC<JourneyProgressBarProps> = ({ progressPercent }) => {
  const { colors } = useTheme();
  const styles = getStyles(colors);

  const animatedWidth = useRef(new Animated.Value(0)).current;

  const clampedPercent = Math.min(100, Math.max(0, progressPercent));

  useEffect(() => {
    Animated.timing(animatedWidth, {
      toValue: clampedPercent,
      duration: 800,
      useNativeDriver: false, // width cannot use native driver
    }).start();
  }, [clampedPercent]);

  const widthInterpolated = animatedWidth.interpolate({
    inputRange: [0, 100],
    outputRange: ['0%', '100%'],
  });

  // Color shifts from muted gray at 0% → cyan at 50% → green at 100%
  const barColor = clampedPercent >= 80
    ? colors.glowGreen
    : clampedPercent >= 40
      ? colors.glowCyan
      : colors.accent;

  return (
    <View style={styles.wrapper}>
      <View style={styles.labelRow}>
        <Text style={styles.label}>Journey Progress</Text>
        <Text style={[styles.percent, { color: barColor }]}>
          {Math.round(clampedPercent)}%
        </Text>
      </View>

      <View style={styles.track}>
        <Animated.View
          style={[
            styles.fill,
            {
              width: widthInterpolated,
              backgroundColor: barColor,
              shadowColor: barColor,
            },
          ]}
        />
      </View>
    </View>
  );
};

const getStyles = (colors: any) => StyleSheet.create({
  wrapper: {
    marginBottom: 14,
  },
  labelRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 6,
  },
  label: {
    color: colors.textSecondary,
    fontSize: 13,
    fontWeight: '600',
    letterSpacing: 0.4,
    textTransform: 'uppercase',
  },
  percent: {
    fontSize: 13,
    fontWeight: '900',
    letterSpacing: 0.5,
  },
  track: {
    height: 6,
    backgroundColor: 'rgba(255,255,255,0.07)',
    borderRadius: 3,
    overflow: 'hidden',
  },
  fill: {
    height: '100%',
    borderRadius: 3,
    shadowOffset: { width: 0, height: 0 },
    shadowOpacity: 0.9,
    shadowRadius: 6,
    elevation: 4,
  },
});
