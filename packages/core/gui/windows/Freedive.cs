// Windows x64, .NET Framework C# 5. No dependency on NEXT or its UIA helper.
// The UI speaks JSONL to the standalone host. Only that host owns the driver.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows;
using System.Windows.Automation;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Interop;
using System.Windows.Media;
using System.Windows.Threading;

sealed class Host : IDisposable {
    public sealed class Item {
        public string window { get; set; }
        public string title { get; set; }
    }
    public sealed class Event {
        public string type { get; set; }
        public string status { get; set; }
        public string message { get; set; }
        public int pid { get; set; }
        public Item[] windows { get; set; }
        public string window { get; set; }
        public string title { get; set; }
        public bool practice { get; set; }
        public string goal { get; set; }
        public string continuation { get; set; }
        public string nextGoal { get; set; }
        public string kind { get; set; }
        public bool canCorrect { get; set; }
        public string id { get; set; }
        public string detail { get; set; }
        public int step { get; set; }
        public int dispatched { get; set; }
        public int receipts { get; set; }
        public int verified { get; set; }
    }

    readonly Process process;
    readonly StreamWriter input;
    readonly JavaScriptSerializer json=new JavaScriptSerializer();
    static readonly UTF8Encoding Utf8=new UTF8Encoding(false,true);
    internal Host(){
        string resources=Path.Combine(AppDomain.CurrentDomain.BaseDirectory,"Resources");
        string node=File.ReadAllText(Path.Combine(resources,"node-path.txt"),Utf8).Trim();
        if(node=="node.exe")node=Path.Combine(resources,node);
        if(!Path.IsPathRooted(node)||Path.GetFullPath(node)!=node||
           !String.Equals(Path.GetFileName(node),"node.exe",StringComparison.OrdinalIgnoreCase)||
           !File.Exists(node))throw new IOException();
        string script=Path.Combine(resources,"gui","host.mjs");
        string driver=Path.Combine(resources,"FreediveDriver.exe");
        if(!File.Exists(script)||!File.Exists(driver))throw new IOException();
        var info=new ProcessStartInfo(node,"\""+script+"\" --driver \""+driver+"\""){
            WorkingDirectory=resources,UseShellExecute=false,CreateNoWindow=true,
            RedirectStandardInput=true,RedirectStandardOutput=true,RedirectStandardError=true,
            StandardOutputEncoding=Utf8
        };
        // Never inherit NODE_OPTIONS, NODE_PATH or provider credentials.
        info.EnvironmentVariables.Clear();
        foreach(string name in new[]{"SystemRoot","WINDIR","TEMP","TMP","USERPROFILE","LOCALAPPDATA",
                                     "APPDATA","ProgramData","HOMEDRIVE","HOMEPATH"}){
            string value=Environment.GetEnvironmentVariable(name);
            if(value!=null)info.EnvironmentVariables[name]=value;
        }
        process=Process.Start(info);
        process.ErrorDataReceived+=delegate {};
        process.BeginErrorReadLine();
        // Framework's default StandardInput encoding can be the console code page.
        input=new StreamWriter(process.StandardInput.BaseStream,Utf8){AutoFlush=true};
    }
    internal Event Expect(string type){
        var next=process.StandardOutput.ReadLineAsync();
        if(!next.Wait(4000)||next.Result==null)throw new IOException();
        var line=json.Deserialize<Event>(next.Result);
        if(line==null||(type!=null&&line.type!=type))throw new IOException();
        return line;
    }
    internal void Read(PanelWindow panel){
        var thread=new Thread(new ThreadStart(delegate {
            var parser=new JavaScriptSerializer();
            try {
                string line;
                while((line=process.StandardOutput.ReadLine())!=null){
                    if(line.Length>131072)break;
                    var item=parser.Deserialize<Event>(line);
                    if(item==null)break;
                    panel.Dispatcher.Invoke(new Action<Event>(panel.Receive),item);
                }
            } catch(Exception) {
                // Never echo malformed messages, window names or child stderr.
            } finally {
                // EOF on either side also revokes the grant held by the child.
                CloseInput();
                try {
                    if(!panel.Dispatcher.HasShutdownStarted)
                        panel.Dispatcher.BeginInvoke(new Action(panel.Disconnected));
                } catch(InvalidOperationException){}
            }
        }));
        thread.IsBackground=true;
        thread.Start();
    }
    internal void Send(object message){
        string line=json.Serialize(message);
        lock(input)input.WriteLine(line);
    }
    void CloseInput(){
        try {lock(input)input.Close();}catch(IOException){}
    }
    public void Dispose(){
        CloseInput();
        try {if(!process.WaitForExit(3000))process.Kill();}
        catch(InvalidOperationException){}
        finally {process.Dispose();}
    }
}

