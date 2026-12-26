using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Web.Script.Serialization;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Interop;
using System.Windows.Media;
using System.Windows.Media.Imaging;
using System.Windows.Threading;

// This executable is separate from the panel. No HWND from outside the test
// receives input. Only our WPF visual tree is encoded; no desktop screenshots.
static class GlassTests {
    static string output;
    static readonly List<string> events=new List<string>();
    static void Check(bool ok,string what){
        if(!ok)throw new Exception(what);
        Console.WriteLine("PASS "+what);
    }
    static void Wait(int ms){
        var frame=new DispatcherFrame();
        var timeout=new DispatcherTimer {Interval=TimeSpan.FromMilliseconds(ms)};
        timeout.Tick+=delegate {timeout.Stop();frame.Continue=false;};
        timeout.Start();
        Dispatcher.PushFrame(frame);
    }
    static void Click(Desk desk,string name){
        var button=desk.Part<Button>(name);
        Check(button.IsVisible&&button.IsEnabled,name+" is available");
        button.RaiseEvent(new RoutedEventArgs(Button.ClickEvent));
        Wait(45);
    }
    static void Focus(Window target){
        target.Activate();
        Wait(220);
        Check(target.IsActive&&Desktop.GetForegroundWindow()==new WindowInteropHelper(target).Handle,
            "real foreground HWND belongs to "+target.Title);
    }
    static Desk.View State(string phase,string message){
        return new Desk.View {phase=phase,message=message,scope="sample",practice=true,
            title="显示选项",app="Freedive",task=phase=="ready"?null:"task-a"};
    }
    static int Render(Desk desk,string name){
        Wait(80);
        var element=desk.Surface;
        int w=(int)Math.Ceiling(element.ActualWidth*2),h=(int)Math.Ceiling(element.ActualHeight*2);
        var bitmap=new RenderTargetBitmap(w,h,192,192,PixelFormats.Pbgra32);
        bitmap.Render(element);
        var encoder=new PngBitmapEncoder();
        encoder.Frames.Add(BitmapFrame.Create(bitmap));
        using(var file=File.Create(Path.Combine(output,name+".png")))encoder.Save(file);
        byte[] pixels=new byte[w*h*4];
        bitmap.CopyPixels(pixels,w*4,0);
        int blue=0;
        for(int x=60;x<w-60;x++){
            for(int y=6;y<18;y++){
                int i=4*(y*w+x);
                if(pixels[i]>160&&pixels[i]-pixels[i+2]>55){blue++;break;}
            }
        }
        Console.WriteLine("{0}: {1}x{2} blue edge columns={3}/{4}, phase={5:F1}, DWM request={6}",
            name,w,h,blue,w-120,element.Beam.StrokeDashOffset,element.Acrylic);
        Check(w>=800&&h>110&&blue>(w-120)*.65,"DS rim visible in "+name);
        return blue;
    }

