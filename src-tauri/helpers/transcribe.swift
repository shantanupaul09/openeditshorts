// On-device speech recognition. Prints JSON: [{"text","start","end"}], times in seconds.
// Usage: transcribe <audio file> <locale>, or: transcribe --locales
import AVFoundation
import Foundation
import Speech

struct Word: Codable { let text: String; let start: Double; let end: Double }
struct Language: Codable { let id: String; let name: String; let installed: Bool }

func fail(_ message: String) -> Never {
  FileHandle.standardError.write(Data((message + "\n").utf8))
  exit(1)
}
func output(_ value: some Encodable) throws {
  FileHandle.standardOutput.write(try JSONEncoder().encode(value))
}

@main struct Main {
  static func main() async {
    guard #available(macOS 26, *) else { fail("Captions need macOS 26 or later.") }
    do {
      let args = CommandLine.arguments
      if args.count == 2, args[1] == "--locales" {
        let installed = await Set(SpeechTranscriber.installedLocales.map { $0.identifier(.bcp47) })
        let all = await SpeechTranscriber.supportedLocales.map { locale in
          let id = locale.identifier(.bcp47)
          return Language(id: id, name: Locale.current.localizedString(forIdentifier: id) ?? id, installed: installed.contains(id))
        }
        return try output(all.sorted { $0.name < $1.name })
      }
      guard args.count == 3 else { fail("Usage: transcribe <audio file> <locale>") }
      try await output(transcribe(URL(fileURLWithPath: args[1]), args[2]))
    } catch {
      fail("Could not transcribe: \(error.localizedDescription)")
    }
  }

  @available(macOS 26, *)
  static func transcribe(_ url: URL, _ language: String) async throws -> [Word] {
    guard let locale = await SpeechTranscriber.supportedLocale(equivalentTo: Locale(identifier: language)) else {
      fail("This Mac cannot transcribe \(language).")
    }
    let transcriber = SpeechTranscriber(
      locale: locale, transcriptionOptions: [], reportingOptions: [], attributeOptions: [.audioTimeRange])
    // macOS fetches the language from Apple the first time it is used.
    if let request = try await AssetInventory.assetInstallationRequest(supporting: [transcriber]) {
      try await request.downloadAndInstall()
    }
    let analyzer = SpeechAnalyzer(modules: [transcriber])
    let reader = Task {
      var words: [Word] = []
      for try await result in transcriber.results {
        for run in result.text.runs {
          let text = String(result.text[run.range].characters).trimmingCharacters(in: .whitespacesAndNewlines)
          guard !text.isEmpty, let range = run.audioTimeRange else { continue }
          words.append(Word(text: text, start: range.start.seconds, end: range.end.seconds))
        }
      }
      return words
    }
    let file = try AVAudioFile(forReading: url)
    if let last = try await analyzer.analyzeSequence(from: file) {
      try await analyzer.finalizeAndFinish(through: last)
    } else {
      await analyzer.cancelAndFinishNow()
    }
    return try await reader.value
  }
}
