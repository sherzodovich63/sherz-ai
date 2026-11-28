# Hands-free "SHERZ" (web)

**What it does.** With *Hands-free → Wake word* switched on (menu → profile), the page keeps one microphone open and listens for "SHERZ" (or only "Hey SHERZ" if that switch is on). On the wake word the header orb flashes, the voice screen grows out of it, and the live conversation starts on the SAME microphone — the last 1.6 s of sound (the pre-roll) is sent first, so nothing after the wake word is lost. A session that nobody speaks in closes itself (12 s with no word, 20 s after the last reply) and SHERZ goes back to standby. Tapping the orb starts/ends a session at any time; the text box is always there.

**Files.** `public/wake-word.js` (microphone, pre-roll, detector slot, hand-off) · `public/wake-match.js` (the "did they say it" text logic) · `public/voice-mode.js` (adopts the microphone, grow/shrink animation, auto return to standby) · server: `lib/voice/text.js#stripWakeWord` + `pipeline.js` (the wake word is cut off the first question).

## The detector today is a stand-in
`standin-webspeech` uses the browser's speech recognizer (Chrome / Edge / Safari). **That audio goes to the browser vendor's speech service**, so it is for testing the experience only — the menu says so. It also reacts ~0.5–1 s after the word, which is exactly why the pre-roll exists.

## Dropping in the real "SHERZ" model
Write one small adapter and register it — nothing else changes (it is tried before the stand-in):

```js
SherzWake.registerEngine({
  name: 'porcupine-sherz', cloud: false,
  available: () => true,
  create({ getMode, lang, onWake }) {          // getMode() → 'plain' | 'hey' ; pick the matching keyword file
    let porcupine;                              // e.g. @picovoice/porcupine-web, or onnxruntime-web for an openWakeWord model
    return {
      async start() { /* load model + keyword (.ppn / .onnx) */ },
      stop() { /* release */ },
      feed(int16Frame) { /* 16 kHz mono, 640 samples (40 ms) per call — re-chunk if the engine wants 512; call onWake({}) when detected */ },
    };
  },
});
```
Keep it in its own file loaded after `wake-word.js`. For "Hey SHERZ" mode train/choose a separate keyword (two syllables+ is much more reliable than "SHERZ" alone). Check the engine's licence terms before shipping.

## Known limits (web)
- A web page cannot listen while the app is in the background on a phone (iOS stops the microphone at once). Background listening needs the native (Capacitor) app — next phase.
- The first time, one tap is needed so the browser lets the microphone open; after the permission is granted it re-arms by itself on page load.
- While SHERZ speaks, wake detection is off (no self-triggering); it resumes ~1 s after the session ends.
- Removed from the screen when hands-free voice is supported: the voice button, the big mic, the mic in the chat bar and the voice screen's button row (mic / keyboard / end). The code is still there; on browsers that can't do live voice the old buttons stay.

## The greeting stage (what happens right after "SHERZ")
1. **Instantly** the orb grows and a soft two-note chime plays in the browser — "I heard you", no network involved.
2. If only the wake word was said — however the recognizer wrote it ("Sherz", "Shares", "Эй, шерсть", "Sharz"…) — SHERZ speaks a short greeting ("Eshitayapman.", "Eshitaman, ayt.", English "I'm listening.", Russian "Слушаю.", by the app language) and **waits for the real request**. The greeting is never sent to the brain and never written into the chat thread.
3. If the request came in the same breath ("Hey SHERZ, what's the weather") there is no greeting: only the question is answered.
4. If nothing at all is heard for ~2.5 s after waking, SHERZ greets anyway so the person knows it is listening.
5. Speaking over the greeting is fine (it stops and the request is taken); the greeting's own voice coming back through the mic is ignored.
- Settings (`.env`): `VOICE_WAKE_ACK=0` turns the spoken greeting off (the chime stays); `VOICE_ACK_AFTER_MS=2500` is the "nothing heard" delay. The greeting uses the person's cloned voice when they have one.

