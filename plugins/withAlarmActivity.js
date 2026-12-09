// Expo config plugin: lets the alarm's full-screen intent show the app over the
// lock screen and turn the display on (Android). Applied at prebuild time.
const { withAndroidManifest, AndroidConfig } = require('expo/config-plugins');

module.exports = function withAlarmActivity(config) {
  return withAndroidManifest(config, (cfg) => {
    const mainActivity = AndroidConfig.Manifest.getMainActivityOrThrow(cfg.modResults);
    mainActivity.$['android:showWhenLocked'] = 'true';
    mainActivity.$['android:turnScreenOn'] = 'true';
    return cfg;
  });
};