sealed class ModelSlot {
    static readonly string[] Providers={"","ollama","deepseek","openai","anthropic","compatible"};
    readonly StackPanel row=DeskStyle.ModelRow();
    readonly ComboBox provider;
    readonly TextBox model,endpoint;
    readonly PasswordBox secret;
    readonly string label;
    T Find<T>(string name) where T:FrameworkElement{return (T)row.FindName(name);}
    internal ModelSlot(StackPanel container,string title,string local,Action update){
        container.Children.Add(row);
        label=title;
        Find<TextBlock>("Slot").Text=title;
        provider=Find<ComboBox>("Provider");
        model=Find<TextBox>("Model");
        endpoint=Find<TextBox>("Endpoint");
        secret=Find<PasswordBox>("Key");
        AutomationProperties.SetName(provider,title+"服务");
        AutomationProperties.SetName(model,title+"模型名称");
        AutomationProperties.SetName(endpoint,title+"兼容服务地址");
        AutomationProperties.SetName(secret,title+" API Key");
        provider.ItemsSource=new[]{local,"Ollama","DeepSeek","OpenAI","Anthropic","兼容服务"};
        provider.SelectedIndex=0;
        provider.SelectionChanged+=delegate {
            secret.Clear();endpoint.Clear();model.Clear();Update();update();
        };
        endpoint.TextChanged+=delegate {secret.Clear();Update();update();};
        model.TextChanged+=delegate {Update();};
        secret.PasswordChanged+=delegate {Update();};
        Update();
    }
    void Update(){
        bool active=provider.SelectedIndex>0;
        bool custom=provider.SelectedIndex==5;
        model.IsEnabled=active;
        secret.IsEnabled=active;
        Find<Grid>("Address").Visibility=custom?Visibility.Visible:Visibility.Collapsed;
        Find<TextBlock>("ModelHint").Visibility=active&&model.Text.Length==0?Visibility.Visible:Visibility.Collapsed;
        Find<TextBlock>("KeyHint").Text=custom||provider.SelectedIndex==1?"API Key（选填）":"API Key";
        using(var password=secret.SecurePassword){
            Find<TextBlock>("KeyHint").Visibility=secret.IsEnabled&&password.Length==0?
                Visibility.Visible:Visibility.Collapsed;
        }
        Find<TextBlock>("AddressHint").Visibility=endpoint.Text.Length==0?Visibility.Visible:Visibility.Collapsed;
    }
    internal void Clear(){
        secret.Clear();model.Clear();endpoint.Clear();
        provider.SelectedIndex=0;
    }
    internal bool Active {get{return provider.SelectedIndex>0;}}
    internal string Summary {
        get {
            Uri uri;
            if(provider.SelectedIndex==5&&Uri.TryCreate(endpoint.Text,UriKind.Absolute,out uri)&&
               uri.UserInfo==""&&uri.Host!=""&&(uri.Scheme=="https"||uri.Scheme=="http"))
                return label+" "+uri.GetLeftPart(UriPartial.Authority);
            return label+" "+provider.SelectedItem;
        }
    }
    internal object Configuration(){
        if(!Active)return null;
        string source=Providers[provider.SelectedIndex];
        string name=model.Text,address=endpoint.Text;
        if(name.Length==0||name.Length>256||name.Trim()!=name)
            throw new ArgumentException("请填写有效的"+label+"模型名称。");
        var result=new Dictionary<string,string>{{"provider",source},{"model",name}};
        if(source=="compatible"){
            Uri uri;
            if(address.Trim()!=address||Encoding.UTF8.GetByteCount(address)>2048||
               !Uri.TryCreate(address,UriKind.Absolute,out uri)||uri.Host==""||uri.UserInfo!=""||
               uri.Query!=""||uri.Fragment!=""||address.Contains("\\")||
               !(uri.Scheme=="https"||(uri.Scheme=="http"&&uri.IsLoopback)))
                throw new ArgumentException("请使用受信任的 HTTPS 服务或本机回环地址，地址内不要放置密钥。");
            result.Add("baseURL",address);
        }
        string key=secret.Password;
        foreach(char c in key)if(c<33||c>126)throw new ArgumentException("请核对 API 密钥，避免空格或换行。");
        if(source!="compatible"&&source!="ollama"&&key.Length==0)
            throw new ArgumentException("请填写"+label+"服务的 API Key。");
        if(key.Length!=0)result.Add("apiKey",key);
        return result;
    }
    internal void TestIsolation(){
        if(Active||Configuration()!=null)throw new InvalidOperationException("defaults");
        provider.SelectedIndex=5;
        endpoint.Text="http://127.0.0.1:11434/v1";
        model.Text="offline";
        secret.Password="fixture";
        endpoint.Text="https://example.invalid/v1";
        if(((Dictionary<string,string>)Configuration()).ContainsKey("apiKey"))
            throw new InvalidOperationException("address");
        secret.Password="fixture";
        provider.SelectedIndex=1;
        model.Text="offline";
        var config=(Dictionary<string,string>)Configuration();
        if(config.ContainsKey("apiKey")||config.ContainsKey("baseURL"))
            throw new InvalidOperationException("provider");
    }
}

