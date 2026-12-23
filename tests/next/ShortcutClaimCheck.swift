// Exercise the same ownership primitive in two processes. No system
// shortcut, accessibility permission or UI session is needed.
import Foundation

@main
struct ShortcutCheck {
    static func probe(_ key: String, available: Bool) throws {
        let child = Process()
        child.executableURL = URL(fileURLWithPath: CommandLine.arguments[0])
        child.arguments = [key]
        try child.run()
        child.waitUntilExit()
        precondition(child.terminationReason == .exit)
        precondition(child.terminationStatus == (available ? 0 : 2))
    }

    static func whileOwned(_ key: String) throws {
        guard let owner = ShortcutClaim(key) else { fatalError("initial claim failed") }
        try withExtendedLifetime(owner) {
            precondition(ShortcutClaim(key) == nil)
            try probe(key, available: false)
            try probe(key + "-other", available: true)
        }
    }

    static func main() throws {
        if CommandLine.arguments.count == 2 {
            exit(ShortcutClaim(CommandLine.arguments[1]) == nil ? 2 : 0)
        }
        let key = "test+\(UUID().uuidString)"
        try whileOwned(key)
        try probe(key, available: true)
    }
}