## Auto-wake / auto-sleep cycle
1. "SHERZ" → the orb opens, greeting, the microphone is handed to the live session (pre-roll keeps the first words).
2. No one speaks (and SHERZ is not speaking) for 15 s → soft falling tone, session closes, back to standby. Change it: `localStorage['sherz.wake.idle'] = 20` (8–60 s) or `SherzVoice.idleSeconds = 20`.
3. "SHERZ" again → a fresh session (the wake listener re-arms ~0.6 s after a session ends).
Applies to sessions opened by the wake word; a session you open by tapping the orb stays until you end it.

## What changed after "the wake word almost stopped working"
- ON by default again: the app listens for "SHERZ" from the moment it opens (the browser asks for the microphone once). Switch off in the menu.
- Real bug fixed: an AudioContext that the browser keeps asleep until the first tap made the start-up (and a wake-opened session) wait forever. Nothing waits for it now; audio wakes on the first tap/key and a hint says so.
- Recognizer language: English by default (best at writing the brand word), selectable in the menu (English / Русский / O‘zbek). Before it followed the app language (Uzbek), which mangled "SHERZ".
- Sound-alike matching (Shersz, шэрз, ширс, Şerz …) instead of only a fixed list; ordinary words ("shirt") and names ("Sherzod / Шерзод") do not wake it.
- The menu shows what the recognizer last heard ("Heard: …") and speech-service errors, so a mishearing is visible.

## The recording light (browser limit) and standby
A web page can hear "SHERZ" only while the microphone is open, and the browser/Windows then shows its recording light — this cannot be hidden from a web page. The native app can (on-device detector, no recording light in standby on Android/iOS only while its foreground notice is shown).
What the page does: Menu → Hands-free → "Microphone in standby": Always on (default) · let go after 10 min idle · let go after 2 min idle. Independently, a tab in the background for 1 minute lets go. Any touch / key / mouse move or returning to the tab listens again at once (status "paused").

## Phone app (Capacitor) — the real, silent wake word
In the app the wake word runs ON THE PHONE (Picovoice Porcupine in an Android foreground service). The WebView opens no microphone while waiting, the browser recording light does not exist there, nothing leaves the phone before "SHERZ", and it keeps listening with the screen off. The web page switches to it by itself when the plugin is present (public/wake-word.js: `Capacitor.Plugins.SherzVoice`); the website keeps the browser detector.

Flow: app opens → `SherzVoice.start()` → service listens → "SHERZ" → the service lets go of the microphone and emits `wake` → the page opens the orb and its own microphone (greeting, listening) → the X / silence closes it → `SherzVoice.resume()` → listening again. Tapping the orb by hand calls `pause()` first, so two things never fight for the microphone.
App in the background when "SHERZ" is heard: Android does not let a service open an app by itself, so a heads-up notice appears ("I'm listening — tap to talk"); one tap opens the app straight into voice.

### One-time setup
1. **Picovoice** (console.picovoice.ai): create an account → copy the **AccessKey** → Porcupine → create the wake word **SHERZ** (English), platform **Android** → download the `.ppn`. Check Picovoice's current licence terms for custom wake words before a public launch.
2. Put the `.ppn` in `android/app/src/main/assets/sherz_android.ppn`.
3. Copy `native/android/SherzVoicePlugin.java` to `android/app/src/main/java/com/sherz/voice/SherzVoicePlugin.java`.
4. `android/app/src/main/java/<your app package>/MainActivity.java` — register the plugin before `super.onCreate`:
   ```java
   @Override public void onCreate(Bundle savedInstanceState) {
       registerPlugin(com.sherz.voice.SherzVoicePlugin.class);
       super.onCreate(savedInstanceState);
   }
   ```
5. `android/app/build.gradle` → `dependencies { implementation 'ai.picovoice:porcupine-android:<latest version on Maven Central>' }`
6. `android/app/src/main/AndroidManifest.xml` — inside `<manifest>`:
   ```xml
   <uses-permission android:name="android.permission.RECORD_AUDIO" />
   <uses-permission android:name="android.permission.MODIFY_AUDIO_SETTINGS" />
   <uses-permission android:name="android.permission.POST_NOTIFICATIONS" />
   <uses-permission android:name="android.permission.FOREGROUND_SERVICE" />
   <uses-permission android:name="android.permission.FOREGROUND_SERVICE_MICROPHONE" />
   <uses-permission android:name="android.permission.USE_FULL_SCREEN_INTENT" />
   ```
   and inside `<application>`:
   ```xml
   <service android:name="com.sherz.voice.SherzVoicePlugin$Service" android:exported="false" android:foregroundServiceType="microphone" />
   ```
