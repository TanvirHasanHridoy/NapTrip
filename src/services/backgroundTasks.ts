import * as TaskManager from 'expo-task-manager';
import * as Location from 'expo-location';
import { AlarmEngine, BACKGROUND_LOCATION_TASK, GEOFENCE_TASK } from './alarmEngine';
import { alarmNotification } from './alarmNotification';

export { BACKGROUND_LOCATION_TASK, GEOFENCE_TASK };

/**
 * OS geofence around the destination (task 1.4). Evaluated by Google Play services,
 * so it can fire even when the JS location stream is throttled.
 */
TaskManager.defineTask(GEOFENCE_TASK, async ({ data, error }) => {
  if (error) {
    console.error('Geofence task encountered an error:', error);
    return;
  }
  const { eventType } = (data ?? {}) as { eventType?: Location.GeofencingEventType };
  if (eventType === Location.GeofencingEventType.Enter) {
    console.log('[Geofence Task] Entered destination radius');
    await AlarmEngine.hydrate();
    await AlarmEngine.onGeofenceEnter();
  }
});

/** Notification action buttons (e.g. Snooze) pressed while the app is in the background. */
alarmNotification.registerBackgroundActionHandler(async (actionId) => {
  await AlarmEngine.hydrate();
  await AlarmEngine.handleNotificationAction(actionId);
});

/**
 * Register global background location task with Expo Task Manager.
 * MUST be declared in the global scope (outside of any React component/effect)
 * at the root entry point of the app.
 */
TaskManager.defineTask(BACKGROUND_LOCATION_TASK, async ({ data, error }) => {
  if (error) {
    console.error('Background location task encountered an error:', error);
    return;
  }

  if (data) {
    const { locations } = data as { locations: Location.LocationObject[] };
    if (locations && locations.length > 0) {
      // The docs don't guarantee batch order, so pick the newest fix explicitly.
      const location = locations.reduce((newest, loc) =>
        loc.timestamp > newest.timestamp ? loc : newest
      );
      const { latitude, longitude, speed } = location.coords;

      console.log(`[Background Task] Location update received: Lat ${latitude}, Lon ${longitude}`);

      // If the JS process was restarted, the in-memory trip is gone:
      // restore it from storage before evaluating the geofence.
      await AlarmEngine.hydrate();

      // Pass coordinates to Alarm Engine to evaluate distance and geofence triggering
      AlarmEngine.checkLocation(latitude, longitude, speed);
    }
  }
});
