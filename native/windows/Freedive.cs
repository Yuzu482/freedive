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

sealed class Desk:Form {
    public class View {public string phase,message,app,title,scope,task,question,detail;}
    View view;
    readonly Label target=new Label {AutoEllipsis=true,UseMnemonic=false};
    readonly TextBox detail=new TextBox {Multiline=true,ReadOnly=true,ScrollBars=ScrollBars.Vertical};
    readonly TextBox goal=new TextBox {MaxLength=800};
    readonly CheckBox act=new CheckBox {Text="逐步确认"};
    readonly Button run=new Button {Text="开始"},stop=new Button {Text="停止"},
        allow=new Button {Text="仅允许一次"},deny=new Button {Text="拒绝"},hide=new Button {Text="收起"};
    bool pending,closing;

    public Desk(){
        Text="Freedive · Windows";
        Font=new Font("Microsoft YaHei UI",10);
        AutoScaleMode=AutoScaleMode.Dpi;
        ClientSize=new Size(570,338);
        FormBorderStyle=FormBorderStyle.FixedDialog;
        StartPosition=FormStartPosition.CenterScreen;
        MaximizeBox=MinimizeBox=false;
        TopMost=true;KeyPreview=true;
        target.SetBounds(16,12,536,28);
        detail.SetBounds(16,46,536,150);
        goal.SetBounds(16,210,536,32);
        act.SetBounds(16,245,118,32);
        var warning=new Label {Text="默认只读。任务和控件摘要会发送给模型。"};
        warning.SetBounds(146,250,410,28);
        Controls.AddRange(new Control[]{target,detail,goal,act,warning});
        int x=16;
        foreach(var button in new[]{run,stop,deny,allow,hide}){
            button.SetBounds(x,286,100,36);x+=109;Controls.Add(button);
        }
        run.Click+=delegate {
            if(view==null || view.scope==null || String.IsNullOrWhiteSpace(goal.Text))return;
            run.Enabled=false;
            Desktop.Send(new {op="run",scope=view.scope,goal=goal.Text,mode=act.Checked?"act":"read"});
        };
        allow.Click+=delegate {Answer(true);};
        deny.Click+=delegate {Answer(false);};
        stop.Click+=delegate {
            if(view!=null)Desktop.Send(new {op="stop",scope=view.scope,task=view.task});
            allow.Enabled=deny.Enabled=false;
        };
        hide.Click+=delegate {Dismiss();};
        KeyDown+=delegate(object sender,KeyEventArgs e){if(e.KeyCode==Keys.Escape){e.SuppressKeyPress=true;Dismiss();}};
        FormClosed+=delegate {
            closing=true;
            Desktop.UnregisterHotKey(Handle,1);
            Desktop.Send(new {op="quit"});
            Application.ExitThread();
        };
    }
    public void Start(){
        if(!Desktop.RegisterHotKey(Handle,1,0x4003,0x20)){
            Desktop.Send(new {op="conflict"});return;
        }
        Desktop.Send(new {op="ready"});
        var reader=new Thread(new ThreadStart(delegate {
            try {
                string line;
                while((line=Console.ReadLine())!=null){
                    var v=new JavaScriptSerializer().Deserialize<View>(line);
                    BeginInvoke(new Action<View>(UpdateView),v);
                }
            } catch {} finally {if(!closing)Environment.Exit(1);}
        }));
        reader.IsBackground=true;reader.Start();
        Application.Run();
    }
    protected override void WndProc(ref Message m){
        if(m.Msg==0x312 && m.WParam.ToInt32()==1){
            if(Visible || pending)Dismiss();
            else {
                pending=true;
                Desktop.Send(new {op="wake",hwnd=Desktop.GetForegroundWindow().ToInt64()});
            }
            return;
        }
        base.WndProc(ref m);
    }
    void Dismiss(){
        pending=false;view=null;act.Checked=false;goal.Clear();detail.Clear();Hide();
        Desktop.Send(new {op="hide"});
    }
    void Answer(bool yes){
        if(view==null || view.phase!="approval" || view.question==null)return;
        allow.Enabled=deny.Enabled=false;
        Desktop.Send(new {op="answer",scope=view.scope,task=view.task,question=view.question,allow=yes});
    }
    void UpdateView(View v){
        if(v.phase=="hidden" || v.phase=="opening" || (!pending&&!Visible))return;
        view=v;
        target.Text=(v.app??"Freedive")+"    "+v.title;
        detail.Text=v.message+(v.detail==null?"":"\r\n\r\n"+v.detail);
        run.Enabled=goal.Enabled=act.Enabled=v.scope!=null &&
            (v.phase=="ready" || v.phase=="result" || v.phase=="error");
        stop.Enabled=v.task!=null && (v.phase=="working" || v.phase=="approval");
        allow.Enabled=deny.Enabled=v.phase=="approval" && v.question!=null;
        if(pending){pending=false;Show();Activate();goal.Focus();}
        if(deny.Enabled)deny.Focus();
        allow.TabStop=allow.Enabled;
    }
}
