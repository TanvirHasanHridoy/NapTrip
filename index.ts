import { registerRootComponent } from 'expo';
// Ensure background task manager definitions are registered at boot
import './src/services/backgroundTasks';

import App from './App';

// registerRootComponent calls AppRegistry.registerComponent('main', () => App);
// It also ensures that whether you load the app in Expo Go or in a native build,
// the environment is set up appropriately
registerRootComponent(App);
