// push.js
async function setupPush(saveTokenForUser) {
  // Only runs inside the Android app, not in a normal browser
  if (!window.Capacitor || !window.Capacitor.isNativePlatform()) return;

  const PushNotifications = window.Capacitor.Plugins.PushNotifications;

  let perm = await PushNotifications.checkPermissions();
  if (perm.receive === 'prompt') {
    perm = await PushNotifications.requestPermissions();
  }
  if (perm.receive !== 'granted') return;

  await PushNotifications.register();

  PushNotifications.addListener('registration', ({ value }) => {
    saveTokenForUser(value);
  });

  PushNotifications.addListener('registrationError', (err) => {
    console.error('Push registration failed', err);
  });

  PushNotifications.addListener('pushNotificationActionPerformed', ({ notification }) => {
    // Optional: open the right page using notification.data
    console.log('Notification tapped', notification.data);
  });
}
