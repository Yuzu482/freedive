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
    static int Rim(Desk desk){
        var h=new WindowInteropHelper(desk).Handle;
        IntPtr dc=GetDC(h);
        int blue=0;
        try {
            var scale=HwndSource.FromHwnd(h).CompositionTarget.TransformToDevice.M11;
            for(int x=42;x<desk.ActualWidth-42;x+=8){
                for(int y=3;y<=8;y++){
                    var c=GetPixel(dc,(int)(x*scale),(int)(y*scale));
                    int b=(int)(c>>16)&255,r=(int)c&255;
                    if(b>150 && b-r>55){blue++;break;}
                }
            }
        } finally {ReleaseDC(h,dc);}
        Console.WriteLine("HWND blue samples: "+blue);
        return blue;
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
        int activeBlue=Rim(desk);
        double phase=desk.Surface.Beam.StrokeDashOffset;
        int sent=events.Count;
        Focus(target);
        Check(losses>=2&&desk.IsVisible&&!desk.IsActive&&!desk.Surface.Active&&desk.Topmost,
            "deactivated window remains visible and topmost");
        Check(desk.Surface.Beam.IsVisible&&desk.Surface.Moving&&desk.Surface.Beam.HasAnimatedProperties,
            "animation stays installed on blur");
        int blue=Render(desk,kind+"-inactive");
        int inactiveBlue=Rim(desk);
        if(activeBlue>35)Check(inactiveBlue>35,"inactive HWND retains blue edge");
        else Console.WriteLine("HWND sampling unavailable, visual-tree pixel check only");
        double inactive=desk.Surface.Beam.StrokeDashOffset;
        Wait(360);
        Check(Math.Abs(phase-inactive)>2&&Math.Abs(desk.Surface.Beam.StrokeDashOffset-inactive)>2,
            "beam advances through and after focus loss");
        Render(desk,kind+"-inactive-later");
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
            target.Close();
            app.Shutdown();
            return 0;
        }catch(Exception e){Console.Error.WriteLine(e);return 1;}
    }
}
