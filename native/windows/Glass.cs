using System;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Interop;
using System.Windows.Media;
using System.Windows.Media.Animation;
using System.Windows.Media.Effects;
using System.Windows.Shapes;
using Microsoft.Win32;

// Only DWM owns the blur. The rim, reflections and moving light share the
// content HWND, so activation and backdrop changes cannot cover the controls.
sealed class Glass : Grid {
    const double Radius=25, Inset=4;
    readonly Border lens=new Border {CornerRadius=new CornerRadius(Radius),Margin=new Thickness(Inset)};
    readonly Rectangle glow=Edge(4,Brushes.RoyalBlue);
    readonly Rectangle rim=Edge(2,Blue);
    readonly Rectangle glint=Edge(1,Brushes.White);
    internal readonly Rectangle Beam=Edge(2,Ink("#ADDAFF"));
    static SolidColorBrush Blue {get{return Ink("#4D6BFE");}}
    static SolidColorBrush Ink(string hex){return new SolidColorBrush((Color)ColorConverter.ConvertFromString(hex));}
    bool moving;
    double distance;
    internal bool Acrylic {get; private set;}
    internal bool Solid {get; private set;}
    internal bool Active {get; private set;}
    internal bool Moving {get{return moving;}}

    static Rectangle Edge(double width,Brush brush){
        return new Rectangle {RadiusX=Radius-1,RadiusY=Radius-1,Margin=new Thickness(Inset+1-width/2),
            Stroke=brush,StrokeThickness=width,IsHitTestVisible=false};
    }
    static DropShadowEffect Halo(double blur){
        return new DropShadowEffect {Color=Blue.Color,BlurRadius=blur,ShadowDepth=0,Opacity=1};
    }
    static GradientStop Stop(string color,double offset){
        return new GradientStop(Ink(color).Color,offset);
    }
    void Reflection(Point center,double width,double height,string color){
        var b=new RadialGradientBrush(Ink(color).Color,Colors.Transparent) {
            RadiusX=width,RadiusY=height,Center=center,GradientOrigin=center
        };
        // Fade to the same blue, not WPF's transparent white.
        var end=b.GradientStops[0].Color;
        end.A=0;
        b.GradientStops[1].Color=end;
        ((Grid)lens.Child).Children.Add(new Border {CornerRadius=lens.CornerRadius,Background=b});
    }
    public Glass(){
        var light=new Grid();
        lens.Child=light;
        var shine=new LinearGradientBrush {StartPoint=new Point(0,0),EndPoint=new Point(0,37),
            MappingMode=BrushMappingMode.Absolute};
        shine.GradientStops.Add(Stop("#41F9FCFF",0));
        shine.GradientStops.Add(Stop("#14ADDAFF",0.5));
        shine.GradientStops.Add(Stop("#00ADDAFF",1));
        light.Children.Add(new Border {Background=shine,CornerRadius=lens.CornerRadius});
        Reflection(new Point(.04,-.03),.45,.42,"#834D6BFE");
        Reflection(new Point(.94,1.04),.58,.42,"#894D6BFE");
        Reflection(new Point(.04,1),.37,.24,"#59217DFF");
        glow.Effect=Halo(9);
        glow.Opacity=.85;
        var band=new LinearGradientBrush {StartPoint=new Point(0,0),EndPoint=new Point(1,.7)};
        string[] stops={"#217DFF","#F9FCFF","#ADDAFF","#4D6BFE","#217DFF","#ADDAFF","#4D6BFE","#F9FCFF","#217DFF"};
        for(int i=0;i<stops.Length;i++)band.GradientStops.Add(Stop(stops[i],i/8.0));
        glint.Stroke=band;
        glint.Margin=new Thickness(Inset+1.1);
        Beam.StrokeDashCap=PenLineCap.Round;
        Beam.Effect=Halo(5);
        Beam.Visibility=Visibility.Collapsed;
        foreach(var layer in new FrameworkElement[]{lens,glow,rim,glint,Beam})Children.Add(layer);
        SizeChanged+=delegate {if(moving)Sweep();};
    }
    internal void Adapt(bool active,bool transparent,bool motion,bool working,bool visible){
        Active=active;
        Solid=!transparent;
        // Windows may replace inactive acrylic with a solid fill. Keep the
        // luminance change small and never fade or dim the entire window.
        var tint=Ink("#091124");
        tint.Opacity=Solid?1:active?(Acrylic ? .72 : .88):.96;
        lens.Background=tint;
        lens.Child.Visibility=glow.Visibility=glint.Visibility=Solid?Visibility.Collapsed:Visibility.Visible;
        rim.Stroke=Solid?Ink("#ADDAFF"):Blue;
        bool animate=working&&visible&&motion&&!Solid;
        if(animate==moving)return;
        moving=animate;
        Beam.Visibility=moving?Visibility.Visible:Visibility.Collapsed;
        if(moving)Sweep();
        else {
            Beam.BeginAnimation(Shape.StrokeDashOffsetProperty,null);
            distance=0;
        }
    }
    void Sweep(){
        // Match DeskGlass. Dash lengths in WPF are multiples of stroke width.
        double r=Radius-1;
        double length=2*(ActualWidth+ActualHeight-4*(Inset+1)-4*r)+2*Math.PI*r;
        if(length<=46 || Math.Abs(distance-length)<.01)return;
        distance=length;
        double units=length/Beam.StrokeThickness;
        double head=46/Beam.StrokeThickness;
        Beam.StrokeDashArray=new DoubleCollection {head,units-head};
        var sweep=new DoubleAnimation(0,-units,TimeSpan.FromSeconds(4.8)) {
            RepeatBehavior=RepeatBehavior.Forever
        };
        Beam.BeginAnimation(Shape.StrokeDashOffsetProperty,sweep);
    }

