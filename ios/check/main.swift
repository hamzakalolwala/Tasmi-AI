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
exit(r.failed.isEmpty ? 0 : 1)
