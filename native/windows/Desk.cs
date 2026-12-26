using System;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Interop;
using System.Windows.Media;
using System.Windows.Threading;

sealed class Desk : Window {
    public class View {
        public string phase,message,app,title,scope,task,question,detail;
        public bool practice;
    }
    readonly Action<object> send;
    readonly StackPanel face=DeskStyle.Create();
    internal readonly Glass Surface=new Glass();
    readonly TextBox goal;
    readonly RadioButton act,read;
    readonly Button allow,deny,stop,run,change;
    View view;
    bool pending,registered,editing,submitted,transparent,motion;
    volatile bool closing;
    string answered,original;
    HwndSource source;

    internal T Part<T>(string name) where T:FrameworkElement {return (T)face.FindName(name);}
    void Display(string name,bool show){
        Part<FrameworkElement>(name).Visibility=show?Visibility.Visible:Visibility.Collapsed;
    }
    void Text(string name,string value){Part<TextBlock>(name).Text=value??"";}
    void Move(string name,string to,int index){
        var item=Part<FrameworkElement>(name);
        var parent=Part<Panel>(to);
        if(item.Parent==parent)return;
        ((Panel)item.Parent).Children.Remove(item);
        parent.Children.Insert(index,item);
    }

    public Desk():this(Desktop.Send,Glass.SupportsBackdrop()){}
    internal Desk(Action<object> output,bool backdrop){
        send=output;
        Title="Freedive";
        WindowStyle=WindowStyle.None;
        AllowsTransparency=!backdrop;
        ResizeMode=ResizeMode.NoResize;
        ShowInTaskbar=false;
        Topmost=true;
        Background=Brushes.Transparent;
        SizeToContent=SizeToContent.Height;
        Width=528;
        Content=Surface;
        Surface.Children.Add(face);
        goal=Part<TextBox>("Goal");
        act=Part<RadioButton>("Act");
        read=Part<RadioButton>("Read");
        run=Part<Button>("Run");
        stop=Part<Button>("Stop");
        allow=Part<Button>("Allow");
        deny=Part<Button>("Deny");
        change=Part<Button>("Change");
        run.Click+=delegate {Submit();};
        stop.Click+=delegate {
            if(!Busy || !stop.IsEnabled)return;
            stop.IsEnabled=allow.IsEnabled=deny.IsEnabled=run.IsEnabled=change.IsEnabled=false;
            send(new {op="stop",scope=view.scope,task=view.task});
        };
        allow.Click+=delegate {Answer(true);};
        deny.Click+=delegate {Answer(false);};
        change.Click+=delegate {Edit();};
        Part<Button>("Fold").Click+=delegate {Dismiss();};
        Part<Button>("Quit").Click+=delegate {Close();};
        goal.TextChanged+=delegate {UpdateInput();};
        goal.KeyDown+=delegate(object sender,KeyEventArgs e){
            if(e.Key==Key.Enter){e.Handled=true;Submit();}
        };
        PreviewKeyDown+=delegate(object sender,KeyEventArgs e){
            if(e.Key==Key.Escape){e.Handled=true;Dismiss();}
            if(e.Key==Key.L && Keyboard.Modifiers==ModifierKeys.Control && Busy){e.Handled=true;Edit();}
        };
        Part<DockPanel>("Header").MouseLeftButtonDown+=delegate(object sender,MouseButtonEventArgs e){
            if(e.LeftButton==MouseButtonState.Pressed && (e.OriginalSource==sender ||
               e.OriginalSource==Part<FrameworkElement>("Tail") || e.OriginalSource==Part<TextBlock>("Status")))DragMove();
        };
        SourceInitialized+=delegate {
            source=HwndSource.FromHwnd(new WindowInteropHelper(this).Handle);
            source.AddHook(HandleMessage);
            Preferences();
        };
        Activated+=delegate {Paint();};
        Deactivated+=delegate {Paint();};
        IsVisibleChanged+=delegate {Paint();};
        SizeChanged+=delegate {
            if(!AllowsTransparency&&source!=null)Glass.Round(source);
        };
        Closed+=delegate {
            closing=true;
            if(!registered)return;
            Desktop.UnregisterHotKey(source.Handle,1);
            send(new {op="quit"});
            Dispatcher.BeginInvokeShutdown(DispatcherPriority.Normal);
        };
    }
    void Preferences(){
        SetPreferences(Glass.Transparency(),SystemParameters.ClientAreaAnimation);
    }
    internal void SetPreferences(bool effects,bool animation){
        transparent=effects;
        motion=animation;
        if(!AllowsTransparency)Surface.SetBackdrop(source,transparent);
        Paint();
    }
    void Paint(){
        Surface.Adapt(IsActive,transparent,motion,view!=null&&view.phase=="working",IsVisible);
    }
    IntPtr HandleMessage(IntPtr h,int message,IntPtr w,IntPtr l,ref bool handled){
        if(message==0x312 && w.ToInt32()==1){
            handled=true;
            if(IsVisible||pending)Dismiss();
            else Wake(Desktop.GetForegroundWindow());
        } else if(message==0x31E || message==0x1A || message==0x31A || message==0x2E0){
            // DWM composition, settings, theme or DPI change. Re-read after WPF.
            Dispatcher.BeginInvoke(new Action(delegate {
                if(closing)return;
                Preferences();
                if(!AllowsTransparency)Glass.Round(source);
            }));
        }
        return IntPtr.Zero;
    }
    public void Start(){
        var hwnd=new WindowInteropHelper(this).EnsureHandle();
        registered=Desktop.RegisterHotKey(hwnd,1,0x4003,0x20);
        if(!registered){send(new {op="conflict"});Close();return;}
        send(new {op="ready"});
        var reader=new Thread(new ThreadStart(delegate {
            try {
                string line;
                while((line=Console.ReadLine())!=null){
                    var v=new JavaScriptSerializer().Deserialize<View>(line);
                    Dispatcher.BeginInvoke(new Action<View>(UpdateView),v);
                }
            } catch {} finally {if(!closing)Environment.Exit(1);}
        }));
        reader.IsBackground=true;
        reader.Start();
        System.Windows.Threading.Dispatcher.Run();
    }

