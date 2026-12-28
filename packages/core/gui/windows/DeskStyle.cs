using System.Windows.Controls;
using System.Windows.Markup;

// Adapted from native/windows/DeskStyle.cs for the standalone application.
// Only constants are parsed as markup. Task and application data are plain text.
static class DeskStyle {
    internal static StackPanel Create(){return (StackPanel)XamlReader.Parse(Layout);}
    internal static StackPanel ModelRow(){return (StackPanel)XamlReader.Parse(Fields);}

    const string Fields=@"
<StackPanel xmlns='http://schemas.microsoft.com/winfx/2006/xaml/presentation'
 xmlns:x='http://schemas.microsoft.com/winfx/2006/xaml' Margin='0,5,0,0'>
 <Grid>
  <Grid.ColumnDefinitions>
   <ColumnDefinition Width='50'/><ColumnDefinition Width='136'/>
   <ColumnDefinition Width='*'/><ColumnDefinition Width='*'/>
  </Grid.ColumnDefinitions>
  <TextBlock x:Name='Slot' Foreground='#ADDAFF' VerticalAlignment='Center'/>
  <ComboBox Grid.Column='1' x:Name='Provider' Margin='0,0,6,0'/>
  <Grid Grid.Column='2' Margin='0,0,6,0'>
   <TextBox x:Name='Model' MaxLength='256'/>
   <TextBlock x:Name='ModelHint' Style='{DynamicResource HintText}' Text='模型名称'/>
  </Grid>
  <Grid Grid.Column='3'>
   <PasswordBox x:Name='Key' MaxLength='4096' ContextMenu='{x:Null}'/>
   <TextBlock x:Name='KeyHint' Style='{DynamicResource HintText}' Text='API Key'/>
  </Grid>
 </Grid>
 <Grid x:Name='Address' Margin='50,5,0,0'>
  <TextBox x:Name='Endpoint' MaxLength='2048'/>
  <TextBlock x:Name='AddressHint' Style='{DynamicResource HintText}' Text='兼容服务地址，如 https://example.com/v1'/>
 </Grid>
</StackPanel>";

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
  <Style x:Key='HintText' TargetType='TextBlock'>
   <Setter Property='Foreground' Value='#B0C0DA'/><Setter Property='FontSize' Value='12'/>
   <Setter Property='VerticalAlignment' Value='Center'/><Setter Property='Margin' Value='10,0'/>
   <Setter Property='IsHitTestVisible' Value='False'/><Setter Property='TextTrimming' Value='CharacterEllipsis'/>
  </Style>
  <Style x:Key='Field' TargetType='Control'>
   <Setter Property='Background' Value='#5A050B19'/><Setter Property='Foreground' Value='#F9FCFF'/>
   <Setter Property='BorderBrush' Value='#465F789D'/><Setter Property='BorderThickness' Value='1'/>
   <Setter Property='Padding' Value='9,0'/><Setter Property='Height' Value='32'/>
   <Setter Property='VerticalContentAlignment' Value='Center'/>
   <Setter Property='Template'>
    <Setter.Value><ControlTemplate TargetType='Control'>
     <Border Background='{TemplateBinding Background}' CornerRadius='10'
       BorderBrush='{TemplateBinding BorderBrush}' BorderThickness='1' Padding='{TemplateBinding Padding}'>
      <ScrollViewer x:Name='PART_ContentHost' VerticalAlignment='Center' Focusable='False'/>
     </Border>
    </ControlTemplate></Setter.Value>
   </Setter>
   <Style.Triggers>
    <Trigger Property='IsKeyboardFocusWithin' Value='True'><Setter Property='BorderBrush' Value='#ADDAFF'/></Trigger>
    <Trigger Property='IsEnabled' Value='False'><Setter Property='Opacity' Value='0.6'/></Trigger>
   </Style.Triggers>
  </Style>
  <Style TargetType='TextBox' BasedOn='{StaticResource Field}'>
   <Setter Property='CaretBrush' Value='#ADDAFF'/><Setter Property='SelectionBrush' Value='#4D6BFE'/>
  </Style>
  <Style TargetType='PasswordBox' BasedOn='{StaticResource Field}'>
   <Setter Property='CaretBrush' Value='#ADDAFF'/><Setter Property='SelectionBrush' Value='#4D6BFE'/>
  </Style>
  <Style x:Key='PopupItem' TargetType='ComboBoxItem'>
   <Setter Property='Foreground' Value='White'/><Setter Property='Padding' Value='8,6'/>
   <Setter Property='Template'><Setter.Value><ControlTemplate TargetType='ComboBoxItem'>
    <Border x:Name='Row' CornerRadius='6' Background='Transparent' Padding='{TemplateBinding Padding}'>
     <ContentPresenter/>
    </Border>
    <ControlTemplate.Triggers>
     <Trigger Property='IsSelected' Value='True'><Setter TargetName='Row' Property='Background' Value='#594D6BFE'/></Trigger>
     <Trigger Property='IsHighlighted' Value='True'><Setter TargetName='Row' Property='Background' Value='#AA405BD9'/></Trigger>
    </ControlTemplate.Triggers>
   </ControlTemplate></Setter.Value></Setter>
  </Style>
  <Style TargetType='ComboBox' BasedOn='{StaticResource Field}'>
   <Setter Property='ItemContainerStyle' Value='{StaticResource PopupItem}'/>
   <Setter Property='Cursor' Value='Hand'/><Setter Property='MaxDropDownHeight' Value='230'/>
   <Setter Property='Template'><Setter.Value><ControlTemplate TargetType='ComboBox'>
    <Grid>
     <ToggleButton Focusable='False' IsChecked='{Binding IsDropDownOpen,Mode=TwoWay,RelativeSource={RelativeSource TemplatedParent}}'
       BorderBrush='{TemplateBinding BorderBrush}' Background='{TemplateBinding Background}'>
      <ToggleButton.Template><ControlTemplate TargetType='ToggleButton'>
       <Border Background='{TemplateBinding Background}' CornerRadius='10'
         BorderBrush='{TemplateBinding BorderBrush}' BorderThickness='1'>
        <Path Data='M1,1 L5,5 L9,1' Stroke='#ADDAFF' StrokeThickness='1.4'
          HorizontalAlignment='Right' Margin='0,0,11,0' VerticalAlignment='Center'/>
       </Border>
      </ControlTemplate></ToggleButton.Template>
     </ToggleButton>
     <TextBlock Text='{Binding SelectionBoxItem,RelativeSource={RelativeSource TemplatedParent}}'
       TextTrimming='CharacterEllipsis' Margin='10,0,30,0' VerticalAlignment='Center' IsHitTestVisible='False'/>
     <Popup x:Name='PART_Popup' Placement='Bottom' AllowsTransparency='True' Focusable='False'
       IsOpen='{TemplateBinding IsDropDownOpen}'>
      <Border Background='#111D38' CornerRadius='12' Padding='5' Margin='0,3'
        BorderBrush='#7F93C0FF' BorderThickness='1' MinWidth='{TemplateBinding ActualWidth}' MaxWidth='540'>
       <ScrollViewer MaxHeight='{TemplateBinding MaxDropDownHeight}' VerticalScrollBarVisibility='Auto'>
        <ItemsPresenter KeyboardNavigation.DirectionalNavigation='Contained'/>
       </ScrollViewer>
      </Border>
     </Popup>
    </Grid>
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
   <Button x:Name='Configure' Content='模型设置' Foreground='#ADDAFF' Margin='2,0'/>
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
   <TextBox x:Name='Goal' MaxLength='800' Style='{x:Null}' AutomationProperties.Name='任务指令' FontSize='17'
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
 <StackPanel x:Name='Picker' Margin='0,7,0,0'>
  <DockPanel>
   <Button DockPanel.Dock='Right' x:Name='Practice' Foreground='#ADDAFF' Content='离线练习'/>
   <Button DockPanel.Dock='Right' x:Name='List' Style='{StaticResource Action}' Content='读取窗口列表' Margin='0,0,5,0'/>
   <Button DockPanel.Dock='Right' x:Name='Refresh' ToolTip='刷新应用名单' Content='刷新' Margin='3,0,5,0'/>
   <ComboBox x:Name='Apps' AutomationProperties.Name='选择应用'/>
  </DockPanel>
  <DockPanel x:Name='WindowRow' Margin='0,7,0,0'>
   <Button DockPanel.Dock='Right' x:Name='Bind' Style='{StaticResource Action}' Content='授权读取此窗口' Margin='8,0,0,0'/>
   <ComboBox x:Name='Windows' AutomationProperties.Name='选择窗口'/>
  </DockPanel>
 </StackPanel>
 <DockPanel x:Name='Context' Margin='2,7,0,0' MinHeight='33'>
  <Button DockPanel.Dock='Right' x:Name='Release' Content='更换窗口' Foreground='#ADDAFF'/>
  <TextBlock x:Name='Target' VerticalAlignment='Center' FontWeight='SemiBold' TextTrimming='CharacterEllipsis'/>
 </DockPanel>
 <StackPanel x:Name='Models' Margin='2,0,0,4'>
  <StackPanel x:Name='Slots'/>
  <DockPanel Margin='0,5,0,0'>
   <TextBlock Width='66' Foreground='#ADDAFF' VerticalAlignment='Center' Text='后续规划'/>
   <ComboBox x:Name='Planning' Width='132' AutomationProperties.Name='后续规划'
     ToolTip='需先配置执行模型。串行会等候下一步建议，并行允许在等待建议时执行已获准的当前操作。'/>
   <TextBlock Foreground='#C9D7EF' FontSize='12' Margin='10,0,0,0' VerticalAlignment='Center' TextWrapping='Wrap'
     Text='开启会增加执行模型请求，操作仍逐步审批。'/>
  </DockPanel>
  <DockPanel Margin='0,4,0,0'>
   <Button DockPanel.Dock='Right' x:Name='ClearModels' Foreground='#ADDAFF' Content='清除设置'/>
   <TextBlock Foreground='#C9D7EF' FontSize='12' VerticalAlignment='Center' TextWrapping='Wrap'
     Text='配置和密钥仅本次启动有效。更换服务或地址后请重新填写密钥。'/>
  </DockPanel>
 </StackPanel>
 <TextBlock x:Name='Routes' Foreground='#ADDAFF' FontSize='12' Margin='2,4,2,0' TextWrapping='Wrap'/>
 <DockPanel x:Name='Body' Margin='2,4,0,0'>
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
  <Button DockPanel.Dock='Right' x:Name='Correct' Content='拒绝并纠正' MinWidth='106' Margin='0,0,10,0'
   ToolTip='拒绝本次操作并撤回这条顺序建议' Background='#1CFFFFFF' BorderBrush='#597794B8' Foreground='#F9FCFF'/>
  <Border/>
 </DockPanel>
 <TextBlock x:Name='Shortcut' Margin='2,7,0,0' FontSize='11.5' Foreground='#ABBFDE' TextWrapping='Wrap'/>
</StackPanel>";
}
