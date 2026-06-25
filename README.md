# <p align="center"><img src="./assets/readme-banner.png" alt="Naptrip Banner" width="100%"></p>

<p align="center">
  <img src="https://img.shields.io/badge/React__Native-0.81.5-61DAFB?logo=react&logoColor=black&style=flat-square" alt="React Native Version">
  <img src="https://img.shields.io/badge/Expo-54.0.0-000000?logo=expo&logoColor=white&style=flat-square" alt="Expo Version">
  <img src="https://img.shields.io/badge/TypeScript-5.9.2-3178C6?logo=typescript&logoColor=white&style=flat-square" alt="TypeScript Version">
  <img src="https://img.shields.io/badge/Platform-iOS%20%7C%20Android-46a29e?style=flat-square" alt="Platform Support">
  <img src="https://img.shields.io/badge/License-MIT-green.svg?style=flat-square" alt="License">
</p>

---

## 💤 What is Naptrip?

**Naptrip** is a state-of-the-art, geofenced commute companion and smart alarm application designed for travelers, rail commuters, and road-trippers. Built with **React Native**, **Expo (v54)**, and **TypeScript**, Naptrip uses background location tracking to calculate your real-time distance from your target destination. 

Whether you're riding a bus, train, metro, or car, Naptrip lets you snooze safely. It plays soothing ambient sleep sounds to help you rest and triggers a customizable, volume-escalated alarm right before you enter your target station—**even if your phone is set to silent or vibrate mode**.

---

## 🌌 Key Highlights & Features

### 📡 Smart Geofencing & Tracking
* **Bypass Silent Mode**: Alarms bypass the physical ring/silent switch on iOS and Android to ensure you wake up.
* **Dual Geolocation Modes**: Uses direct Haversine calculations (direct GPS distance) for addresses, and real-time station-to-station remaining stop logic (transit API) for train routes.
* **Transit API Integrations**: Interfaces with the **VBB HAFAS API** for German/Central European transit data and the **Photon OpenStreetMap API** for global geocoded address lookups.
* **Background Tracking**: Configured with `expo-location` and `expo-task-manager` to register background processes that execute even when your phone is locked or the app is closed.

### 🧘 Rest & Wake-up Management
* **Ambient Sleep Loops**: Drift off to Gentle Rain 🌧️, Ocean Waves 🌊, or White Noise 💤 streaming directly through the app.
* **Escalating Alarm Tones**: Sleep sounds fade out smoothly, and alarms begin quietly, gradually escalating in volume to prevent startle responses.
* **Selectable Ringtones**: Choose between Classic Beep 🔔, Loud Siren 🚨, Digital Alert 📳, or Gentle Chime 🎵.

### 🎨 Visual & Theme Experience
* **Cyber-Obsidian Aesthetics**: Stunning cyberpunk obsidian dark theme with neon cyan overlays, border glow-shadows, and glassmorphic card layouts.
* **Animated Progress Tracking**: Progress bar smoothly shifts color from Accent Teal ➡️ Neon Cyan ➡️ Alert Green as you get closer to your destination.
* **Interactive Map**: Displays live route polylines, transit stop points, and a green shaded geofenced wake-up radius. Tap or long-press anywhere on the map to instantly drop a pin and set it as your target destination.

---

## 🛠️ App Architecture

Naptrip is organized into a modular design. Services manage data access, state transitions, and background OS hooks, while UI components hook into a centralized context for the theme.

### 📐 Component Flow & Service Relations
```mermaid
graph TD
    App[App.tsx / Core Coordinator] --> Search[StationSearch Component]
    App --> Map[MapView Component]
    App --> Settings[SettingsModal]
    App --> AlarmOverlay[AlarmOverlay Component]
    
    App --> ThemeContext[ThemeContext.tsx]
    App --> AlarmEngine[AlarmEngine.ts / State Engine]
    
    AlarmEngine --> LocationService[expo-location]
    AlarmEngine --> AudioService[expo-av / Sleep Sounds & Ringtones]
    AlarmEngine --> NotificationService[expo-notifications]
    AlarmEngine --> DbApi[dbApi.ts / API Client]
    
    DbApi --> VBB[VBB HAFAS Transit API]
    DbApi --> Photon[Photon OSM API]
    
    BackgroundTask[backgroundTasks.ts] -->|Location Update| AlarmEngine
    LocationService -->|Register Background Location Task| BackgroundTask
    
    Settings -->|Read/Write Prefs| AlarmSettings[alarmSettings.ts]
    AlarmSettings --> AsyncStorage[AsyncStorage]
```

### 🚶 User Journey State Machine
```mermaid
stateDiagram-v2
    [*] --> Idle: Launch App
    Idle --> SearchStation: Search Station / Address
    Idle --> MapPin: Tap/Long Press Map
    SearchStation --> ConfigRadius: Select Location
    MapPin --> ConfigRadius: Confirm Dropped Pin
    ConfigRadius --> SleepMode: Set Radius (500m - 10km) & Start Sleep
    
    state SleepMode {
        [*] --> BackgroundTracking: Spawn GPS Watcher
        BackgroundTracking --> PlaySleepSounds: Audio Stream Active
        PlaySleepSounds --> WatchDistance: Track Location Coordinates
    }
    
    WatchDistance --> AlarmTriggered: Inside Wake-Up Geofence
    AlarmTriggered --> PlayAlarm: Fade-out Sleep Sound / Fade-in Escalated Alarm Tone
    PlayAlarm --> Dismissed: User Taps 'Dismiss'
    PlayAlarm --> Snoozed: User Taps 'Snooze'
    Snoozed --> SleepMode: Extend Radius & Restart Sleep Mode
    Dismissed --> Idle: Stop GPS Watcher & Reset State
```

