import React, { useState, useEffect, useRef } from 'react';
import {
  StyleSheet,
  Text,
  View,
  TextInput,
  TouchableOpacity,
  FlatList,
  ActivityIndicator,
  Keyboard,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { DBStation, dbApi } from '../services/dbApi';
import { useTheme } from '../theme/ThemeContext';

interface StationSearchProps {
  onSelectStation: (station: DBStation) => void;
  placeholder?: string;
  userCoords?: { latitude: number; longitude: number } | null;
}

export const StationSearch: React.FC<StationSearchProps> = ({
  onSelectStation,
  placeholder = 'Search any address, shop, or station...',
  userCoords,
}) => {
  const { colors, glowShadow } = useTheme();
  const styles = getStyles(colors, glowShadow);
  
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<DBStation[]>([]);
  const [loading, setLoading] = useState(false);
  const [showDropdown, setShowDropdown] = useState(false);
  const [keyboardVisible, setKeyboardVisible] = useState(false);
  const searchTimeout = useRef<any>(null);

  // Monitor keyboard visibility to dynamically adapt dropdown sizing
  useEffect(() => {
    const showSub = Keyboard.addListener('keyboardDidShow', () => setKeyboardVisible(true));
    const hideSub = Keyboard.addListener('keyboardDidHide', () => setKeyboardVisible(false));
    return () => {
      showSub.remove();
      hideSub.remove();
    };
  }, []);

  // Debounced search trigger
  useEffect(() => {
    if (searchTimeout.current) clearTimeout(searchTimeout.current);

    if (query.trim().length < 3) {
      setResults([]);
      setShowDropdown(false);
      return;
    }

    setLoading(true);
    setShowDropdown(true);

    searchTimeout.current = setTimeout(async () => {
      const stations = await dbApi.searchStations(query, userCoords);
      setResults(stations);
      setLoading(false);
    }, 400);

    return () => {
      if (searchTimeout.current) clearTimeout(searchTimeout.current);
    };
  }, [query, userCoords]);

  const handleSelect = (station: DBStation) => {
    setQuery(station.name);
    setShowDropdown(false);
    setResults([]);
    Keyboard.dismiss();
    onSelectStation(station);
  };

  const clearSearch = () => {
    setQuery('');
    setResults([]);
    setShowDropdown(false);
  };

  // Helper to retrieve gorgeous neon icons by place category
  const getCategoryIconDetails = (category?: 'transit' | 'address' | 'poi') => {
    switch (category) {
      case 'transit':
        return { name: 'train-outline' as const, color: colors.glowCyan };
      case 'address':
        return { name: 'business-outline' as const, color: '#FF7F50' }; // glow orange
      case 'poi':
      default:
        return { name: 'location-outline' as const, color: '#39FF14' }; // glow green
    }
  };

  return (
    <View style={styles.container}>
      <View style={[styles.searchBar, showDropdown && styles.activeSearch]}>
        <Ionicons name="search" size={20} color={colors.glowCyan} style={styles.searchIcon} />
        <TextInput
          style={styles.input}
          value={query}
          onChangeText={setQuery}
          placeholder={placeholder}
          placeholderTextColor={colors.textSecondary}
          onFocus={() => query.trim().length >= 3 && setShowDropdown(true)}
        />
        {query.length > 0 && (
          <TouchableOpacity onPress={clearSearch} style={styles.clearButton}>
            <Ionicons name="close-circle" size={18} color={colors.textSecondary} />
          </TouchableOpacity>
        )}
      </View>

      {showDropdown && (
        <View style={[styles.dropdown, keyboardVisible && { maxHeight: 180 }]}>
          {loading ? (
            <ActivityIndicator color={colors.glowCyan} style={styles.loader} />
          ) : results.length === 0 ? (
            <Text style={styles.emptyText}>No matching places found.</Text>
          ) : (
            <FlatList
              data={results}
              keyExtractor={(item) => item.id}
              keyboardShouldPersistTaps="handled"
              style={styles.list}
              renderItem={({ item }) => {
                const iconDetails = getCategoryIconDetails(item.category);
                return (
                  <TouchableOpacity
                    style={styles.item}
                    onPress={() => handleSelect(item)}
                  >
                    <Ionicons name={iconDetails.name} size={18} color={iconDetails.color} style={styles.itemIcon} />
                    <View style={styles.itemTextContainer}>
                      <Text style={styles.itemName} numberOfLines={1}>{item.name}</Text>
                      <Text style={styles.itemSubName} numberOfLines={1}>{item.subAddress}</Text>
                    </View>
                    <Ionicons name="chevron-forward" size={14} color={colors.muted} />
                  </TouchableOpacity>
                );
              }}
            />
          )}
        </View>
      )}
    </View>
  );
};

const getStyles = (colors: any, glowShadow: any) => StyleSheet.create({
  container: {
    zIndex: 999,
    width: '100%',
  },
  searchBar: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: colors.cardBg,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: colors.border,
    paddingHorizontal: 16,
    height: 54,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.2,
    shadowRadius: 5,
    elevation: 3,
  },
  activeSearch: {
    borderColor: colors.glowCyan,
    ...glowShadow(colors.glowCyan),
  },
  searchIcon: {
    marginRight: 10,
  },
  input: {
    flex: 1,
    color: colors.textPrimary,
    fontSize: 15,
    fontWeight: '500',
    height: '100%',
  },
  clearButton: {
    padding: 4,
  },
  dropdown: {
    backgroundColor: colors.cardBg,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: colors.glowCyan + '30',
    maxHeight: 200,
    marginTop: 8,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.5,
    shadowRadius: 16,
    elevation: 10,
    overflow: 'hidden',
  },
  loader: {
    padding: 20,
  },
  emptyText: {
    color: colors.textSecondary,
    textAlign: 'center',
    padding: 20,
    fontSize: 14,
  },
  list: {
    paddingVertical: 8,
  },
  item: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 12,
    paddingHorizontal: 16,
    borderBottomWidth: 0.5,
    borderBottomColor: colors.border + '50',
  },
  itemIcon: {
    marginRight: 12,
  },
  itemTextContainer: {
    flex: 1,
  },
  itemName: {
    color: colors.textPrimary,
    fontSize: 14,
    fontWeight: '600',
  },
  itemSubName: {
    color: colors.textSecondary,
    fontSize: 13,
    marginTop: 2,
  },
});
