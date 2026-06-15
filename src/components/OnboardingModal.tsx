import React, { useRef, useState } from 'react';
import {
  View,
  Text,
  StyleSheet,
  Modal,
  Dimensions,
  TouchableOpacity,
  FlatList,
  Animated,
  Platform,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useTheme } from '../theme/ThemeContext';

const { width: SCREEN_WIDTH, height: SCREEN_HEIGHT } = Dimensions.get('window');

interface OnboardingSlide {
  id: string;
  icon: keyof typeof Ionicons.glyphMap;
  colorType: 'glowCyan' | 'glowGreen';
  title: string;
  subtitle: string;
  bullets: string[];
}

const SLIDES: OnboardingSlide[] = [
  {
    id: 'welcome',
    icon: 'bed-outline',
    colorType: 'glowCyan',
    title: 'Sleep Better on Transit',
    subtitle: 'Naptrip wakes you up before you miss your stop — even on silent mode.',
    bullets: [
      'Works on trains, buses, trams & metros',
      'Alarms bypass your phones silent switch',
      'Available worldwide with OpenStreetMap search',
    ],
  },
  {
    id: 'permissions',
    icon: 'location-outline',
    colorType: 'glowGreen',
    title: 'One Permission Needed',
    subtitle: 'Naptrip only needs your location to calculate when you\'re close to your stop.',
    bullets: [
      'Location is only used while the app is open',
      'No account required — no data is stored',
      'GPS tracking stops the moment you dismiss the alarm',
    ],
  },
  {
    id: 'howto',
    icon: 'navigate-circle-outline',
    colorType: 'glowCyan',
    title: 'How It Works',
    subtitle: 'Three simple steps to a stress-free commute.',
    bullets: [
      '① Search for your destination stop or address',
      '② Tap "Start Sleep Mode" and put your phone down',
      '③ We\'ll wake you up when you\'re close — loud!',
    ],
  },
];

interface OnboardingModalProps {
  visible: boolean;
  onComplete: () => void;
}

export const OnboardingModal: React.FC<OnboardingModalProps> = ({ visible, onComplete }) => {
  const { colors, isDark, glowShadow } = useTheme();
  const styles = getStyles(colors, isDark, glowShadow);

  const [activeIndex, setActiveIndex] = useState(0);
  const flatListRef = useRef<FlatList>(null);
  const scrollX = useRef(new Animated.Value(0)).current;

  const goNext = () => {
    if (activeIndex < SLIDES.length - 1) {
      const nextIndex = activeIndex + 1;
      flatListRef.current?.scrollToIndex({ index: nextIndex, animated: true });
      setActiveIndex(nextIndex);
    } else {
      onComplete();
    }
  };

  const isLast = activeIndex === SLIDES.length - 1;

  const renderSlide = ({ item }: { item: OnboardingSlide }) => {
    const iconColor = colors[item.colorType];
    return (
      <View style={styles.slide}>
        {/* Icon circle */}
        <View style={[styles.iconCircle, { borderColor: iconColor, shadowColor: iconColor }]}>
          <Ionicons name={item.icon} size={52} color={iconColor} />
        </View>

        <Text style={styles.title}>{item.title}</Text>
        <Text style={styles.subtitle}>{item.subtitle}</Text>

        <View style={styles.bulletsContainer}>
          {item.bullets.map((bullet, i) => (
            <View key={i} style={styles.bulletRow}>
              <View style={[styles.bulletDot, { backgroundColor: iconColor }]} />
              <Text style={styles.bulletText}>{bullet}</Text>
            </View>
          ))}
        </View>
      </View>
    );
  };

  return (
    <Modal visible={visible} animationType="fade" statusBarTranslucent>
      <View style={styles.container}>

        {/* Skip button (top right) */}
        <TouchableOpacity style={styles.skipBtn} onPress={onComplete}>
          <Text style={styles.skipText}>Skip</Text>
        </TouchableOpacity>

        {/* Slides */}
        <Animated.FlatList
          ref={flatListRef}
          data={SLIDES}
          renderItem={renderSlide}
          keyExtractor={(item) => item.id}
          horizontal
          pagingEnabled
          showsHorizontalScrollIndicator={false}
          scrollEnabled={false}
          style={styles.flatList}
          onScroll={Animated.event(
            [{ nativeEvent: { contentOffset: { x: scrollX } } }],
            { useNativeDriver: false }
          )}
        />

        {/* Dots + Button */}
        <View style={styles.footer}>
          {/* Pagination dots */}
          <View style={styles.dotsRow}>
            {SLIDES.map((_, i) => {
              const inputRange = [
                (i - 1) * SCREEN_WIDTH,
                i * SCREEN_WIDTH,
                (i + 1) * SCREEN_WIDTH,
              ];
              const dotWidth = scrollX.interpolate({
                inputRange,
                outputRange: [8, 24, 8],
                extrapolate: 'clamp',
              });
              const opacity = scrollX.interpolate({
                inputRange,
                outputRange: [0.35, 1, 0.35],
                extrapolate: 'clamp',
              });
              return (
                <Animated.View
                  key={i}
                  style={[
                    styles.dot,
                    {
                      width: dotWidth,
                      opacity,
                      backgroundColor:
                        i === activeIndex ? colors.glowCyan : colors.muted,
                    },
                  ]}
                />
              );
            })}
          </View>

          {/* CTA button */}
          <TouchableOpacity
            style={[styles.ctaBtn, isLast && styles.ctaBtnFinal]}
            onPress={goNext}
            activeOpacity={0.8}
          >
            {isLast ? (
              <>
                <Ionicons
                  name="checkmark-circle-outline"
                  size={20}
                  color={colors.background}
                  style={{ marginRight: 8 }}
                />
                <Text style={styles.ctaBtnText}>GET STARTED</Text>
              </>
            ) : (
              <>
                <Text style={styles.ctaBtnText}>NEXT</Text>
                <Ionicons
                  name="arrow-forward"
                  size={18}
                  color={colors.background}
                  style={{ marginLeft: 8 }}
                />
              </>
            )}
          </TouchableOpacity>
        </View>

      </View>
    </Modal>
  );
};

