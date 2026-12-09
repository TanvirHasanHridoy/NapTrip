import React, { useEffect, useState } from 'react';
import { Alert, FlatList, Modal, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useTheme } from '../theme/ThemeContext';
import { tripHistory, TripHistoryEntry } from '../services/tripHistory';

interface HistoryModalProps {
  visible: boolean;
  onClose: () => void;
}

function formatWhen(ts: number) {
  const d = new Date(ts);
  return `${d.toLocaleDateString([], { day: 'numeric', month: 'short' })}, ${d.toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
  })}`;
}

function formatDuration(ms: number) {
  const min = Math.max(1, Math.round(ms / 60000));
  return min >= 60 ? `${Math.floor(min / 60)} h ${min % 60} min` : `${min} min`;
}

/** Past trips and simple stats (task 3.7). Stored on the device only. */
export const HistoryModal: React.FC<HistoryModalProps> = ({ visible, onClose }) => {
  const { colors } = useTheme();
  const styles = getStyles(colors);
  const [entries, setEntries] = useState<TripHistoryEntry[] | null>(null);

  useEffect(() => {
    if (visible) tripHistory.list().then(setEntries);
  }, [visible]);

  const stats = entries ? tripHistory.stats(entries) : null;

  const confirmClear = () =>
    Alert.alert('Clear trip history?', 'This removes all past trips from this phone.', [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Clear',
        style: 'destructive',
        onPress: async () => {
          await tripHistory.clear();
          setEntries([]);
        },
      },
    ]);

  const renderItem = ({ item }: { item: TripHistoryEntry }) => {
    const icon = item.missedStop ? 'alert-circle' : item.outcome === 'woken' ? 'alarm' : 'close-circle-outline';
    const iconColor = item.missedStop ? colors.glowOrange : item.outcome === 'woken' ? colors.glowGreen : colors.muted;
    const outcome = item.missedStop
      ? 'Missed-stop alarm'
      : item.outcome === 'woken'
        ? 'Woken up'
        : 'Ended early';
    const details = [
      outcome,
      item.triggerLabel,
      formatDuration(item.endedAt - item.startedAt),
      item.snoozeCount > 0 ? `${item.snoozeCount} snooze${item.snoozeCount === 1 ? '' : 's'}` : null,
    ].filter(Boolean);
    return (
      <View style={styles.row} accessible accessibilityLabel={`${item.destinationName}, ${details.join(', ')}`}>
        <Ionicons name={icon as any} size={22} color={iconColor} style={{ marginRight: 12 }} />
        <View style={{ flex: 1 }}>
          <Text style={styles.rowTitle} numberOfLines={1}>{item.destinationName}</Text>
          <Text style={styles.rowSub}>{formatWhen(item.startedAt)}</Text>
          <Text style={styles.rowSub}>{details.join(' · ')}</Text>
        </View>
      </View>
    );
  };

  return (
    <Modal visible={visible} animationType="slide" transparent onRequestClose={onClose}>
      <View style={styles.backdrop}>
        <View style={styles.sheet}>
          <View style={styles.header}>
            <Text style={styles.title} accessibilityRole="header">Trip history</Text>
            <TouchableOpacity onPress={onClose} accessibilityRole="button" accessibilityLabel="Close">
              <Ionicons name="close" size={26} color={colors.textPrimary} />
            </TouchableOpacity>
          </View>

          {stats && stats.trips > 0 && (
            <View style={styles.statsRow}>
              <Stat styles={styles} value={`${stats.trips}`} label="Trips" />
              <Stat styles={styles} value={`${stats.woken}`} label="Woken up" />
              <Stat styles={styles} value={`${stats.missedStops}`} label="Missed stops" />
              <Stat styles={styles} value={stats.averageSnoozes.toFixed(1)} label="Snoozes / trip" />
            </View>
          )}

          <FlatList
            data={entries ?? []}
            keyExtractor={(t) => t.id}
            renderItem={renderItem}
            style={{ flexGrow: 0 }}
            ListEmptyComponent={
              <Text style={styles.empty}>
                {entries === null ? 'Loading…' : 'No trips yet. Finished trips show up here.'}
              </Text>
            }
          />

          {entries && entries.length > 0 && (
            <TouchableOpacity style={styles.clearBtn} onPress={confirmClear} accessibilityRole="button">
              <Text style={styles.clearText}>Clear history</Text>
            </TouchableOpacity>
          )}
        </View>
      </View>
    </Modal>
  );
};

const Stat = ({ styles, value, label }: { styles: any; value: string; label: string }) => (
  <View style={styles.stat}>
    <Text style={styles.statValue}>{value}</Text>
    <Text style={styles.statLabel}>{label}</Text>
  </View>
);

const getStyles = (colors: any) =>
  StyleSheet.create({
    backdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.6)', justifyContent: 'flex-end' },
    sheet: {
      backgroundColor: colors.cardBg,
      borderTopLeftRadius: 24,
      borderTopRightRadius: 24,
      padding: 20,
      maxHeight: '85%',
    },
    header: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 },
    title: { color: colors.textPrimary, fontSize: 22, fontWeight: '700' },
    statsRow: { flexDirection: 'row', gap: 8, marginBottom: 14 },
    stat: {
      flex: 1,
      backgroundColor: colors.background,
      borderRadius: 12,
      paddingVertical: 10,
      alignItems: 'center',
      borderWidth: 1,
      borderColor: colors.border,
    },
    statValue: { color: colors.glowCyan, fontSize: 20, fontWeight: '700' },
    statLabel: { color: colors.textSecondary, fontSize: 13, textAlign: 'center' },
    row: {
      flexDirection: 'row',
      alignItems: 'center',
      paddingVertical: 12,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: colors.border,
    },
    rowTitle: { color: colors.textPrimary, fontSize: 16, fontWeight: '600' },
    rowSub: { color: colors.textSecondary, fontSize: 13, marginTop: 2 },
    empty: { color: colors.textSecondary, fontSize: 14, textAlign: 'center', paddingVertical: 30 },
    clearBtn: { alignSelf: 'center', marginTop: 14, padding: 8 },
    clearText: { color: colors.glowOrange, fontSize: 14, fontWeight: '600' },
  });
