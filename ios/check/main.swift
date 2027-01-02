// The phone test's own code on a Mac (GitHub's, .github/workflows/iphone-test.yml): a folder with the prepared files, a model's
// name, a chip, how many words.   check DATA_DIR Full cpu 2
import Foundation

let a = CommandLine.arguments, files = Files(folder: URL(fileURLWithPath: a[1]))
let chip: Listener.Chip = a[3] == "cpu" ? .cpu : a[3] == "gpu" ? .gpu : .neural
let clips = Array(try Audio.clips(files).enumerated().filter { ($0.offset / 3) % 2 == 0 }.map(\.element).prefix(3 * Int(a[4])!))
var sounds = [String: [Float]]()
for c in clips where sounds[c.src] == nil { sounds[c.src] = try await Audio.recitation(c.url, name: c.src) }
let r = await Bench.run(files, model: a[2], chip: chip, clips: clips, sounds: sounds, checks: 5, judge: true) { s in FileHandle.standardError.write((s + "\n").data(using: .utf8)!) }
print(r.text)
// the features against the ones the model was trained with (ios/check/features.py)
if a.count > 5 {
    let x = (0..<96000).map { i in Float(sin(Double(i) * 0.05) * 0.3 + sin(Double(i * i) * 1e-6) * 0.2) }
    let f = try Features(files).make(x)
    f.values.withUnsafeBytes { try! Data($0).write(to: URL(fileURLWithPath: a[5])) }
}
exit(r.failed.isEmpty ? 0 : 1)
