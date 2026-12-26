// Built with the .NET Framework compiler shipped with Windows. The panel and
// the read-only UIA witness run in separate processes. NEXT owns all writes.
using System;
using System.Diagnostics;
using System.Drawing;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows.Automation;
using System.Windows.Forms;

static class Desktop {
    [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out int pid);
    [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
    [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
    [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowText(IntPtr h,StringBuilder s,int n);
    [DllImport("user32.dll")] public static extern bool RegisterHotKey(IntPtr h,int id,uint mods,uint key);
    [DllImport("user32.dll")] public static extern bool UnregisterHotKey(IntPtr h,int id);
    static readonly object gate=new object();
    public static void Send(object data){
        lock(gate) Console.WriteLine(new JavaScriptSerializer().Serialize(data));
    }
    public static int Owner(IntPtr h){
        int id;
        return GetWindowThreadProcessId(h,out id)==0 ? 0 : id;
    }
    public static string Title(IntPtr h){
        var value=new StringBuilder(512);
        GetWindowText(h,value,value.Capacity);
        return value.ToString();
    }
    [STAThread]
    public static int Main(string[] args){
        try {
            Console.SetOut(new System.IO.StreamWriter(Console.OpenStandardOutput(),new UTF8Encoding(false)){AutoFlush=true});
            Console.SetIn(new System.IO.StreamReader(Console.OpenStandardInput(),new UTF8Encoding(false)));
            if(args.Length==1 && args[0]=="--panel-version"){Console.WriteLine("freedive-panel-v1");return 0;}
            if(args.Length==1 && args[0]=="--permission"){
                Console.WriteLine(Environment.UserInteractive && GetForegroundWindow()!=IntPtr.Zero?"ready":"locked");
                return 0;
            }
            if(args.Length==4 && args[0]=="--watch"){
                var thread=new Thread(new ThreadStart(delegate {
                    try {new Witness().Run(int.Parse(args[1]),new IntPtr(long.Parse(args[2])),int.Parse(args[3]));}
                    catch {Environment.Exit(1);}
                }));
                thread.SetApartmentState(ApartmentState.MTA);
                thread.Start();thread.Join();return 0;
            }
            if(args.Length==2 && args[0]=="--practice-window"){
                if(Console.ReadLine()!="show")return 1;
                Application.EnableVisualStyles();
                var demo=new Form {Text="显示选项",ClientSize=new Size(420,210),StartPosition=FormStartPosition.CenterScreen};
                demo.Controls.Add(new Label {Text="按 Ctrl + Alt + 空格唤醒 Freedive",Left=24,Top=18,Width=370});
                demo.Controls.Add(new CheckBox {Text="网格",AccessibleName="网格",Left=24,Top=60});
                demo.Controls.Add(new CheckBox {Text="标尺",AccessibleName="标尺",Left=160,Top=60});
                demo.Controls.Add(new TextBox {AccessibleName="标题",Left=24,Top=104,Width=348});
                var expand=new Button {Text="展开",AccessibleName="展开",Left=24,Top=150,Height=32};
                expand.Click+=delegate {expand.Text=expand.AccessibleName="收起";};
                demo.Controls.Add(expand);
                demo.Shown+=delegate {
                    var exit=new Thread(new ThreadStart(delegate {
                        Console.ReadLine();
                        Environment.Exit(0);
                    }));
                    exit.IsBackground=true;exit.Start();
                };
                Application.Run(demo);return 0;
            }
            if(args.Length!=2 || args[0]!="--assistant" || args[1]!="Control+Alt+Space")return 64;
            Application.EnableVisualStyles();
            new Desk().Start();
            return 0;
        } catch {return 1;}
    }
}

sealed class Witness {
    public class ControlQuery {
        public string id,role,label,layer;
        public bool? @checked;
    }
    public class Request {
        public int id;
        public string op;
        public bool verify;
        public ControlQuery control;
    }
    AutomationElement root,prior;
    string priorId,title;
    int panel,pid;
    IntPtr hwnd;
    Process app;
    bool Current(){
        var front=Desktop.GetForegroundWindow();
        return (front==hwnd || Desktop.Owner(front)==panel) && !app.HasExited &&
            Desktop.Owner(hwnd)==pid && Desktop.IsWindowVisible(hwnd) && !Desktop.IsIconic(hwnd) &&
            Desktop.Title(hwnd)==title;
    }
    bool Probe(ControlQuery q,bool verify){
        if(q==null || String.IsNullOrEmpty(q.id) || String.IsNullOrWhiteSpace(q.label) || q.layer!=null)return false;
        var matches=root.FindAll(TreeScope.Descendants,new PropertyCondition(AutomationElement.NameProperty,q.label));
        if(matches.Count!=1)return false;
        var row=matches[0];
        var info=row.Current;
        if(info.ProcessId!=pid || !info.IsEnabled || info.IsOffscreen || info.IsPassword ||
            info.BoundingRectangle.IsEmpty || info.BoundingRectangle.Width<=0 || info.BoundingRectangle.Height<=0)return false;
        if(verify && (prior==null || priorId!=q.id || !Automation.Compare(prior,row) ||
            prior.Cached.BoundingRectangle!=info.BoundingRectangle))return false;
        // Never authorize a sibling dialog, menu, or embedded subwindow.
        var ancestor=TreeWalker.RawViewWalker.GetParent(row);
        for(int i=0;i<64 && ancestor!=null && !Automation.Compare(root,ancestor);i++){
            var role=ancestor.Current.ControlType;
            if(role==ControlType.Window || role==ControlType.Menu || role==ControlType.MenuBar)return false;
            ancestor=TreeWalker.RawViewWalker.GetParent(ancestor);
        }
        if(ancestor==null || !Automation.Compare(root,ancestor))return false;
        object pattern;
        if(q.role=="AXCheckBox" && info.ControlType==ControlType.CheckBox && q.@checked.HasValue &&
           row.TryGetCurrentPattern(TogglePattern.Pattern,out pattern)){
            var state=((TogglePattern)pattern).Current.ToggleState;
            if(state!=(q.@checked.Value?ToggleState.On:ToggleState.Off))return false;
        } else if(q.role=="AXTextField" && info.ControlType==ControlType.Edit &&
                  row.TryGetCurrentPattern(ValuePattern.Pattern,out pattern)){
            var value=((ValuePattern)pattern).Current;
            if(value.IsReadOnly || value.Value!="")return false;
        } else if(!(q.role=="AXButton" && info.ControlType==ControlType.Button &&
                    row.TryGetCurrentPattern(InvokePattern.Pattern,out pattern)))return false;
        if(verify){prior=null;priorId=null;}
        else {
            var cache=new CacheRequest();
            cache.Add(AutomationElement.BoundingRectangleProperty);
            prior=row.GetUpdatedCache(cache);priorId=q.id;
        }
        return true;
    }
    public void Run(int panelId,IntPtr window,int practice){
        panel=panelId;hwnd=window;
        if(hwnd==IntPtr.Zero || Desktop.GetForegroundWindow()!=hwnd)return;
        pid=Desktop.Owner(hwnd);
        if(pid<=0 || pid==panel || (practice!=0 && pid!=practice))return;
        app=Process.GetProcessById(pid);
        title=Desktop.Title(hwnd);
        if(!Current() || String.IsNullOrWhiteSpace(title))return;
        root=AutomationElement.FromHandle(hwnd);
        if(root.Current.ProcessId!=pid)return;
        using(var timer=new System.Threading.Timer(delegate {
            try {if(!Current())Environment.Exit(1);} catch {Environment.Exit(1);}
        },null,80,80)){
            Automation.AddStructureChangedEventHandler(root,TreeScope.Subtree,delegate {Desktop.Send(new {changed=true});});
            Automation.AddAutomationPropertyChangedEventHandler(root,TreeScope.Subtree,delegate {Desktop.Send(new {changed=true});},
                AutomationElement.NameProperty,AutomationElement.IsEnabledProperty,AutomationElement.BoundingRectangleProperty,
                TogglePattern.ToggleStateProperty,ValuePattern.ValueProperty,AutomationElement.IsOffscreenProperty);
            if(!Current())return;
            Desktop.Send(new {pid,window_id=hwnd.ToInt64(),title,name=app.ProcessName,bundle=app.ProcessName+".exe"});
            string line;
            while((line=Console.ReadLine())!=null && line.Length<=4096 && Current()){
                var r=new JavaScriptSerializer().Deserialize<Request>(line);
                bool ok=(r.op=="confirm" || (r.op=="probe" && Probe(r.control,r.verify))) && Current()
                    && Automation.Compare(root,AutomationElement.FromHandle(hwnd));
                Desktop.Send(new {id=r.id,ok});
                if(!ok)return;
            }
        }
    }
}
