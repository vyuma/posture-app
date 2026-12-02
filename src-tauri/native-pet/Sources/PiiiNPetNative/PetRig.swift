import AppKit
import Lottie

public final class PetRig: NSView {
    public override var isFlipped: Bool { true }
    public let animationView: LottieAnimationView
    private var current = "good"
    private var desired = "good"
    private(set) var isPlayingClip = false
    private var playingScene = false
    private var playbackID: UInt64 = 0
    private var visibility: (pose: String, showing: Bool, visible: Double, hidden: Double)?
    var didSettle: (() -> Void)?
    private let still: [String: AnimationFrameTime] = ["good": 0, "bad": 1, "rest": 2, "paused": 408]
    private let transitions: [String: (AnimationFrameTime, AnimationFrameTime)] = [
        "good:bad": (183, 212), "bad:good": (213, 287),
        "good:rest": (288, 317), "rest:good": (318, 347),
        "bad:rest": (348, 377), "rest:bad": (378, 407),
        "good:paused": (409, 438), "paused:good": (439, 468),
        "bad:paused": (469, 498), "paused:bad": (499, 528),
        "rest:paused": (529, 558), "paused:rest": (559, 588)
    ]
    private static func load(_ path: String) throws -> LottieAnimation {
        // lottie-web treats a layer's op as exclusive; native main-thread Lottie
        // uses an inclusive comparison. Adapt only that boundary in memory.
        // The committed animation, curves, colors and frame ranges are unchanged.
        let source = try Data(contentsOf: URL(fileURLWithPath: path))
        guard var object = try JSONSerialization.jsonObject(with: source) as? [String: Any] else {
            throw CocoaError(.fileReadCorruptFile)
        }
        func exclusiveLayers(_ layers: [[String: Any]]) -> [[String: Any]] {
            layers.map { layer in
                var result = layer
                if let end = result["op"] as? Double { result["op"] = end.nextDown }
                return result
            }
        }
        if let layers = object["layers"] as? [[String: Any]] { object["layers"] = exclusiveLayers(layers) }
        if let assets = object["assets"] as? [[String: Any]] {
            object["assets"] = assets.map { asset in
                var result = asset
                if let layers = result["layers"] as? [[String: Any]] { result["layers"] = exclusiveLayers(layers) }
                return result
            }
        }
        return try LottieAnimation.from(data: JSONSerialization.data(withJSONObject: object))
    }
    public init(path: String) throws {
        animationView = try LottieAnimationView(animation: Self.load(path), configuration: LottieConfiguration(renderingEngine: .mainThread))
        super.init(frame: .zero)
        wantsLayer = true
        clipsToBounds = false
        animationView.clipsToBounds = false
        animationView.maskAnimationToBounds = false
        animationView.backgroundBehavior = .pauseAndRestore
        addSubview(animationView)
        animationView.currentFrame = 0
    }
    required init?(coder: NSCoder) { nil }
    public override func layout() {
        super.layout()
        animationView.frame = bounds
    }
    func loadCharacter(at path: String) throws {
        let animation = try Self.load(path)
        interrupt()
        animationView.animation = animation
        settle()
    }
    public func setPose(_ pose: String, reducedMotion: Bool) {
        guard still[pose] != nil else { return }
        desired = pose == "bad" ? "good" : pose
        if reducedMotion || (playingScene && pose != "good") {
            interrupt()
            if reducedMotion { current = desired }
            settle()
        }
        advance()
    }
    private func interrupt() {
        playbackID &+= 1
        isPlayingClip = false
        visibility = nil
        playingScene = false
        animationView.pause()
    }

    // A quick reversal retraces the visible part of the current clip. The
    // authored opposite marker starts at an endpoint the pet has not reached.
    func setVisible(_ showing: Bool, pose: String, reducedMotion: Bool, completion: @escaping () -> Void) {
        let previous = visibility
        let frame = animationView.realtimeAnimationFrame
        interrupt()
        desired = pose == "bad" ? "good" : pose
        current = desired
        let finish = { [weak self] in
            guard let self else { return }
            if showing { self.finishPose() }
            completion()
        }
        let marker = (showing ? "enter_" : "exit_") + pose
        guard !reducedMotion, let start = animationView.frameTime(forMarker: marker),
              let duration = animationView.durationFrameTime(forMarker: marker), duration > 0 else {
            finish()
            return
        }
        let from: Double, to: Double
        if let previous, previous.showing != showing {
            current = previous.pose == "bad" ? "good" : previous.pose
            from = min(max(frame, min(previous.visible, previous.hidden)), max(previous.visible, previous.hidden))
            to = showing ? previous.visible : previous.hidden
            visibility = (previous.pose, showing, previous.visible, previous.hidden)
        } else {
            from = start; to = (start + duration).nextDown
            visibility = (pose, showing, showing ? to : from, showing ? from : to)
        }
        guard abs(to - from) > 0.001 else {
            visibility = nil
            finish()
            return
        }
        // Commit the first visible frame now. A newly loaded renderer may still
        // have an uncommitted layer tree from the previous character.
        hold(at: from)
        CATransaction.flush()
        play(start: from, end: to) { [weak self] in
            if !showing { self?.hold(at: to) }
            finish()
        }
    }

    func playScene(_ name: String) -> Bool {
        guard !isPlayingClip, current == "good", desired == "good", ["doze", "daily"].contains(name),
              let start = animationView.frameTime(forMarker: name),
              let duration = animationView.durationFrameTime(forMarker: name), duration > 0 else { return false }
        playingScene = true
        play(start: start, end: (start + duration).nextDown) { [weak self] in self?.finishPose() }
        return true
    }
    private func settle() { hold(at: still[current]!) }
    private func hold(at frame: Double) {
        animationView.currentFrame = frame
        // Lottie 4.6.1 can add an implicit sweep across the atlas when a segment ends.
        let playback = animationView.layer?.sublayers?.compactMap { $0 as? LottieAnimationLayer }.first
        playback?.animationLayer?.removeAnimation(forKey: "currentFrame")
        animationView.forceDisplayUpdate()
    }
    private func advance() {
        guard !isPlayingClip, current != desired else { return }
        let next = desired
        let range = transitions[current + ":" + next]
        current = next
        guard let range else { settle(); return }
        play(start: range.0, end: (range.1 + 1).nextDown) { [weak self] in self?.finishPose() }
    }
    private func finishPose() {
        settle()
        advance()
        if !isPlayingClip { didSettle?() }
    }
    private func play(start: AnimationFrameTime, end: AnimationFrameTime, completion: @escaping () -> Void) {
        playbackID &+= 1
        let id = playbackID
        isPlayingClip = true
        animationView.play(fromFrame: start, toFrame: end, loopMode: .playOnce) { [weak self] finished in
            guard let self, finished, self.playbackID == id else { return }
            self.isPlayingClip = false
            self.playingScene = false
            self.visibility = nil
            completion()
        }
    }
}
