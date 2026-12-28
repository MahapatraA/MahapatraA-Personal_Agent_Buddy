# JNA registers native methods and resolves symbols by name. Keep its bindings
# and Vosk's JNI-facing API intact in minified Android release builds.
-keep class com.sun.jna.** { *; }
-keep class org.vosk.** { *; }
-keepclassmembers class * extends com.sun.jna.** { public *; }

# JNA also contains an optional desktop window-handle API referencing AWT.
# Android does not ship AWT and Buddy never calls the window-handle API.
# Suppress only the missing desktop class reported by R8.
-dontwarn java.awt.Component
