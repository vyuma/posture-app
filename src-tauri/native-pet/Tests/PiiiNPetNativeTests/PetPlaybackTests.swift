import AppKit
import XCTest
@testable import Lottie
@testable import PiiiNPetNative

/// Exercise the real AppKit/Lottie renderer in an offscreen window. A bare view
/// does not attach its animation layers and would miss completion-time sweeps.
final class PetPlaybackTests: XCTestCase {
    private let still: [String: Double] = ["good": 0, "bad": 0, "rest": 2, "paused": 408]
    private let transitions: [(String, String, Double, Double)] = [
        ("good", "rest", 288, 318), ("rest", "good", 318, 348),
        ("bad", "rest", 288, 318), ("rest", "bad", 318, 348),
        ("good", "paused", 409, 439), ("paused", "good", 439, 469),
        ("bad", "paused", 409, 439), ("paused", "bad", 439, 469),
        ("rest", "paused", 529, 559), ("paused", "rest", 559, 589)
    ]
    private var assetPath: String {
        URL(fileURLWithPath: #filePath).deletingLastPathComponent()
            .deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().deletingLastPathComponent()
            .appendingPathComponent("public/animations/anago/normal-nago/widget-states-v2.json").path
    }
    private var widgetAssets: URL {
        URL(fileURLWithPath: assetPath).deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().appendingPathComponent("widget")
    }
    private func findRig(_ view: NSView) -> PetRig? {
        if let rig = view as? PetRig { return rig }
        return view.subviews.lazy.compactMap(findRig).first
    }
    private func host(_ view: NSView) -> NSWindow {
        _ = NSApplication.shared
        let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 400, height: 870),
                              styleMask: [.borderless], backing: .buffered, defer: false)
        window.contentView = view
        view.layoutSubtreeIfNeeded()
        CATransaction.flush()
        return window
    }
    private func sample(_ rig: PetRig, seconds: Double, ranges: [Range<Double>], untilSettled: Bool = false,
                        update: (() throws -> Void)? = nil) throws {
        let root = try XCTUnwrap(rig.animationView.lottieAnimationLayer.animationLayer)
        let until = Date().addingTimeInterval(seconds)
        let timeout = until.addingTimeInterval(2)
        var unexpected = Set<String>()
        while Date() < until || (untilSettled && (rig.isPlayingClip || rig.animationView.isAnimationPlaying) && Date() < timeout) {
            try update?()
            RunLoop.main.run(until: Date().addingTimeInterval(0.005))
            for key in root.animationKeys() ?? [] {
                guard let animation = root.animation(forKey: key) as? CABasicAnimation,
                      animation.keyPath == "currentFrame" else { continue }
                if key == "currentFrame" {
                    unexpected.insert("Implicit sweep from \(String(describing: animation.fromValue)) to \(rig.animationView.currentFrame)")
                } else if let from = animation.fromValue as? Double,
                          let to = animation.toValue as? Double,
                          ranges.contains(where: { $0.contains(from) && $0.contains(to) }) {
                    // Explicit playback stays inside the requested transition(s).
                } else {
                    unexpected.insert("Out-of-range segment \(key): \(String(describing: animation.fromValue)) → \(String(describing: animation.toValue))")
                }
            }
        }
        XCTAssertTrue(unexpected.isEmpty, unexpected.sorted().joined(separator: "\n"))
    }
    private func assertSettled(_ rig: PetRig, _ pose: String) {
        XCTAssertFalse(rig.animationView.isAnimationPlaying)
        XCTAssertEqual(rig.animationView.currentFrame, still[pose]!, accuracy: 0.0001)
    }
    func testAllPoseTransitionsStayInsideTheirOwnFrames() throws {
        _ = NSApplication.shared
        let rig = try PetRig(path: assetPath)
        let window = host(rig)
        defer { withExtendedLifetime(window) {} }
        rig.animationView.animationSpeed = 8
        for (from, to, start, end) in transitions {
            rig.setPose(from, reducedMotion: true)
            CATransaction.flush()
            rig.setPose(to, reducedMotion: false)
            XCTAssertTrue(rig.animationView.isAnimationPlaying, "\(from) → \(to) must actually play")
            try sample(rig, seconds: (end-start)/30/8 + 0.32, ranges: [start..<end], untilSettled: true)
            assertSettled(rig, to)
        }
    }
    func testRapidRequestsQueueOnlyTheRequiredTransitions() throws {
        _ = NSApplication.shared
        let rig = try PetRig(path: assetPath)
        let window = host(rig)
        defer { withExtendedLifetime(window) {} }
        rig.animationView.animationSpeed = 8
        rig.setPose("bad", reducedMotion: false)
        rig.setPose("paused", reducedMotion: false)
        rig.setPose("rest", reducedMotion: false)
        try sample(rig, seconds: 0.7, ranges: [409..<439, 559..<589], untilSettled: true)
        assertSettled(rig, "rest")
        rig.setPose("good", reducedMotion: false)
        rig.setPose("paused", reducedMotion: true)
        try sample(rig, seconds: 0.35, ranges: [])
        assertSettled(rig, "paused")
        rig.setPose("good", reducedMotion: false)
        try sample(rig, seconds: 0.5, ranges: [439..<469], untilSettled: true)
        assertSettled(rig, "good")
    }
    func testWidgetSnapshotsAndGrowthDoNotIntroduceOtherPoses() throws {
        _ = NSApplication.shared
        let widget = try PetWidget(path: assetPath, action: { _,_ in })
        let window = host(widget)
        defer { withExtendedLifetime(window) {}; try? widget.update(json: nil) }
        let rig = try XCTUnwrap(findRig(widget))
        let now = Date().timeIntervalSince1970*1000
        func update(_ bad: Bool, phase: String = "focus") throws {
            try widget.update(json: JSONSerialization.data(withJSONObject: [
                "sessionId": "playback-test", "remainingMs": 60_000, "durationMs": 120_000,
                "phase": phase, "paused": false, "bad": bad,
                "badSince": now-1_500, "cycle": 1, "cycles": 2, "feedbackVersion": 1
            ]))
            widget.layoutSubtreeIfNeeded()
        }
        try update(false)
        try sample(rig, seconds: 1.1, ranges: [3..<33], untilSettled: true) { try update(false) }
        assertSettled(rig, "good")
        try update(true)
        try sample(rig, seconds: 1.35, ranges: []) { try update(true) }
        assertSettled(rig, "bad")
        try update(false, phase: "rest")
        try sample(rig, seconds: 1.35, ranges: [288..<318]) { try update(false, phase: "rest") }
        assertSettled(rig, "rest")
    }
    func testSelectedCharacterScenesPlayOnceAndYieldToWarnings() throws {
        _ = NSApplication.shared
        let widget = try PetWidget(path: widgetAssets.appendingPathComponent("normal-nago.json").path) { _, _ in }
        let window = host(widget)
        defer { withExtendedLifetime(window) {}; try? widget.update(json: nil) }
        let rig = try XCTUnwrap(findRig(widget))
        func update(_ id: String, session: String = "selected-pet", bad: Bool = false, scene: String? = nil) throws {
            var snapshot: [String: Any] = [
                "sessionId": session, "characterId": id, "remainingMs": 300_000, "durationMs": 600_000,
                "phase": "focus", "paused": false, "bad": bad, "cycle": 1, "cycles": 1
            ]
            if let scene { snapshot["scene"] = ["id": "one-" + scene, "kind": scene] }
            try widget.update(json: JSONSerialization.data(withJSONObject: snapshot))
        }
        let original = try XCTUnwrap(rig.animationView.animation)
        try update("king-nago")
        let king = try XCTUnwrap(rig.animationView.animation)
        XCTAssertFalse(original === king)
        try sample(rig, seconds: 0.03, ranges: [3..<33], untilSettled: true)
        try update("king-nago", scene: "doze")
        if !NSWorkspace.shared.accessibilityDisplayShouldReduceMotion {
            XCTAssertTrue(rig.animationView.isAnimationPlaying)
            try sample(rig, seconds: 0.09, ranges: [589..<670])
        }
        try update("king-nago", bad: true, scene: "doze")
        assertSettled(rig, "bad")
        try update("king-nago", scene: "doze")
        assertSettled(rig, "good")
        rig.animationView.animationSpeed = 8
        try update("king-nago", scene: "daily")
        if !NSWorkspace.shared.accessibilityDisplayShouldReduceMotion {
            XCTAssertTrue(rig.animationView.isAnimationPlaying)
            try sample(rig, seconds: 0.75, ranges: [670..<751], untilSettled: true) { try update("king-nago", scene: "daily") }
        }
        assertSettled(rig, "good")
        XCTAssertTrue(rig.animationView.animation === king)
        try widget.update(json: nil)
        try update("king-nago", scene: "daily")
        try sample(rig, seconds: 0.03, ranges: [3..<33, 93..<123], untilSettled: true)
        assertSettled(rig, "good")
        try update("king-nago", session: "new-session", scene: "daily")
        XCTAssertEqual(rig.animationView.isAnimationPlaying, !NSWorkspace.shared.accessibilityDisplayShouldReduceMotion)
        try update("../king-nago")
        XCTAssertFalse(rig.animationView.animation === king)
    }
    private func visibilitySnapshot(_ id: String, _ pose: String) throws -> Data {
        try JSONSerialization.data(withJSONObject: [
            "sessionId": "visibility", "characterId": id, "phase": pose == "rest" ? "rest" : "focus",
            "paused": pose == "paused", "bad": pose == "bad", "remainingMs": 15000, "durationMs": 25000,
            "cycle": 1, "cycles": 1
        ])
    }

    func testEveryCharacterActuallyEntersAndExitsInEachWidgetPose() throws {
        let widget = try PetWidget(path: widgetAssets.appendingPathComponent("normal-nago.json").path,
                                   reduceMotion: { false }) { _, _ in }
        let window = host(widget)
        // The Store orders its panel front before delivering the first snapshot.
        // An unordered window can leave the initial CA layer clock suspended.
        window.isOpaque = false
        window.backgroundColor = .clear
        window.ignoresMouseEvents = true
        window.orderFrontRegardless()
        defer { window.orderOut(nil) }
        let rig = try XCTUnwrap(findRig(widget))
        rig.animationView.animationSpeed = 12
        let files = try FileManager.default.contentsOfDirectory(at: widgetAssets, includingPropertiesForKeys: nil)
            .filter { $0.pathExtension == "json" }
        XCTAssertEqual(files.count, 20)
        for file in files {
            let id = file.deletingPathExtension().lastPathComponent
            for pose in ["good", "bad", "rest", "paused"] {
                let data = try visibilitySnapshot(id, pose)
                try widget.update(json: data)
                XCTAssertFalse(widget.isHidden)
                let enter = try XCTUnwrap(rig.animationView.frameTime(forMarker: "enter_" + pose))
                XCTAssertTrue(rig.animationView.isAnimationPlaying, "Enter \(id) \(pose)")
                try sample(rig, seconds: 0.01, ranges: [enter..<enter+30], untilSettled: true) {
                    try widget.update(json: data)
                }
                XCTAssertFalse(rig.isPlayingClip, "Enter completion missing for \(id) \(pose), rendered \(rig.animationView.realtimeAnimationFrame)")
                assertSettled(rig, pose)
                var completed = false
                try widget.update(json: nil) { completed = true }
                XCTAssertFalse(widget.isHidden)
                XCTAssertFalse(completed)
                let exit = try XCTUnwrap(rig.animationView.frameTime(forMarker: "exit_" + pose))
                XCTAssertTrue(rig.animationView.isAnimationPlaying, "Exit \(id) \(pose)")
                try sample(rig, seconds: 0.01, ranges: [exit..<exit+30], untilSettled: true)
                XCTAssertTrue(widget.isHidden, "Exit \(id) \(pose) still visible")
                XCTAssertTrue(completed)
            }
        }
    }

    func testReopenCancelsOnlyTheOldHideAndReduceMotionFinishesTheCurrentHide() throws {
        var reduce = false
        let widget = try PetWidget(path: widgetAssets.appendingPathComponent("normal-nago.json").path,
                                   reduceMotion: { reduce }) { _, _ in }
        let window = host(widget)
        defer { withExtendedLifetime(window) {} }
        let rig = try XCTUnwrap(findRig(widget)), data = try visibilitySnapshot("hat-anago", "good")
        try widget.update(json: data)
        try sample(rig, seconds: 0.2, ranges: [3..<33])
        var callbacks: [Int] = []
        try widget.update(json: nil) { callbacks.append(1) }
        XCTAssertNil(widget.hitTest(.zero))
        try sample(rig, seconds: 0.05, ranges: [3..<33])
        try widget.update(json: data)
        try sample(rig, seconds: 0.02, ranges: [3..<33], untilSettled: true)
        XCTAssertFalse(widget.isHidden)
        XCTAssertTrue(callbacks.isEmpty)
        assertSettled(rig, "good")
        try widget.update(json: nil) { callbacks.append(2) }
        try widget.update(json: nil) { callbacks.append(3) }
        reduce = true
        NSWorkspace.shared.notificationCenter.post(name: NSWorkspace.accessibilityDisplayOptionsDidChangeNotification, object: nil)
        XCTAssertEqual(callbacks, [3])
        XCTAssertTrue(widget.isHidden)
        try widget.update(json: try visibilitySnapshot("hat-anago", "paused"))
        assertSettled(rig, "paused")
        try widget.update(json: data, generation: 10)
        try widget.update(json: nil, generation: 9) { callbacks.append(-1) }
        XCTAssertFalse(widget.isHidden)
        try widget.update(json: nil, generation: 11) { callbacks.append(4) }
        try widget.update(json: data, generation: 10)
        XCTAssertEqual(callbacks, [3, 4])
        XCTAssertTrue(widget.isHidden)
    }
    private static var bridgeExits: [UInt64] = []

    func testStoreBridgeAcknowledgesOnlyTheCurrentDepartureDuringSceneOrPosePlayback() throws {
        _ = NSApplication.shared
        let path = widgetAssets.appendingPathComponent("normal-nago.json").path
        let pointer = try XCTUnwrap(path.withCString { createPet($0, { _, _ in }) })
        let widget = Unmanaged<PetWidget>.fromOpaque(pointer).takeRetainedValue()
        let window = host(widget)
        defer { withExtendedLifetime(window) {} }
        let rig = try XCTUnwrap(findRig(widget))
        rig.animationView.animationSpeed = 6
        Self.bridgeExits = []
        func publish(_ json: Data?, _ version: UInt64) throws {
            let callback: PetExitCallback = { version in PetPlaybackTests.bridgeExits.append(version) }
            let accepted = try json.map { data in
                try XCTUnwrap(String(data: data, encoding: .utf8)).withCString { updatePet(pointer, $0, version, callback) }
            } ?? updatePet(pointer, nil, version, callback)
            XCTAssertTrue(accepted)
        }
        let good = try visibilitySnapshot("oto-anago", "good")
        var event = try XCTUnwrap(try JSONSerialization.jsonObject(with: good) as? [String: Any])
        event["scene"] = ["id": "bridge-scene", "kind": "daily"]
        try publish(good, 1)
        try sample(rig, seconds: 0.02, ranges: [3..<33], untilSettled: true)
        try publish(try JSONSerialization.data(withJSONObject: event), 2)
        try sample(rig, seconds: 0.06, ranges: [670..<751])
        try publish(nil, 3)
        try sample(rig, seconds: 0.02, ranges: [93..<123], untilSettled: true)
        XCTAssertEqual(Self.bridgeExits, [3])
        XCTAssertTrue(widget.isHidden)

        try publish(good, 4)
        try sample(rig, seconds: 0.02, ranges: [3..<33], untilSettled: true)
        try publish(try visibilitySnapshot("oto-anago", "rest"), 5)
        try sample(rig, seconds: 0.06, ranges: [288..<318])
        try publish(nil, 6)
        try sample(rig, seconds: 0.02, ranges: [153..<183], untilSettled: true)
        XCTAssertEqual(Self.bridgeExits, [3, 6])
        try publish(good, 7)
        try publish(nil, 6)
        XCTAssertFalse(widget.isHidden)
        XCTAssertEqual(Self.bridgeExits, [3, 6])
    }
    private let rasterWidth = 86, rasterHeight = 128

    private func pixels(_ rig: PetRig, at frame: Double) throws -> Data {
        let model = try XCTUnwrap(rig.animationView.lottieAnimationLayer.animationLayer)
        rig.animationView.currentFrame = frame
        rig.animationView.forceDisplayUpdate()
        let ctx = try XCTUnwrap(CGContext(data: nil, width: rasterWidth, height: rasterHeight, bitsPerComponent: 8,
            bytesPerRow: rasterWidth*4, space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
        ctx.scaleBy(x: CGFloat(rasterWidth)/model.bounds.width, y: CGFloat(rasterHeight)/model.bounds.height)
        model.render(in: ctx)
        return Data(bytes: try XCTUnwrap(ctx.data), count: rasterWidth*rasterHeight*4)
    }

    func testYozoraRestsWithShimasCurvedNeckAndPlantedStem() throws {
        _ = NSApplication.shared
        let rig = try PetRig(path: assetPath)
        let window = host(rig)
        defer { withExtendedLifetime(window) {} }

        let shima = try pixels(rig, at: 2)
        try rig.loadCharacter(at: widgetAssets.appendingPathComponent("yozora-nago.json").path)
        let yozora = try pixels(rig, at: 2)
        func occupied(_ data: Data, row: Int) -> [Int] {
            // All sample rows lie below the sleep glyphs. An alpha threshold
            // excludes antialiasing while retaining both stripes and stars.
            (0..<rasterWidth).filter { data[(row*rasterWidth + $0)*4 + 3] > 150 }
        }
        // The reference has a stem at y=107 and clear sky at y=20. Read its
        // orientation once so the comparisons use top-down artboard rows.
        let flipped = !occupied(shima, row: 20).isEmpty
        func bounds(_ data: Data, y: Int) throws -> ClosedRange<Int> {
            let xs = occupied(data, row: flipped ? rasterHeight - 1 - y : y)
            let left = try XCTUnwrap(xs.first, "Missing body at y=\(y)")
            return left...(try XCTUnwrap(xs.last))
        }
        for y in [52, 66, 82, 102] { // face, neck, shoulder, lower stem
            let expected = try bounds(shima, y: y), actual = try bounds(yozora, y: y)
            XCTAssertLessThanOrEqual(abs(actual.lowerBound - expected.lowerBound), 3, "Left silhouette at y=\(y)")
            XCTAssertLessThanOrEqual(abs(actual.upperBound - expected.upperBound), 3, "Right silhouette at y=\(y)")
        }
        let upperStem = try bounds(yozora, y: 89), lowerStem = try bounds(yozora, y: 105)
        XCTAssertLessThanOrEqual(abs(upperStem.lowerBound - lowerStem.lowerBound), 2, "Lower stem leans across the timer")
        XCTAssertLessThanOrEqual(abs(upperStem.upperBound - lowerStem.upperBound), 2, "Lower stem leans across the timer")
    }

    func testEveryCatalogRigRendersItsTransitionsAndScenesInAppKit() throws {
        _ = NSApplication.shared
        let urls = try FileManager.default.contentsOfDirectory(at: widgetAssets, includingPropertiesForKeys: nil)
            .filter { $0.pathExtension == "json" }
        XCTAssertEqual(urls.count, 20)
        let rig = try PetRig(path: assetPath)
        let window = host(rig)
        defer { withExtendedLifetime(window) {} }
        var portraits = Set<Data>()
        for url in urls {
            try rig.loadCharacter(at: url.path)
            let neutral = try pixels(rig, at: 0)
            XCTAssertTrue(neutral.contains(where: { $0 != 0 }), url.lastPathComponent)
            XCTAssertTrue(portraits.insert(neutral).inserted, url.lastPathComponent)
            let poses = ["good", "bad", "rest", "paused"]
            let transitionMarkers = poses.flatMap { from in poses.filter { $0 != from }.map { from + "_to_" + $0 } }
            for name in ["doze", "daily"] + transitionMarkers {
                let start = try XCTUnwrap(rig.animationView.frameTime(forMarker: name))
                let duration = try XCTUnwrap(rig.animationView.durationFrameTime(forMarker: name))
                let samples = try [0.0, 0.35, 0.6, 0.85].map { try pixels(rig, at: start + duration * $0) }
                let segment = "\(url.lastPathComponent) \(name)"
                XCTAssertTrue(samples.allSatisfy { $0.contains(where: { $0 != 0 }) }, segment)
                XCTAssertGreaterThan(Set(samples).count, 1, segment)
            }
            // Each scrub schedules an AppKit display completion. Flush this
            // character's captures before loading the next animation.
            CATransaction.flush()
            RunLoop.main.run(until: Date().addingTimeInterval(0.01))
        }
    }
}
