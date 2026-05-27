import React, { useEffect, useState } from 'react';
import {
  StyleSheet,
  Text,
  View,
  TouchableOpacity,
  Modal,
  TextInput,
  ScrollView,
  Linking,
  Platform,
  Alert,
  Switch,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { Audio } from 'expo-av';
import { Asset } from 'expo-asset';
import { Theme } from '../theme/colors';
import { alarmSettings, RINGTONE_OPTIONS, AlarmSettings } from '../services/alarmSettings';

interface SettingsModalProps {
  visible: boolean;
  onClose: () => void;
  radius: number;
  onSaveRadius: (newRadius: number) => void;
  lineFilter: string;
  onSaveLineFilter: (newLine: string) => void;
}

const RADIUS_OPTIONS = [
  { label: '500m', value: 500 },
  { label: '1.0km', value: 1000 },
  { label: '2.0km', value: 2000 },
  { label: '5.0km', value: 5000 },
  { label: '10km', value: 10000 },
];

export const SettingsModal: React.FC<SettingsModalProps> = ({
  visible,
  onClose,
  radius,
  onSaveRadius,
  lineFilter,
  onSaveLineFilter,
}) => {
  const [localLine, setLocalLine] = useState(lineFilter);
  const [currentSettings, setCurrentSettings] = useState<AlarmSettings>(alarmSettings.get());
  const [previewSound, setPreviewSound] = useState<Audio.Sound | null>(null);
  const [previewingId, setPreviewingId] = useState<string | null>(null);

  // Sync settings cache when modal opens
  useEffect(() => {
    if (visible) {
      alarmSettings.load().then(setCurrentSettings);
    }
  }, [visible]);

  // Stop preview when modal closes
  useEffect(() => {
    if (!visible) stopPreview();
  }, [visible]);

  const handleSave = () => {
    stopPreview();
    onSaveLineFilter(localLine);
    onClose();
  };

  const selectRingtone = async (id: string) => {
    stopPreview();
    const updated = { ...currentSettings, ringtoneId: id };
    setCurrentSettings(updated);
    await alarmSettings.save({ ringtoneId: id });
  };

  const toggleEscalation = async (val: boolean) => {
    const updated = { ...currentSettings, escalateVolume: val };
    setCurrentSettings(updated);
    await alarmSettings.save({ escalateVolume: val });
  };

  const stopPreview = async () => {
    if (previewSound) {
      try {
        await previewSound.stopAsync();
        await previewSound.unloadAsync();
      } catch {}
      setPreviewSound(null);
    }
    setPreviewingId(null);
  };

  const playPreview = async (optionId: string) => {
    // If tapping the same one that's playing, stop it
    if (previewingId === optionId) {
      await stopPreview();
      return;
    }
    await stopPreview();

    const option = RINGTONE_OPTIONS.find((r) => r.id === optionId);
    if (!option) return;

    try {
      await Audio.setAudioModeAsync({
        allowsRecordingIOS: false,
        playsInSilentModeIOS: true,
        shouldDuckAndroid: true,
        staysActiveInBackground: false,
      });

      let source = option.source;
      if (typeof source === 'number') {
        const asset = Asset.fromModule(source);
        await asset.downloadAsync();
        source = asset.localUri ? { uri: asset.localUri } : source;
      }

      const { sound } = await Audio.Sound.createAsync(
        source,
        { shouldPlay: true, isLooping: false, volume: 0.8 }
      );

      // Auto-stop after 3s preview
      sound.setOnPlaybackStatusUpdate((status) => {
        if (!status.isLoaded) return;
        if (status.didJustFinish) {
          sound.unloadAsync().catch(() => {});
          setPreviewSound(null);
          setPreviewingId(null);
        }
      });

      setPreviewSound(sound);
      setPreviewingId(optionId);
    } catch (e) {
      console.warn('Preview failed:', e);
      setPreviewingId(null);
    }
  };

  const openBatterySettings = () => {
    if (Platform.OS === 'android') {
      Linking.openSettings();
    } else {
      Alert.alert('iOS Note', 'iOS manages background apps automatically. Ensure Location Permission is set to "Always Allow" in your system settings.');
    }
  };

  return (
    <Modal
      animationType="fade"
      transparent={true}
      visible={visible}
      onRequestClose={handleSave}
    >
      <View style={styles.overlay}>
        <View style={styles.modalCard}>
          
          {/* Header */}
          <View style={styles.header}>
            <Text style={styles.title}>Trip Config & Settings</Text>
            <TouchableOpacity onPress={handleSave} style={styles.closeBtn}>
              <Ionicons name="close-circle" size={24} color={Theme.colors.glowCyan} />
            </TouchableOpacity>
          </View>

          <ScrollView style={styles.scrollBody} keyboardShouldPersistTaps="handled">
            
            {/* Radius Selector */}
            <View style={styles.section}>
              <Text style={styles.sectionTitle}>Wake Up Radius</Text>
              <Text style={styles.sectionDesc}>Select how far from the station you want to be awoken:</Text>
              <View style={styles.chipGrid}>
                {RADIUS_OPTIONS.map((opt) => (
                  <TouchableOpacity
                    key={opt.value}
                    style={[
                      styles.chip,
                      radius === opt.value && styles.chipActive,
                    ]}
                    onPress={() => onSaveRadius(opt.value)}
                  >
                    <Text
                      style={[
                        styles.chipText,
                        radius === opt.value && styles.chipTextActive,
                      ]}
                    >
                      {opt.label}
                    </Text>
                  </TouchableOpacity>
                ))}
              </View>
            </View>

            {/* Alarm Sound Picker */}
            <View style={styles.section}>
              <Text style={styles.sectionTitle}>Alarm Sound</Text>
              <Text style={styles.sectionDesc}>Choose your wake-up ringtone. Tap the play button to preview:</Text>
              
              {RINGTONE_OPTIONS.map((opt) => {
                const isSelected = currentSettings.ringtoneId === opt.id;
                const isPreviewing = previewingId === opt.id;
                return (
                  <TouchableOpacity
                    key={opt.id}
                    style={[styles.ringtoneRow, isSelected && styles.ringtoneRowActive]}
                    onPress={() => selectRingtone(opt.id)}
                    activeOpacity={0.75}
                  >
                    <Text style={styles.ringtoneEmoji}>{opt.emoji}</Text>
                    <Text style={[styles.ringtoneLabel, isSelected && styles.ringtoneLabelActive]}>
                      {opt.label}
                    </Text>
                    {isSelected && (
                      <Ionicons
                        name="checkmark-circle"
                        size={18}
                        color={Theme.colors.glowCyan}
                        style={{ marginLeft: 'auto', marginRight: 10 }}
                      />
                    )}
                    <TouchableOpacity
                      onPress={() => playPreview(opt.id)}
                      style={[styles.previewBtn, isPreviewing && styles.previewBtnActive]}
                      hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
                    >
                      <Ionicons
                        name={isPreviewing ? 'stop' : 'play'}
                        size={14}
                        color={isPreviewing ? Theme.colors.background : Theme.colors.glowCyan}
                      />
                    </TouchableOpacity>
                  </TouchableOpacity>
                );
              })}
            </View>

            {/* Escalating Volume Toggle */}
            <View style={styles.section}>
              <Text style={styles.sectionTitle}>Escalating Volume</Text>
              <View style={styles.toggleRow}>
                <View style={{ flex: 1, marginRight: 16 }}>
                  <Text style={styles.sectionDesc}>
                    Starts at 50% volume and gradually increases to 100% over ~50 seconds — gentler on the first few seconds.
                  </Text>
                </View>
                <Switch
                  value={currentSettings.escalateVolume}
                  onValueChange={toggleEscalation}
                  trackColor={{ false: Theme.colors.border, true: Theme.colors.glowCyan + '55' }}
                  thumbColor={currentSettings.escalateVolume ? Theme.colors.glowCyan : Theme.colors.muted}
                  ios_backgroundColor={Theme.colors.border}
                />
              </View>
            </View>

            {/* Train Line Filters */}
            <View style={styles.section}>
              <Text style={styles.sectionTitle}>Train Line Filter</Text>
              <Text style={styles.sectionDesc}>Filter delays based on your specific train (e.g. ICE 74, RE 1, S3):</Text>
              <View style={styles.inputContainer}>
                <Ionicons name="git-branch" size={18} color={Theme.colors.accent} style={styles.inputIcon} />
                <TextInput
                  style={styles.input}
                  value={localLine}
                  onChangeText={setLocalLine}
                  placeholder="e.g. ICE 74 (leave empty for any train)"
                  placeholderTextColor={Theme.colors.textSecondary}
                />
              </View>
            </View>

            {/* OS Optimization Exclusions */}
            <View style={styles.section}>
              <Text style={styles.sectionTitle}>Battery Optimization & Power Rules</Text>
              <Text style={styles.sectionDesc}>
                Android/iOS battery savers will aggressively sleep background services. Click below to view settings and set Naptrip to "Do Not Optimize" or "Always Allow Location" to guarantee background wakeup.
              </Text>
              <TouchableOpacity style={styles.batteryBtn} onPress={openBatterySettings}>
                <Ionicons name="flash-outline" size={18} color={Theme.colors.background} style={styles.btnIcon} />
                <Text style={styles.batteryBtnText}>MANAGE APP BATTERY RULES</Text>
              </TouchableOpacity>
            </View>

            <View style={{ height: 30 }} />
          </ScrollView>

        </View>
      </View>
    </Modal>
  );
};

const styles = StyleSheet.create({
  overlay: {
    flex: 1,
    backgroundColor: 'rgba(11, 12, 16, 0.75)',
    justifyContent: 'center',
    alignItems: 'center',
    padding: 20,
  },
  modalCard: {
    width: '100%',
    maxHeight: '88%',
    backgroundColor: Theme.colors.cardBg,
    borderRadius: 22,
    borderWidth: 1,
    borderColor: Theme.colors.border,
    padding: 24,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 16 },
    shadowOpacity: 0.6,
    shadowRadius: 20,
    elevation: 20,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 20,
    borderBottomWidth: 1,
    borderBottomColor: Theme.colors.border,
    paddingBottom: 16,
  },
  title: {
    color: Theme.colors.textPrimary,
    fontSize: 20,
    fontWeight: '700',
  },
  closeBtn: {
    padding: 4,
  },
  scrollBody: {
    flexGrow: 0,
  },
  section: {
    marginBottom: 24,
  },
  sectionTitle: {
    color: Theme.colors.glowCyan,
    fontSize: 15,
    fontWeight: '700',
    marginBottom: 6,
  },
  sectionDesc: {
    color: Theme.colors.textSecondary,
    fontSize: 12,
    lineHeight: 18,
    marginBottom: 12,
  },
  // Radius chips
  chipGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  chip: {
    backgroundColor: 'rgba(255,255,255,0.05)',
    borderWidth: 1,
    borderColor: Theme.colors.border,
    borderRadius: 10,
    paddingVertical: 10,
    paddingHorizontal: 14,
    minWidth: 60,
    alignItems: 'center',
  },
  chipActive: {
    backgroundColor: Theme.colors.glowCyan + '15',
    borderColor: Theme.colors.glowCyan,
  },
  chipText: {
    color: Theme.colors.textSecondary,
    fontSize: 13,
    fontWeight: '500',
  },
  chipTextActive: {
    color: Theme.colors.glowCyan,
    fontWeight: '700',
  },
  // Ringtone rows
  ringtoneRow: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: 'rgba(255,255,255,0.03)',
    borderWidth: 1,
    borderColor: Theme.colors.border,
    borderRadius: 12,
    paddingVertical: 12,
    paddingHorizontal: 14,
    marginBottom: 8,
  },
  ringtoneRowActive: {
    borderColor: Theme.colors.glowCyan,
    backgroundColor: 'rgba(102, 252, 241, 0.05)',
  },
  ringtoneEmoji: {
    fontSize: 20,
    marginRight: 12,
  },
  ringtoneLabel: {
    color: Theme.colors.textSecondary,
    fontSize: 14,
    fontWeight: '500',
    flex: 1,
  },
  ringtoneLabelActive: {
    color: Theme.colors.textPrimary,
    fontWeight: '700',
  },
  previewBtn: {
    width: 30,
    height: 30,
    borderRadius: 15,
    backgroundColor: 'rgba(102, 252, 241, 0.1)',
    borderWidth: 1,
    borderColor: Theme.colors.glowCyan,
    alignItems: 'center',
    justifyContent: 'center',
  },
  previewBtnActive: {
    backgroundColor: Theme.colors.glowCyan,
  },
  // Escalation toggle
  toggleRow: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  // Line filter input
  inputContainer: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: 'rgba(0,0,0,0.2)',
    borderRadius: 12,
    borderWidth: 1,
    borderColor: Theme.colors.border,
    paddingHorizontal: 14,
    height: 48,
  },
  inputIcon: {
    marginRight: 10,
  },
  input: {
    flex: 1,
    color: Theme.colors.textPrimary,
    fontSize: 14,
  },
  // Battery button
  batteryBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: Theme.colors.accent,
    borderRadius: 12,
    height: 48,
    ...Theme.glowShadow(Theme.colors.accent),
  },
  batteryBtnText: {
    color: Theme.colors.background,
    fontSize: 13,
    fontWeight: '800',
  },
  btnIcon: {
    marginRight: 8,
  },
});