// Enumerate visible top-level process identities, never titles or UIA data.
// A process restart invalidates its entry even if its PID has been recycled.
sealed class AppItem {
    delegate bool Visit(IntPtr h,IntPtr data);
    [DllImport("user32.dll")]static extern bool EnumWindows(Visit visit,IntPtr data);
    [DllImport("user32.dll")]static extern bool IsWindowVisible(IntPtr h);
    [DllImport("user32.dll")]static extern bool IsIconic(IntPtr h);
    [DllImport("user32.dll")]static extern IntPtr GetWindow(IntPtr h,uint command);
    [DllImport("user32.dll")]static extern uint GetWindowThreadProcessId(IntPtr h,out int pid);
    internal readonly int Pid;
    readonly string name;
    internal readonly DateTime Started;
    internal AppItem(int pid,string text,DateTime start){Pid=pid;name=text;Started=start;}
    public override string ToString(){return name+"   ·   PID "+Pid;}
    static AppItem Resolve(int pid){
        try {
            using(var p=Process.GetProcessById(pid))
                return new AppItem(pid,p.ProcessName,p.StartTime.ToUniversalTime());
        } catch(ArgumentException){}catch(InvalidOperationException){}catch(System.ComponentModel.Win32Exception){}
        return null;
    }
    internal bool Current(){
        var fresh=Resolve(Pid);
        return fresh!=null&&name==fresh.name&&Started==fresh.Started;
    }
    internal static List<AppItem> Discover(){
        var apps=new List<AppItem>();
        var seen=new HashSet<int>();
        using(var current=Process.GetCurrentProcess())seen.Add(current.Id);
        EnumWindows(delegate(IntPtr h,IntPtr data){
            int pid;
            if(IsWindowVisible(h)&&!IsIconic(h)&&GetWindow(h,4)==IntPtr.Zero&&
               GetWindowThreadProcessId(h,out pid)!=0&&pid>0&&seen.Add(pid)){
                var item=Resolve(pid);
                if(item!=null)apps.Add(item);
            }
            return true;
        },IntPtr.Zero);
        apps.Sort((a,b)=>StringComparer.CurrentCultureIgnoreCase.Compare(a.name,b.name));
        return apps;
    }
}

sealed class PanelWindow : Window {
    [DllImport("user32.dll")]static extern bool RegisterHotKey(IntPtr h,int id,uint modifiers,uint key);
    [DllImport("user32.dll")]static extern bool UnregisterHotKey(IntPtr h,int id);
    enum Phase {Starting,Pick,Listing,Binding,Ready,Running,Stopping,Releasing,Offline}
    const string StartHint="选择应用后，可单独授权读取它的窗口标题。离线练习不访问桌面或模型。";
    const string Consent="授权后可读取此窗口的控件与普通输入框内容。请避开敏感窗口，每次写入都需确认。";
    readonly Action<object> send;
    readonly Glass surface=new Glass();
    readonly StackPanel face=DeskStyle.Create();
    readonly ComboBox apps,windows,planning;
    readonly TextBox goal;
    readonly Button run,allow,deny,correct,stop;
    readonly ModelSlot model,reviewer;
    readonly HashSet<string> questions=new HashSet<string>();
    HwndSource source;
    Phase phase=Phase.Starting;
    Host.Item[] catalog;
    Host.Event target,approval;
    AppItem requested;
    string requestedWindow,detail="正在连接本地宿主…";
    string continuation;
    bool continuationPractice,joining;
    bool practice,editing,registered,closing,transparent,motion;

    T Find<T>(string name) where T:FrameworkElement{return (T)face.FindName(name);}
    void Display(string name,bool visible){
        Find<FrameworkElement>(name).Visibility=visible?Visibility.Visible:Visibility.Collapsed;
    }
    void Text(string name,string value){Find<TextBlock>(name).Text=value??"";}
    Button Control(string name){return Find<Button>(name);}
    AppItem Selected {get{return apps.SelectedItem as AppItem;}}
    bool Working {get{return phase==Phase.Running||phase==Phase.Listing||phase==Phase.Binding;}}
    bool CanCorrect {get{return phase==Phase.Running&&approval!=null&&approval.kind=="action"&&approval.canCorrect;}}
    bool Ready {get{return phase==Phase.Ready&&target!=null;}}
    bool PendingStage {get{return phase==Phase.Pick&&(continuation!=null||joining);}}

