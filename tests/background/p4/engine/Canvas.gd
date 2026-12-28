# Only a CPU Image in our own headless viewport. No display server capture,
# OS input, global Input queue, external scene or direct signal emission.
extends SceneTree

const SIZE := Vector2i(224, 144)

class Board extends Control:
    var target := Vector2i(randi_range(34, 82), randi_range(62, 89))
    var active := false
    var ineffective := false
    var downs := 0
    var ups := 0

    func _gui_input(event: InputEvent) -> void:
        if not event is InputEventMouseButton or event.button_index != MOUSE_BUTTON_LEFT:
            return
        if event.position != Vector2(target + Vector2i(8, 8)):
            return
        if event.pressed:
            downs += 1
        elif downs == 1:
            ups += 1
            if not ineffective:
                active = true
        accept_event()

    func paint() -> PackedByteArray:
        var image := Image.create_empty(SIZE.x, SIZE.y, false, Image.FORMAT_RGBA8)
        image.fill(Color8(57, 59, 65))
        for i in 256:
            var offset := Vector2i(i % 16, i >> 4)
            var k := 20 + (i * 79 + floori(i / 17.0) * 31) % 201
            image.set_pixelv(target + offset, Color8(54, 250-k, k))
            var lamp := Color8(k, 55, 245-k) if active else Color8(245-k, k, 200)
            image.set_pixelv(Vector2i(168, 104) + offset, lamp)
        return image.get_data()

var viewport: SubViewport
var board: Board
var mode: String
var directory: String
var epoch: String
var turn := 0
var seq := 0
var spent := false
var latest: PackedByteArray
var captured: int

func _initialize() -> void:
    var args := OS.get_cmdline_user_args()
    if DisplayServer.get_name() != "headless" or Engine.get_version_info().string != "4.7.2-stable (official)" \
            or args.size() != 3 or not args[1] in ["positive", "denied", "shift", "ineffective"]:
        quit(5)
        return
    directory = args[0]
    mode = args[1]
    epoch = args[2]
    if directory != ProjectSettings.globalize_path("res://").trim_suffix("/") or epoch.is_empty():
        quit(6)
        return
    viewport = SubViewport.new()
    viewport.size = SIZE
    root.add_child(viewport)
    board = Board.new()
    board.size = SIZE
    board.ineffective = mode == "ineffective"
    viewport.add_child(board)

func click(c: Dictionary) -> bool:
    if spent or mode not in ["positive", "ineffective"] or seq != 3 or c.seq != seq:
        return false
    spent = true
    var point := Vector2(c.x, c.y)
    if point != Vector2(board.target + Vector2i(8, 8)) or c.id.is_empty() or board.paint() != latest:
        return false
    if Time.get_ticks_usec() - captured > 120000:
        return false
    for down in [true, false]:
        var event := InputEventMouseButton.new()
        event.position = point
        event.global_position = point
        event.button_index = MOUSE_BUTTON_LEFT
        event.button_mask = MOUSE_BUTTON_MASK_LEFT if down else 0
        event.pressed = down
        viewport.push_input(event, true)
    return board.downs == 1 and board.ups == 1

func _process(_delta: float) -> bool:
    var path := directory.path_join(str(turn + 1))
    if not FileAccess.file_exists(path + ".cmd"):
        return false
    turn += 1
    var c: Dictionary = JSON.parse_string(FileAccess.get_file_as_string(path + ".cmd"))
    var pid := OS.get_process_id()
    var ref := str(viewport.get_instance_id())
    if c.pid != pid or c.epoch != epoch or c.turn != turn or viewport.size != SIZE or board.get_viewport() != viewport \
            or (turn == 1 and c.op != "open") or (turn > 1 and c.ref != ref):
        quit(7)
        return true
    var reply := {"pid": pid, "ref": ref, "turn": turn, "epoch": epoch, "op": c.op}
    match c.op:
        "open":
            reply.version = Engine.get_version_info().string
            reply.display = DisplayServer.get_name()
        "frame":
            seq += 1
            captured = Time.get_ticks_usec()
            latest = board.paint()
            reply.rgba = Marshalls.raw_to_base64(latest)
            reply.seq = seq
        "shift" when mode == "shift" and seq == 2:
            board.target.x += 2
        "click" when click(c):
            reply.id = c.id
            reply.seq = seq
        "state":
            reply.active = board.active
            reply.downs = board.downs
            reply.ups = board.ups
        "close":
            quit()
            return true
        _:
            quit(8)
            return true
    var out := FileAccess.open(path + ".tmp", FileAccess.WRITE)
    out.store_string(JSON.stringify(reply))
    out.close()
    DirAccess.rename_absolute(path + ".tmp", path + ".json")
    return false
