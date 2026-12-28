# Isolated engine widgets. No OS keyboard events, direct signal emission or
# external window. The live list only narrows in response to text_changed.
extends SceneTree

const QUERY := "FD-QA-27"
const NAMES := [QUERY, "FD-OTHER-93"]
const MODES := ["set", "caret", "events", "denied", "missing", "blur", "rollback"]
var mode: String
var directory: String
var field: LineEdit
var projects: ItemList
var reviewed: CheckBox
var signals := 0
var writes := 0
var key_pairs := 0
var sequence := 0
var started := false

func _initialize() -> void:
    var args := OS.get_cmdline_user_args()
    var version := Engine.get_version_info()
    if DisplayServer.get_name() != "headless" or version.hex != 0x040702 or version.status != "stable" or version.build != "official":
        quit(5)
        return
    if args.size() != 2 or not args[0].is_absolute_path() or not args[1] in MODES:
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

func filter_rows(term: String) -> void:
    signals += 1
    projects.clear()
    for entry in NAMES:
        if entry.containsn(term):
            projects.add_item(entry)

func can_insert() -> bool:
    return mode != "missing" and field.text.is_empty() and field.editable and field.has_focus() and field.is_editing()

func publish() -> void:
    var data := {"version": Engine.get_version_info().string, "display": DisplayServer.get_name(),
        "revision": sequence, "text": field.text, "signals": signals, "writes": writes,
        "keyPairs": key_pairs, "canInsert": can_insert(), "checked": reviewed.button_pressed, "items": []}
    for i in range(projects.item_count):
        data.items.append(projects.get_item_text(i))
    var path := directory.path_join(str(sequence))
    var out := FileAccess.open(path + ".tmp", FileAccess.WRITE)
    out.store_string(JSON.stringify(data))
    out.close()
    DirAccess.rename_absolute(path + ".tmp", path + ".json")

func _process(_delta: float) -> bool:
    if not started:
        # This focus belongs exclusively to a headless Godot viewport.
        field.grab_focus()
        field.edit()
        started = true
        publish()
        return false
    var path := directory.path_join(str(sequence + 1) + ".cmd")
    if not FileAccess.file_exists(path):
        return false
    sequence += 1
    var command := FileAccess.get_file_as_string(path)
    if command == "close":
        quit()
        return true
    if command == "fill" and writes == 0 and mode == "set" and field.text.is_empty():
        field.text = QUERY
        writes += 1
    elif command == "insert" and writes == 0 and mode in ["caret", "events", "rollback"] and can_insert():
        writes += 1
        if mode == "caret":
            field.insert_text_at_caret(QUERY)
        else:
            # One approved operation. Only this process receives these events.
            for character in QUERY:
                for pressed in [true, false]:
                    var event := InputEventKey.new()
                    event.unicode = character.unicode_at(0)
                    event.keycode = character.unicode_at(0)
                    event.pressed = pressed
                    Input.parse_input_event(event)
                key_pairs += 1
    elif command == "blur" and mode == "blur" and writes == 0 and can_insert():
        field.release_focus()
    elif command == "restore" and mode == "rollback" and writes == 1 and projects.item_count == 1:
        # External interference during the second approval.
        projects.add_item(NAMES[1])
    elif command == "check" and mode == "events" and writes == 1 and field.text == QUERY and signals > 0 and projects.item_count == 1 and projects.get_item_text(0) == QUERY:
        reviewed.button_pressed = true
        writes += 1
    elif command != "read":
        quit(7)
        return true
    publish()
    return false