    internal PanelWindow(Action<object> output,bool backdrop){
        send=output;
        Title="Freedive";
        WindowStyle=WindowStyle.None;
        AllowsTransparency=!backdrop;
        ResizeMode=ResizeMode.NoResize;
        Topmost=true;
        Background=Brushes.Transparent;
        WindowStartupLocation=WindowStartupLocation.CenterScreen;
        SizeToContent=SizeToContent.Height;
        Width=Math.Min(624,SystemParameters.WorkArea.Width);
        Content=surface;
        var viewport=new ScrollViewer {Content=face,Focusable=false,VerticalScrollBarVisibility=ScrollBarVisibility.Auto,
            MaxHeight=Math.Max(160,SystemParameters.WorkArea.Height-36),Margin=new Thickness(7)};
        face.Margin=new Thickness(15,7,11,9);
        surface.Children.Add(viewport);
        apps=Find<ComboBox>("Apps");
        windows=Find<ComboBox>("Windows");
        goal=Find<TextBox>("Goal");
        run=Control("Run");stop=Control("Stop");allow=Control("Allow");deny=Control("Deny");
        correct=Control("Correct");
        planning=Find<ComboBox>("Planning");
        planning.ItemsSource=new[]{"关闭","串行对照","并行（实验）"};
        planning.SelectedIndex=0;
        planning.IsEnabled=false;
        model=new ModelSlot(Find<StackPanel>("Slots"),"执行","本地解析",delegate {
            planning.SelectedIndex=0;
            planning.IsEnabled=model.Active;
            Routes();
        });
        reviewer=new ModelSlot(Find<StackPanel>("Slots"),"复核","不启用",Routes);
        planning.SelectionChanged+=delegate {Routes();};
        apps.Items.Add("选择应用");
        apps.SelectedIndex=0;
        apps.DropDownOpened+=delegate {if(apps.Items.Count<2)Discover();};
        apps.SelectionChanged+=delegate {
            if(catalog!=null)Release();
            else Render();
        };
        windows.SelectionChanged+=delegate {
            windows.ToolTip=windows.SelectedItem;
            Control("Bind").IsEnabled=phase==Phase.Pick&&windows.SelectedIndex>0;
        };
        Control("Refresh").Click+=delegate {if(catalog!=null)Release();Discover();};
        Control("Practice").Click+=delegate {Practice();};
        Control("List").Click+=delegate {ListWindows();};
        Control("Bind").Click+=delegate {Bind();};
        Control("Configure").Click+=delegate {editing=!editing;Render();};
        Control("ClearModels").Click+=delegate {model.Clear();reviewer.Clear();Routes();};
        Control("Release").Click+=delegate {Release();};
        Control("Fold").Click+=delegate {Fold();};
        Control("Quit").Click+=delegate {Close();};
        run.Click+=delegate {Submit();};
        stop.Click+=delegate {Stop();};
        allow.Click+=delegate {Decide(true);};
        allow.PreviewMouseDown+=delegate(object sender,MouseButtonEventArgs e){
            if(e.ClickCount>1)e.Handled=true;
        };
        deny.Click+=delegate {Decide(false);};
        correct.Click+=delegate {Decide(false,true);};
        correct.PreviewMouseDown+=delegate(object sender,MouseButtonEventArgs e){
            if(e.ClickCount>1)e.Handled=true;
        };
        goal.TextChanged+=delegate {Input();};
        goal.KeyDown+=delegate(object sender,KeyEventArgs e){
            if(e.Key==Key.Enter&&!e.IsRepeat){e.Handled=true;Submit();}
        };
        PreviewKeyDown+=delegate(object sender,KeyEventArgs e){
            if(e.Key==Key.Escape){e.Handled=true;Fold();}
            // A delayed Enter from the task field must not authorize a write.
            if(approval!=null&&e.Key==Key.Enter)e.Handled=true;
        };
        Find<DockPanel>("Header").MouseLeftButtonDown+=delegate(object sender,MouseButtonEventArgs e){
            if(e.LeftButton==MouseButtonState.Pressed&&(e.OriginalSource==sender||
               e.OriginalSource==Find<FrameworkElement>("Tail")||e.OriginalSource==Find<TextBlock>("Status")))DragMove();
        };
        SourceInitialized+=delegate {
            var hwnd=new WindowInteropHelper(this).Handle;
            source=HwndSource.FromHwnd(hwnd);
            source.AddHook(Message);
            registered=RegisterHotKey(hwnd,1,0x4007,0x46); // Ctrl + Alt + Shift + F, no repeats
            Text("Shortcut",registered?"Ctrl + Alt + Shift + F  唤起或收起     ·     Esc  停止并收起":
                "Ctrl + Alt + Shift + F 被占用。收起后可从任务栏恢复。");
            Preferences();
        };
        Activated+=delegate {Paint();};
        Deactivated+=delegate {Paint();};
        IsVisibleChanged+=delegate {if(!IsVisible&&PendingStage)Release();Paint();};
        StateChanged+=delegate {if(WindowState==WindowState.Minimized)Release();Paint();};
        SizeChanged+=delegate {if(!AllowsTransparency&&source!=null)Glass.Round(source);};
        Closing+=delegate {
            if(closing)return;
            closing=true;
            model.Clear();reviewer.Clear();
            if(registered)UnregisterHotKey(source.Handle,1);
            if(phase!=Phase.Offline){
                Release();
                Send(new {type="quit"});
            }
        };
        Render();
    }

