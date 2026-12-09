// app.config.js — replaces app.json so we can inject env vars at build time
// The actual API key is stored in .env (local) or EAS Secrets (cloud builds)

export default ({ config }) => ({
  ...config,
  name: "Naptrip",
  slug: "Naptrip",
  version: "1.0.0",
  orientation: "portrait",
  icon: "./assets/icon.png",
  userInterfaceStyle: "dark",
  ios: {
    supportsTablet: true,
    bundleIdentifier: "com.commuter.naptrip",
    infoPlist: {
      UIBackgroundModes: ["location", "fetch", "audio"],
      NSLocationAlwaysAndWhenInUseUsageDescription:
        "Naptrip uses your location in the background to wake you before your stop, even when your phone is locked or in your pocket.",
      NSLocationWhenInUseUsageDescription:
        "Naptrip uses your location to show where you are on the way to your stop.",
      NSLocationAlwaysUsageDescription:
        "Naptrip uses your location in the background to wake you before your stop.",
    },
  },
  android: {
    package: "com.commuter.naptrip",
    config: {
      googleMaps: {
        apiKey: process.env.GOOGLE_MAPS_API_KEY,
      },
    },
    adaptiveIcon: {
      backgroundColor: "#12131A",
      foregroundImage: "./assets/android-icon-foreground.png",
      backgroundImage: "./assets/android-icon-background.png",
      monochromeImage: "./assets/android-icon-monochrome.png",
    },
    predictiveBackGestureEnabled: false,
    permissions: [
      "ACCESS_COARSE_LOCATION",
      "ACCESS_FINE_LOCATION",
      "ACCESS_BACKGROUND_LOCATION",
      "FOREGROUND_SERVICE",
      "FOREGROUND_SERVICE_LOCATION",
      "USE_FULL_SCREEN_INTENT",
      "VIBRATE",
      "WAKE_LOCK",
      "POST_NOTIFICATIONS",
      // Exact alarms for snooze and arrival backups (Android 12+)
      "SCHEDULE_EXACT_ALARM",
      // Lets the readiness check ask to exempt Naptrip from battery optimisation
      "REQUEST_IGNORE_BATTERY_OPTIMIZATIONS",
    ],
    // expo-brightness declares WRITE_SETTINGS, but Naptrip only dims its own
    // window, which needs no permission. Play treats WRITE_SETTINGS as sensitive.
    blockedPermissions: ["android.permission.WRITE_SETTINGS"],
  },
  web: {
    favicon: "./assets/favicon.png",
  },
  plugins: [
    [
      "expo-location",
      {
        locationWhenInUsePermission:
          "Allow Naptrip to use your location to show where you are on the way to your stop.",
        locationAlwaysAndWhenInUsePermission:
          "Allow Naptrip to use your location in the background so it can wake you before your stop.",
        isAndroidBackgroundLocationEnabled: true,
      },
    ],
    [
      "expo-notifications",
      {
        icon: "./assets/icon.png",
        color: "#66fcf1",
      },
    ],
    "expo-asset",
    "expo-font",
    "./plugins/withAlarmActivity",
  ],
  // EAS project id lives in app.json (written by `eas init`), so it isn't hard-coded here
  extra: config.extra,
});
