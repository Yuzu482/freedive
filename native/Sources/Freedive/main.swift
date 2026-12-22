import AppKit

if CommandLine.arguments.dropFirst().elementsEqual(["--panel-version"]) {
    let practice = Bundle.main.bundleIdentifier == "local.freedive.practice"
    print(practice ? "freedive-practice-v1" : "freedive-panel-v1")
    exit(0)
}

signal(SIGPIPE, SIG_IGN)
if CommandLine.arguments.dropFirst().first == "--practice-window" {
    guard CommandLine.arguments.count == 3, Bundle.main.bundleIdentifier == "local.freedive.practice",
          readLine() == "show" else { exit(64) }
    let practice = NSApplication.shared
    practice.setActivationPolicy(.regular)
    MainActor.assumeIsolated {
        let delegate = PracticeApp(CommandLine.arguments[2])
        practice.delegate = delegate
        withExtendedLifetime(delegate) { practice.run() }
    }
    exit(0)
}
let app = NSApplication.shared
app.setActivationPolicy(.accessory)
MainActor.assumeIsolated {
    if CommandLine.arguments.dropFirst().first == "--assistant" {
        guard CommandLine.arguments.count == 3 else { exit(64) }
        let runtime = DeskRuntime(CommandLine.arguments[2])
        app.delegate = runtime
        withExtendedLifetime(runtime) { app.run() }
        return
    }
    let runtime = Runtime(
        binding: CommandLine.arguments.dropFirst().first ?? "Option+Space",
        shortcut: Shortcut(),
        capsule: Capsule(),
        stdio: Stdio { app.terminate(nil) }
    )
    app.delegate = runtime
    withExtendedLifetime(runtime) { app.run() }
}
