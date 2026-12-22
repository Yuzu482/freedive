import Lean

open Lean
namespace Freedive

-- key = (role, normalized label, layer, hint). State tokens encode the
-- (enabled, selected, value) triple. id is local to one frame only.
structure Row where
  id : Nat
  key : String
  state : Option String
  overlay : Bool
  warning : Option String
  deriving FromJson

structure Frame where
  scope : String
  rows : List Row
  unnumbered : List String
  deriving FromJson

def prior (old : Option Frame) (now : Frame) : Option Frame :=
  old.filter fun f => now.scope != "" && now.scope == f.scope

def states (f : Frame) (k : String) : List String :=
  f.rows.filterMap fun r => if r.key == k then r.state else none

def overlays (f : Frame) := (f.rows.filter (·.overlay)).map (·.key)
def warnings (f : Frame) := f.rows.filterMap (·.warning) ++ f.unnumbered

inductive Delta where
  | quiet | added | changed
  deriving DecidableEq, BEq

-- Independent of the TS sorting algorithm. Permutation preserves multiplicity.
def delta (old : Option Frame) (now : Frame) (k : String) : Delta :=
  match prior old now with
  | none => .quiet
  | some f =>
    if states now k = [] then .quiet
    else if states f k = [] then .added
    else if (states f k).Perm (states now k) then .quiet else .changed

def keep (old : Option Frame) (now : Frame) (r : Row) : Bool :=
  r.overlay || r.warning.isSome ||
    (r.state.isSome && decide (delta old now r.key ≠ .quiet))

def saved (old : Option Frame) (now : Frame) : List Nat :=
  (now.rows.filter (keep old now)).map (·.id)

def unique : List Nat → List Nat
  | [] => []
  | x :: xs => if x ∈ xs then unique xs else x :: unique xs

@[simp] theorem mem_unique (x : Nat) (xs : List Nat) : x ∈ unique xs ↔ x ∈ xs := by
  induction xs with
  | nil => simp [unique]
  | cons y ys ih =>
    rw [unique]
    split
    · simp only [ih, List.mem_cons]
      grind
    · simp [ih]

theorem unique_nodup (xs : List Nat) : (unique xs).Nodup := by
  induction xs with
  | nil => simp [unique]
  | cons y ys ih =>
    rw [unique]
    split <;> simp_all

-- Ranking and tie expansion supply arbitrary candidate ids.
def combined (old : Option Frame) (now : Frame) (candidates : List Nat) :=
  unique (saved old now ++ candidates)

def signal (old : Option Frame) (now : Frame) (d : Delta) : Bool :=
  now.rows.any fun r => decide (delta old now r.key = d)

def flag (name : String) (b : Bool) := if b then [name] else []

@[simp] theorem mem_flag (x y : String) (b : Bool) :
    x ∈ flag y b ↔ x = y ∧ b = true := by
  cases b <;> simp [flag]

def missing (f now : Frame) :=
  f.rows.any (fun r => r.state.isSome && (states now r.key).isEmpty)

def changes (old : Option Frame) (now : Frame) : List String :=
  let p := prior old now
  let diff := decide (¬ ((p.map overlays).getD []).Perm (overlays now))
  flag "scope-changed" (old.isSome && p.isNone) ++
  flag "overlay-not-seen" (diff && (overlays now).isEmpty) ++
  flag "overlay-present" (diff && !(overlays now).isEmpty) ++
  flag "warning-changed" (p.any fun f => decide (¬ (warnings f).Perm (warnings now))) ++
  flag "control-not-seen" (p.any fun f => missing f now) ++
  flag "new-control" (signal old now .added) ++
  flag "state-changed" (signal old now .changed)

variable {old : Option Frame} {now f : Frame} {r : Row} {k : String}

theorem reset (h : prior old now = none) : delta old now k = .quiet := by
  simp [delta, h]

theorem scopeMismatch (h : now.scope ≠ f.scope) : prior (some f) now = none := by
  simp [prior, Option.filter, h]

theorem emptyScope (h : now.scope = "") : prior old now = none := by
  cases old <;> simp [prior, Option.filter, h]

