# Isolated headless fixture. Only a UI value assignment is modelled here.
# Emitting the signal is an explicit positive control, never an SDK action.
extends SceneTree

const NAMES := ["FD-QA-27", "FD-OTHER-93"]
const QUERY := "FD-QA-27"
const MODES := ["plain", "denied", "silent", "signal", "delayed", "rollback", "wrong", "approval-reset"]
var field: LineEdit
var projects: ItemList
var reviewed: CheckBox
var mode: String
var directory: String
var signals := 0
var writes := 0
var sequence := 0
var polls := 0

func _initialize() -> void:
    var args := OS.get_cmdline_user_args()
    if DisplayServer.get_name() != "headless" or args.size() != 2 or not args[0].is_absolute_path() or not args[1] in MODES:
        quit(6)
        return
    directory = args[0]
    mode = args[1]
    field = LineEdit.new()
    projects = ItemList.new()
    reviewed = CheckBox.new()
    root.add_child(field)
    root.add_child(projects)
    root.add_child(reviewed)
    field.text_changed.connect(filter_rows)
    for entry in NAMES:
        projects.add_item(entry)
    publish()

func filter_rows(term: String) -> void:
    signals += 1
    projects.clear()
    for entry in NAMES:
        if entry.containsn(term):
            projects.add_item(entry)

func publish() -> void:
    var data := {"version": Engine.get_version_info().string, "mode": DisplayServer.get_name(),
        "revision": sequence, "text": field.text, "signals": signals, "writes": writes,
        "checked": reviewed.button_pressed, "items": []}
    for i in range(projects.item_count):
        data.items.append(projects.get_item_text(i))
    var path := directory.path_join(str(sequence))
    var out := FileAccess.open(path + ".tmp", FileAccess.WRITE)
    out.store_string(JSON.stringify(data))
    out.close()
    DirAccess.rename_absolute(path + ".tmp", path + ".json")

func _process(_dt: float) -> bool:
    var path := directory.path_join(str(sequence + 1) + ".cmd")
    if not FileAccess.file_exists(path):
        return false
    sequence += 1
    var command := FileAccess.get_file_as_string(path)
    if command == "close":
        quit()
        return true
    if command == "fill" and writes == 0 and mode != "denied":
        field.set_text(QUERY)
        writes += 1
        if mode in ["signal", "rollback", "approval-reset"]:
            field.text_changed.emit(field.text)
        if mode == "wrong":
            # Same row count as a correct filter but only the distractor remains.
            projects.remove_item(0)
    elif command == "reset-list" and mode == "approval-reset" and writes == 1 and projects.item_count == 1:
        # Fixture-only interference after successful verification, during step two.
        projects.add_item(NAMES[1])
    elif command == "check" and writes == 1 and mode in ["signal", "delayed"] and projects.item_count == 1:
        reviewed.button_pressed = true
        writes += 1
    elif command == "read":
        if writes == 1:
            polls += 1
            if mode == "delayed" and polls == 2:
                field.text_changed.emit(field.text)
            if mode == "rollback" and polls == 2:
                projects.add_item(NAMES[1])
    else:
        quit(7)
        return true
    publish()
    return false
