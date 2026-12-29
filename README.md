# Mise en

An Android app for keeping a personal recipe library and cook log. Recipes stay on your device (local SQLite), with search, tags,
cuisines, and optional photos when you record a cook.

Built with [Expo](https://expo.dev) (SDK 54), [React Native](https://reactnative.dev) (New Architecture), and
[TypeScript](https://www.typescriptlang.org).

## Features

- **Recipe library** — Browse, search, sort, and filter; grid or list
- **Recipes** — Create and edit recipes; organize with tags and cuisine
- **Cook log** — Log cooks and attach photos
- **Cooking mode** — One step at a time, with timers and scaled servings
- **Import** — From a web page or pasted text, using AI extraction
- **AI help** — Cooking assistant, and suggested recipe changes from your cook notes, with versions kept
- **Settings** — Appearance, AI provider and key, JSON backup and restore
- **Offline-first** — Data stored locally with `expo-sqlite`

## Requirements

- **Node.js** (LTS recommended)
- **npm** (or compatible package manager)
- Android Studio, SDK, and a device or emulator

This project uses a [development client](https://docs.expo.dev/develop/development-builds/introduction/) (`expo-dev-client`), not Expo Go alone,
because of native modules and custom build settings.

## Getting started

Clone the repository and install dependencies:

```bash
git clone https://github.com/rorense/mise.git
cd mise
npm install
```

Start the Metro bundler:

```bash
npm start
```

Run on Android (after native projects are generated / built as needed):

```bash
npm run android
```

Import and the assistant need your own OpenAI, Gemini or Claude API key, saved in Settings.

First-time native builds may take a while. Use [Expo prebuild](https://docs.expo.dev/workflow/prebuild/) or EAS if you need to regenerate native
folders.

## Scripts

| Command           | Description           |
| ----------------- | --------------------- |
| `npm start`       | Start Expo dev server |
| `npm run android` | Run on Android        |
| `npm run lint`    | Run ESLint            |
| `npm test`        | Run Jest tests        |

## EAS Build

[EAS](https://expo.dev/eas) profiles are defined in `eas.json` (`development`, `preview`, `production`). Configure your Expo account and run builds
from the EAS CLI when you are ready to ship.

### Android build workflow

Use this flow when you need an Android build again:

1. Install dependencies and verify project health:

   ```bash
   npm install
   npx expo-doctor
   ```

2. Confirm Expo auth:

   ```bash
   eas login -b
   npx eas whoami
   ```

3. Run the build profile you need:
   - **Internal APK (`preview`)**:
     ```bash
     npx eas build -p android --profile preview
     ```
   - **Production AAB (`production`)**:
     ```bash
     npx eas build -p android --profile production
     ```
   - **Dev client (`development`)**:
     ```bash
     npx eas build -p android --profile development
     ```

   > Every profile installs as the same app. Before putting a development build
   > on the phone that holds your real recipes, export a backup from Settings.
   > Never uninstall the app to get past a signature error: that deletes the
   > recipes and photos.

4. Open the build link from terminal output to download/install the artifact.

For local emulator/device testing (not a release artifact), run:

```bash
npm run android
```

## Tech stack (high level)

- **UI & navigation** — React 19, Expo Router, React Native Reanimated, Gesture Handler
- **Storage** — Expo SQLite, Secure Store for API keys and preferences
- **Media** — Image picker, image manipulator, sharing
