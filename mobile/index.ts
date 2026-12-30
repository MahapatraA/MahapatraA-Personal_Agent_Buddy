import { registerRootComponent } from 'expo';
import App from './src/App';
import { registerBackgroundPushHandler } from './src/native-push';
registerBackgroundPushHandler();
registerRootComponent(App);
