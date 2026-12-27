import Foundation

@MainActor
final class HostPipe {
    private let process = Process()
    private let input = Pipe()
    private let output = Pipe()
    private let writer = DispatchQueue(label: "io.github.yuzu482.freedive.writer")
    private var reader: DispatchSourceRead?
    private var lines = Lines()
    private var closing = false
    var receive: (Data) throws -> Void = { _ in }
    var disconnected: () -> Void = {}

    func launch() throws {
        guard let resources = Bundle.main.resourceURL else { throw HostError.resources }
        let config = resources.appendingPathComponent("node-path.txt")
        let name = try String(contentsOf: config, encoding: .utf8)
        guard name == "node" || (name.hasPrefix("/") && name == plain(name)) else { throw HostError.resources }
        let executable = name == "node" ? resources.appendingPathComponent("node") : URL(fileURLWithPath: name)
        let script = resources.appendingPathComponent("gui/host.mjs")
        let driver = resources.appendingPathComponent("FreediveDriver")
        guard FileManager.default.isExecutableFile(atPath: executable.path),
              FileManager.default.isReadableFile(atPath: script.path),
              FileManager.default.isExecutableFile(atPath: driver.path) else { throw HostError.resources }
        process.executableURL = executable
        process.arguments = [script.path, "--driver", driver.path]
        process.currentDirectoryURL = resources
        process.environment = ["HOME": NSHomeDirectory(), "PATH": "/usr/bin:/bin:/usr/sbin:/sbin",
                               "LANG": "en_US.UTF-8", "TMPDIR": NSTemporaryDirectory()]
        process.standardInput = input
        process.standardOutput = output
        process.standardError = FileHandle.nullDevice
        try process.run()
        let source = DispatchSource.makeReadSource(fileDescriptor: output.fileHandleForReading.fileDescriptor, queue: .main)
        reader = source
        source.setEventHandler { [weak self] in self?.readNext() }
        source.resume()
    }

    func send(_ message: Command) {
        guard !closing else { return }
        guard var line = try? JSONSerialization.data(withJSONObject: message), line.count <= 65_536 else {
            close()
            return
        }
        line.append(10)
        writer.async { [weak self, handle = input.fileHandleForWriting, line] in
            do { try handle.write(contentsOf: line) }
            catch { DispatchQueue.main.async { self?.close() } }
        }
    }

    private func readNext() {
        var data = Data(count: 8192)
        let n = data.withUnsafeMutableBytes { read(output.fileHandleForReading.fileDescriptor, $0.baseAddress, $0.count) }
        if n < 0 && errno == EINTR { return }
        guard n > 0 else { close(); return }
        do { try lines.parse(data.prefix(n), onLine: receive) }
        catch { close() }
    }

    // Receipt handling may still be draining. Give the coordinator a chance
    // to finish its audit before closing the local process.
    func quit() {
        guard reader != nil else { disconnected(); return }
        send(["type": "quit"])
        DispatchQueue.main.asyncAfter(deadline: .now() + 5) { [weak self] in self?.close() }
    }
    func close() {
        guard !closing else { return }
        closing = true
        reader?.cancel()
        reader = nil
        try? input.fileHandleForWriting.close()
        if process.isRunning { process.terminate() }
        disconnected()
    }
}
