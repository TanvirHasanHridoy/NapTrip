import React, { useCallback, useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  AppState,
  Modal,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useTheme } from '../theme/ThemeContext';
import { ReadinessCheck, runReadinessChecks } from '../services/readiness';

interface ReadinessSheetProps {
  visible: boolean;
  /** Called when the user chooses to start the trip */
  onConfirm: () => void;
  onCancel: () => void;
}

/**
 * Pre-trip checklist (task 1.5). Lists everything that could stop the alarm from
 * waking the user, with a Fix button per row. Re-runs the checks when the user
 * comes back from a settings screen.
 */
export const ReadinessSheet: React.FC<ReadinessSheetProps> = ({ visible, onConfirm, onCancel }) => {
  const { colors } = useTheme();
  const styles = getStyles(colors);
  const [checks, setChecks] = useState<ReadinessCheck[] | null>(null);

  const refresh = useCallback(async () => {
    setChecks(await runReadinessChecks());
  }, []);

  useEffect(() => {
    if (!visible) {
      setChecks(null);
      return;
    }
    refresh();
    // Returning from Android settings brings the app back to 'active'
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') refresh();
    });
    return () => sub.remove();
  }, [visible, refresh]);

  const criticalFailures = (checks ?? []).filter((c) => c.critical && c.status === 'fail');
  const allClear = (checks ?? []).every((c) => c.status === 'ok' || c.status === 'info');

  const handleStart = () => {
    if (criticalFailures.length === 0) {
      onConfirm();
      return;
    }
    Alert.alert(
      'The alarm may not ring',
      `${criticalFailures.map((c) => `• ${c.title}`).join('\n')}\n\nWithout this, Naptrip can only wake you while the app stays open on screen.`,
      [
        { text: 'Go back', style: 'cancel' },
        { text: 'Start anyway', style: 'destructive', onPress: onConfirm },
      ]
    );
  };

  const statusIcon = (status: ReadinessCheck['status']) => {
    switch (status) {
      case 'ok':
        return { name: 'checkmark-circle' as const, color: colors.glowGreen };
      case 'fail':
        return { name: 'close-circle' as const, color: colors.glowOrange };
      case 'warn':
        return { name: 'alert-circle' as const, color: '#FFB300' };
      default:
        return { name: 'information-circle' as const, color: colors.textSecondary };
    }
  };

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onCancel}>
      <View style={styles.backdrop}>
        <View style={styles.sheet}>
          <Text style={styles.title} accessibilityRole="header">Before you nap</Text>
          <Text style={styles.subtitle}>
            {checks === null
              ? 'Checking your phone settings…'
              : allClear
                ? 'Everything is set. Naptrip will wake you.'
                : 'Fix these so the alarm can wake you with the screen off.'}
          </Text>

          {checks === null ? (
            <ActivityIndicator color={colors.glowCyan} style={{ marginVertical: 32 }} />
          ) : (
            <ScrollView style={styles.list} contentContainerStyle={{ gap: 10 }}>
              {checks.map((check) => {
                const icon = statusIcon(check.status);
                return (
                  <View key={check.id} style={styles.row}>
                    <Ionicons name={icon.name} size={22} color={icon.color} style={{ marginRight: 10 }} />
                    <View style={{ flex: 1 }}>
                      <Text style={styles.rowTitle}>{check.title}</Text>
                      <Text style={styles.rowDetail}>{check.detail}</Text>
                    </View>
                    {check.fix && check.fixLabel ? (
                      <TouchableOpacity
                        style={styles.fixBtn}
                        onPress={() => check.fix?.().catch((e) => console.warn('[ReadinessSheet] Fix failed:', e)).finally(refresh)}
                        accessibilityRole="button"
                        accessibilityLabel={`${check.fixLabel}: ${check.title}`}
                      >
                        <Text style={styles.fixBtnText}>{check.fixLabel}</Text>
                      </TouchableOpacity>
                    ) : null}
                  </View>
                );
              })}
            </ScrollView>
          )}

          <View style={styles.buttonRow}>
            <TouchableOpacity style={styles.cancelBtn} onPress={onCancel} accessibilityRole="button">
              <Text style={styles.cancelBtnText}>Cancel</Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={[styles.startBtn, checks === null && { opacity: 0.5 }]}
              disabled={checks === null}
              onPress={handleStart}
              accessibilityRole="button"
            >
              <Ionicons name="bed" size={18} color={colors.background} style={{ marginRight: 8 }} />
              <Text style={styles.startBtnText}>
                {criticalFailures.length > 0 ? 'Start anyway' : 'Start sleep mode'}
              </Text>
            </TouchableOpacity>
          </View>
        </View>
      </View>
    </Modal>
  );
};

const getStyles = (colors: any) =>
  StyleSheet.create({
    backdrop: {
      flex: 1,
      justifyContent: 'flex-end',
      backgroundColor: 'rgba(0,0,0,0.55)',
    },
    sheet: {
      backgroundColor: colors.cardBg,
      borderTopLeftRadius: 22,
      borderTopRightRadius: 22,
      padding: 20,
      paddingBottom: 28,
      maxHeight: '85%',
      borderTopWidth: 1,
      borderColor: colors.border,
    },
    title: {
      color: colors.textPrimary,
      fontSize: 20,
      fontWeight: '700',
    },
    subtitle: {
      color: colors.textSecondary,
      fontSize: 14,
      marginTop: 4,
      marginBottom: 14,
    },
    list: {
      flexGrow: 0,
    },
    row: {
      flexDirection: 'row',
      alignItems: 'center',
      backgroundColor: colors.background,
      borderRadius: 12,
      padding: 12,
    },
    rowTitle: {
      color: colors.textPrimary,
      fontSize: 15,
      fontWeight: '600',
    },
    rowDetail: {
      color: colors.textSecondary,
      fontSize: 13,
      marginTop: 2,
    },
    fixBtn: {
      marginLeft: 10,
      paddingHorizontal: 14,
      paddingVertical: 10,
      minHeight: 44,
      justifyContent: 'center',
      borderRadius: 10,
      borderWidth: 1,
      borderColor: colors.glowCyan,
    },
    fixBtnText: {
      color: colors.glowCyan,
      fontSize: 14,
      fontWeight: '700',
    },
    buttonRow: {
      flexDirection: 'row',
      gap: 12,
      marginTop: 18,
    },
    cancelBtn: {
      flex: 1,
      minHeight: 50,
      borderRadius: 14,
      borderWidth: 1,
      borderColor: colors.border,
      alignItems: 'center',
      justifyContent: 'center',
    },
    cancelBtnText: {
      color: colors.textSecondary,
      fontSize: 15,
      fontWeight: '600',
    },
    startBtn: {
      flex: 2,
      minHeight: 50,
      borderRadius: 14,
      backgroundColor: colors.glowCyan,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
    },
    startBtnText: {
      color: colors.background,
      fontSize: 15,
      fontWeight: '700',
    },
  });
