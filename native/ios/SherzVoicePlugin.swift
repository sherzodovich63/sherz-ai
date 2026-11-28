// SherzVoicePlugin.swift — the iPhone app's wake word ("SHERZ"), detected ON THE DEVICE by Picovoice Porcupine. Same JS API as the Android plugin, so public/wake-word.js needs no change.
// Nothing is recorded or sent anywhere before the wake word.
// One file = the Capacitor plugin + the tiny view-controller that registers it (SherzBridgeViewController, at the bottom).
// Install: "Phone app (Capacitor) → iPhone" in WAKE_WORD.md.   Copy to ios/App/App/SherzVoicePlugin.swift (Capacitor 6 or newer).
//
// JS:  start() → listen for "SHERZ" · pause() / resume() → let go of / take back the microphone · stop() · status()
//      events: "wake" {fromNotification}, "state" {error?}
//
// How iOS differs from Android (and what this file does about it):
//  • iOS lets an app keep the microphone in the background ONLY if "Audio" background mode is on and the audio session was started while the app was on screen.
//    So start() must run while the app is open; after that the app keeps listening with the screen locked.
//  • iOS never lets an app open ITSELF. When "SHERZ" is heard in the background we keep listening (so iOS does not suspend the app), show a local notification
//    ("I'm listening — tap to talk"), and when the person opens the app the page gets `wake {fromNotification:true}` and opens voice at once.
//  • When "SHERZ" is heard while the app is on screen we let go of the microphone FIRST (the page's own voice session needs it), then emit `wake`.
import Foundation
import UIKit
import AVFoundation
import UserNotifications
import Capacitor
import Porcupine

