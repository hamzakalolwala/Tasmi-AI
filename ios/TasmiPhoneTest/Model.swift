// The Quran sounds model (the same as on the Mac mini) through Core ML: 6 s of sound in, the sounds recited out.
import Accelerate
import CoreML
import Foundation

enum TestError: LocalizedError {
    case missing(String), audio(String), script(String)
    var errorDescription: String? {
        switch self {
        case .missing(let s): return "\(s) is missing from the app"
        case .audio(let s): return s
        case .script(let s): return "recite.js: \(s)"
        }
    }
}

/// where the files made by prepare.py are (in the app, or a folder: ios/check)
struct Files {
    var folder: URL?
    func url(_ name: String, _ ext: String) throws -> URL {
        if let f = folder { return f.appendingPathComponent("\(name).\(ext)") }
        guard let u = Bundle.main.url(forResource: name, withExtension: ext) else { throw TestError.missing("\(name).\(ext)") }
        return u
    }
}

/// the log-mel features the model was trained with (server/phonemes.py, features_np), as matrix products
final class Features {
    static let rate = 16000, seconds = 6
    private let m: [Float], mel: [Float]
    init(_ files: Files) throws {
        let d = try Data(contentsOf: files.url("front", "bin"))
        let all = d.withUnsafeBytes { Array($0.bindMemory(to: Float.self)) }
        guard all.count == 400 * 514 + 257 * 80 else { throw TestError.missing("front.bin (whole)") }
        m = Array(all[0..<(400 * 514)]); mel = Array(all[(400 * 514)...])
    }
    /// 96,000 samples → [298 or 299 … frames of 2 × 80], row by row
    func make(_ x: [Float]) -> (values: [Float], frames: Int) {
        let n = 1 + (x.count - 400) / 160
        var fr = [Float](repeating: 0, count: n * 400), sp = [Float](repeating: 0, count: n * 514)
        for i in 0..<n { for j in 0..<400 { fr[i * 400 + j] = x[i * 160 + j] } }
        vDSP_mmul(fr, 1, m, 1, &sp, 1, vDSP_Length(n), 514, 400)                 // (rows, columns, the inner size)
        var pw = [Float](repeating: 0, count: n * 257)
        for i in 0..<n { for k in 0..<257 { let a = sp[i * 514 + k], b = sp[i * 514 + 257 + k]; pw[i * 257 + k] = a * a + b * b } }
        var f = [Float](repeating: 0, count: n * 80)
        vDSP_mmul(pw, 1, mel, 1, &f, 1, vDSP_Length(n), 80, 257)
        for i in f.indices { f[i] = logf(max(f[i], 1.192092955078125e-07)) }
        // each band: its mean off, by its spread (not smaller than the median band's)
        var mean = [Double](repeating: 0, count: 80), vr = mean
        for i in 0..<n { for b in 0..<80 { mean[b] += Double(f[i * 80 + b]) } }
        for b in 0..<80 { mean[b] /= Double(n) }
        for i in 0..<n { for b in 0..<80 { let d = Double(f[i * 80 + b]) - mean[b]; vr[b] += d * d } }
        for b in 0..<80 { vr[b] /= Double(n - 1) }
        let floor = vr.sorted()[39]
        let by = vr.map { 1 / (max($0, floor) + 1e-7).squareRoot() }
        for i in 0..<n { for b in 0..<80 { f[i * 80 + b] = Float((Double(f[i * 80 + b]) - mean[b]) * by[b]) } }
        return (Array(f[0..<((n / 2) * 160)]), n / 2)
    }
}

/// one check's answer: the sounds, and the scores as the Mac's server sends them (`lp`: base64, −16 × log-probability)
struct Heard { let sounds: String, scores: String }

final class Listener {
    enum Chip: String, CaseIterable {
        case neural = "Neural Engine", gpu = "Graphics chip", cpu = "Processor"
        var units: MLComputeUnits { self == .neural ? .cpuAndNeuralEngine : self == .gpu ? .cpuAndGPU : .cpuOnly }
    }
    let loadSeconds: Double
    private let model: MLModel, features: Features, letters: [Int: String], noise: [Float]
    private let input: MLMultiArray

