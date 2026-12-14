// Builds a self-contained release APK for direct install (`adb install -r` or copying the file).
// Run with `vp run android:apk` from apps/mobile. APP_VARIANT defaults to production.
//
// Signing: set FLORIPACODE_ANDROID_KEYSTORE, FLORIPACODE_ANDROID_KEYSTORE_PASSWORD and
// FLORIPACODE_ANDROID_KEY_ALIAS (FLORIPACODE_ANDROID_KEY_PASSWORD defaults to the store
// password) to sign with a private key. Without them the APK uses the Expo template's
// public debug key. Android only installs an update signed with the same key as the
// installed app, so keep using one key per phone.
import * as NodeChildProcess from "node:child_process";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

const mobileRoot = NodePath.resolve(NodePath.dirname(NodeURL.fileURLToPath(import.meta.url)), "..");
const androidRoot = NodePath.join(mobileRoot, "android");
const variant = process.env.APP_VARIANT ?? "production";

function run(command: string, args: ReadonlyArray<string>, cwd: string, env: NodeJS.ProcessEnv) {
  const result = NodeChildProcess.spawnSync(command, args, { cwd, env, stdio: "inherit" });
  if (result.status !== 0) {
    throw new Error(`${command} ${args.join(" ")} exited with ${result.status ?? result.signal}`);
  }
}

function signingEnv(): Record<string, string> {
  const keystore = process.env.FLORIPACODE_ANDROID_KEYSTORE;
  if (!keystore) {
    console.warn("FLORIPACODE_ANDROID_KEYSTORE is unset; signing with the public debug key.");
    return {};
  }
  const storePassword = process.env.FLORIPACODE_ANDROID_KEYSTORE_PASSWORD;
  const alias = process.env.FLORIPACODE_ANDROID_KEY_ALIAS;
  if (!storePassword || !alias) {
    throw new Error(
      "FLORIPACODE_ANDROID_KEYSTORE needs FLORIPACODE_ANDROID_KEYSTORE_PASSWORD and FLORIPACODE_ANDROID_KEY_ALIAS.",
    );
  }
  // Gradle reads ORG_GRADLE_PROJECT_* as project properties, which keeps the passwords out
  // of argv. The android.injected.signing.* properties replace the release signing config.
  return {
    "ORG_GRADLE_PROJECT_android.injected.signing.store.file": NodePath.resolve(keystore),
    "ORG_GRADLE_PROJECT_android.injected.signing.store.password": storePassword,
    "ORG_GRADLE_PROJECT_android.injected.signing.key.alias": alias,
    "ORG_GRADLE_PROJECT_android.injected.signing.key.password":
      process.env.FLORIPACODE_ANDROID_KEY_PASSWORD ?? storePassword,
  };
}

const env = { ...process.env, APP_VARIANT: variant, EXPO_NO_GIT_STATUS: "1" };
const gradleSigning = signingEnv();

run("expo", ["prebuild", "--clean", "--platform", "android"], mobileRoot, env);
run("./gradlew", ["assembleRelease"], androidRoot, { ...env, ...gradleSigning });

console.log(
  `\nAPK (${variant}): ${NodePath.join(androidRoot, "app/build/outputs/apk/release/app-release.apk")}`,
);