@objc(SherzVoicePlugin)
public class SherzVoicePlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "SherzVoicePlugin"
    public let jsName = "SherzVoice"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "start", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "pause", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "resume", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "stop", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "status", returnType: CAPPluginReturnPromise),
    ]

    // all state below is touched on the main queue only
    private var porcupine: PorcupineManager?
    private var running = false          // start() was called and stop() was not
    private var listening = false        // the detector currently holds the microphone
    private var wanted = false           // we SHOULD be listening (running and not paused by the page)
    private var pendingWake = false      // "SHERZ" was heard in the background: tell the page when the app opens
    private var lastNoticeAt = Date.distantPast
    private var accessKey = ""
    private var keywordName = "sherz_ios"
    private var sensitivity: Float = 0.65
    private var notice = "I'm listening — tap to talk"

    public override func load() {
        let nc = NotificationCenter.default
        nc.addObserver(self, selector: #selector(appBecameActive), name: UIApplication.didBecomeActiveNotification, object: nil)
        nc.addObserver(self, selector: #selector(audioInterrupted(_:)), name: AVAudioSession.interruptionNotification, object: nil)
    }

    deinit { NotificationCenter.default.removeObserver(self) }

    // ───────────── JS methods ─────────────
    @objc func start(_ call: CAPPluginCall) {
        let key = (getConfig().getString("accessKey") ?? "").trimmingCharacters(in: .whitespaces)
        if key.isEmpty { call.reject("No Picovoice accessKey in capacitor.config (plugins.SherzVoice.accessKey)", "CONFIG"); return }
        askMicrophone { granted in
            DispatchQueue.main.async {
                if !granted { call.resolve(["permission": "denied"]); return }
                self.accessKey = key
                var kw = self.getConfig().getString("keyword") ?? "sherz_ios"
                if kw.hasSuffix(".ppn") { kw = String(kw.dropLast(4)) }
                self.keywordName = kw.isEmpty ? "sherz_ios" : kw
                if let s = Float(self.getConfig().getString("sensitivity") ?? "0.65") { self.sensitivity = max(0, min(1, s)) }
                self.notice = self.getConfig().getString("notice") ?? self.notice
                self.running = true; self.wanted = true
                UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound]) { _, _ in }   // for the "tap to talk" notice; the person may say no
                if self.listen() { call.resolve(["permission": "granted"]) }
                else { self.running = false; self.wanted = false; call.reject("could not start the wake word detector", "START") }
            }
        }
    }

    @objc func pause(_ call: CAPPluginCall) { DispatchQueue.main.async { self.wanted = false; self.unlisten(); call.resolve() } }

    @objc func resume(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            if self.running { self.wanted = true; _ = self.listen() }
            call.resolve()
        }
    }

    @objc func stop(_ call: CAPPluginCall) { DispatchQueue.main.async { self.shutdown(); call.resolve() } }

    @objc func status(_ call: CAPPluginCall) { DispatchQueue.main.async { call.resolve(["running": self.running, "listening": self.listening]) } }

    // ───────────── microphone permission ─────────────
    private func askMicrophone(_ done: @escaping (Bool) -> Void) {
        if #available(iOS 17.0, *) { AVAudioApplication.requestRecordPermission { done($0) } }
        else { AVAudioSession.sharedInstance().requestRecordPermission { done($0) } }
    }

    // ───────────── the detector ─────────────
    @discardableResult
    private func listen() -> Bool {
        if listening { return true }
        do {
            let session = AVAudioSession.sharedInstance()
            // playAndRecord + mixWithOthers: keeps the app alive in the background (Audio mode), does not stop the person's music, and the WebView can use the microphone afterwards
            try session.setCategory(.playAndRecord, mode: .default, options: [.mixWithOthers, .defaultToSpeaker, .allowBluetooth])
            try session.setActive(true)
            if porcupine == nil {
                guard let path = Bundle.main.path(forResource: keywordName, ofType: "ppn") else {
                    emitState("wake word file \(keywordName).ppn is not in the app (add it to the App target)"); return false
                }
                porcupine = try PorcupineManager(
                    accessKey: accessKey,
                    keywordPath: path,
                    sensitivity: sensitivity,
                    onDetection: { [weak self] _ in DispatchQueue.main.async { self?.onWake() } },
                    errorCallback: { [weak self] err in DispatchQueue.main.async { self?.fail(err) } }
                )
            }
            try porcupine?.start()
            listening = true
            return true
        } catch {
            fail(error); return false
        }
    }

    private func unlisten() {
        try? porcupine?.stop()
        listening = false
    }

    // "SHERZ" heard
    private func onWake() {
        if UIApplication.shared.applicationState == .active {
            unlisten()                                   // microphone goes to the page first
            notifyListeners("wake", data: ["fromNotification": false], retainUntilConsumed: true)
        } else {
            // background: keep listening (releasing the microphone would let iOS suspend the app), post the notice, wait for the person to open the app
            pendingWake = true
            if Date().timeIntervalSince(lastNoticeAt) > 10 { lastNoticeAt = Date(); postNotice() }
        }
    }

    private func postNotice() {
        let c = UNMutableNotificationContent()
        c.title = "SHERZ"; c.body = notice; c.sound = .default
        let req = UNNotificationRequest(identifier: "sherz.heard", content: c, trigger: nil)
        UNUserNotificationCenter.current().add(req, withCompletionHandler: nil)
    }

    @objc private func appBecameActive() {
        DispatchQueue.main.async {
            UNUserNotificationCenter.current().removeDeliveredNotifications(withIdentifiers: ["sherz.heard"])
            if self.pendingWake {
                self.pendingWake = false
                self.unlisten()                          // the page needs the microphone now
                self.notifyListeners("wake", data: ["fromNotification": true], retainUntilConsumed: true)
            } else if self.running && self.wanted && !self.listening {
                _ = self.listen()                        // an interruption ended while we were away
            }
        }
    }

    // phone call, Siri, alarm …: iOS stops our audio; come back when it says we may
    @objc private func audioInterrupted(_ n: Notification) {
        guard let raw = n.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt, let type = AVAudioSession.InterruptionType(rawValue: raw) else { return }
        DispatchQueue.main.async {
            if type == .began { self.listening = false; try? self.porcupine?.stop() }
            else if self.running && self.wanted {
                let opts = (n.userInfo?[AVAudioSessionInterruptionOptionKey] as? UInt).map { AVAudioSession.InterruptionOptions(rawValue: $0) } ?? []
                if opts.contains(.shouldResume) || UIApplication.shared.applicationState == .active { _ = self.listen() }
            }
        }
    }

    private func fail(_ error: Error) {
        listening = false
        let m = (error as? LocalizedError)?.errorDescription ?? String(describing: error)
        emitState(String(m.prefix(120)))
    }

    private func emitState(_ message: String) { notifyListeners("state", data: ["error": message], retainUntilConsumed: true) }

    private func shutdown() {
        try? porcupine?.stop()
        porcupine?.delete()
        porcupine = nil
        listening = false; running = false; wanted = false; pendingWake = false
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
    }
}

// Registers the plugin with Capacitor (a plugin that lives inside the app, not in node_modules, is registered here).
// In ios/App/App/Base.lproj/Main.storyboard select the "Bridge View Controller" → Identity inspector → Class: SherzBridgeViewController, Module: App.
@objc(SherzBridgeViewController)
class SherzBridgeViewController: CAPBridgeViewController {
    override open func capacitorDidLoad() {
        bridge?.registerPluginInstance(SherzVoicePlugin())
    }
}
