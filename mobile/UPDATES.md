# App update channels

The app has two user-initiated update paths:

- **Hot update (OTA):** Expo EAS Update serves JavaScript, styles, and bundled assets to an installed production binary. Native code, permissions, Expo SDK changes, and other native configuration changes require a new APK.
- **Full APK:** the app checks this repository's latest stable GitHub Release and installs its `TomatoReader-vX.Y.Z.apk` asset through Android's package installer. Android asks the user to confirm installation; the APK must use the same signing key and a higher `versionCode` to update an existing installation while keeping app data.

## Configure OTA publishing

1. Create or select an Expo EAS project for this app and copy its project UUID.
2. In the GitHub repository settings, add repository variable `EAS_PROJECT_ID` with that UUID.
3. Create an Expo access token and add it as repository secret `EXPO_TOKEN`.
4. Publish a signed APK Release first. The OTA workflow reads its stable tag and uses that version as the update runtime, so JavaScript updates cannot cross an APK's native runtime boundary.
5. Run **Actions → Publish hot update**, enter a short message, and publish to the `production` channel.
6. Build a new APK after setting `EAS_PROJECT_ID`; the project ID and production channel are embedded in that binary. Older binaries without an OTA URL need a full APK update first.

Without `EAS_PROJECT_ID`, OTA is explicitly disabled in the app and the update center explains that the channel is not configured. No Expo credentials or project ID are committed to this repository.

## Configure signed APK releases

Create one Android upload/release keystore and keep a secure backup. Never rotate this key for an in-place update. Add these GitHub repository secrets:

- `ANDROID_KEYSTORE_BASE64`: base64-encoded keystore file
- `ANDROID_KEYSTORE_PASSWORD`
- `ANDROID_KEY_ALIAS`
- `ANDROID_KEY_PASSWORD`

Push a stable version tag such as `v1.0.1`. The release workflow derives `versionName` and an increasing Android `versionCode` from the tag, builds a signed APK, and publishes `TomatoReader-v1.0.1.apk` as a GitHub Release asset. Pre-release tags are not accepted by the version script. The updater only offers a matching APK from this repository's stable releases.

The first install or a manual update may require enabling **Install unknown apps** for 番茄阅读器 in Android settings. The system installer then handles the user's final confirmation.

## Existing debug installs

The current on-device QA install is signed with Android's debug certificate. Android will reject an APK signed with a different production keystore as an in-place update. Do not uninstall that installation to work around the signature error; uninstalling removes its private book files and reading data. Before moving this device to a different production key, provide and verify a library backup/restore migration, or keep the current install on its existing signing identity. A production release key should still be a private, stable key rather than the shared debug key.

## Local OTA-enabled build

Set `EAS_PROJECT_ID` in the build environment before running Expo prebuild or creating a production APK. To publish from a trusted development machine, authenticate with EAS and use the same `production` channel. Do not put `EXPO_TOKEN` in source files or commit local environment files.