const getStyles = (colors: any, isDark: boolean, glowShadow: any) => StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: colors.background,
    paddingTop: Platform.OS === 'ios' ? 60 : 40,
  },
  flatList: {
    flex: 1,
  },
  skipBtn: {
    position: 'absolute',
    top: Platform.OS === 'ios' ? 60 : 40,
    right: 24,
    zIndex: 10,
    paddingVertical: 6,
    paddingHorizontal: 12,
    borderRadius: 20,
    backgroundColor: isDark ? 'rgba(255,255,255,0.06)' : 'rgba(0,0,0,0.04)',
  },
  skipText: {
    color: colors.textSecondary,
    fontSize: 13,
    fontWeight: '600',
  },
  slide: {
    width: SCREEN_WIDTH,
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 32,
    paddingBottom: 60,
  },
  iconCircle: {
    width: 120,
    height: 120,
    borderRadius: 60,
    borderWidth: 2,
    backgroundColor: colors.glowCyan + '0D', // 5% opacity
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 36,
    shadowOffset: { width: 0, height: 0 },
    shadowOpacity: isDark ? 0.6 : 0.15,
    shadowRadius: 20,
    elevation: 10,
  },
  title: {
    color: colors.textPrimary,
    fontSize: 26,
    fontWeight: '900',
    textAlign: 'center',
    marginBottom: 14,
    letterSpacing: 0.3,
  },
  subtitle: {
    color: colors.textSecondary,
    fontSize: 15,
    textAlign: 'center',
    lineHeight: 22,
    marginBottom: 32,
    fontWeight: '400',
  },
  bulletsContainer: {
    width: '100%',
    gap: 14,
  },
  bulletRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 12,
  },
  bulletDot: {
    width: 7,
    height: 7,
    borderRadius: 4,
    marginTop: 6,
    flexShrink: 0,
  },
  bulletText: {
    color: colors.textPrimary,
    fontSize: 14,
    fontWeight: '500',
    lineHeight: 20,
    flex: 1,
  },
  footer: {
    paddingHorizontal: 24,
    paddingBottom: Platform.OS === 'ios' ? 40 : 28,
    gap: 20,
    alignItems: 'center',
  },
  dotsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  dot: {
    height: 8,
    borderRadius: 4,
  },
  ctaBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    width: '100%',
    height: 54,
    borderRadius: 16,
    backgroundColor: colors.glowCyan,
    ...glowShadow(colors.glowCyan),
  },
  ctaBtnFinal: {
    backgroundColor: colors.glowGreen,
    ...glowShadow(colors.glowGreen),
  },
  ctaBtnText: {
    color: isDark ? colors.background : '#FFFFFF',
    fontSize: 15,
    fontWeight: '900',
    letterSpacing: 0.8,
  },
});
