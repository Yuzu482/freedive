// Standalone Windows UIA worker. One MTA, one host connection, one bound window.
// No input synthesis, activation, clipboard, DSH or automatic retries.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows.Automation;

sealed class Driver {
    delegate bool EnumProc(IntPtr window, IntPtr extra);
    [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc visitor, IntPtr extra);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out int owner);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
    [DllImport("user32.dll")] static extern bool IsWindowEnabled(IntPtr h);
    [DllImport("user32.dll")] static extern bool IsIconic(IntPtr h);
    [DllImport("user32.dll")] static extern IntPtr GetWindow(IntPtr h, uint command);
    [DllImport("user32.dll", CharSet=CharSet.Unicode)]
    static extern int GetWindowText(IntPtr h, StringBuilder title, int count);
    [StructLayout(LayoutKind.Sequential)]
    struct ThreadInfo {
        public int Size, Flags;
        public IntPtr Active, Focus, Capture, MenuOwner, MoveSize, Caret;
        public int Left, Top, Right, Bottom;
    }
    [DllImport("user32.dll")] static extern bool GetGUIThreadInfo(uint thread, ref ThreadInfo state);

    sealed class Failure : Exception {
        public Failure(string code) : base(code) {}
    }
    static void Require(bool ok, string code) {
        if (!ok) throw new Failure(code);
    }
    static int Number(Dictionary<string,object> data, string key) {
        object value;
        Require(data.TryGetValue(key, out value) && value is int && (int)value > 0, "invalid");
        return (int)value;
    }
    static bool Plain(string text, int limit) {
        if (String.IsNullOrWhiteSpace(text) || text.Length > limit) return false;
        for (int i=0; i<text.Length; i++) {
            char c = text[i];
            if (Char.IsControl(c) || (c >= 0x202a && c <= 0x202e) || (c >= 0x2066 && c <= 0x2069)) return false;
            if (Char.IsSurrogate(c)) {
                if (!Char.IsSurrogatePair(text, i)) return false;
                i++;
            }
        }
        return true;
    }
    static string Field(Dictionary<string,object> data, string key, int limit) {
        object value;
        Require(data.TryGetValue(key, out value) && value is string, "invalid");
        string text = (string)value;
        Require(Plain(text,limit), "invalid");
        return text;
    }
    static string Next(ref long serial) {
        Require(serial < Int64.MaxValue, "limit");
        return (++serial).ToString(CultureInfo.InvariantCulture);
    }

    sealed class Window {
        public IntPtr Handle;
        public string Token, Title, Runtime;
        public AutomationElement Root;
        public volatile bool Closed;
    }
    sealed class Row {
        public string Token, Runtime, AutomationId, Role, Label, Value;
        public bool Enabled;
        public bool? Checked;
        public System.Windows.Rect Bounds;
        public AutomationElement Element;
        public object Pattern;

        public object Export() {
            var data = new Dictionary<string,object> {
                {"ref",Token}, {"role",Role}, {"label",Label}, {"enabled",Enabled}
            };
            if (Role == "check") data.Add("checked", Checked.Value);
            if (Role == "text") data.Add("value", Value);
            return data;
        }
        public bool SameState(Row other) {
            return Token == other.Token && Runtime == other.Runtime && AutomationId == other.AutomationId &&
                Role == other.Role && Label == other.Label && Enabled == other.Enabled &&
                Checked == other.Checked && Value == other.Value && Bounds == other.Bounds;
        }
    }

    int pid, sequence, writable, visited;
    long serial = BitConverter.ToInt64(Guid.NewGuid().ToByteArray(), 0) & 0x000fffffffffffffL;
    long launch;
    Process app;
    Window bound;
    readonly Dictionary<string,Window> windows = new Dictionary<string,Window>();
    List<Row> previous = new List<Row>();
    // A removed element can be replaced by one with a recycled UIA runtime ID.
    // Keep the reference only while the old object and its generation survive.
    readonly object gate = new object();
    readonly HashSet<string> removed = new HashSet<string>();
    bool retireAll;
    int generation, observedGeneration;
    void Changed(object sender, StructureChangedEventArgs change) {
        lock (gate) {
            generation++;
            if (change.StructureChangeType == StructureChangeType.ChildrenReordered) return;
            if (change.StructureChangeType == StructureChangeType.ChildRemoved ||
                change.StructureChangeType == StructureChangeType.ChildAdded) {
                try {
                    int[] id = change.GetRuntimeId();
                    if (id != null && id.Length > 0 && removed.Count < 1024) {
                        removed.Add(String.Join(".", id));
                        return;
                    }
                } catch { }
            }
            retireAll = true;
        }
    }
    static string Runtime(AutomationElement item) {
        int[] id = item.GetRuntimeId();
        Require(id != null && id.Length > 0, "unavailable");
        return String.Join(".", id);
    }
    bool Owned(IntPtr h) {
        int owner;
        return GetWindowThreadProcessId(h, out owner) != 0 && owner == pid &&
            IsWindowVisible(h) && !IsIconic(h);
    }
    static string Title(IntPtr h) {
        var title = new StringBuilder(514);
        int length = GetWindowText(h, title, title.Capacity);
        Require(length <= 512, "limit");
        return title.ToString();
    }
    void CheckWindow(Window w) {
        Require(!app.HasExited && !w.Closed && Owned(w.Handle) && Title(w.Handle) == w.Title, "stale");
        using (var currentProcess = Process.GetProcessById(pid))
            Require(currentProcess.StartTime.ToUniversalTime().Ticks == launch, "stale");
        var current = AutomationElement.FromHandle(w.Handle);
        Require(current != null && current.Current.ProcessId == pid && w.Root.Current.ProcessId == pid &&
            current.Current.ControlType == ControlType.Window && Runtime(current) == w.Runtime &&
            Automation.Compare(current, w.Root) && !w.Closed, "stale");
    }
    bool Panel() {
        IntPtr h = bound.Handle;
        int owner;
        uint thread = GetWindowThreadProcessId(h, out owner);
        var state = new ThreadInfo {Size=Marshal.SizeOf(typeof(ThreadInfo))};
        Require(thread != 0 && owner == pid && GetGUIThreadInfo(thread, ref state), "stale");
        // Exclude move/resize and menu loops, including a native popup outside the UIA tree.
        if ((state.Flags & 0x1e) != 0 || state.MenuOwner != IntPtr.Zero) return true;
        var popup = GetWindow(h, 6); // GW_ENABLEDPOPUP
        if (!IsWindowEnabled(h) || !bound.Root.Current.IsEnabled || bound.Root.Current.IsOffscreen ||
            (popup != IntPtr.Zero && popup != h && IsWindowVisible(popup))) return true;
        object pattern;
        if (bound.Root.TryGetCurrentPattern(WindowPattern.Pattern, out pattern)) {
            var info = ((WindowPattern)pattern).Current;
            if (info.IsModal || info.WindowInteractionState == WindowInteractionState.BlockedByModalWindow ||
                info.WindowInteractionState == WindowInteractionState.Closing ||
                info.WindowInteractionState == WindowInteractionState.NotResponding) return true;
        }
        return false;
    }
    object ListWindows(int id, int requested) {
        Require(bound == null && (pid == 0 || pid == requested), "stale");
        if (app == null) {
            app = Process.GetProcessById(requested);
            pid = requested;
            launch = app.StartTime.ToUniversalTime().Ticks;
        }
        Require(!app.HasExited, "stale");
        Automation.RemoveAllEventHandlers();
        windows.Clear();
        var handles = new List<IntPtr>();
        bool complete = EnumWindows(delegate(IntPtr h, IntPtr unused) {
            if (Owned(h)) handles.Add(h);
            return handles.Count <= 64;
        }, IntPtr.Zero);
        Require(handles.Count <= 64, "limit");
        Require(complete, "unavailable");
        var result = new List<object>();
        foreach (IntPtr h in handles) {
            string title = Title(h);
            if (!Plain(title,512)) continue;
            var root = AutomationElement.FromHandle(h);
            if (root == null || root.Current.ProcessId != pid || root.Current.ControlType != ControlType.Window) continue;
            var w = new Window { Handle=h, Token=Next(ref serial), Title=title, Root=root, Runtime=Runtime(root) };
            Automation.AddAutomationEventHandler(WindowPattern.WindowClosedEvent, root, TreeScope.Element,
                delegate { w.Closed = true; });
            CheckWindow(w);
            windows.Add(w.Token, w);
            result.Add(new {window=w.Token, title=w.Title});
        }
        return new {id=id, ok=true, windows=result};
    }

    Row Describe(AutomationElement item) {
        var info = item.Current;
        var type = info.ControlType;
        if (type != ControlType.CheckBox && type != ControlType.Button && type != ControlType.Edit) return null;
        if (info.IsPassword || info.IsOffscreen) return null;
        // Absence of password metadata must not license reading an edit value.
        if (type == ControlType.Edit && !Object.Equals(
            item.GetCurrentPropertyValue(AutomationElement.IsPasswordProperty, true), false)) return null;
        string label = info.Name;
        var bounds = info.BoundingRectangle;
        if (String.IsNullOrWhiteSpace(label) || bounds.IsEmpty || !(bounds.Width > 0 && bounds.Height > 0)) return null;
        Require(Plain(label,256), "limit");
        var row = new Row {Element=item, Runtime=Runtime(item), AutomationId=info.AutomationId,
            Label=label, Enabled=info.IsEnabled, Bounds=bounds};
        if (type == ControlType.CheckBox) {
            if (!item.TryGetCurrentPattern(TogglePattern.Pattern, out row.Pattern)) return null;
            var state = ((TogglePattern)row.Pattern).Current.ToggleState;
            if (state != ToggleState.On && state != ToggleState.Off) return null;
            row.Role = "check";
            row.Checked = state == ToggleState.On;
        } else if (type == ControlType.Edit) {
            if (!item.TryGetCurrentPattern(ValuePattern.Pattern, out row.Pattern)) return null;
            var value = ((ValuePattern)row.Pattern).Current;
            row.Role = "text";
            row.Enabled = row.Enabled && !value.IsReadOnly;
            row.Value = value.Value;
            Require(row.Value != null && row.Value.Length <= 1024, "limit");
        } else {
            object other;
            if (item.TryGetCurrentPattern(TogglePattern.Pattern, out other) ||
                item.TryGetCurrentPattern(ExpandCollapsePattern.Pattern, out other) ||
                !item.TryGetCurrentPattern(InvokePattern.Pattern, out row.Pattern)) return null;
            row.Role = "button";
        }
        return row;
    }
    // A close glyph, scrollbar arrow or combo's internal edit is not an ordinary
    // action target, even when the child advertises Invoke or Value.
    static bool Excluded(ControlType type) {
        return type == ControlType.TitleBar || type == ControlType.MenuBar || type == ControlType.MenuItem ||
            type == ControlType.ScrollBar || type == ControlType.Slider || type == ControlType.Spinner ||
            type == ControlType.ComboBox || type == ControlType.SplitButton;
    }
    bool Visit(AutomationElement parent, int depth, List<Row> rows, HashSet<string> ids) {
        Require(depth < 48, "limit");
        var walker = TreeWalker.RawViewWalker;
        for (var item = walker.GetFirstChild(parent); item != null; item = walker.GetNextSibling(item)) {
            Require(++visited <= 1024, "limit");
            var info = item.Current;
            var type = info.ControlType;
            if (type == ControlType.Menu || type == ControlType.Window) {
                if (!info.IsOffscreen) return true;
                continue;
            }
            if (info.ProcessId != pid) continue;
            if (Excluded(type) || info.IsPassword) continue;
            var row = Describe(item);
            if (row != null) {
                Require(rows.Count < 128, "limit");
                Require(ids.Add(row.Runtime), "ambiguous");
                rows.Add(row);
            }
            if (Visit(item, depth+1, rows, ids)) return true;
        }
        return false;
    }

    List<Row> Snapshot(out bool panel, out int epoch) {
        var known = new Dictionary<string,Row>();
        lock (gate) {
            epoch = generation;
            if (!retireAll) foreach (Row old in previous)
                if (!removed.Contains(old.Runtime)) known.Add(old.Runtime, old);
            removed.Clear();
            retireAll = false;
        }
        CheckWindow(bound);
        visited = 0;
        var rows = new List<Row>();
        panel = Panel() || Visit(bound.Root, 0, rows, new HashSet<string>()) || Panel();
        if (panel) rows.Clear();
        foreach (Row row in rows) {
            Row old;
            if (known.TryGetValue(row.Runtime, out old) && old.AutomationId == row.AutomationId && old.Label == row.Label &&
                old.Role == row.Role && old.Element.Current.ProcessId == pid && Automation.Compare(old.Element, row.Element))
                row.Token = old.Token;
            else row.Token = Next(ref serial);
        }
        CheckWindow(bound);
        Require(Volatile.Read(ref generation) == epoch, "stale");
        return rows;
    }
    object Read(int id, Window w) {
        if (bound == null) {
            CheckWindow(w);
            Automation.AddStructureChangedEventHandler(w.Root, TreeScope.Subtree, Changed);
            bound = w;
        }
        bool panel;
        var rows = Snapshot(out panel, out observedGeneration);
        previous = rows;
        Require(sequence < Int32.MaxValue, "limit");
        sequence++;
        writable = panel ? 0 : sequence;
        return new {id=id, ok=true, revision=sequence, panel=panel, controls=rows.ConvertAll(r => r.Export())};
    }

    static Row Match(List<Row> before, List<Row> after, string token) {
        Require(before.Count == after.Count, "stale");
        Row target = null;
        for (int i=0; i<after.Count; i++) {
            Require(before[i].SameState(after[i]), "stale");
            if (after[i].Token == token) target = after[i];
        }
        Require(target != null, "stale");
        Require(target.Enabled, "blocked");
        string key = target.Label.Normalize(NormalizationForm.FormKC).Trim();
        foreach (Row row in after) {
            if (row != target && row.Role == target.Role && String.Equals(
                row.Label.Normalize(NormalizationForm.FormKC).Trim(), key, StringComparison.OrdinalIgnoreCase))
                throw new Failure("ambiguous");
        }
        return target;
    }
    static void CheckAction(Row row, string action, bool? desired, string value) {
        if (action == "check") Require(row.Role == "check" && desired.HasValue &&
            row.Checked.HasValue && row.Checked != desired, "blocked");
        else if (action == "press") Require(row.Role == "button", "blocked");
        else if (action == "fill") Require(row.Role == "text" && row.Value == "" &&
            Plain(value,1024), "blocked");
        else throw new Failure("invalid");
    }
    object Write(int id, Dictionary<string,object> input, int permit) {
        Require(bound != null && Number(input,"revision") == permit && permit > 0, "stale");
        string token = Field(input, "ref", 32), action = Field(input,"action",8);
        bool? desired = null;
        string value = null;
        if (action == "check") {
            object arg;
            Require(input.TryGetValue("checked",out arg) && arg is bool, "invalid");
            desired = (bool)arg;
        } else if (action == "fill") value = Field(input,"value",1024);
        else Require(action == "press", "invalid");
        Require(input.Count == (action == "press" ? 7 : 8), "invalid");
        bool panel;
        int epoch;
        var rows = Snapshot(out panel, out epoch);
        Require(!panel, "blocked");
        Require(epoch == observedGeneration, "stale");
        Row target = Match(previous, rows, token);
        // Re-read the exact element after the full walk. Never dispatch by name.
        var parent = TreeWalker.RawViewWalker.GetParent(target.Element);
        for (int i=0; i<48 && parent != null && !Automation.Compare(parent,bound.Root); i++) {
            var type = parent.Current.ControlType;
            Require(parent.Current.ProcessId == pid && type != ControlType.Menu && !Excluded(type) &&
                type != ControlType.Window && !parent.Current.IsPassword, "blocked");
            parent = TreeWalker.RawViewWalker.GetParent(parent);
        }
        Require(parent != null && Automation.Compare(parent,bound.Root), "stale");
        CheckWindow(bound);
        Require(!Panel() && target.Element.Current.ProcessId == pid, "blocked");
        var now = Describe(target.Element);
        Require(now != null, "stale");
        now.Token = target.Token;
        Require(target.SameState(now) && !bound.Closed && Owned(bound.Handle) && Title(bound.Handle) == bound.Title &&
            Volatile.Read(ref generation) == epoch, "stale");
        CheckAction(now, action, desired, value);
        try {
            if (action == "check") ((TogglePattern)now.Pattern).Toggle();
            else if (action == "press") ((InvokePattern)now.Pattern).Invoke();
            else ((ValuePattern)now.Pattern).SetValue(value);
        } catch {
            // A failing provider may already have mutated the app.
            throw new Failure("unknown");
        }
        return new {id=id, ok=true, delivered=true};
    }

    object Handle(int id, Dictionary<string,object> input) {
        int permit = writable;
        writable = 0; // Every request, including an unsuccessful write, consumes the prior lease.
        string op = Field(input,"op",8);
        int requested = Number(input,"pid");
        if (op == "list") {
            Require(input.Count == 3, "invalid");
            return ListWindows(id, requested);
        }
        Window w;
        Require(pid == requested, "stale");
        Require(windows.TryGetValue(Field(input,"window",32), out w) && (bound == null || bound == w), "stale");
        if (op == "read") {
            Require(input.Count == 4, "invalid");
            return Read(id,w);
        }
        Require(op == "write", "invalid");
        return Write(id,input,permit);
    }

    static readonly JavaScriptSerializer Json = new JavaScriptSerializer {MaxJsonLength=1048576, RecursionLimit=8};
    object Reply(string line) {
        int id = 0;
        string error = "unavailable";
        try {
            Require(line.Length <= 16384, "limit");
            var input = Json.Deserialize<Dictionary<string,object>>(line);
            Require(input != null, "invalid");
            id = Number(input,"id");
            return Handle(id,input);
        } catch (Failure failure) { error=failure.Message; }
        catch (UnauthorizedAccessException) { error="permission"; }
        catch (ElementNotAvailableException) { error="stale"; }
        catch (ArgumentException) { error="invalid"; }
        catch (Exception) { }
        writable = 0;
        previous.Clear();
        return new {id=id, ok=false, error=error};
    }

    static void SelfTest() {
        var row = new Row {Token="2", Runtime="fake", Role="check", Label="Grid", Enabled=true, Checked=false};
        var rows = new List<Row> {row};
        CheckAction(Match(rows,rows,"2"), "check", true, null);
        bool noOp = false, stale = false, ambiguous = false, changed = false, overwrite = false;
        try { CheckAction(row, "check", false, null); } catch (Failure f) { noOp=f.Message=="blocked"; }
        try { Match(rows,rows,"3"); } catch (Failure f) { stale=f.Message=="stale"; }
        var altered = new Row {Token="2", Runtime="fake", Role="check", Label="Grid", Enabled=true, Checked=true};
        try { Match(rows,new List<Row>{altered},"2"); } catch (Failure f) { changed=f.Message=="stale"; }
        var edit = new Row {Role="text", Value=""};
        CheckAction(edit, "fill", null, "notes");
        edit.Value = "existing";
        try { CheckAction(edit,"fill",null,"notes"); } catch (Failure f) { overwrite=f.Message=="blocked"; }
        CheckAction(new Row {Role="button"}, "press", null, null);
        rows.Add(new Row {Token="3", Runtime="fake2", Role="check", Label="grid", Enabled=true});
        try { Match(rows,rows,"2"); } catch (Failure f) { ambiguous=f.Message=="ambiguous"; }
        Require(noOp && stale && changed && overwrite && ambiguous, "invalid");
        var worker = new Driver();
        worker.writable = 1;
        var result = Json.Serialize(worker.Reply("{\"id\":1,\"op\":\"write\",\"pid\":1,\"window\":\"1\"}"));
        Require(worker.writable == 0 && result.Contains("\"ok\":false"), "invalid");
        Console.WriteLine("{\"ok\":true,\"platform\":\"win32\"}");
    }
    [MTAThread]
    public static int Main(string[] args) {
        try {
            Console.SetOut(new StreamWriter(Console.OpenStandardOutput(),new UTF8Encoding(false)) {AutoFlush=true});
            if (args.Length == 1 && args[0] == "--self-test") { SelfTest(); return 0; }
            if (args.Length != 0) return 64;
            var worker = new Driver();
            var input = new StreamReader(Console.OpenStandardInput(),new UTF8Encoding(false,true),false);
            string line;
            while ((line=input.ReadLine()) != null) Console.WriteLine(Json.Serialize(worker.Reply(line)));
            return 0;
        } catch { return 1; }
    }
}