    void Paint(){
        surface.Adapt(IsActive,transparent,motion,Working&&approval==null,
            IsVisible&&WindowState!=WindowState.Minimized);
    }
    void Preferences(){
        transparent=Glass.Transparency();
        motion=SystemParameters.ClientAreaAnimation;
        if(!AllowsTransparency)surface.SetBackdrop(source,transparent);
        Paint();
    }
    IntPtr Message(IntPtr h,int message,IntPtr w,IntPtr l,ref bool handled){
        if(message==0x312&&registered&&w.ToInt32()==1){
            handled=true;
            if(IsVisible&&WindowState!=WindowState.Minimized)Fold();
            else {
                WindowState=WindowState.Normal;
                Show();Activate();
                apps.Focus();
            }
        } else if(message==0x31E||message==0x1A||message==0x31A||message==0x2E0){
            Dispatcher.BeginInvoke(new Action(delegate {
                if(closing)return;
                Preferences();
                if(!AllowsTransparency)Glass.Round(source);
            }));
        }
        return IntPtr.Zero;
    }
    void Fold(){
        Release();
        if(registered)Hide();
        else WindowState=WindowState.Minimized;
    }
    void Send(object message){
        try {send(message);}
        catch(IOException){Disconnected();}
        catch(ObjectDisposedException){Disconnected();}
    }
    void Discover(){
        int pid=Selected==null?0:Selected.Pid;
        apps.Items.Clear();apps.Items.Add("选择应用");
        int index=0;
        foreach(var item in AppItem.Discover()){
            int added=apps.Items.Add(item);
            if(item.Pid==pid)index=added;
        }
        apps.SelectedIndex=index;
        if(phase==Phase.Pick&&!PendingStage){
            detail=apps.Items.Count>1?StartHint:"没有可用应用。请打开一个普通窗口后刷新。";
            Render();
        }
    }
    void ClearCatalog(){
        catalog=null;
        windows.Items.Clear();
        windows.ToolTip=null;
        requested=null;requestedWindow=null;
    }
    void DismissQuestion(){
        approval=null;
        allow.IsEnabled=deny.IsEnabled=correct.IsEnabled=false;
        if(allow.IsMouseCaptured)allow.ReleaseMouseCapture();
        if(deny.IsMouseCaptured)deny.ReleaseMouseCapture();
        if(correct.IsMouseCaptured)correct.ReleaseMouseCapture();
    }
    void Reset(){
        continuation=null;continuationPractice=joining=false;
        DismissQuestion();ClearCatalog();
        target=null;practice=editing=false;
        goal.Clear();goal.IsUndoEnabled=false;goal.IsUndoEnabled=true;
    }
    void Release(){
        if(phase==Phase.Offline||phase==Phase.Releasing)return;
        bool stopFirst=phase==Phase.Running;
        phase=Phase.Releasing;
        Reset();detail="正在撤销窗口授权…";Render();
        if(stopFirst)Send(new {type="stop"});
        Send(new {type="release"});
    }
    void Stop(){
        if(PendingStage){Release();return;}
        if(!Working)return;
        if(phase!=Phase.Running){Release();return;}
        DismissQuestion();
        phase=Phase.Stopping;detail="正在停止，请核对已派发的操作。";Render();
        Send(new {type="stop"});
    }
    // The opaque token carries progress only. It is consumed on the next
    // catalog request, never attached to a bind, decision or submit.
    string TakeContinuation(bool simulated){
        string token=continuationPractice==simulated?continuation:null;
        continuation=null;continuationPractice=false;
        joining=token!=null;
        return token;
    }
    void Practice(){
        if(phase!=Phase.Pick)return;
        ClearCatalog();
        string token=TakeContinuation(true);
        editing=false;practice=true;phase=Phase.Binding;
        detail="正在准备离线练习…";Render();
        if(token==null)Send(new {type="practice"});
        else Send(new {type="practice",continuation=token});
    }
    void ListWindows(){
        if(phase!=Phase.Pick||Selected==null)return;
        if(!Selected.Current()){Discover();detail="应用已重启或退出，请重新选择。";Render();return;}
        ClearCatalog();
        string token=TakeContinuation(false);
        requested=Selected;practice=false;phase=Phase.Listing;
        detail="正在读取所选应用的窗口标题…";Render();
        string instance=requested.Started.Ticks.ToString(System.Globalization.CultureInfo.InvariantCulture);
        if(token==null)Send(new {type="list",pid=requested.Pid,instance=instance});
        else Send(new {type="list",pid=requested.Pid,continuation=token,instance=instance});
    }
    void Bind(){
        int index=windows.SelectedIndex-1;
        if(phase!=Phase.Pick||catalog==null||requested==null||requested!=Selected||
           index<0||index>=catalog.Length)return;
        if(!requested.Current()){Release();return;}
        requestedWindow=catalog[index].window;
        phase=Phase.Binding;detail="正在核对所选窗口…";Render();
        Send(new {type="bind",pid=requested.Pid,window=requestedWindow});
    }
    void Submit(){
        if(!Ready||String.IsNullOrWhiteSpace(goal.Text))return;
        object executor=null,check=null;
        string input=goal.Text.Trim();
        bool local=input.StartsWith(":",StringComparison.Ordinal);
        if(!practice&&!local){
            try {executor=model.Configuration();check=reviewer.Configuration();}
            catch(ArgumentException e){editing=true;detail=e.Message;Render();return;}
        }
        questions.Clear();
        editing=false;
        phase=Phase.Running;detail=local?"正在处理本地命令…":"正在准备任务…";
        if(local)goal.Text="";
        Render();
        if(local)Send(new {type="submit",goal=input});
        else if(executor!=null&&planning.SelectedIndex>0)
            Send(new {type="submit",goal=input,model=executor,reviewer=check,
                lookahead=planning.SelectedIndex==2?"overlap":"serial"});
        else Send(new {type="submit",goal=input,model=executor,reviewer=check});
    }
    void Decide(bool yes,bool correction=false){
        if(phase!=Phase.Running||approval==null||!allow.IsEnabled)return;
        if(correction&&(yes||!CanCorrect||!correct.IsEnabled))return;
        string id=approval.id;
        DismissQuestion();
        detail=yes?"正在核对本次操作…":"已拒绝，正在结束任务…";
        Render();
        if(correction)Send(new {type="decision",id=id,allow=false,correction="order"});
        else Send(new {type="decision",id=id,allow=yes});
    }
    internal void Disconnected(){
        if(closing)return;
        phase=Phase.Offline;
        Reset();
        model.Clear();reviewer.Clear();
        detail="本地宿主已断开。请检查可能已派发的操作，退出并重新打开 Freedive。";
        Render();
    }
    internal void Receive(Host.Event item){
        if(closing||phase==Phase.Offline)return;
        if(phase==Phase.Releasing&&item.type!="released")return;
        switch(item.type){
        case "ready":
            if(phase!=Phase.Starting)return;
            phase=Phase.Pick;detail=StartHint;
            break;
        case "windows":
            if(phase!=Phase.Listing||requested==null||requested.Pid!=item.pid||
               requested!=Selected||item.windows==null||item.windows.Length>64){Release();return;}
            catalog=item.windows;
            windows.Items.Add("选择窗口");
            var tokens=new HashSet<string>();
            foreach(var entry in catalog){
                if(entry==null||String.IsNullOrEmpty(entry.window)||!tokens.Add(entry.window)||
                   String.IsNullOrWhiteSpace(entry.title)){
                    Release();return;
                }
                windows.Items.Add(entry.title);
            }
            windows.SelectedIndex=0;
            phase=Phase.Pick;
            detail=catalog.Length==0?"没有可用的普通窗口，请更换应用或刷新。":Consent;
            break;
        case "bound":
            if(phase!=Phase.Binding||item.practice!=practice||item.pid<=0||
               String.IsNullOrEmpty(item.window)||String.IsNullOrWhiteSpace(item.title)){Release();return;}
            if(!practice&&(requested==null||requested!=Selected||item.pid!=requested.Pid||
                item.window!=requestedWindow||catalog==null||windows.SelectedIndex<1||
                item.title!=catalog[windows.SelectedIndex-1].title||!requested.Current())){Release();return;}
            if(item.nextGoal!=null&&(!joining||String.IsNullOrWhiteSpace(item.nextGoal))){Release();return;}
            joining=false;
            target=item;
            ClearCatalog();phase=Phase.Ready;
            goal.Text=item.nextGoal??(practice?item.goal??"":"");
            detail=item.nextGoal!=null?(item.message??"请核对下一段目标，确认后手动提交。"):
                practice?"仅操作练习控件，不访问桌面或模型。可直接试用上面的指令。":
                "已授权读取此窗口，每次写入都需单独确认。";
            if(item.nextGoal==null)detail+=" 输入 :memory on 启用顺序建议。";
            break;
        case "released":
            // A replacement catalog first retires its predecessor. Do not let
            // that event erase a selection already waiting for its own reply.
            if(phase==Phase.Listing||(phase==Phase.Binding&&practice))return;
            if(item.continuation!=null){
                // Ignore a stale handoff while waiting for the release ACK.
                if(phase==Phase.Releasing)return;
                Guid parsed;
                if(phase!=Phase.Running||target==null||approval!=null||
                   !Guid.TryParseExact(item.continuation,"D",out parsed)){
                    Release();return;
                }
                bool previousPractice=practice;
                Reset();
                continuation=item.continuation;
                continuationPractice=previousPractice;
                phase=Phase.Pick;
                detail=item.message??"上一段已核验。请选择下一段的应用与窗口。";
                break;
            }
            phase=Phase.Pick;
            Reset();detail=item.message??StartHint;
            break;
        case "state":
            if(item.status=="stopping"&&phase==Phase.Running){
                DismissQuestion();phase=Phase.Stopping;
            } else if(item.status=="blocked"||item.status=="error"||item.status=="idle"){
                DismissQuestion();phase=target==null?Phase.Pick:Phase.Ready;
                if(target==null){ClearCatalog();practice=joining=false;}
            } else if(phase==Phase.Stopping||approval!=null)return;
            detail=item.message;
            break;
        case "approval":
            if(phase!=Phase.Running||target==null)return;
            if(approval!=null||String.IsNullOrWhiteSpace(item.id)||String.IsNullOrWhiteSpace(item.detail)||
               (item.kind!="action"&&item.kind!="done")||!questions.Add(item.id)){Stop();return;}
            approval=item;
            break;
        case "withdraw":
            if(approval==null||approval.id!=item.id)return;
            DismissQuestion();detail="本次审批已撤回。";
            break;
        case "result":
            DismissQuestion();phase=target==null?Phase.Pick:Phase.Ready;
            detail=item.message;
            break;
        default: return;
        }
        Render();
        if(IsActive){
            if(approval!=null)deny.Focus();
            else if(item.type=="bound")goal.Focus();
        }
    }
    void Input(){
        Display("Hint",goal.Text.Length==0);
        run.IsEnabled=Ready&&!String.IsNullOrWhiteSpace(goal.Text);
    }
    void Routes(){
        bool enabled=Ready&&!practice||phase==Phase.Pick&&(editing||model.Active||reviewer.Active);
        Display("Routes",enabled);
        if(!enabled)return;
        string note=model.Active||reviewer.Active?
            "真实任务会将操作名称与已核验步骤发往所选服务，可能计费。":"不请求模型。";
        string plan=planning.SelectedIndex>0?"    ·    "+planning.SelectedItem:"";
        Text("Routes",model.Summary+"    ·    "+reviewer.Summary+plan+"    ·    "+note);
    }
    string Status(){
        if(approval!=null)return approval.kind=="action"?"确认第 "+approval.step+" 步操作":"确认任务完成";
        switch(phase){
        case Phase.Pick:return PendingStage?"继续任务   ·   选择应用与窗口":"Freedive   ·   选择应用与窗口";
        case Phase.Running:return "执行中   ·   "+target.title;
        case Phase.Stopping:return "正在停止";
        case Phase.Releasing:return "撤销授权";
        case Phase.Offline:return "连接中断";
        default:return "Freedive";
        }
    }
    void Render(){
        bool confirm=approval!=null,canStop=Working||PendingStage;
        Display("Input",Ready);Display("Run",Ready);Display("Status",!Ready);
        Display("Picker",phase==Phase.Pick);
        Display("WindowRow",catalog!=null&&catalog.Length>0);
        Control("List").IsEnabled=phase==Phase.Pick&&Selected!=null;
        Control("Bind").IsEnabled=phase==Phase.Pick&&windows.SelectedIndex>0;
        Display("Context",Ready);
        bool canConfigure=Ready&&!practice||phase==Phase.Pick;
        Display("Configure",canConfigure);
        Control("Configure").Content=editing?"收起设置":"模型设置";
        Display("Models",canConfigure&&editing);
        Display("Actions",canStop);
        Display("Allow",confirm);Display("Deny",confirm);
        Display("Correct",CanCorrect);correct.IsEnabled=CanCorrect;
        allow.Content=confirm&&approval.kind=="done"?"确认结束":"允许这一次";
        allow.IsEnabled=deny.IsEnabled=confirm;
        stop.Content=PendingStage?"取消接续":"停止";
        stop.IsEnabled=canStop;
        string label=target==null?"":(practice?"离线练习":"PID "+target.pid)+"   ·   "+target.title;
        Text("Status",Status());
        Text("Target",label);Find<TextBlock>("Target").ToolTip=label;
        Text("Message",confirm?approval.detail:detail);
        Find<TextBlock>("Message").FontSize=confirm?15:13;
        Text("Review",confirm?"目标窗口  "+label+"\n原指令  "+goal.Text:"");
        Display("Review",confirm);
        Find<ScrollViewer>("Scroll").ScrollToHome();
        Input();Routes();Paint();
    }

