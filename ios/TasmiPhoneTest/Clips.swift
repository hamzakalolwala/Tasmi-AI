// The test recitations: al-Mulk by al-Husary and al-Minshawy, fetched once from quran.com's audio server, with known
// mistakes cut in (Data/cases.json: another word of the same voice, or a word cut out), and the same clips untouched.
import AVFoundation

struct Clip: Decodable {
    let src: String, url: URL, sn: Int, an: Int, k: Int, word: String, kind: String, cut: [[Double]]
    let said: String?, at: Double?
}

enum Audio {
    static func clips(_ files: Files) throws -> [Clip] { try JSONDecoder().decode([Clip].self, from: Data(contentsOf: files.url("cases", "json"))) }

    /// the recording as 16 kHz mono
    static func recitation(_ url: URL, name: String) async throws -> [Float] {
        let dir = try FileManager.default.url(for: .cachesDirectory, in: .userDomainMask, appropriateFor: nil, create: true)
        let f = dir.appendingPathComponent("tasmi-\(name).mp3")
        if !FileManager.default.fileExists(atPath: f.path) {
            let (tmp, r) = try await URLSession.shared.download(from: url)
            guard (r as? HTTPURLResponse)?.statusCode == 200 else { throw TestError.audio("The test recitation could not be downloaded. Check the internet and try again.") }
            try? FileManager.default.removeItem(at: f); try FileManager.default.moveItem(at: tmp, to: f)
        }
        let file = try AVAudioFile(forReading: f), from = file.processingFormat
        guard let to = AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: Double(Features.rate), channels: 1, interleaved: false),
              let conv = AVAudioConverter(from: from, to: to) else { throw TestError.audio("The test recitation could not be read.") }
        var out = [Float](), failed: Error?
        out.reserveCapacity(Int(Double(file.length) / from.sampleRate * to.sampleRate) + 16000)
        while true {
            let buf = AVAudioPCMBuffer(pcmFormat: to, frameCapacity: 32768)!
            var e: NSError?
            let st = conv.convert(to: buf, error: &e) { n, status in
                guard file.framePosition < file.length, let b = AVAudioPCMBuffer(pcmFormat: from, frameCapacity: max(n, 4096)) else { status.pointee = .endOfStream; return nil }
                do { try file.read(into: b) } catch { failed = error; status.pointee = .endOfStream; return nil }
                if b.frameLength == 0 { status.pointee = .endOfStream; return nil }
                status.pointee = .haveData; return b
            }
            if buf.frameLength > 0 { out.append(contentsOf: UnsafeBufferPointer(start: buf.floatChannelData![0], count: Int(buf.frameLength))) }
            if let x = e ?? (failed as NSError?) { throw x }
            if st == .endOfStream || buf.frameLength == 0 { break }
        }
        return out
    }

    /// the pieces of a clip one after the other, faded into each other over 10 ms
    static func cut(_ x: [Float], _ parts: [[Double]]) -> [Float] {
        let n = Features.rate / 100; var y = [Float]()
        for p in parts {
            let a = Int(p[0] * Double(Features.rate)), b = min(Int(p[1] * Double(Features.rate)), x.count)
            guard a < b else { continue }
            var s = Array(x[a..<b])
            if y.count >= n && s.count >= n {
                for i in 0..<n { let r = Float(i) / Float(n - 1); y[y.count - n + i] = y[y.count - n + i] * (1 - r) + s[i] * r }
                s.removeFirst(n)
            }
            y += s
        }
        return y
    }
}