theorem added_iff (h : prior old now = some f) :
    delta old now k = .added ↔ states now k ≠ [] ∧ states f k = [] := by
  rw [delta, h]
  by_cases a : states now k = [] <;> by_cases b : states f k = [] <;>
    by_cases c : (states f k).Perm (states now k) <;> simp [a, b, c]

theorem changed_iff (h : prior old now = some f) :
    delta old now k = .changed ↔
      states now k ≠ [] ∧ states f k ≠ [] ∧ ¬ (states f k).Perm (states now k) := by
  rw [delta, h]
  by_cases a : states now k = [] <;> by_cases b : states f k = [] <;>
    by_cases c : (states f k).Perm (states now k) <;> simp [a, b, c]

theorem reordered (h : prior old now = some f)
    (hp : (states f k).Perm (states now k)) : delta old now k = .quiet := by
  rw [delta, h]
  by_cases he : states f k = []
  · have hn := hp.symm.length_eq
    simp [he] at hn
    simp [hn]
  · simp [he, hp]

theorem signal_iff (d : Delta) :
    signal old now d = true ↔ ∃ x ∈ now.rows, delta old now x.key = d := by
  simp [signal]

theorem protected_survives (cs : List Nat) (h : r ∈ now.rows)
    (reason : r.overlay = true ∨ r.warning.isSome = true ∨
      (r.state.isSome = true ∧ delta old now r.key ≠ .quiet)) :
    r.id ∈ combined old now cs := by
  have hk : keep old now r = true := by simpa [keep, or_assoc] using reason
  have hs : r.id ∈ saved old now := List.mem_map.mpr ⟨r, List.mem_filter.mpr ⟨h, hk⟩, rfl⟩
  simp [combined, hs]

theorem state_event :
    "state-changed" ∈ changes old now ↔ signal old now .changed = true := by
  simp [changes]

theorem new_event :
    "new-control" ∈ changes old now ↔ signal old now .added = true := by
  simp [changes]

theorem warning_event (h : prior old now = some f) :
    "warning-changed" ∈ changes old now ↔ ¬ (warnings f).Perm (warnings now) := by
  simp [changes, h]

theorem missing_event (h : prior old now = some f) :
    "control-not-seen" ∈ changes old now ↔
      ∃ x ∈ f.rows, x.state.isSome = true ∧ states now x.key = [] := by
  simp [changes, h, missing]

theorem reset_events (h : prior old now = none) :
    "state-changed" ∉ changes old now ∧ "new-control" ∉ changes old now ∧
    "warning-changed" ∉ changes old now ∧ "control-not-seen" ∉ changes old now := by
  simp [changes, h, signal, delta]

theorem overlay_event :
    "overlay-present" ∈ changes old now ↔
      ¬ (((prior old now).map overlays).getD []).Perm (overlays now) ∧ overlays now ≠ [] := by
  simp [changes]

theorem overlay_absent :
    "overlay-not-seen" ∈ changes old now ↔
      ¬ (((prior old now).map overlays).getD []).Perm (overlays now) ∧ overlays now = [] := by
  simp [changes]

theorem scope_event :
    "scope-changed" ∈ changes old now ↔ old.isSome = true ∧ prior old now = none := by
  simp [changes]

theorem tracked_nonempty (hr : r ∈ now.rows) (ht : r.state.isSome = true) :
    states now r.key ≠ [] := by
  obtain ⟨v, hv⟩ := Option.isSome_iff_exists.mp ht
  have hm : v ∈ states now r.key := List.mem_filterMap.mpr ⟨r, hr, by simp [hv]⟩
  intro he
  simp [he] at hm

theorem new_group (cs : List Nat) (hr : r ∈ now.rows) (ht : r.state.isSome = true)
    (h : prior old now = some f) (b : states f r.key = []) :
    "new-control" ∈ changes old now ∧ r.id ∈ combined old now cs := by
  have hd := (added_iff h).mpr ⟨tracked_nonempty hr ht, b⟩
  exact ⟨new_event.mpr ((signal_iff _).mpr ⟨r, hr, hd⟩),
    protected_survives cs hr (.inr (.inr ⟨ht, by simp [hd]⟩))⟩