    // Read only aggregate colour counts from the top edge of our own HWND.
    // This additionally checks the presentation path outside RenderTargetBitmap.
    [DllImport("user32.dll")] static extern IntPtr GetDC(IntPtr window);
    [DllImport("user32.dll")] static extern int ReleaseDC(IntPtr window,IntPtr dc);
    [DllImport("gdi32.dll")] static extern uint GetPixel(IntPtr dc,int x,int y);
    [StructLayout(LayoutKind.Sequential)] struct Location {public int X,Y;}
    [DllImport("user32.dll")] static extern IntPtr WindowFromPoint(Location pt);
    static int Rim(Desk desk,bool presented){
        var h=new WindowInteropHelper(desk).Handle;
        // Layered HWNDs have no useful client DC. Probe only the points
        // still owned by this panel, after the desktop has composited it.
        var device=presented?IntPtr.Zero:h;
        IntPtr dc=GetDC(device);
        int blue=0;
        try {
            var scale=HwndSource.FromHwnd(h).CompositionTarget.TransformToDevice.M11;
            var origin=presented?desk.PointToScreen(new Point()):new Point();
            for(int x=42;x<desk.ActualWidth-42;x+=8){
                for(int y=3;y<=8;y++){
                    var point=new Location {X=(int)(origin.X+x*scale),Y=(int)(origin.Y+y*scale)};
                    if(presented && WindowFromPoint(point)!=h)continue;
                    var c=GetPixel(dc,point.X,point.Y);
                    int b=(int)(c>>16)&255,r=(int)c&255;
                    if(b>150 && b-r>55){blue++;break;}
                }
            }
        } finally {ReleaseDC(device,dc);}
        Console.WriteLine((presented?"Presented":"HWND")+" blue samples: "+blue);
        return blue;
    }
    static int OtherApplication(){
        var app=new Application();
        var target=new Window {Title="Freedive test canvas",WindowStyle=WindowStyle.None,
            ResizeMode=ResizeMode.NoResize,Left=0,Top=0,Width=SystemParameters.PrimaryScreenWidth,
            Height=300,Background=new LinearGradientBrush(Colors.White,Colors.MidnightBlue,0)};
        target.Loaded+=delegate {target.Activate();};
        var exit=new System.Threading.Thread(new System.Threading.ThreadStart(delegate {
            Console.ReadLine();
            target.Dispatcher.BeginInvoke(new Action(target.Close));
        }));
        exit.IsBackground=true;
        exit.Start();
        return app.Run(target);
    }
    static void CrossProcess(Desk desk,string kind){
        Focus(desk);
        int before=Rim(desk,true);
        int count=events.Count;
        var file=System.Reflection.Assembly.GetExecutingAssembly().Location;
        using(var child=Process.Start(new ProcessStartInfo(file,"--test-target"){
            UseShellExecute=false,CreateNoWindow=true,RedirectStandardInput=true
        })){
            try {
                for(int i=0;i<70 && !child.HasExited &&
                    Desktop.Owner(Desktop.GetForegroundWindow())!=child.Id;i++)Wait(80);
                Wait(300);
                Check(!child.HasExited&&Desktop.Owner(Desktop.GetForegroundWindow())==child.Id&&
                    !desk.IsActive&&!desk.Surface.Active,"focus transferred to a separate process");
                Check(desk.IsVisible&&desk.Surface.Moving&&events.Count==count,
                    "cross-process focus loss does not hide or send input");
                int after=Rim(desk,true);
                Check(before>=45&&after>=45,"presented blue edge retained across applications: "+kind);
                Render(desk,kind+"-other-app");
            }finally{child.StandardInput.Close();}
            Check(child.WaitForExit(6000)&&child.ExitCode==0,"test canvas closed");
        }
        Focus(desk);
    }

