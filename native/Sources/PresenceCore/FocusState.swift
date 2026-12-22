// Single owner on the observation loop. A generation belongs to one process lifetime.
public struct FocusState {
    public private(set) var generation: UInt64 = 0
    public private(set) var current: Int?
    public init() {}

    @discardableResult public mutating func invalidate() -> UInt64 {
        generation += 1
        current = nil
        return generation
    }

    public mutating func publish(_ index: Int, for ticket: UInt64) -> Bool {
        guard generation > 0, ticket == generation, current == nil else { return false }
        current = index
        return true
    }
}

// Only a brief, bounded observation of a checkbox already validated for this write.
// The AX worker may be queued long after the host originally sent a sample request.
public struct CheckboxSampleBudget {
    public let id: String
    private let index: Int
    private let generation: UInt64
    private let before: Bool
    private let start: Double
    private var remaining = 3

    public init(id: String, index: Int, generation: UInt64, before: Bool, start: Double) {
        self.id = id
        self.index = index
        self.generation = generation
        self.before = before
        self.start = start
    }

    public mutating func take(id: String, index: Int, generation: UInt64, now: Double) -> Bool {
        guard remaining > 0, self.id == id, self.index == index, self.generation == generation,
              now >= start, now < start + 0.9 else { return false }
        remaining -= 1
        return true
    }

    public func matches(_ value: Double) -> Bool { value == (before ? 0 : 1) }
}