    // Exercise a delayed handoff versus cancellation without ever giving
    // this panel a driver, a pipe, a process list or an actual window.
    static void TestHandoff(){
        var commands=new List<Host.Event>();
        var codec=new JavaScriptSerializer();
        var probe=new PanelWindow(delegate(object command){
            commands.Add(codec.Deserialize<Host.Event>(codec.Serialize(command)));
        },false);
        var bound=new Host.Event {type="bound",pid=1,window="w1",title="A",practice=true,goal="勾选网格"};
        probe.Receive(new Host.Event {type="ready"});
        probe.Practice();
        probe.Receive(bound);
        probe.Submit();
        string token=Guid.NewGuid().ToString("D");
        probe.Receive(new Host.Event {type="released",continuation=token});
        if(!probe.PendingStage||!probe.stop.IsEnabled||probe.target!=null||probe.goal.Text!="")
            throw new InvalidOperationException("handoff-reset");
        probe.Practice();
        probe.Receive(new Host.Event {type="bound",pid=2,window="w2",title="B",
            practice=true,goal="勾选网格",nextGoal="勾选标尺",message="下一段"});
        if(commands.Count!=3||commands[2].type!="practice"||commands[2].continuation!=token||
           !probe.Ready||probe.continuation!=null||probe.goal.Text!="勾选标尺"||probe.detail!="下一段")
            throw new InvalidOperationException("handoff-prefill");
        probe.Submit();
        probe.Receive(new Host.Event {type="released",continuation=Guid.NewGuid().ToString("D")});
        probe.Stop();
        probe.Receive(new Host.Event {type="released",continuation=token});
        probe.Receive(new Host.Event {type="released"});
        probe.Practice();
        if(commands.Count!=6||commands[4].type!="release"||commands[5].type!="practice"||
           commands[5].continuation!=null||probe.joining)
            throw new InvalidOperationException("handoff-replay");
    }

