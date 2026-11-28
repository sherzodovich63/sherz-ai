// SherzVoicePlugin.java — the phone app's wake word ("SHERZ"), detected ON THE DEVICE by Picovoice Porcupine inside a foreground service.
// Nothing is recorded or sent anywhere before the wake word. One file = the Capacitor plugin + its service (SherzVoicePlugin.Service).
// Plain Java, like a default Capacitor project (no Kotlin set-up needed).
// Install: "Phone app (Capacitor)" in WAKE_WORD.md.   Copy to android/app/src/main/java/com/sherz/voice/SherzVoicePlugin.java
package com.sherz.voice;

import android.Manifest;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.IBinder;

import androidx.core.app.NotificationCompat;
import androidx.core.content.ContextCompat;

import ai.picovoice.porcupine.PorcupineManager;
import ai.picovoice.porcupine.PorcupineManagerCallback;

import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

// JS:  start() → listen for "SHERZ" (starts the service) · pause() / resume() → let go of / take back the microphone · stop() → shut the service down · status()
//      events: "wake" {fromNotification}, "state" {error?}
@CapacitorPlugin(
    name = "SherzVoice",
    permissions = {
        @Permission(strings = { Manifest.permission.RECORD_AUDIO }, alias = "microphone"),
        @Permission(strings = { Manifest.permission.POST_NOTIFICATIONS }, alias = "notifications")
    }
)
public class SherzVoicePlugin extends Plugin {

    interface Sink { void emit(String event, JSObject data); }

    @Override
    public void load() {
        Service.sink = (event, data) -> notifyListeners(event, data, true);
    }

    @Override protected void handleOnResume() { Service.appVisible = true; }
    @Override protected void handleOnPause() { Service.appVisible = false; }
    @Override protected void handleOnDestroy() { Service.sink = null; }

    // the person tapped the "I'm listening" notification while the app was in the background
    @Override
    protected void handleOnNewIntent(Intent intent) {
        if (intent != null && intent.getBooleanExtra(Service.EXTRA_WAKE, false)) {
            intent.removeExtra(Service.EXTRA_WAKE);
            JSObject o = new JSObject(); o.put("fromNotification", true);
            notifyListeners("wake", o, true);
        }
    }

    @PluginMethod
    public void start(PluginCall call) {
        if (getPermissionState("microphone") != PermissionState.GRANTED) {
            requestPermissionForAlias("microphone", call, "afterMicPermission");
            return;
        }
        launch(call);
    }

    @PermissionCallback
    private void afterMicPermission(PluginCall call) {
        if (getPermissionState("microphone") == PermissionState.GRANTED) launch(call);
        else { JSObject o = new JSObject(); o.put("permission", "denied"); call.resolve(o); }
    }

    private void launch(PluginCall call) {
        String key = getConfig().getString("accessKey", "");
        if (key == null || key.trim().isEmpty()) { call.reject("No Picovoice accessKey in capacitor.config (plugins.SherzVoice.accessKey)", "CONFIG"); return; }
        Intent i = new Intent(getContext(), Service.class);
        i.setAction(Service.ACTION_START);
        i.putExtra("accessKey", key);
        i.putExtra("keyword", getConfig().getString("keyword", "sherz_android.ppn"));
        i.putExtra("sensitivity", getConfig().getString("sensitivity", "0.65"));
        i.putExtra("notice", getConfig().getString("notice", "SHERZ is waiting for your wake word"));
        try {
            ContextCompat.startForegroundService(getContext(), i);
            JSObject o = new JSObject(); o.put("permission", "granted"); call.resolve(o);
        } catch (Exception e) { call.reject(e.getMessage() == null ? "could not start" : e.getMessage(), "START"); }
    }

    @PluginMethod public void pause(PluginCall call) { send(Service.ACTION_PAUSE); call.resolve(); }
    @PluginMethod public void resume(PluginCall call) { send(Service.ACTION_RESUME); call.resolve(); }
    @PluginMethod public void stop(PluginCall call) { send(Service.ACTION_STOP); call.resolve(); }
    @PluginMethod public void status(PluginCall call) {
        JSObject o = new JSObject(); o.put("running", Service.running); o.put("listening", Service.listening); call.resolve(o);
    }

    private void send(String action) {
        if (!Service.running) return;
        Intent i = new Intent(getContext(), Service.class); i.setAction(action);
        getContext().startService(i);
    }

    // ─────────────── the service: keeps listening while the screen is off ───────────────
    public static class Service extends android.app.Service {
        static final String ACTION_START = "sherz.voice.START", ACTION_PAUSE = "sherz.voice.PAUSE", ACTION_RESUME = "sherz.voice.RESUME", ACTION_STOP = "sherz.voice.STOP";
        static final String EXTRA_WAKE = "sherz_wake";
        private static final String CH_WAIT = "sherz_wake_wait", CH_HEARD = "sherz_wake_heard";
        private static final int ID_WAIT = 4711, ID_HEARD = 4712;

