using System;
using System.IO;
using System.Text;
using System.Linq;
using System.Drawing;
using System.Diagnostics;
using System.Collections.Generic;
using System.Text.RegularExpressions;
using System.Windows.Automation;
using System.Windows.Forms;
using System.Threading;
using Dict=System.Collections.Generic.Dictionary<string,object>;

// Only look up public control labels, in memory. No injection, network, screen capture or clipboard.
static class Chinese {
    static readonly Dictionary<string,string> words=new Dictionary<string,string>(StringComparer.OrdinalIgnoreCase);
    static readonly Regex safe=new Regex(@"^[A-Za-z][A-Za-z .…/\-+&'’()]{0,74}$");
    static readonly HashSet<ControlType> types=new HashSet<ControlType>{ControlType.Button,ControlType.MenuItem,ControlType.TabItem,ControlType.CheckBox,ControlType.RadioButton,ControlType.SplitButton,ControlType.HeaderItem};
    const string Basic="New chat=新建对话|New task=新建任务|New session=新建会话|Start a new chat=发起新对话|Start a new task=开始新任务|Chat=对话|Chats=对话|Cowork=协作|Code=编程|Settings=设置|General=通用|Account=账户|Profile=个人资料|Language=语言|Help=帮助|Edit=编辑|File=文件|View=视图|Window=窗口|Search=搜索|Search chats=搜索对话|Search sessions=搜索会话|Customize=自定义|Recents=最近使用|Recent=最近使用|History=历史记录|New project=新建项目|Projects=项目|Artifacts=作品|Connectors=连接器|Tools=工具|Skills=技能|Plugins=插件|Scheduled=定时任务|Scheduled tasks=定时任务|Manage=管理|Permissions=权限|Browser=浏览器|Open browser=打开浏览器|Built-in browser=内置浏览器|Computer use=操作电脑|Open sidebar=打开侧栏|Show sidebar=显示侧栏|Hide sidebar=隐藏侧栏|Close sidebar=关闭侧栏|Toggle sidebar=切换侧栏|Open menu=打开菜单|Main menu=主菜单|More=更多|More options=更多选项|New=新建|Send=发送|Send message=发送消息|Stop=停止|Cancel=取消|Retry=重试|Continue=继续|Allow=允许|Allow once=允许一次|Deny=拒绝|Always allow=始终允许|Apply=应用|Apply changes=应用更改|Save=保存|Save changes=保存更改|Close=关闭|Open=打开|Done=完成|Copy=复制|Paste=粘贴|Cut=剪切|Undo=撤销|Redo=重做|Delete=删除|Archive=归档|Rename=重命名|Pin=置顶|Unpin=取消置顶|Share=分享|Download=下载|Upload=上传|Attach=添加附件|Add files=添加文件|Select folder=选择文件夹|Open folder=打开文件夹|Preview=预览|Terminal=终端|Tasks=任务|Changes=更改|Files=文件|Review=审阅|Back=返回|Forward=前进|Refresh=刷新|Reload=重新加载|Expand=展开|Collapse=折叠|Maximize=最大化|Minimize=最小化|Restore=还原|Exit=退出|Model=模型|Select model=选择模型|Auto=自动|Appearance=外观|Light=浅色|Dark=深色|Developer=开发者|Troubleshooting=故障排查|Configure Third-Party Inference=配置第三方推理|Allow the built-in browser=允许使用内置浏览器|Desktop app=桌面应用|Extensions=扩展|Capabilities=功能|Connection=连接|Enable Developer Mode=启用开发者模式|Check for updates=检查更新|Relaunch now=立即重启|Ask before edits=编辑前询问|Accept edits=接受编辑|Plan mode=计划模式|Add=添加|Remove=移除|Sign in=登录|Sign out=退出登录";
    static string Norm(string s) { return (s??"").Trim().TrimEnd('.','…').TrimEnd(); }
    static Dict Child(Dict d,string name) { return (Dict)d[name]; }
    // Read existing public application assets only. Never execute a bundle.
    static Dict Catalog(string archive,string path,bool headerOnly) {
        using(var f=File.Open(Path.Combine(Desktop.App,"resources",archive),FileMode.Open,FileAccess.Read,FileShare.ReadWrite|FileShare.Delete))
        using(var r=new BinaryReader(f,Encoding.UTF8)) {
            if(r.ReadInt32()!=4) throw new InvalidDataException();
            long data=8L+r.ReadUInt32(); r.ReadUInt32(); int size=r.ReadInt32();
            if(size<=0 || size>12000000 || data<size+16 || data>f.Length) throw new InvalidDataException();
            Dict entry=Desktop.Json.Deserialize<Dict>(Encoding.UTF8.GetString(r.ReadBytes(size)));
            foreach(string name in path.Split('/')) entry=Child(Child(entry,"files"),name);
            if(headerOnly) return entry;
            int length=Convert.ToInt32(entry["size"]); long pos=data+Convert.ToInt64(entry["offset"]);
            if(length<1 || length>12000000 || pos<data || pos>f.Length-length) throw new InvalidDataException();
            f.Position=pos; return Desktop.Json.Deserialize<Dict>(Encoding.UTF8.GetString(r.ReadBytes(length)));
        }
    }
    public static bool HasCatalog() { return Catalog("app.asar","resources/i18n/zh-Hans.json",true).ContainsKey("offset"); }
    // The 3P language picker uses the web bundle, not the shell catalog above.
    public static bool HasWebCatalog() {
        try { return Catalog("ion-dist.asar","i18n/zh-Hans.json",true).ContainsKey("offset"); }
        catch (KeyNotFoundException) { return false; }
    }
    static int Merge(Dict en,Dict zh) {
        int before=words.Count;
        foreach(var pair in en) {
            string a=Norm(pair.Value as string), b=Norm(Desktop.Get(zh,pair.Key));
            if(a.Length<2 || !safe.IsMatch(a) || b.Length<1 || b.Length>65 || b.IndexOfAny(new[]{'\r','\n','{','<','\0'})>=0 || !Regex.IsMatch(b,@"[㐀-鿿]")) continue;
            if(!words.ContainsKey(a)) words.Add(a,b);
        }
        return words.Count-before;
    }
    public static object Check() {
        foreach(var item in Basic.Split('|')) { string[] parts=item.Split('='); words[parts[0]]=parts[1]; }
        int manual=words.Count, app=0,cached=0;
        try { app=Merge(Catalog("app.asar","resources/i18n/en-US.json",false),Catalog("app.asar","resources/i18n/zh-Hans.json",false)); } catch { }
        try {
            string dir=Path.Combine(Desktop.Local,@"claude-desktop-3p-zh\catalogs\zh-Hans\base");
            if(Directory.Exists(dir)) {
                var file=new DirectoryInfo(dir).GetFiles("*.json").Where(f=>Regex.IsMatch(f.Name,@"^[a-f0-9]{64}\.json$") && f.Length<12000000 && (f.Attributes&FileAttributes.ReparsePoint)==0).OrderByDescending(f=>f.LastWriteTimeUtc).FirstOrDefault();
                if(file!=null) {
                    var info=new FileInfo(Path.ChangeExtension(file.FullName,".meta.json"));
                    if(!info.Exists || info.Length>4096 || (info.Attributes&FileAttributes.ReparsePoint)!=0) throw new InvalidDataException();
                    var meta=Desktop.Json.Deserialize<Dict>(File.ReadAllText(info.FullName));
                    byte[] bytes=File.ReadAllBytes(file.FullName);
                    using(var h=System.Security.Cryptography.SHA256.Create()) {
                        if(Desktop.Get(meta,"locale")=="zh-Hans" && Desktop.Get(meta,"kind")=="base" && Desktop.Get(meta,"sha256")==Path.GetFileNameWithoutExtension(file.Name) &&
                           BitConverter.ToString(h.ComputeHash(bytes)).Replace("-","").Equals(Desktop.Get(meta,"responseHash"),StringComparison.OrdinalIgnoreCase))
                            cached=Merge(Catalog("ion-dist.asar","i18n/en-US.json",false),Desktop.Json.Deserialize<Dict>(Encoding.UTF8.GetString(bytes)));
                    }
                }
            }
        } catch { }
        return new {manual=manual,app=app,cached=cached,total=words.Count,ok=words.ContainsKey("Settings")};
    }
    sealed class Hint : Form {
        readonly Label label=new Label();
        protected override bool ShowWithoutActivation { get { return true; } }
        protected override CreateParams CreateParams { get { var p=base.CreateParams; p.ExStyle |= 0x08000000|0x00000080|0x00000020; return p; } }
        public Hint() {
            FormBorderStyle=FormBorderStyle.None; ShowInTaskbar=false; StartPosition=FormStartPosition.Manual; TopMost=true;
            BackColor=Color.FromArgb(40,40,44); ForeColor=Color.White; Font=new Font("Microsoft YaHei UI",10);
            label.AutoSize=true; label.Padding=new Padding(9,5,9,5); label.UseMnemonic=false; Controls.Add(label);
        }
        public void Display(string text,Point p) {
            label.Text=text; ClientSize=label.PreferredSize; Rectangle area=Screen.FromPoint(p).WorkingArea;
            Location=new Point(Math.Min(p.X+14,area.Right-Width),p.Y+Height+24>area.Bottom?p.Y-Height-8:p.Y+23); Show();
        }
    }
    [System.Runtime.InteropServices.DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [System.Runtime.InteropServices.DllImport("user32.dll")] static extern IntPtr WindowFromPoint(Point point);
    [System.Runtime.InteropServices.DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr window,out int pid);
    static string At(Point p) {
        int pid,front;
        GetWindowThreadProcessId(GetForegroundWindow(),out front);
        GetWindowThreadProcessId(WindowFromPoint(p),out pid);
        if(pid<=0 || pid!=front) return null;
        using(var owner=Process.GetProcessById(pid)) if(!Desktop.IsDesktop(owner)) return null;
        var e=AutomationElement.FromPoint(new System.Windows.Point(p.X,p.Y)); if(e==null) return null;
        using(var proc=Process.GetProcessById(e.Current.ProcessId)) if(!Desktop.IsDesktop(proc)) return null;
        for(int n=0;n<3 && e!=null;n++,e=TreeWalker.ControlViewWalker.GetParent(e)) {
            if(e.Current.IsPassword || e.Current.ControlType==ControlType.Edit || e.Current.ControlType==ControlType.Document) return null;
            if(!types.Contains(e.Current.ControlType)) continue;
            string key=Norm(e.Current.Name), value; if(key.Length>0 && key.Length<=75 && words.TryGetValue(key,out value)) return value;
        }
        return null;
    }
    public static void Run(bool toggle) {
        using(var mutex=new Mutex(false,@"Local\MagpieClaude3PHints-v1"))
        using(var stop=new EventWaitHandle(false,EventResetMode.AutoReset,@"Local\MagpieClaude3PHintsStop-v1")) {
            bool acquired; try {acquired=mutex.WaitOne(0);} catch(AbandonedMutexException){acquired=true;}
            if(!acquired) { if(toggle) stop.Set(); return; }
            try {
                Check(); bool seen=false; int ticks=0, idle=0; Point last=Point.Empty; var started=DateTime.UtcNow;
                using(var hint=new Hint()) using(var timer=new System.Windows.Forms.Timer()) {
                    timer.Interval=170;
                    timer.Tick+=delegate {
                        if(stop.WaitOne(0)) {Application.ExitThread();return;}
                        if((ticks++%12)==0) {
                            if(Desktop.Running()) seen=true;
                            else if(seen || (DateTime.UtcNow-started).TotalSeconds>30) { Application.ExitThread();return; }
                        }
                        var p=Cursor.Position;
                        if(p!=last) {last=p; idle=0; hint.Hide();return;}
                        if(++idle==3 && seen) {try {string text=At(p); if(text!=null) hint.Display(text,p);} catch { }}
                        if(idle==25) hint.Hide();
                    };
                    timer.Start(); Application.Run();
                }
            } finally { mutex.ReleaseMutex(); }
        }
    }
}
