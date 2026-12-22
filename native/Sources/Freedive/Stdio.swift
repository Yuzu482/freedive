import Foundation
import PresenceCore

@MainActor
final class Stdio {
    private var input: DispatchSourceRead?
    private var reader = CommandReader()
    private let disconnect: () -> Void

    init(disconnect: @escaping () -> Void) {
        self.disconnect = disconnect
    }

    func start(receive: @escaping (String) -> Void) {
        let input = DispatchSource.makeReadSource(fileDescriptor: STDIN_FILENO, queue: .main)
        self.input = input
        input.setEventHandler { [weak self] in self?.readCommands(receive) }
        input.resume()
    }

    func close() {
        input?.cancel()
        input = nil
    }

    func emit(_ message: String) {
        do { try FileHandle.standardOutput.write(contentsOf: Data((message + "\n").utf8)) }
        catch { disconnect() }
    }

    private func readCommands(_ receive: (String) -> Void) {
        var bytes = [UInt8](repeating: 0, count: 512)
        let count = read(STDIN_FILENO, &bytes, bytes.count)
        if count < 0 && errno == EINTR { return }
        guard count > 0 else { disconnect(); return }
        do {
            for byte in bytes.prefix(count) {
                if let line = try reader.accept(byte) { receive(line) }
            }
        } catch {
            disconnect()
        }
    }
}