    // No native process or host. Check the exact payload rather than only
    // testing the button label, including a late click after withdrawal.
    static void TestOrderFeedback(){
        var codec=new JavaScriptSerializer();
        var sent=new List<Dictionary<string,object>>();
        var probe=new PanelWindow(delegate(object command){
            sent.Add(codec.Deserialize<Dictionary<string,object>>(codec.Serialize(command)));
        },false);
        probe.Receive(new Host.Event {type="ready"});
        probe.Practice();
        probe.Receive(new Host.Event {type="bound",pid=1,window="w1",title="A",practice=true});
        if(!probe.detail.Contains(":memory on"))throw new InvalidOperationException("memory-hint");
        foreach(string text in new[]{":memory on",":memory off",":forget",":forget-all"}){
            probe.goal.Text=text;
            probe.Submit();
            var request=sent[sent.Count-1];
            if(request.Count!=2||(string)request["type"]!="submit"||(string)request["goal"]!=text)
                throw new InvalidOperationException("memory-input");
            probe.Receive(new Host.Event {type="state",status="idle",message="已处理"});
            if(!probe.Ready||probe.goal.Text!=""||probe.Find<TextBlock>("Message").Text!="已处理")
                throw new InvalidOperationException("memory-idle");
        }
        probe.goal.Text="Goals: Check Grid; Check Guides";
        probe.Submit();
        sent.Clear();
        probe.Receive(new Host.Event {type="approval",kind="action",id="old",detail="标尺",canCorrect=true});
        probe.Receive(new Host.Event {type="withdraw",id="old"});
        probe.Decide(false,true);
        probe.Receive(new Host.Event {type="approval",kind="done",id="end",detail="完成",canCorrect=true});
        probe.Decide(false,true);
        if(sent.Count!=0||probe.correct.Visibility!=Visibility.Collapsed||probe.correct.IsEnabled)
            throw new InvalidOperationException("order-stale");
        probe.Receive(new Host.Event {type="withdraw",id="end"});
        probe.Receive(new Host.Event {type="approval",kind="action",id="hint",detail="标尺",canCorrect=true});
        probe.Decide(true,true);
        if(sent.Count!=0||!probe.correct.IsEnabled||probe.correct.Visibility!=Visibility.Visible)
            throw new InvalidOperationException("order-control");
        probe.correct.RaiseEvent(new RoutedEventArgs(Button.ClickEvent));
        probe.Decide(false,true);
        if(sent.Count!=1||sent[0].Count!=4||(string)sent[0]["type"]!="decision"||(string)sent[0]["id"]!="hint"||
           (bool)sent[0]["allow"]||(string)sent[0]["correction"]!="order"||probe.correct.IsEnabled)
            throw new InvalidOperationException("order-reply");
    }