7. `capacitor.config.json`:
   ```json
   { "plugins": { "SherzVoice": { "accessKey": "YOUR_PICOVOICE_KEY", "keyword": "sherz_android.ppn", "sensitivity": "0.65", "notice": "SHERZ is waiting for your wake word" } } }
   ```
   (Later the AccessKey should come from the server at runtime instead of being inside the app.)
8. `npx cap sync android`, then build and run on a real phone (an emulator's microphone is unreliable).

### Notes
- Android 14+: a microphone service may only be STARTED while the app is on screen — so the app starts it when it opens. After a phone restart, open the app once.
- For reliable background listening ask the person to set the app's battery use to "Unrestricted".
- Sensitivity 0.65 is a balance: raise it if SHERZ misses you, lower it if it wakes by itself.
- iPhone: see the next section (own plugin, same JS API).

### iPhone (same app, `native/ios/SherzVoicePlugin.swift`)
The page code is unchanged: it talks to `SherzVoice` (`start/pause/resume/stop/status`, events `wake`/`state`) on both platforms. What differs is what iOS allows.
1. **Picovoice**: in the same Porcupine console create (or re-train) the wake word **SHERZ** for platform **iOS** → download the iOS `.ppn` (an Android `.ppn` does not work on iOS). The same AccessKey is used.
2. Rename it `sherz_ios.ppn` and drag it into Xcode (`ios/App/App`) with **Copy items if needed** and **Target: App** ticked.
3. Copy `native/ios/SherzVoicePlugin.swift` into `ios/App/App/` and add it to the App target (drag into Xcode, same options).
4. `ios/App/Podfile` → inside `target 'App' do`: `pod 'Porcupine-iOS'` , then in `ios/App`: `pod install`.
5. `ios/App/App/Info.plist`:
   ```xml
   <key>NSMicrophoneUsageDescription</key><string>SHERZ listens for its name and for what you say to it.</string>
   <key>UIBackgroundModes</key><array><string>audio</string></array>
   ```
   (Xcode: Signing & Capabilities → + Capability → Background Modes → tick "Audio, AirPlay, and Picture in Picture".)
6. Registration: Main.storyboard → select the "Bridge View Controller" → Identity inspector → Class `SherzBridgeViewController`, Module `App`.
7. `capacitor.config.json` — same block as Android, with the iOS file: `"keyword": "sherz_ios"`. If Android and iOS need different values, keep one config per platform (`capacitor.config.json` is shared, so put the file NAME only: both `.ppn` files may be named `sherz` — Android `assets/sherz.ppn`, iOS bundle `sherz.ppn` — and then the same config works for both).
8. `npx cap sync ios`, open in Xcode, run on a real iPhone (the simulator has no usable background microphone).

How it behaves on iOS: start it while the app is open → it keeps listening with the screen locked (Audio background mode; iOS shows the orange microphone dot). iOS never lets an app open itself, so when "SHERZ" is heard in the background a notification appears ("I'm listening — tap to talk"); opening the app goes straight into voice. In the background the detector keeps the microphone (letting go would let iOS suspend the app). A phone call or Siri pauses it; it comes back when iOS allows. After a phone restart or if the app was force-quit, open it once.
Not verified yet: compiled on a Mac. First build may need small API-name fixes (Capacitor/Porcupine versions).

## Fixes (idle release, language)
- Idle release: only REAL activity resets the idle clock. Chrome/Edge re-send "pointermove" at the same spot when the page animates under a resting mouse; a move now has to travel ≥ 8 px, and script-made events are ignored. The menu shows "Microphone lets go in about N min if you do nothing."
- Wake-word language: the menu line "Heard (en-US / uz-UZ): …" shows the language the browser is REALLY using. If the browser has no model for the chosen language (`language-not-supported`) it falls back to English and the menu says so (Chrome supports Uzbek best; Edge may not).