---

## 📁 Repository Structure

```filepath
Naptrip/
├── assets/                     # Sound files, icons, and splash screens
│   ├── alarm.mp3               # Loud alarm siren sound
│   ├── alarm_beep.wav          # Classic beep alarm sound
│   ├── alarm_digital.mp3       # Digital synthesizer sound
│   ├── alarm_gentle.mp3        # Gentle chimes sound
│   ├── readme-banner.png       # README Header graphic
│   └── icon.png                # App icon
├── src/
│   ├── components/             # Reusable UI Components
│   │   ├── AlarmOverlay.tsx    # Full-screen modal flashing alarm alert
│   │   ├── JourneyProgressBar.tsx # Animated, color-changing progress bar
│   │   ├── OnboardingModal.tsx # Explains features and background permissions
│   │   ├── SettingsModal.tsx   # Configures theme, ringtones, and filters
│   │   └── StationSearch.tsx   # Text input lookup with autocomplete dropdown
│   ├── services/               # Background processes & API requests
│   │   ├── alarmEngine.ts      # Core logic for distance tracking and triggers
│   │   ├── alarmSettings.ts    # Key-value storage wrapper for preferences
│   │   ├── backgroundTasks.ts  # Expo Task Manager background tracker registration
│   │   └── dbApi.ts            # HAFAS and Photon geocode fetch handlers
│   └── theme/                  # Neon Cyber Styling System
│       ├── ThemeContext.tsx    # Dark/Light provider with glassmorphism hooks
│       └── colors.ts           # Hex keys for Cyber-Obsidian and Mint-Light palettes
├── App.tsx                     # Main layout & map screen
├── index.ts                    # Root script registering background tasks
└── package.json                # Project dependencies
```

---

## 🎨 Theme Colors & Visual System

Naptrip features a stunning **Cyber-Obsidian** design pattern:

| Variable | Light Theme | Dark Theme (Obsidian) | Purpose |
|:---|:---|:---|:---|
| `background` | `#F4F7F6` | `#0B0C10` | Screen canvas background |
| `cardBg` | `#FFFFFF` | `#1F2833` | Glassmorphic cards |
| `accent` | `#3A86C8` | `#45A29E` | Interactive buttons and secondary labels |
| `glowCyan` | `#008B8B` | `#66FCF1` | Brand color highlight and glowing text |
| `glowGreen` | `#2E7D32` | `#00E676` | On-track, active progress, safety status |
| `glowOrange` | `#D84315` | `#FF3D00` | Alarms, warning triggers, siren states |

---

## 🚀 Getting Started

### 📋 Prerequisites
* **Node.js**: LTS version (v18 or higher recommended).
* **Expo Go** app (installed on your iOS or Android physical device for local testing).
* **Google Maps API Key** (Required for maps rendering on Android build).

### ⚙️ Local Setup

1. **Clone the repository:**
   ```bash
   git clone https://github.com/yourusername/Naptrip.git
   cd Naptrip
   ```

2. **Install dependencies:**
   ```bash
   npm install
   ```

3. **Configure environment variables:**
   Create a `.env` file in the root directory and add your Google Maps key:
   ```env
   GOOGLE_MAPS_API_KEY=your_google_maps_api_key_here
   ```

4. **Start the development server:**
   ```bash
   npx expo start
   ```

5. **Run on physical device:**
   Scan the generated QR code in your terminal using the iOS Camera app or the Android Expo Go app.

---

## 🛡️ Behind the Scenes: Deep-Dive Technical Mechanics

### 🌀 Geofencing in Background Mode
Operating systems (both iOS and Android) enforce strict battery saving rules and will put background React Native processes to sleep. To keep location tracking active:
1. **Root Import Registration**: The background task is defined in [backgroundTasks.ts](file:///d:/Projects/ALL%20AI%20RELATED%20STUFFS/AntiGravity/Naptrip/src/services/backgroundTasks.ts) and imported in the main entry point [index.ts](file:///d:/Projects/ALL%20AI%20RELATED%20STUFFS/AntiGravity/Naptrip/index.ts) before any UI renders.
2. **Foreground Notification**: On Android, background tracking requires a sticky OS notification to satisfy foreground service limits. This is started inside `Location.startLocationUpdatesAsync`:
   ```typescript
   await Location.startLocationUpdatesAsync('BACKGROUND_LOCATION_WAKEUP_TASK', {
     accuracy: Location.Accuracy.High,
     distanceInterval: 10,
     deferredUpdatesInterval: 5000,
     foregroundService: {
       notificationTitle: 'Naptrip Active Trip',
       notificationBody: 'Monitoring journey to destination...',
       notificationColor: '#45A29E',
     },
   });
   ```

### 🔊 Audio Management with `expo-av`
To prevent startling users awake:
* During Sleep Mode, ambient MP3 streams are looped.
* When coordinates fall within the wake-up circle, `AlarmEngine` triggers `volumeFadeOut` on the sleep sound player.
* Simultaneously, the alarm chime initializes at volume `0.1` and increases linearly to `1.0` over a duration of 15 seconds.

---

## 📜 License

Distributed under the **MIT License**. See `LICENSE` for more information.

---

<p align="center">Made with 💙 for commuters everywhere. Sleep tight, never miss your stop!</p>
