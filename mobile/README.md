# Evening Circle for Android

A thin shell around https://circle.agentseo.ru, built with Capacitor 9. Changes to the site reach the app at once;
a new APK is needed only when something in this folder changes. Android 8 or newer.

## Build

GitHub builds it: the "Android" workflow runs on every push that touches `mobile/`, or by hand from the Actions tab.
The result is the `evening-circle-debug-apk` artifact.

To build yourself you need Node 24, JDK 21 and the Android SDK:

```bash
cd mobile
npm ci
npx cap sync android
cd android
./gradlew assembleDebug
```

The APK appears in `android/app/build/outputs/apk/debug/`.

## Install

The site offers `public/evening-circle.apk` to Android phones and, as a QR code, to computers. After changing this folder,
put the new build there.

Or take it from GitHub: unzip the artifact, open `app-debug.apk` on the phone and allow installing from that source.
With a cable: `adb install -r app-debug.apk`.

## Signing in with Google

Google refuses to open inside other apps. So the app opens the phone's browser, and a link brings the person back with a
code that works once, for two minutes, and only for the app that asked (`src/server/app-door.ts`). It uses the same
Google keys as the site and doesn't depend on how the APK is signed.

## Known limits

- It is a debug build signed with a throwaway key, new on every run. If an update refuses to install, uninstall the old
  app first. That signs you out and clears a diary kept without an account.
- No background service: if you leave the app during a circle, Android may silence or close it.
- While you hold the microphone the volume keys change the call volume.
- The app plans two notifications for each circle: an hour and five minutes before. They ring on the phone where the place was taken or opened.
