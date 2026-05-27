import AsyncStorage from '@react-native-async-storage/async-storage';

export interface RingtoneOption {
  id: string;
  label: string;
  emoji: string;
  /** Local require() module or { uri: string } for streaming */
  source: any;
}

/**
 * All available ringtones. Local assets are preferred; 
 * streaming URIs are used as fallbacks for additional tones.
 */
export const RINGTONE_OPTIONS: RingtoneOption[] = [
  {
    id: 'classic_beep',
    label: 'Classic Beep',
    emoji: '🔔',
    source: require('../../assets/alarm_beep.wav'),
  },
  {
    id: 'alarm_mp3',
    label: 'Loud Siren',
    emoji: '🚨',
    source: require('../../assets/alarm.mp3'),
  },
  {
    id: 'digital',
    label: 'Digital Alert',
    emoji: '📳',
    source: { uri: 'https://www.soundjay.com/button/sounds/beep-07.mp3' },
  },
  {
    id: 'gentle',
    label: 'Gentle Chime',
    emoji: '🎵',
    source: { uri: 'https://www.soundjay.com/button/sounds/button-4.mp3' },
  },
];

export interface AlarmSettings {
  ringtoneId: string;
  escalateVolume: boolean;
}

const STORAGE_KEY = 'naptrip_alarm_settings';

const DEFAULT_SETTINGS: AlarmSettings = {
  ringtoneId: 'classic_beep',
  escalateVolume: true,
};

/**
 * Singleton service for persisting and reading alarm sound preferences.
 */
class AlarmSettingsService {
  private cached: AlarmSettings = { ...DEFAULT_SETTINGS };

  /** Call once on app boot to warm up the cache from AsyncStorage */
  async load(): Promise<AlarmSettings> {
    try {
      const raw = await AsyncStorage.getItem(STORAGE_KEY);
      if (raw) {
        this.cached = { ...DEFAULT_SETTINGS, ...JSON.parse(raw) };
      }
    } catch (e) {
      console.warn('Failed to load alarm settings:', e);
    }
    return { ...this.cached };
  }

  async save(settings: Partial<AlarmSettings>): Promise<void> {
    this.cached = { ...this.cached, ...settings };
    try {
      await AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(this.cached));
    } catch (e) {
      console.warn('Failed to save alarm settings:', e);
    }
  }

  get(): AlarmSettings {
    return { ...this.cached };
  }

  getRingtoneSource(): any {
    const match = RINGTONE_OPTIONS.find((r) => r.id === this.cached.ringtoneId);
    return match?.source ?? RINGTONE_OPTIONS[0].source;
  }
}

export const alarmSettings = new AlarmSettingsService();