    delegate bool Visit(IntPtr h,IntPtr data);
    [DllImport("user32.dll")] static extern bool EnumWindows(Visit callback,IntPtr data);
    [DllImport("user32.dll")] static extern bool PostMessage(IntPtr h,int msg,IntPtr w,IntPtr l);
    static void Expect(Process child,string op){
        var line=child.StandardOutput.ReadLineAsync();
        for(int i=0;i<150&&!line.IsCompleted;i++)Wait(50);
        Check(line.IsCompleted&&line.Result!=null&&line.Result.Contains(@"""op"":"""+op+@""""),
            "shipping executable: "+op);
    }
    static void Shipping(Window target,string file){
        Focus(target);
        using(var child=Process.Start(new ProcessStartInfo(file,"--assistant Control+Alt+Space"){
            UseShellExecute=false,CreateNoWindow=true,RedirectStandardInput=true,RedirectStandardOutput=true
        })){
            try {
                Expect(child,"ready");
                IntPtr panel=IntPtr.Zero;
                EnumWindows(delegate(IntPtr h,IntPtr data){
                    if(Desktop.Owner(h)==child.Id&&Desktop.Title(h)=="Freedive")panel=h;
                    return panel==IntPtr.Zero;
                },IntPtr.Zero);
                Check(panel!=IntPtr.Zero&&!Desktop.IsWindowVisible(panel),"production HWND starts hidden");
                // Address only the child we started; never synthesize global keystrokes.
                Action toggle=delegate {
                    Check(!child.HasExited&&Desktop.Owner(panel)==child.Id&&
                        PostMessage(panel,0x312,new IntPtr(1),new IntPtr(0x200003)),"targeted WM_HOTKEY");
                };
                toggle();
                Expect(child,"wake");
                child.StandardInput.WriteLine(@"{""kind"":""view"",""phase"":""ready"",""scope"":""sample"",""app"":""Test""}");
                for(int i=0;i<100&&!Desktop.IsWindowVisible(panel);i++)Wait(50);
                Check(Desktop.IsWindowVisible(panel),"production stdin opens the WPF panel");
                toggle();
                Expect(child,"hide");
                Check(!Desktop.IsWindowVisible(panel),"production hotkey hides panel");
                Check(Desktop.Owner(panel)==child.Id&&PostMessage(panel,0x10,IntPtr.Zero,IntPtr.Zero),"targeted WM_CLOSE");
                Expect(child,"quit");
                Check(child.WaitForExit(5000)&&child.ExitCode==0,"production helper exits cleanly");
            }finally{child.StandardInput.Close();}
        }
    }
    static void Test(Window target,bool native){
        var serializer=new JavaScriptSerializer();
        var desk=new Desk(delegate(object m){events.Add(serializer.Serialize(m));},native);
        string kind=native?"native":"layered";
        int losses=0;
        desk.Deactivated+=delegate {losses++;};
        desk.Wake(new WindowInteropHelper(target).Handle);
        desk.UpdateView(State("ready",""));
        Focus(desk);
        Console.WriteLine("System settings: transparent={0}, animation={1}, acrylic accepted={2}",
            Glass.Transparency(),SystemParameters.ClientAreaAnimation,desk.Surface.Acrylic);
        Check(desk.Part<RadioButton>("Read").IsChecked==true&&!desk.Part<Button>("Run").IsEnabled,
            "read-only and empty by default");
        Focus(target);
        Check(desk.IsVisible&&!desk.IsActive&&!desk.Surface.Active&&!desk.Surface.Moving,
            "default settings: idle panel survives deactivation");
        Focus(desk);
        // Exercise both policy states even on hosts with effects disabled.
        desk.SetPreferences(true,true);
        Render(desk,kind+"-ready");
        desk.Part<TextBox>("Goal").Text="勾选 网格 和 标尺";
        desk.Part<RadioButton>("Act").IsChecked=true;
        Click(desk,"Run");
        Check(events[events.Count-1].Contains(@"""mode"":""act"""),"explicit action mode");
        var work=State("working","已读取窗口，正在分析控件");
        desk.UpdateView(work);
        Wait(270);
        Check(desk.Surface.Active&&desk.Surface.Moving,"motion starts in working phase");
        Render(desk,kind+"-active");
        int activeBlue=native?Rim(desk,false):0;
        double phase=desk.Surface.Beam.StrokeDashOffset;
        int sent=events.Count;
        Focus(target);
        Check(losses>=2&&desk.IsVisible&&!desk.IsActive&&!desk.Surface.Active&&desk.Topmost,
            "deactivated window remains visible and topmost");
        Check(desk.Surface.Beam.IsVisible&&desk.Surface.Moving&&desk.Surface.Beam.HasAnimatedProperties,
            "animation stays installed on blur");
        int blue=Render(desk,kind+"-inactive");
        if(native)Check(activeBlue>35&&Rim(desk,false)>35,"inactive HWND retains blue edge");
        double inactive=desk.Surface.Beam.StrokeDashOffset;
        Wait(360);
        Check(Math.Abs(phase-inactive)>2&&Math.Abs(desk.Surface.Beam.StrokeDashOffset-inactive)>2,
            "beam advances through and after focus loss");
        Render(desk,kind+"-inactive-later");
        CrossProcess(desk,kind);
        Focus(target);
        desk.SetPreferences(true,false);
        Check(!desk.Surface.Moving&&!desk.Surface.Beam.HasAnimatedProperties&&
            !desk.Surface.Solid,"reduced motion removes clock, preserves glass");
        desk.SetPreferences(false,true);
        Check(!desk.Surface.Moving&&desk.Surface.Solid&&!desk.Surface.Acrylic,"solid fallback stops motion");
        Render(desk,kind+"-solid");
        desk.SetPreferences(true,true);
        for(int i=0;i<3;i++){Focus(desk);Focus(target);}
        Check(desk.Surface.Moving&&losses>=5&&events.Count==sent,"repeated focus changes emit no commands");
        var approval=State("approval","请核对本次操作");
        approval.detail="勾选「网格」";
        desk.UpdateView(approval);
        Check(!desk.Part<Button>("Allow").IsEnabled,"incomplete question cannot be approved");
        approval.question="ask-a";
        desk.UpdateView(approval);
        Wait(250);
        Check(!desk.IsActive&&target.IsActive&&events.Count==sent&&!desk.Surface.Moving&&
            !desk.Surface.Beam.HasAnimatedProperties,"inactive approval pauses light without stealing focus");
        Render(desk,kind+"-approval");
        Focus(desk);
        Check(events.Count==sent&&!desk.Part<Button>("Allow").IsDefault,"reactivation does not consent");
        Click(desk,"Deny");
        desk.UpdateView(approval);
        Check(!desk.Part<Button>("Allow").IsEnabled&&events.Count==sent+1&&
            events[sent].Contains(@"""allow"":false"),"cannot replay an answered question");
        var second=State("approval","请核对本次操作");
        second.question="ask-b";second.detail="勾选「标尺」";
        desk.UpdateView(second);
        Click(desk,"Allow");
        string reply=events[events.Count-1];
        Check(reply.Contains(@"""allow"":true")&&reply.Contains("ask-b")&&reply.Contains("task-a")
            &&reply.Contains("sample"),"single approval bound to current scope, task and question");
        desk.UpdateView(work);
        Click(desk,"Stop");
        desk.UpdateView(State("stopping","正在停止"));
        Check(!desk.Surface.Moving&&events[events.Count-1].Contains("stop"),"stop removes animation");
        desk.UpdateView(work);
        desk.Dismiss();
        desk.UpdateView(second);
        Check(!desk.IsVisible&&!desk.Surface.Moving&&desk.Part<TextBox>("Goal").Text==""
            &&desk.Part<RadioButton>("Read").IsChecked==true,"dismiss clears context, ignores late messages");
        desk.Close();
        Console.WriteLine("Observed {0} losses for {1}, inactive blue columns={2}",losses,kind,blue);
    }
    [STAThread]
    public static int Main(string[] args){
        try {
            if(args[0]=="--test-target")return OtherApplication();
            output=args[0];
            var app=new Application {ShutdownMode=ShutdownMode.OnExplicitShutdown};
            var target=new Window {Title="Test target",Width=720,Height=440,
                WindowStartupLocation=WindowStartupLocation.CenterScreen,Background=Brushes.SlateGray};
            target.Show();
            bool supported=Glass.SupportsBackdrop();
            Console.WriteLine("DWM build={0}, interactive={1}, session={2}",
                FileVersionInfo.GetVersionInfo(Path.Combine(Environment.SystemDirectory,"dwmapi.dll")).FileBuildPart,
                Environment.UserInteractive,Process.GetCurrentProcess().SessionId);
            if(supported)Test(target,true);
            Test(target,false);
            Shipping(target,args[1]);
            target.Close();
            app.Shutdown();
            return 0;
        }catch(Exception e){Console.Error.WriteLine(e);return 1;}
    }
}
