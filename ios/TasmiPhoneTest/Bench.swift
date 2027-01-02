// The test itself: how long a check takes on each chip, and whether the phone catches the known mistakes.
import Foundation
import JavaScriptCore

/// recite.js, the code that decides on the website, and judge.js
final class Judge {
    private let js = JSContext()!
    init(_ files: Files) throws {
        var bad: String?
        js.exceptionHandler = { _, e in bad = e?.toString() }
        let read = { (n: String, e: String) in try String(contentsOf: files.url(n, e), encoding: .utf8) }
        js.setObject(try read("words67", "json"), forKeyedSubscript: "WORDS" as NSString)
        js.setObject(try read("phon67", "json"), forKeyedSubscript: "PHON" as NSString)
        // (a browser's function that an app doesn't have)
        let atob: @convention(block) (String) -> String = { String(data: Data(base64Encoded: $0) ?? Data(), encoding: .isoLatin1) ?? "" }
        js.setObject(atob, forKeyedSubscript: "atob" as NSString)
        js.evaluateScript("var window = this, self = this;" + (try read("recite", "js")))
        js.evaluateScript(try read("judge", "js"))
        if let b = bad { throw TestError.script(b) }
        js.exceptionHandler = { _, e in self.error = e?.toString() }
    }
    private var error: String?
    func begin(_ c: Clip) throws { js.objectForKeyedSubscript("begin").call(withArguments: [c.an, c.k]); if let e = error { throw TestError.script(e) } }
    func feed(_ t: Double, _ h: Heard, full: Bool, clean: Bool) throws -> String {
        let r = js.objectForKeyedSubscript("feed").call(withArguments: [t, h.sounds, h.scores, full, clean])?.toString() ?? ""
        if let e = error { throw TestError.script(e) }
        return r
    }
}

struct Result: Identifiable {
    let id = UUID()
    let model: String, chip: String
    var load = 0.0, times = [Double](), plan = "", heat = "", failed = ""
    var wrong = (0, 0), skip = (0, 0), falseStops = 0, clean = 0, after = [Double](), judged = false
    var missed = [String]()
    func ms(_ q: Double) -> Int { let s = times.sorted(); return s.isEmpty ? 0 : Int((s[min(s.count - 1, Int(q * Double(s.count)))] * 1000).rounded()) }
    var name: String { "\(model == "Full" ? "Full" : "Compressed") model · \(chip)" }
    var text: String {
        if !failed.isEmpty { return "\(name)\n  did not run: \(failed)" }
        var s = "\(name)\n  one check: \(ms(0.5)) ms (slowest 5%: \(ms(0.95)) ms or more), \(times.count) checks\n  opening: \(String(format: "%.1f", load)) s · planned on: \(plan)\n  heat at the end: \(heat)"
        if judged {
            let m = after.sorted()
            s += "\n  wrong words caught: \(wrong.0) of \(wrong.1) · skipped words caught: \(skip.0) of \(skip.1) · stopped wrongly: \(falseStops) times in \(clean + wrong.1 + skip.1) clips"
            if !m.isEmpty { s += "\n  caught \(String(format: "%.1f", m[m.count / 2])) s after the mistake (middle value)" }
            if !missed.isEmpty { s += "\n  notes: " + missed.joined(separator: "; ") }
        }
        return s
    }
}

enum Bench {
    static let step = 0.3, window = 6.0
    static var heat: String {
        switch ProcessInfo.processInfo.thermalState { case .nominal: return "cool"; case .fair: return "warm"; case .serious: return "hot"; case .critical: return "too hot"; @unknown default: return "?" }
    }

    /// `sounds`: the recordings by name; `checks`: how many for the speed alone; `judge`: also the mistakes
    static func run(_ files: Files, model: String, chip: Listener.Chip, clips: [Clip], sounds: [String: [Float]], checks: Int, judge: Bool,
                    said: (String) -> Void) async -> Result {
        var r = Result(model: model, chip: chip.rawValue)
        do {
            said("Opening the \(model == "Full" ? "full" : "compressed") model on the \(chip.rawValue)… The first time can take some minutes.")
            let ears = try await Listener(files, model: model, chip: chip)
            r.load = ears.loadSeconds
            r.plan = await Listener.plan(files, model: model, chip: chip)
            guard let x = clips.first.flatMap({ sounds[$0.src] }) else { throw TestError.audio("no test recitation") }
            for _ in 0..<3 { _ = try ears.check(x[0..<96000]) }                                     // (the first ones are slower)
            func timed(_ a: ArraySlice<Float>) throws -> Heard { let t = DispatchTime.now(); let h = try ears.check(a); r.times.append(Double(DispatchTime.now().uptimeNanoseconds - t.uptimeNanoseconds) / 1e9); return h }
            for i in 0..<checks {
                if i % 10 == 0 { said("Speed: check \(i) of \(checks)"); await Task.yield() }
                let a = (i * 4800) % (x.count - 96000); _ = try timed(x[a..<(a + 96000)])
            }
            if judge {
                let j = try Judge(files); r.judged = true
                for (i, c) in clips.enumerated() {
                    said("Mistakes: recitation \(i + 1) of \(clips.count)"); await Task.yield()
                    guard let s = sounds[c.src] else { continue }
                    let y = Audio.cut(s, c.cut), clean = c.kind == "clean"
                    try j.begin(c)
                    var t = 0.9, caught: Double?
                    while t * 16000 <= Double(y.count) {
                        try Task.checkCancellation()
                        let from = max(0, Int((t - window) * 16000))
                        let h = try timed(y[from..<Int(t * 16000)]), got = try j.feed(t, h, full: t > window * 0.98, clean: clean)
                        if got == "caught" { caught = t; break }
                        if !got.isEmpty { r.falseStops += 1; r.missed.append("stopped wrongly at \(got) (67:\(c.an))") }
                        t += step
                    }
                    if clean { r.clean += 1; continue }
                    if let t = caught { r.after.append(t - (c.at ?? t)) } else { r.missed.append("missed: \(c.word) \(c.kind) (67:\(c.an))") }
                    if c.kind == "wrong" { r.wrong = (r.wrong.0 + (caught == nil ? 0 : 1), r.wrong.1 + 1) } else { r.skip = (r.skip.0 + (caught == nil ? 0 : 1), r.skip.1 + 1) }
                }
            }
        } catch { r.failed = error.localizedDescription }
        r.heat = heat
        return r
    }
}
