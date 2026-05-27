import React, { useState } from 'react';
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
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { Theme } from '../theme/colors';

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

  const handleSave = () => {
    onSaveLineFilter(localLine);
    onClose();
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
              <View style={styles.radiusContainer}>
                {RADIUS_OPTIONS.map((opt) => (
                  <TouchableOpacity
                    key={opt.value}
                    style={[
                      styles.radiusBtn,
                      radius === opt.value && styles.radiusBtnActive,
                    ]}
                    onPress={() => onSaveRadius(opt.value)}
                  >
                    <Text
                      style={[
                        styles.radiusBtnText,
                        radius === opt.value && styles.radiusBtnTextActive,
                      ]}
                    >
                      {opt.label}
                    </Text>
                  </TouchableOpacity>
                ))}
              </View>
            </View>

            {/* Train Line Filters */}
            <View style={styles.section}>
              <Text style={styles.sectionTitle}>Deutsche Bahn Line Filter</Text>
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
    maxHeight: '85%',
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
  radiusContainer: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  radiusBtn: {
    backgroundColor: 'rgba(255,255,255,0.05)',
    borderWidth: 1,
    borderColor: Theme.colors.border,
    borderRadius: 10,
    paddingVertical: 10,
    paddingHorizontal: 14,
    minWidth: 60,
    alignItems: 'center',
  },
  radiusBtnActive: {
    backgroundColor: Theme.colors.glowCyan + '15',
    borderColor: Theme.colors.glowCyan,
  },
  radiusBtnText: {
    color: Theme.colors.textSecondary,
    fontSize: 13,
    fontWeight: '500',
  },
  radiusBtnTextActive: {
    color: Theme.colors.glowCyan,
    fontWeight: '700',
  },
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
