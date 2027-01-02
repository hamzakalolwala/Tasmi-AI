// Tasmi phone test: can this iPhone run the Mac mini's Quran model by itself, fast enough and as exactly?
import SwiftUI

@main struct TasmiPhoneTest: App { var body: some Scene { WindowGroup { Home() } } }

/// one line of the results, kept on the phone (a model too big for the phone closes the app: the rest must survive that)
struct Row: Codable, Identifiable { let id: String, name: String, ms: Int, text: String, ok: Bool, whole: Bool }

@MainActor final class Test: ObservableObject {
    struct Part: Hashable { let model: String, chip: Listener.Chip; var id: String { model + "/" + chip.rawValue }; var name: String { Result(model: model, chip: chip.rawValue).name } }
    /// the Neural Engine with the mistakes, the other chips for their speed
    static let parts: [Part] = [.init(model: "Full", chip: .neural), .init(model: "Small", chip: .neural), .init(model: "Full", chip: .gpu), .init(model: "Small", chip: .gpu), .init(model: "Small", chip: .cpu)]
    @Published var rows = [Row]()
    @Published var said = ""
    @Published var running = false
    @Published var problem = ""
    private let store = UserDefaults.standard
    private var task: Task<Void, Never>?

    init() {
        rows = (store.data(forKey: "rows").flatMap { try? JSONDecoder().decode([Row].self, from: $0) }) ?? []
        if let id = store.string(forKey: "now"), let p = Self.parts.first(where: { $0.id == id }) {        // closed in the middle of it
            add(Row(id: id, name: p.name, ms: 0, text: "\(p.name)\n  did not run: the app was closed during this part (stopped by you, or by the phone: too little memory)", ok: false, whole: true))
        }
        store.removeObject(forKey: "now")
    }
    private func add(_ r: Row) { rows.removeAll { $0.id == r.id }; rows.append(r); store.set(try? JSONEncoder().encode(rows), forKey: "rows") }
    var left: [Part] { Self.parts.filter { p in !rows.contains { $0.id == p.id } } }
    func clear() { rows = []; store.removeObject(forKey: "rows"); problem = "" }

    func start(quick: Bool = false) {
        guard !running else { return }
        if left.isEmpty { clear() }
        running = true; problem = ""; UIApplication.shared.isIdleTimerDisabled = true
        task = Task {
            defer { running = false; said = ""; UIApplication.shared.isIdleTimerDisabled = false }
            do {
                let files = Files(); var clips = try Audio.clips(files), sounds = [String: [Float]]()
                if quick { clips = Array(clips.prefix(3)) }
                for c in clips where sounds[c.src] == nil { said = "Getting the test recitations…"; sounds[c.src] = try await Task.detached { try await Audio.recitation(c.url, name: c.src) }.value }
                let heard = sounds, all = clips
                for p in quick ? [Self.parts[1]] : left {
                    store.set(p.id, forKey: "now"); store.synchronize()
                    let r = await Task.detached(priority: .userInitiated) {
                        await Bench.run(files, model: p.model, chip: p.chip, clips: all, sounds: heard, checks: quick ? 3 : 40, judge: p.chip == .neural) { s in Task { @MainActor in self.said = s } }
                    }.value
                    store.removeObject(forKey: "now")
                    add(Row(id: p.id, name: r.name, ms: r.ms(0.5), text: r.text, ok: r.failed.isEmpty, whole: p.chip == .neural))
                }
            } catch { problem = error.localizedDescription }
        }
    }

    var report: String {
        var u = utsname(); uname(&u)
        let phone = withUnsafeBytes(of: &u.machine) { String(decoding: $0.prefix { $0 != 0 }, as: UTF8.self) }
        return "Tasmi phone test 1 · \(phone) · iOS \(UIDevice.current.systemVersion) · \(ProcessInfo.processInfo.physicalMemory / 1_000_000_000) GB memory\n(Mac mini M1: one check 270 ms)\n\n" + rows.map(\.text).joined(separator: "\n\n")
    }
}

struct Home: View {
    @StateObject private var test = Test()
    @State private var copied = false
    private let green = Color(red: 0.07, green: 0.31, blue: 0.2)
    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                Text("Tasmi phone test").font(.largeTitle.bold()).foregroundStyle(green)
                Text("Checks whether this iPhone can run the Mac mini's Quran model by itself. You don't need to recite.").foregroundStyle(.secondary)
                if test.running {
                    HStack(alignment: .top, spacing: 12) { ProgressView(); Text(test.said).frame(maxWidth: .infinity, alignment: .leading) }.card()
                    Text("Keep this app open. The screen stays on by itself.").font(.footnote).foregroundStyle(.secondary)
                } else {
                    Button { copied = false; test.start() } label: { Text(test.rows.isEmpty ? "Start the test" : test.left.isEmpty ? "Test again" : "Go on with the test").font(.headline).frame(maxWidth: .infinity).padding(.vertical, 8) }
                        .buttonStyle(.borderedProminent).tint(green)
                }
                if !test.problem.isEmpty { Text(test.problem).card() }
                ForEach(test.rows) { r in
                    VStack(alignment: .leading, spacing: 6) {
                        HStack(alignment: .firstTextBaseline) {
                            Text(r.name).font(.headline); Spacer(minLength: 8)
                            Text(r.ok ? "\(r.ms) ms" : "no").font(.title3.bold().monospacedDigit()).foregroundStyle(!r.ok ? .red : r.ms <= 300 ? .green : r.ms <= 500 ? .orange : .red)
                        }
                        Text(r.text.split(separator: "\n").dropFirst().map { $0.trimmingCharacters(in: .whitespaces) }.joined(separator: "\n")).font(.footnote).foregroundStyle(.secondary)
                    }.card()
                }
                if !test.rows.isEmpty && !test.running {
                    Button { UIPasteboard.general.string = test.report; copied = true } label: { Text(copied ? "Copied. Paste it to Claude." : "Copy the results").frame(maxWidth: .infinity).padding(.vertical, 6) }.buttonStyle(.bordered).tint(green)
                }
                Text("Green: 300 ms or less for one check, like the Mac mini. Orange: up to 500 ms, good enough. Red: too slow.").font(.footnote).foregroundStyle(.secondary)
            }.padding(20).frame(maxWidth: 700)
        }
        .onAppear { if CommandLine.arguments.contains("-quick") { test.clear(); test.start(quick: true) } }       // (the automatic check, in the simulator)
        .onChange(of: test.running) { _, on in if !on && CommandLine.arguments.contains("-quick") { print("REPORT\n\(test.report)\n\(test.problem)\nEND") } }
    }
}

private extension View {
    func card() -> some View { padding(14).frame(maxWidth: .infinity, alignment: .leading).background(Color(.secondarySystemBackground), in: RoundedRectangle(cornerRadius: 14)) }
}
