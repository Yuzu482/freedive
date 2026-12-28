import Foundation

typealias Command = [String: Any]

struct Choice: Decodable, Equatable {
    let window: String
    let title: String
}

struct Binding {
    let pid: Int
    let target: Choice
    let practice: Bool
    let example: String?
}

struct Question {
    let id: String
    let step: Int
    let kind: String
    let detail: String
    let canCorrect: Bool
}

enum HostError: Error { case protocolError, resources, preview }

// The helper owns action authority. The panel only accepts a question in the
// active task and consumes its opaque ID before handing a decision to the pipe.
struct Session {
    enum Phase { case starting, select, listing, windows, binding, ready, running, stopping, releasing, failed }
    private(set) var phase: Phase = .starting
    private(set) var message = "正在连接本地宿主…"
    private(set) var problem = false
    private(set) var windows = [Choice]()
    private(set) var binding: Binding?
    private(set) var question: Question?
    private(set) var goal = ""
    private(set) var nextGoal: String?
    private var continuation: String?
    private var continuePractice = false
    var canContinue: Bool { continuation != nil }
    private var expectedPID: Int?
    private var expectedWindow: Choice?
    var busy: Bool { [.starting, .listing, .binding, .running, .stopping, .releasing].contains(phase) }
    var active: Bool { phase == .running || phase == .stopping }

    mutating func list(_ pid: Int?, instance: String? = nil) -> Command? {
        guard phase == .select else { return nil }
        if let pid, !(1...Int(Int32.max)).contains(pid) { return nil }
        expectedPID = pid
        phase = pid == nil ? .binding : .listing
        problem = false
        message = pid == nil ? "正在准备离线练习…" : "正在读取已选应用的窗口标题…"
        var command: Command = ["type": "practice"]
        if let pid { command = ["type": "list", "pid": pid] }
        if pid != nil, let instance, let stamp = UInt64(instance), stamp > 0, String(stamp) == instance {
            command["instance"] = instance
        }
        if let continuation, continuePractice == (pid == nil) {
            command["continuation"] = continuation
        }
        continuation = nil
        return command
    }

    mutating func bind(_ index: Int) -> Command? {
        guard phase == .windows, windows.indices.contains(index), let pid = expectedPID else { return nil }
        let target = windows[index]
        expectedWindow = target
        phase = .binding
        message = "正在绑定所选窗口…"
        return ["type": "bind", "pid": pid, "window": target.window]
    }

    mutating func submit(_ input: String, model: Command?, reviewer: Command?, lookahead: String? = nil) -> Command? {
        let text = input.trimmingCharacters(in: .whitespacesAndNewlines)
        guard phase == .ready, let binding, !text.isEmpty, text.utf16.count <= 800, plain(text) == text else { return nil }
        var command: Command = ["type": "submit", "goal": text]
        if !binding.practice && !text.hasPrefix(":") {
            if let lookahead {
                guard model != nil, ["serial", "overlap"].contains(lookahead) else { return nil }
                command["lookahead"] = lookahead
            }
            command["model"] = model
            command["reviewer"] = reviewer
        }
        phase = .running
        nextGoal = nil
        problem = false
        goal = text
        message = text.hasPrefix(":") ? "正在处理本地命令…" : "正在核对控件…"
        return command
    }

    mutating func answer(_ id: String, allow: Bool, correct: Bool = false) -> Command? {
        guard phase == .running, let question, question.id == id,
              !correct || (!allow && question.canCorrect) else { return nil }
        self.question = nil
        message = allow ? "正在核对本次操作…" : "已拒绝，正在结束任务…"
        var command: Command = ["type": "decision", "id": id, "allow": allow]
        if correct { command["correction"] = "order" }
        return command
    }

    mutating func stop() -> Command? {
        guard phase == .running else { return nil }
        phase = .stopping
        question = nil
        message = "正在停止任务…"
        return ["type": "stop"]
    }

    mutating func release() -> Command? {
        guard ![.starting, .releasing, .failed].contains(phase), phase != .select || canContinue else { return nil }
        self = Session()
        phase = .releasing
        message = "正在撤销授权…"
        return ["type": "release"]
    }

    mutating func fail() {
        self = Session()
        phase = .failed
        problem = true
        message = "本地宿主已断开，请核对安装路径并重新启动 Freedive。"
    }