        static volatile Sink sink;
        static volatile boolean appVisible = false, running = false, listening = false;

        private PorcupineManager porcupine;
        private Intent args;

        @Override public IBinder onBind(Intent intent) { return null; }

        @Override
        public int onStartCommand(Intent intent, int flags, int startId) {
            String a = intent == null ? null : intent.getAction();
            if (ACTION_START.equals(a)) {
                args = intent; running = true;
                String notice = intent.getStringExtra("notice");
                goForeground(notice == null ? "SHERZ is waiting for your wake word" : notice);
                listen();
            } else if (ACTION_PAUSE.equals(a)) {
                unlisten();
            } else if (ACTION_RESUME.equals(a)) {
                listen();
            } else if (ACTION_STOP.equals(a)) {
                shutdown(); return START_NOT_STICKY;
            } else if (args == null) {                      // the system restarted us after the app process died: nothing to listen with → leave quietly
                shutdown(); return START_NOT_STICKY;
            }
            return START_STICKY;
        }

        // the persistent notice Android requires for a service that uses the microphone in the background (the person can hide it in system settings)
        private void goForeground(String text) {
            NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                nm.createNotificationChannel(new NotificationChannel(CH_WAIT, "SHERZ standby", NotificationManager.IMPORTANCE_MIN));
                nm.createNotificationChannel(new NotificationChannel(CH_HEARD, "SHERZ heard you", NotificationManager.IMPORTANCE_HIGH));
            }
            Notification n = new NotificationCompat.Builder(this, CH_WAIT)
                .setSmallIcon(getApplicationInfo().icon).setContentTitle("SHERZ").setContentText(text)
                .setOngoing(true).setPriority(NotificationCompat.PRIORITY_MIN).setContentIntent(openApp(false)).build();
            if (Build.VERSION.SDK_INT >= 30) startForeground(ID_WAIT, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE);
            else startForeground(ID_WAIT, n);
        }

        private PendingIntent openApp(boolean wake) {
            Intent i = getPackageManager().getLaunchIntentForPackage(getPackageName());
            i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_REORDER_TO_FRONT);
            i.putExtra(EXTRA_WAKE, wake);
            return PendingIntent.getActivity(this, wake ? 1 : 0, i, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        }

        private void listen() {
            if (listening) return;
            try {
                if (porcupine == null) {
                    float sens = 0.65f;
                    try { sens = Math.max(0f, Math.min(1f, Float.parseFloat(args.getStringExtra("sensitivity")))); } catch (Exception ignored) { }
                    String kw = args.getStringExtra("keyword");
                    porcupine = new PorcupineManager.Builder()
                        .setAccessKey(args.getStringExtra("accessKey"))
                        .setKeywordPaths(new String[] { kw == null ? "sherz_android.ppn" : kw })
                        .setSensitivities(new float[] { sens })
                        .build(getApplicationContext(), (PorcupineManagerCallback) keywordIndex -> onWake());
                }
                porcupine.start(); listening = true;
            } catch (Exception e) { fail(e); }
        }

        private void unlisten() { try { if (porcupine != null) porcupine.stop(); } catch (Exception ignored) { } listening = false; }

        // "SHERZ" heard: let go of the microphone FIRST (the voice session in the page needs it), then tell the page
        private void onWake() {
            unlisten();
            if (appVisible) {
                Sink s = sink;
                if (s != null) { JSObject o = new JSObject(); o.put("fromNotification", false); s.emit("wake", o); }
            } else {
                // Android does not let a background service open the app by itself: a heads-up notice; one tap → the app opens straight into voice
                Notification n = new NotificationCompat.Builder(this, CH_HEARD).setSmallIcon(getApplicationInfo().icon).setContentTitle("SHERZ")
                    .setContentText("I'm listening — tap to talk").setAutoCancel(true).setPriority(NotificationCompat.PRIORITY_HIGH)
                    .setCategory(NotificationCompat.CATEGORY_CALL).setFullScreenIntent(openApp(true), true).setContentIntent(openApp(true)).build();
                ((NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE)).notify(ID_HEARD, n);
            }
        }

        private void fail(Exception e) {
            listening = false;
            Sink s = sink;
            if (s != null) { JSObject o = new JSObject(); String m = e.getMessage() == null ? "detector failed" : e.getMessage(); o.put("error", m.length() > 120 ? m.substring(0, 120) : m); s.emit("state", o); }
        }

        private void shutdown() {
            try { if (porcupine != null) { porcupine.stop(); porcupine.delete(); } } catch (Exception ignored) { }
            porcupine = null; listening = false; running = false; args = null;
            if (Build.VERSION.SDK_INT >= 24) stopForeground(STOP_FOREGROUND_REMOVE); else stopForeground(true);
            stopSelf();
        }

        @Override public void onDestroy() {
            try { if (porcupine != null) porcupine.delete(); } catch (Exception ignored) { }
            porcupine = null; running = false; listening = false; super.onDestroy();
        }
    }
}