    init(_ files: Files, model name: String, chip: Chip) async throws {
        features = try Features(files)
        let raw = try JSONDecoder().decode([String: String].self, from: Data(contentsOf: files.url("sounds", "json")))
        letters = Dictionary(uniqueKeysWithValues: raw.map { (Int($0.key)!, $0.value) })
        var s: UInt64 = 1                                     // quiet noise before the first seconds of a clip
        noise = (0..<(Features.rate * Features.seconds)).map { _ in
            s = s &* 6364136223846793005 &+ 1442695040888963407
            return (Float(s >> 40) / Float(1 << 24) - 0.5) * 0.0035
        }
        let c = MLModelConfiguration(); c.computeUnits = chip.units
        let t = Date()
        model = try await MLModel.load(contentsOf: files.url(name, "mlmodelc"), configuration: c)
        loadSeconds = Date().timeIntervalSince(t)
        input = try MLMultiArray(shape: [1, NSNumber(value: features.make(noise).frames), 160], dataType: .float32)
    }

    func check(_ audio: ArraySlice<Float>) throws -> Heard { try autoreleasepool { try answer(audio) } }

    private func answer(_ audio: ArraySlice<Float>) throws -> Heard {
        let size = noise.count, x = Array(audio.suffix(size))
        let (v, _) = features.make(Array(noise[0..<(size - x.count)]) + x)
        _ = v.withUnsafeBytes { memcpy(input.dataPointer, $0.baseAddress!, $0.count) }
        let out = try model.prediction(from: MLDictionaryFeatureProvider(dictionary: ["f": input]))
        guard let lp = out.featureValue(for: "lp")?.multiArrayValue else { throw TestError.missing("the model's answer") }
        let T = lp.shape[1].intValue, K = lp.shape[2].intValue, st = lp.strides.map { $0.intValue }
        var p = [Float](repeating: 0, count: T * K)
        if lp.dataType == .float32 {
            withExtendedLifetime((out, lp)) {                 // (the memory is Core ML's: it must not take it back while it is read)
                let b = lp.dataPointer.assumingMemoryBound(to: Float.self)
                for t in 0..<T { for k in 0..<K { p[t * K + k] = b[t * st[1] + k * st[2]] } }
            }
        } else {
            for t in 0..<T { for k in 0..<K { p[t * K + k] = lp[[0, t as NSNumber, k as NSNumber]].floatValue } }
        }
        var said = "", last = 0, q = [UInt8](repeating: 0, count: T * K)
        for t in 0..<T {
            var best = 0
            for k in 0..<K { let y = p[t * K + k]; if y > p[t * K + best] { best = k }; q[t * K + k] = UInt8(max(0, min(255, (-y * 16).rounded()))) }
            if best != 0 && best != last { said += letters[best] ?? "" }
            last = best
        }
        return Heard(sounds: said, scores: Data(q).base64EncodedString())
    }

    /// how much of the model's work Core ML plans to give to each chip, in percent
    static func plan(_ files: Files, model name: String, chip: Chip) async -> String {
        let c = MLModelConfiguration(); c.computeUnits = chip.units
        guard let u = try? files.url(name, "mlmodelc"), let p = try? await MLComputePlan.load(contentsOf: u, configuration: c),
              case .program(let prog) = p.modelStructure, let main = prog.functions["main"] else { return "not known" }
        var w = [String: Double]()
        for op in main.block.operations {
            guard let cost = p.estimatedCost(of: op)?.weight, let d = p.deviceUsage(for: op)?.preferred else { continue }
            switch d {
            case .neuralEngine: w["Neural Engine", default: 0] += cost
            case .gpu: w["graphics chip", default: 0] += cost
            case .cpu: w["processor", default: 0] += cost
            @unknown default: w["other", default: 0] += cost
            }
        }
        let all = w.values.reduce(0, +)
        return all > 0 ? w.sorted { $0.value > $1.value }.map { "\(Int(($0.value / all * 100).rounded()))% \($0.key)" }.joined(separator: ", ") : "not known"
    }
}
