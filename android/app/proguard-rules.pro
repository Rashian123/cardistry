# Add project specific ProGuard rules here.
# By default, the flags in this file are appended to flags specified
# in /usr/local/Cellar/android-sdk/24.3.3/tools/proguard/proguard-android.txt
# You can edit the include path and change the proguardFiles directive in build.gradle.

# react-native-reanimated
-keep class com.swmansion.reanimated.** { *; }
-keep class com.facebook.react.turbomodule.** { *; }

# Add any project specific keep options here:

# WorkManager (pulled in by the Google Mobile Ads SDK) opens its Room database
# by reflection. R8 full mode removes the no-arg constructor in release builds,
# which crashes the app at startup ("Failed to create an instance of
# androidx.work.impl.WorkDatabase"). Keep the constructors it calls.
-keep class * extends androidx.room.RoomDatabase {
    <init>();
}
-keep class * extends androidx.work.InputMerger {
    <init>();
}

# Expo modules are discovered and created by reflection (module scanning and
# shared objects). Without these rules R8 removes expo-sqlite's NativeDatabase
# and the app crashes at startup with "Cannot find native module 'ExpoSQLite'".
-keep class expo.modules.** { *; }
-keep @io.github.expo.modules.v2.ExpoModule class * { *; }
-keep @io.github.expo.modules.v2.ExpoSharedObject class * { *; }
-keep class * extends io.github.expo.modules.v2.SharedObject { *; }
