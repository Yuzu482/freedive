import AppKit

signal(SIGPIPE, SIG_IGN)
do {
    let args = Array(CommandLine.arguments.dropFirst())
    if args == ["--self-test"] {
        try selfTest()
        print(#"{"ok":true,"platform":"darwin"}"#)
    } else if args == ["--exercise"] {
        try exercise()
    } else if args.count == 2, args[0] == "--render-preview" {
        try renderPreview(in: URL(fileURLWithPath: args[1], isDirectory: true))
    } else {
        guard args.isEmpty || args.count == 1 && args[0].hasPrefix("-psn_") else { exit(64) }
        let app = NSApplication.shared
        app.setActivationPolicy(.accessory)
        let delegate = DesktopApp()
        app.delegate = delegate
        withExtendedLifetime(delegate) { app.run() }
    }
} catch {
    FileHandle.standardError.write(Data("Freedive 本地检查未通过。\n".utf8))
    exit(1)
}