    // Version checks on an unmanifested .NET Framework executable can report
    // Windows 8. Check the compositor build before choosing a layered HWND.
    internal static bool SupportsBackdrop(){
        try {return FileVersionInfo.GetVersionInfo(System.IO.Path.Combine(
            Environment.SystemDirectory,"dwmapi.dll")).FileBuildPart>=22621;}
        catch(IOException){return false;}
    }
    internal static bool Transparency(){
        if(SystemParameters.HighContrast)return false;
        try {return Object.Equals(Registry.GetValue(
            @"HKEY_CURRENT_USER\Software\Microsoft\Windows\CurrentVersion\Themes\Personalize",
            "EnableTransparency",1),1);}
        catch(System.Security.SecurityException){return false;}
        catch(UnauthorizedAccessException){return false;}
        catch(IOException){return false;}
    }

    [StructLayout(LayoutKind.Sequential)] struct Margins {public int Left,Right,Top,Bottom;}
    [StructLayout(LayoutKind.Sequential)] struct Bounds {public int Left,Top,Right,Bottom;}
    [DllImport("dwmapi.dll")] static extern int DwmSetWindowAttribute(IntPtr h,int attr,ref int value,int size);
    [DllImport("dwmapi.dll")] static extern int DwmExtendFrameIntoClientArea(IntPtr h,ref Margins margins);
    [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h,out Bounds bounds);
    [DllImport("gdi32.dll")] static extern IntPtr CreateRoundRectRgn(int l,int t,int r,int b,int w,int h);
    [DllImport("user32.dll")] static extern int SetWindowRgn(IntPtr h,IntPtr region,bool redraw);
    [DllImport("gdi32.dll")] static extern bool DeleteObject(IntPtr obj);

    internal void SetBackdrop(HwndSource source,bool enabled){
        var h=source.Handle;
        source.CompositionTarget.BackgroundColor=Colors.Transparent;
        int dark=1, material=enabled?3:1; // DWMSBT_TRANSIENTWINDOW / DWMSBT_NONE
        DwmSetWindowAttribute(h,20,ref dark,sizeof(int));
        var frame=new Margins{Left=-1,Top=-1,Right=-1,Bottom=-1};
        int hr=DwmSetWindowAttribute(h,38,ref material,sizeof(int));
        Acrylic=enabled&&hr==0&&DwmExtendFrameIntoClientArea(h,ref frame)==0;
    }
    // The DWM surface is rectangular. Constrain it to the glass outline in
    // device pixels. A layered fallback already clips to its per-pixel alpha.
    internal static void Round(HwndSource source){
        Bounds box;
        if(!GetWindowRect(source.Handle,out box))return;
        int size=(int)Math.Round((Radius+Inset)*2*source.CompositionTarget.TransformToDevice.M11);
        var region=CreateRoundRectRgn(0,0,box.Right-box.Left+1,box.Bottom-box.Top+1,size,size);
        if(region!=IntPtr.Zero && SetWindowRgn(source.Handle,region,true)==0)DeleteObject(region);
    }
}