    internal void Wake(IntPtr target){
        pending=true;
        send(new {op="wake",hwnd=target.ToInt64()});
        var hwnd=new WindowInteropHelper(this).EnsureHandle();
        var area=System.Windows.Forms.Screen.FromHandle(target==IntPtr.Zero?hwnd:target).WorkingArea;
        var transform=new MatrixTransform(source.CompositionTarget.TransformFromDevice);
        var bounds=transform.TransformBounds(new Rect(area.X,area.Y,area.Width,area.Height));
        Width=Math.Min(528,bounds.Width);
        Left=bounds.Left+(bounds.Width-Width)/2;
        Top=bounds.Top+14;
        Part<ScrollViewer>("Scroll").MaxHeight=Math.Max(60,Math.Min(190,bounds.Height-210));
    }
    internal void Dismiss(){
        pending=editing=submitted=false;
        view=null;
        original=answered=null;
        Hide();
        read.IsChecked=true;
        goal.Clear();
        foreach(var name in new[]{"Message","Review","Target","Status"})Text(name,"");
        Part<TextBlock>("Target").ToolTip=null;
        send(new {op="hide"});
    }
    bool Busy {get{return view!=null&&view.scope!=null&&view.task!=null&&
        (view.phase=="working"||view.phase=="approval");}}
    void Edit(){
        if(!Busy||!change.IsEnabled)return;
        editing=!editing;
        goal.Text=original??"";
        LayoutView();
        if(editing){goal.Focus();goal.SelectAll();}
    }
    void UpdateInput(){
        Display("Hint",goal.Text.Length==0);
        run.IsEnabled=goal.IsEnabled&&!submitted&&!String.IsNullOrWhiteSpace(goal.Text);
    }
    void Submit(){
        if(view==null||!run.IsEnabled||!goal.IsVisible||view.scope==null||(Busy&&!editing))return;
        original=goal.Text.Trim();
        submitted=true;
        editing=false;
        run.IsEnabled=allow.IsEnabled=deny.IsEnabled=change.IsEnabled=false;
        send(new {op=Busy?"replace":"run",scope=view.scope,task=view.task,goal=original,mode=act.IsChecked==true?"act":"read"});
    }
    void Answer(bool yes){
        if(!Busy||view.phase!="approval"||!allow.IsEnabled||editing)return;
        answered=view.question;
        allow.IsEnabled=deny.IsEnabled=false;
        send(new {op="answer",scope=view.scope,task=view.task,question=view.question,allow=yes});
    }
    internal void UpdateView(View next){
        if(next==null||next.phase=="hidden"||next.phase=="opening"||(!pending&&!IsVisible))return;
        if(view==null||view.task!=next.task||next.phase=="stopping")editing=false;
        bool newQuestion=next.phase=="approval"&&(view==null||next.question!=view.question);
        submitted=false;
        view=next;
        LayoutView();
        if(pending){
            pending=false;
            Show();
            Activate();
            if(goal.IsEnabled)goal.Focus();
        }
        // An incoming request must never steal focus from the target application.
        if(newQuestion&&IsActive&&deny.IsEnabled)deny.Focus();
    }
    void LayoutView(){
        bool ready=view.phase=="ready", approval=view.phase=="approval", busy=Busy;
        bool input=editing||view.scope!=null&&(ready||view.phase=="result"||view.phase=="error");
        bool confirm=approval&&busy&&!editing;
        bool canAnswer=confirm&&!String.IsNullOrWhiteSpace(view.question)&&answered!=view.question
            &&!String.IsNullOrWhiteSpace(view.detail);
        string target=(view.practice?"Freedive 练习":view.app??"Freedive")+
            (String.IsNullOrWhiteSpace(view.title)?"":"  ›  "+view.title);
        Text("Target",target);
        Part<TextBlock>("Target").ToolTip=target;
        Text("Status",approval?"请核对本次操作  ·  60 秒内有效":
            (view.phase=="working"?"执行中  ·  ":view.phase=="stopping"?"停止中  ·  ":"")+target);
        Part<TextBlock>("Status").Foreground=new SolidColorBrush(
            approval?Color.FromRgb(173,218,255):Color.FromRgb(201,215,239));
        Text("Verb",editing?"更新":"开始");
        Text("Message",confirm?view.detail??view.message:ready?
            "指令和控件摘要会发给模型，请避开敏感窗口。":view.message);
        Text("Review",confirm?"当前窗口  "+target+(String.IsNullOrEmpty(original)?"":"\n原指令  "+original):"");
        Part<TextBlock>("Message").FontSize=ready?12:14;
        Part<TextBlock>("Message").Foreground=ready?Part<TextBlock>("Review").Foreground:
            view.phase=="error"?new SolidColorBrush(Color.FromRgb(255,183,173)):Brushes.White;
        Part<ScrollViewer>("Scroll").ScrollToHome();
        Move("Tools",input?"IdleTools":"Header",input?0:2);
        Move("Stop",confirm?"Actions":"WorkingActions",0);
        Display("Run",input);
        Display("Input",input);
        Display("Status",!input);
        Display("Context",input);
        Display("Change",busy);
        change.Content=editing?"取消":"改指令";
        Display("Review",confirm);
        Display("Actions",confirm);
        Display("Stop",busy);
        Display("WorkingActions",busy&&!confirm);
        stop.IsEnabled=change.IsEnabled=busy;
        allow.IsEnabled=deny.IsEnabled=canAnswer;
        goal.IsEnabled=input;
        UpdateInput();
        Paint();
    }
}
