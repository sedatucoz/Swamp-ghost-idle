# Swamp Ghost Android ProGuard / R8 keep rules
-keepattributes *Annotation*,Signature,SourceFile,LineNumberTable

# Keep Capacitor bridge plugins and JavaScript-callable plugin methods
-keep class com.swampghost.game.** { *; }
-keep @com.getcapacitor.annotation.CapacitorPlugin class * { *; }
-keepclassmembers class * {
    @com.getcapacitor.PluginMethod <methods>;
    @android.webkit.JavascriptInterface <methods>;
}

# Keep Google Play Billing Library v7 models and callbacks
-keep class com.android.billingclient.api.** { *; }