theorem changed_group (cs : List Nat) (hr : r ∈ now.rows) (ht : r.state.isSome = true)
    (h : prior old now = some f) (b : states f r.key ≠ [])
    (diff : ¬ (states f r.key).Perm (states now r.key)) :
    "state-changed" ∈ changes old now ∧ r.id ∈ combined old now cs := by
  have hd := (changed_iff h).mpr ⟨tracked_nonempty hr ht, b, diff⟩
  exact ⟨state_event.mpr ((signal_iff _).mpr ⟨r, hr, hd⟩),
    protected_survives cs hr (.inr (.inr ⟨ht, by simp [hd]⟩))⟩

theorem combined_iff (id : Nat) (cs : List Nat) :
    id ∈ combined old now cs ↔ id ∈ saved old now ∨ id ∈ cs := by
  simp [combined]

-- Versions are internal to a single session and observer lifetime.
structure Version where
  revision : Nat
  frame : Nat
  scope : String
  snapshot : String
  deriving FromJson, DecidableEq

def carry (a b : Version) : Bool :=
  decide (a.revision = b.revision ∧ b.frame = a.frame + 1 ∧
    a.scope = b.scope ∧ b.snapshot ≠ a.snapshot)

theorem carry_bounds {a b : Version} (h : carry a b = true) :
    a.revision = b.revision ∧ b.frame = a.frame + 1 ∧
    a.scope = b.scope ∧ b.snapshot ≠ a.snapshot := by
  simpa [carry] using h

theorem old_read_invalid {a b : Version} (h : carry a b = true) :
    decide (a = b) = false := by
  have ne := (carry_bounds h).2.2.2
  simp only [decide_eq_false_iff_not]
  exact fun e => ne (congrArg Version.snapshot e.symm)

theorem single_use {a b c : Version} (ab : carry a b = true) (bc : carry b c = true) :
    carry a c = false := by
  have h := (carry_bounds ab).2.1
  have i := (carry_bounds bc).2.1
  have skip : c.frame ≠ a.frame + 1 := by omega
  simp [carry, skip]

def expanded (priorFrame : Option Frame) (cur : Frame) (cs extra : List Nat) (a b : Version) :=
  combined priorFrame cur (cs ++ if carry a b then extra else [])

theorem revision_reset (cs extra : List Nat) (a b : Version) (h : a.revision ≠ b.revision) :
    expanded old now cs extra a b = combined old now cs := by
  simp [expanded, carry, h]

theorem no_displacement (cs extra : List Nat) (a b : Version) (i : Nat)
    (h : i ∈ combined old now cs) : i ∈ expanded old now cs extra a b := by
  simp only [expanded, combined_iff, List.mem_append]
  exact (combined_iff i cs).mp h |>.imp_right Or.inl

#print axioms carry_bounds
#print axioms old_read_invalid
#print axioms single_use
#print axioms revision_reset
#print axioms no_displacement
#print axioms overlay_event
#print axioms overlay_absent
#print axioms scope_event
#print axioms scopeMismatch
#print axioms emptyScope
#print axioms protected_survives
#print axioms changed_group
#print axioms new_group
#print axioms warning_event
#print axioms missing_event
#print axioms reset_events
#print axioms reordered
#print axioms unique_nodup
#print axioms combined_iff

end Freedive

structure Scenario where
  old : Option Freedive.Frame
  now : Freedive.Frame
  candidates : List Nat
  extra : List Nat
  source : Freedive.Version
  dest : Freedive.Version
  deriving FromJson

def main : IO Unit := do
  let stdin ← IO.getStdin
  let stdout ← IO.getStdout
  repeat
    let line ← stdin.getLine
    if line.isEmpty then break
    let s : Scenario ← IO.ofExcept (Json.parse line >>= fromJson?)
    stdout.putStrLn (Json.compress (Json.mkObj [
      ("saved", toJson (Freedive.saved s.old s.now)),
      ("combined", toJson (Freedive.expanded s.old s.now s.candidates s.extra s.source s.dest)),
      ("current", toJson (decide (s.source = s.dest))),
      ("carry", toJson (Freedive.carry s.source s.dest)),
      ("changes", toJson (Freedive.changes s.old s.now))]))