    // Run the shipped pipe against the in-memory practice fixture. No HWND,
    // hotkey registration, process enumeration, model call or driver command.
    internal static void SelfTest(Host host){
        int decisions=0;
        var panel=new PanelWindow(delegate(object command){
            var encoded=new JavaScriptSerializer().Serialize(command);
            if(encoded.Contains("\"type\":\"decision\""))decisions++;
            if(encoded.Contains("offline")||encoded.Contains("fixture")||encoded.Contains("\"lookahead\""))
                throw new InvalidOperationException("practice-model");
            host.Send(command);
        },false);
        panel.Receive(host.Expect("ready"));
        if(panel.apps.Items.Count!=1)throw new InvalidOperationException("enumeration");
        panel.Control("Configure").RaiseEvent(new RoutedEventArgs(Button.ClickEvent));
        if(panel.planning.IsEnabled||panel.planning.SelectedIndex!=0)throw new InvalidOperationException("planning-defaults");
        panel.model.TestIsolation();panel.reviewer.TestIsolation();
        if(!panel.planning.IsEnabled)throw new InvalidOperationException("planning-disabled");
        panel.planning.SelectedIndex=2;
        panel.face.Measure(new Size(600,Double.PositiveInfinity));
        panel.Practice();
        panel.Receive(host.Expect("state"));
        panel.Receive(host.Expect("state"));
        panel.Receive(host.Expect("bound"));
        if(!panel.Ready||!panel.practice||!panel.run.IsEnabled||!panel.goal.Text.Contains("网格"))
            throw new InvalidOperationException("practice");
        panel.Submit();
        panel.Receive(host.Expect("state"));
        panel.Receive(host.Expect("approval"));
        if(!panel.allow.IsEnabled||panel.approval.kind!="action")throw new InvalidOperationException("ask");
        panel.Receive(new Host.Event {type="withdraw",id="obsolete"});
        if(!panel.allow.IsEnabled)throw new InvalidOperationException("stale");
        panel.Decide(false);
        panel.Decide(false);
        panel.Receive(host.Expect("withdraw"));
        var result=host.Expect("result");
        panel.Receive(result);
        if(decisions!=1||result.status!="denied"||result.dispatched!=0||!panel.Ready||panel.allow.IsEnabled)
            throw new InvalidOperationException("deny");
        panel.Submit();
        panel.Receive(host.Expect("state"));
        panel.Receive(host.Expect("approval"));
        panel.Release();
        panel.Decide(false);
        // Stop can race with a withdrawn question and its cancellation reply.
        for(int i=0;i<6&&panel.phase==Phase.Releasing;i++)panel.Receive(host.Expect(null));
        if(panel.phase!=Phase.Pick||panel.approval!=null||panel.target!=null||decisions!=1)
            throw new InvalidOperationException("release");
        panel.Control("ClearModels").RaiseEvent(new RoutedEventArgs(Button.ClickEvent));
        if(panel.model.Active||panel.reviewer.Active||panel.planning.IsEnabled||panel.planning.SelectedIndex!=0)
            throw new InvalidOperationException("clear");
        TestHandoff();
        TestOrderFeedback();
        host.Send(new {type="quit"});
    }

    [STAThread]
    public static int Main(string[] args){
        bool test=args.Length==1&&(args[0]=="--self-test"||args[0]=="--exercise");
        if(args.Length!=0&&!test)return 64;
        try {
            using(var host=new Host()){
                if(test){
                    SelfTest(host);
                    using(var writer=new StreamWriter(Console.OpenStandardOutput(),new UTF8Encoding(false)))
                        writer.WriteLine("{\"ok\":true,\"platform\":\"win32\",\"denied\":true,\"dispatched\":0}");
                    return 0;
                }
                var app=new Application();
                var panel=new PanelWindow(host.Send,Glass.SupportsBackdrop());
                host.Read(panel);
                return app.Run(panel);
            }
        } catch(Exception) {
            if(!test)MessageBox.Show("Freedive 无法启动。请确认应用资源完整，且构建时使用的 Node.js 仍然可用。","Freedive",
                MessageBoxButton.OK,MessageBoxImage.Warning);
            return 1;
        }
    }
}
