import * as TaskManager from 'expo-task-manager';
import * as Location from 'expo-location';
import { AlarmEngine } from './alarmEngine';

export const BACKGROUND_LOCATION_TASK = 'BACKGROUND_LOCATION_WAKEUP_TASK';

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
      const location = locations[0];
      const { latitude, longitude } = location.coords;
      
      console.log(`[Background Task] Location update received: Lat ${latitude}, Lon ${longitude}`);
      
      // Pass coordinates to Alarm Engine to evaluate distance and geofence triggering
      AlarmEngine.checkLocation(latitude, longitude);
    }
  }
});
