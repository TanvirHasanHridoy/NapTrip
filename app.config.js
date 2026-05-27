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
        "WakeMeUp Commuter needs constant background access to your location to sound the alarm when you enter your target wakeup radius, even when your phone is locked or in your pocket.",
      NSLocationWhenInUseUsageDescription:
        "WakeMeUp Commuter needs your location to display your position along the railway route.",
      NSLocationAlwaysUsageDescription:
        "WakeMeUp Commuter needs background access to your location to wake you up when approaching your destination.",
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
      "android.permission.ACCESS_COARSE_LOCATION",
      "android.permission.ACCESS_FINE_LOCATION",
      "android.permission.ACCESS_BACKGROUND_LOCATION",
      "android.permission.FOREGROUND_SERVICE",
      "android.permission.FOREGROUND_SERVICE_LOCATION",
    ],
  },
  web: {
    favicon: "./assets/favicon.png",
  },
  plugins: [
    [
      "expo-location",
      {
        locationAlwaysPermission:
          "Allow WakeMeUp Commuter to access your location in the background to wake you up when you approach your station.",
        locationWhenInUsePermission:
          "Allow WakeMeUp Commuter to access your location while using the app.",
        locationAlwaysAndWhenInUsePermission:
          "Allow WakeMeUp Commuter to access your location in the background to wake you up when you approach your station.",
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
  ],
  extra: {
    eas: {
      projectId: "e9989ce4-83b8-44c0-8d77-57e89914d731",
    },
  },
});