    mutating func receive(_ line: Data) throws {
        let event = try JSONDecoder().decode(Event.self, from: line)
        if phase == .releasing && (event.type != "released" || event.continuation != nil) { return }
        switch event.type {
        case "ready":
            guard phase == .starting else { throw HostError.protocolError }
            phase = .select
            message = "离线练习仅操作模拟控件，不访问真实窗口或模型。"
        case "windows":
            guard phase == .listing, let pid = expectedPID, event.pid == pid, let options = event.windows,
                  Set(options.map(\.window)).count == options.count else { throw HostError.protocolError }
            windows = options
            phase = .windows
            message = options.isEmpty ? "未找到可用窗口，请返回后重试。" : "授权后可读取窗口控件和普通输入框。明确要求核验区域时还会读取列表、表格和静态文本。"
        case "bound":
            guard phase == .binding, let practice = event.practice, let pid = event.pid,
                  let token = event.window, let title = event.title else { throw HostError.protocolError }
            let selected = Choice(window: token, title: title)
            guard practice ? expectedPID == nil : pid == expectedPID && selected == expectedWindow else {
                throw HostError.protocolError
            }
            binding = Binding(pid: pid, target: selected, practice: practice, example: event.goal)
            phase = .ready
            nextGoal = event.nextGoal
            let notice = practice ? "离线练习仅操作模拟控件，不访问真实窗口或模型。" : "已授权此窗口。每次写入前都会单独征求确认。"
            message = event.message ?? (notice + " 输入 :memory on 启用顺序建议。")
        case "released":
            let previous = phase == .running ? binding : nil
            self = Session()
            phase = .select
            if let previous, let id = event.continuation, UUID(uuidString: id) != nil {
                continuation = id
                continuePractice = previous.practice
            }
            problem = event.message != nil && !canContinue
            message = event.message ?? "已撤销授权，请重新选择。"
        case "state":
            guard let status = event.status, let detail = event.message else { throw HostError.protocolError }
            if phase == .stopping && status == "running" { return }
            switch status {
            case "idle", "error", "blocked":
                question = nil
                goal = ""
                problem = status != "idle"
                phase = binding != nil ? .ready : .select
            case "listing", "binding", "running": break
            case "stopping": phase = .stopping; question = nil
            default: throw HostError.protocolError
            }
            message = detail
        case "approval":
            if phase == .stopping { return }
            guard phase == .running, binding != nil, question == nil, let id = event.id, !id.isEmpty,
                  let kind = event.kind, ["action", "done"].contains(kind),
                  let detail = event.detail, !detail.isEmpty else { throw HostError.protocolError }
            question = Question(id: id, step: event.step ?? 0, kind: kind, detail: detail,
                                canCorrect: kind == "action" && event.canCorrect == true)
        case "withdraw":
            if event.id == question?.id { question = nil }
        case "result":
            guard active || phase == .select, let detail = event.message, let status = event.status,
                  let dispatched = event.dispatched, event.receipts != nil, let verified = event.verified
            else { throw HostError.protocolError }
            question = nil
            goal = ""
            phase = binding == nil ? .select : .ready
            problem = status != "done" || dispatched > verified
            message = detail
        default: throw HostError.protocolError
        }
    }

    private struct Event: Decodable {
        let type: String
        let pid, step, dispatched, receipts, verified: Int?
        let title, window, goal, id, status, message, kind, detail: String?
        let nextGoal, continuation: String?
        let practice: Bool?
        let canCorrect: Bool?
        let windows: [Choice]?
    }
}

// Escape control/format characters in labels originating outside the panel.
// Approval details may contain trusted line breaks supplied by the local host.
func plain(_ text: String) -> String {
    var value = ""
    for scalar in text.unicodeScalars {
        switch scalar.properties.generalCategory {
        case .control, .format, .lineSeparator, .paragraphSeparator, .surrogate, .privateUse, .unassigned: value.append("�")
        default: value.unicodeScalars.append(scalar)
        }
    }
    return value
}

struct Lines {
    private var buffer = Data()
    mutating func parse(_ bytes: Data, onLine: (Data) throws -> Void) throws {
        for byte in bytes {
            if byte == 10 {
                try onLine(buffer)
                buffer.removeAll(keepingCapacity: true)
            } else {
                guard buffer.count < 256 * 1024 else { throw HostError.protocolError }
                buffer.append(byte)
            }
        }
    }
}
