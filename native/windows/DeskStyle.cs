using System.Windows.Controls;
using System.Windows.Markup;

// The standalone helper ships as one executable. Only this constant is parsed
// as markup. Tasks, window titles and approval text are always plain text.
static class DeskStyle {
    internal static StackPanel Create(){return (StackPanel)XamlReader.Parse(Layout);}

    const string Layout=@"
<StackPanel xmlns='http://schemas.microsoft.com/winfx/2006/xaml/presentation'
 xmlns:x='http://schemas.microsoft.com/winfx/2006/xaml' Margin='22,14,18,16'
 TextElement.Foreground='#F9FCFF' TextElement.FontFamily='Microsoft YaHei UI, Segoe UI'
 TextElement.FontSize='13' TextElement.FontWeight='Medium'
 TextOptions.TextFormattingMode='Ideal' TextOptions.TextRenderingMode='Grayscale'>
 <StackPanel.Resources>
  <LinearGradientBrush x:Key='Primary' StartPoint='0,0' EndPoint='0,1'>
   <GradientStop Color='#4D6BFE' Offset='0'/><GradientStop Color='#1F42CC' Offset='1'/>
  </LinearGradientBrush>
  <Style TargetType='Button'>
   <Setter Property='Cursor' Value='Hand'/><Setter Property='Focusable' Value='True'/>
   <Setter Property='Foreground' Value='#C9D7EF'/><Setter Property='Background' Value='Transparent'/>
   <Setter Property='BorderBrush' Value='Transparent'/><Setter Property='FontWeight' Value='SemiBold'/>
   <Setter Property='Padding' Value='9,0'/><Setter Property='Height' Value='33'/>
   <Setter Property='Template'>
    <Setter.Value><ControlTemplate TargetType='Button'>
     <Border x:Name='Pill' CornerRadius='17' Background='{TemplateBinding Background}'
       BorderThickness='1' BorderBrush='{TemplateBinding BorderBrush}' Padding='{TemplateBinding Padding}'>
      <ContentPresenter HorizontalAlignment='Center' VerticalAlignment='Center'/>
     </Border>
     <ControlTemplate.Triggers>
      <Trigger Property='IsMouseOver' Value='True'>
       <Setter TargetName='Pill' Property='Background' Value='#514D6BFE'/>
      </Trigger>
      <Trigger Property='IsKeyboardFocused' Value='True'>
       <Setter TargetName='Pill' Property='BorderBrush' Value='#ADDAFF'/>
      </Trigger>
      <Trigger Property='IsPressed' Value='True'>
       <Setter TargetName='Pill' Property='Background' Value='#904D6BFE'/>
      </Trigger>
      <Trigger Property='IsEnabled' Value='False'>
       <Setter TargetName='Pill' Property='Background' Value='#18FFFFFF'/>
       <Setter TargetName='Pill' Property='BorderBrush' Value='#384F6C88'/>
       <Setter Property='Foreground' Value='#A2AEC5'/>
      </Trigger>
     </ControlTemplate.Triggers>
    </ControlTemplate></Setter.Value>
   </Setter>
  </Style>
  <Style x:Key='Action' TargetType='Button' BasedOn='{StaticResource {x:Type Button}}'>
   <Setter Property='Background' Value='{StaticResource Primary}'/>
   <Setter Property='Foreground' Value='White'/><Setter Property='BorderBrush' Value='#91B9FF'/>
   <Setter Property='Padding' Value='14,0'/>
  </Style>
  <Style TargetType='RadioButton'>
   <Setter Property='Cursor' Value='Hand'/><Setter Property='Foreground' Value='#C9D7EF'/>
   <Setter Property='FontSize' Value='12'/><Setter Property='Height' Value='23'/>
   <Setter Property='Template'><Setter.Value><ControlTemplate TargetType='RadioButton'>
    <Border x:Name='Segment' CornerRadius='12' Background='Transparent' BorderThickness='1'
     BorderBrush='Transparent' Padding='9,0'>
     <ContentPresenter VerticalAlignment='Center' HorizontalAlignment='Center'/>
    </Border>
    <ControlTemplate.Triggers>
     <Trigger Property='IsMouseOver' Value='True'><Setter TargetName='Segment' Property='Background' Value='#324D6BFE'/></Trigger>
     <Trigger Property='IsChecked' Value='True'>
      <Setter TargetName='Segment' Property='Background' Value='#AA405BD9'/><Setter Property='Foreground' Value='White'/>
     </Trigger>
     <Trigger Property='IsKeyboardFocused' Value='True'><Setter TargetName='Segment' Property='BorderBrush' Value='#ADDAFF'/></Trigger>
    </ControlTemplate.Triggers>
   </ControlTemplate></Setter.Value></Setter>
  </Style>
 </StackPanel.Resources>
 <DockPanel x:Name='Header' Background='Transparent' MinHeight='34'>
  <Path x:Name='Tail' Width='34' Height='15' Margin='0,0,12,0' Stretch='Fill' VerticalAlignment='Center'
   Data='M0,0h2v1h7v1h4v1h2v1h1v1h2v-1h1v-1h2v-1h4V1h7V0h2V1h-1v1h-1v1h-1v1h-1v1h-2v1h-3v1h-4v1h-1v2h5V9h2v1h-1v1h-2v1h-2v1h-2v1h-2v1h-2v-1h-2v-1h-2v-1h-2v-1H8v-1H7V9h2v1h5V8h-1V7H9V6H6V5H4V4H3V3H2V2H1V1H0Z'>
   <Path.Fill><LinearGradientBrush StartPoint='0,.7' EndPoint='1,.3'>
    <GradientStop Color='#578FFF' Offset='0'/><GradientStop Color='#ADDAFF' Offset='.56'/>
    <GradientStop Color='#FFFFFF' Offset='1'/>
   </LinearGradientBrush></Path.Fill>
  </Path>
  <Button DockPanel.Dock='Right' x:Name='Run' Style='{StaticResource Action}' AutomationProperties.Name='开始'>
   <StackPanel Orientation='Horizontal'>
    <TextBlock x:Name='Verb' Text='开始'/>
    <Path Margin='7,0,0,0' VerticalAlignment='Center' Data='M1,7 L14,7 L14,1 L9,1 M5,3 L1,7 L5,11'
     StrokeThickness='1.3' Stroke='{Binding Foreground,RelativeSource={RelativeSource AncestorType=Button}}'/>
   </StackPanel>
  </Button>
  <StackPanel x:Name='Tools' DockPanel.Dock='Right' Orientation='Horizontal'>
   <Button x:Name='Change' Foreground='#ADDAFF' Content='改指令' Margin='0,0,8,0'/>
   <Button x:Name='Quit' Width='33' Padding='0' ToolTip='退出 Freedive' AutomationProperties.Name='退出 Freedive'>
    <Path Stroke='#C9D7EF' StrokeThickness='1.2' Data='M7,0V7 M3,2 A6,6 0 1 0 11,2'/>
   </Button>
   <Button x:Name='Fold' Width='30' Padding='0' ToolTip='收起  Esc' AutomationProperties.Name='收起'>
    <Path Stroke='#C9D7EF' StrokeThickness='1.4' Data='M0,6 L6,1 L12,6'/>
   </Button>
  </StackPanel>
  <Grid>
  <Grid x:Name='Input' Margin='0,0,8,0'>
   <TextBlock x:Name='Hint' Text='在这个窗口做什么？' FontSize='17' Foreground='#C9D7EF'
    VerticalAlignment='Center' IsHitTestVisible='False' TextTrimming='CharacterEllipsis'/>
   <TextBox x:Name='Goal' MaxLength='800' AutomationProperties.Name='任务指令' FontSize='17'
    Background='Transparent' BorderThickness='0' Foreground='#F9FCFF' CaretBrush='#ADDAFF'
    Padding='0' VerticalContentAlignment='Center' SelectionBrush='#4D6BFE'>
    <TextBox.Template><ControlTemplate TargetType='TextBox'>
     <Border Background='Transparent'><ScrollViewer x:Name='PART_ContentHost' VerticalAlignment='Center'/></Border>
    </ControlTemplate></TextBox.Template>
   </TextBox>
  </Grid>
  <TextBlock x:Name='Status' VerticalAlignment='Center' Foreground='#C9D7EF'
   FontWeight='SemiBold' TextTrimming='CharacterEllipsis'/>
  </Grid>
 </DockPanel>
 <DockPanel x:Name='Context' Margin='2,7,0,0' MinHeight='33'>
  <StackPanel x:Name='IdleTools' DockPanel.Dock='Right' Orientation='Horizontal'/>
  <Border DockPanel.Dock='Right' x:Name='Modes' CornerRadius='14' BorderBrush='#555F789D'
   BorderThickness='1' Background='#162C3E63' Padding='1' VerticalAlignment='Center' Margin='4,0,10,0'>
   <StackPanel Orientation='Horizontal' AutomationProperties.Name='操作方式'>
    <RadioButton x:Name='Act' Content='逐步确认'/><RadioButton x:Name='Read' Content='只读' IsChecked='True'/>
   </StackPanel>
  </Border>
  <TextBlock x:Name='Target' VerticalAlignment='Center' FontWeight='SemiBold' TextTrimming='CharacterEllipsis'/>
 </DockPanel>
 <DockPanel x:Name='Body' Margin='2,4,0,0'>
  <StackPanel x:Name='WorkingActions' Orientation='Horizontal' DockPanel.Dock='Right'/>
  <ScrollViewer x:Name='Scroll' VerticalScrollBarVisibility='Auto' MaxHeight='190' Focusable='False'>
   <StackPanel Margin='0,3,6,4'>
    <TextBlock x:Name='Message' FontSize='14' TextWrapping='Wrap'/>
    <TextBlock x:Name='Review' Foreground='#C9D7EF' TextWrapping='Wrap' Margin='0,7,0,0'/>
   </StackPanel>
  </ScrollViewer>
 </DockPanel>
 <DockPanel x:Name='Actions' Margin='0,9,0,2'>
  <Button x:Name='Stop' Content='停止' Foreground='#FFB7AD'/>
  <Button DockPanel.Dock='Right' x:Name='Allow' Content='允许这一次' MinWidth='112' Style='{StaticResource Action}'/>
  <Button DockPanel.Dock='Right' x:Name='Deny' Content='拒绝' MinWidth='67' Margin='0,0,10,0'
   Background='#1CFFFFFF' BorderBrush='#597794B8' Foreground='#F9FCFF'/>
  <Border/>
 </DockPanel>
</StackPanel>";
}
