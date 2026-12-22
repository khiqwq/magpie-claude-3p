using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;
using System.Web.Script.Serialization;
using System.Windows.Forms;
using Microsoft.Win32;
using Microsoft.Win32.SafeHandles;
using Windows.Management.Deployment;
using Dict = System.Collections.Generic.Dictionary<string,object>;

[assembly: System.Reflection.AssemblyTitle("3P Claude")]
[assembly: System.Reflection.AssemblyProduct("3P Claude")]
[assembly: System.Reflection.AssemblyDescription("本地非官方增强版启动器")]

static class Desktop {
    const string Family = "Claude_pzs8sxrjxfjjc";
    public static readonly string Local = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
    public static readonly string Data = Path.Combine(Local, "Claude-3p");
    public static string App, Exe, Version, Arch, PackageFullName, Electron;
    static string RegisteredExe;
    public static JavaScriptSerializer Json = new JavaScriptSerializer { MaxJsonLength = 16777216, RecursionLimit = 130 };
    [DllImport("kernel32.dll", CharSet=CharSet.Unicode)]
    static extern uint GetFinalPathNameByHandle(SafeFileHandle file, StringBuilder path, uint length, uint flags);
    [DllImport("kernel32.dll")] static extern bool IsWow64Process2(IntPtr process, out ushort machine, out ushort native);
    [DllImport("user32.dll")] static extern bool SetProcessDPIAware();

    // Match the OS, the current user's registered main package and the actual
    // PE machine, independently of the architecture of Node used to build us.
    static string Machine() {
        ushort process, native;
        if(!Environment.Is64BitProcess || !IsWow64Process2(new IntPtr(-1),out process,out native))return null;
        return native==0x8664?"x64":native==0xaa64?"arm64":null;
    }
    static string CheckedExe(string file,string arch) {
        using(var f=File.OpenRead(file))using(var r=new BinaryReader(f)){
            if(r.ReadUInt16()!=0x5a4d)return null;
            f.Position=60; f.Position=r.ReadUInt32();
            if(r.ReadUInt32()!=0x4550 || r.ReadUInt16()!=(arch=="arm64"?0xaa64:0x8664))return null;
            var path=new StringBuilder(32768);
            uint size=GetFinalPathNameByHandle(f.SafeFileHandle,path,(uint)path.Capacity,0);
            if(size<5||size>=path.Capacity||!path.ToString().StartsWith(@"\\?\",StringComparison.Ordinal))return null;
            return path.ToString(4,(int)size-4);
        }
    }
    public static bool Detect() {
        App=Exe=RegisteredExe=Version=Arch=PackageFullName=Electron=null;
        string machine=Machine(); if(machine==null)return false;
        var pm=new PackageManager();
        var pkg=pm.FindPackagesForUser("",Family).Where(p=>!p.IsResourcePackage&&!p.IsFramework&&!p.IsBundle&&!p.IsOptional)
            .OrderByDescending(p=>new System.Version(p.Id.Version.Major,p.Id.Version.Minor,p.Id.Version.Build,p.Id.Version.Revision)).FirstOrDefault();
        if(pkg==null||pkg.IsDevelopmentMode||pkg.IsStub||!pkg.Status.VerifyIsOK()||pkg.Id.FamilyName!=Family)return false;
        string kind=pkg.SignatureKind.ToString();
        if(kind!="Developer"&&kind!="Store")return false;
        var v=pkg.Id.Version; var version=new System.Version(v.Major,v.Minor,v.Build,v.Revision);
        string full="Claude_"+version.ToString(4)+"_"+machine+"__pzs8sxrjxfjjc";
        if(pkg.Id.FullName!=full||pkg.Id.Architecture.ToString().ToLowerInvariant()!=machine)return false;
        var locations=new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        foreach(var volume in pm.FindPackageVolumes())if(!volume.IsOffline && Regex.IsMatch(volume.PackageStorePath,@"\A[a-z]:\\(?:[^\\]+\\)*WindowsApps\z",RegexOptions.IgnoreCase))
            locations.Add(Path.Combine(volume.PackageStorePath,full));
        string registered=pkg.InstalledLocation.Path;
        if(!locations.Contains(registered)||!String.Equals(pkg.EffectiveLocation.Path,registered,StringComparison.OrdinalIgnoreCase))return false;
        string original=Path.Combine(registered,@"app\Claude.exe"), exe=CheckedExe(original,machine);
        if(exe==null)return false;
        string app=Path.GetDirectoryName(exe), root=Path.GetDirectoryName(app);
        if(!locations.Contains(root)||!String.Equals(exe,Path.Combine(root,@"app\Claude.exe"),StringComparison.OrdinalIgnoreCase))return false;
        foreach(string file in new[]{root,app,exe,Path.Combine(app,"version"),Path.Combine(app,"resources"),
            Path.Combine(app,@"resources\app.asar"),Path.Combine(app,@"resources\ion-dist.asar"),Path.Combine(root,"AppxBlockMap.xml"),Path.Combine(root,"AppxSignature.p7x")})
            if((File.GetAttributes(file)&FileAttributes.ReparsePoint)!=0)return false;
        var fileInfo=FileVersionInfo.GetVersionInfo(exe);
        if(fileInfo.ProductName!="Claude"||(fileInfo.ProductVersion!=version.ToString(3)&&fileInfo.ProductVersion!=version.ToString(4)))return false;
        var runtime=new FileInfo(Path.Combine(app,"version")); if(runtime.Length>64)return false;
        string electron=File.ReadAllText(runtime.FullName).Trim();
        if(!Regex.IsMatch(electron,@"\A[1-9][0-9]*\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\z"))return false;
        App=app; Exe=exe; RegisteredExe=original; Version=version.ToString(3); Arch=machine; PackageFullName=full; Electron=electron;
        return true;
    }
    public static bool IsDesktop(Process p) {
        try { var path=p.MainModule.FileName; return Exe!=null && (String.Equals(path,Exe,StringComparison.OrdinalIgnoreCase)||String.Equals(path,RegisteredExe,StringComparison.OrdinalIgnoreCase)||Edition.IsLocal(path)); } catch { return false; }
    }
    public static bool Running() {return OfficialRunning()||Edition.Running()||Edition.Running(true);}
    public static bool OfficialRunning() {
        // A previous MSIX version may still own the profile after an update.
        foreach(var p in Process.GetProcessesByName("Claude"))using(p) {
            try {
                if(p.HasExited)continue;
                var path=p.MainModule.FileName;
                if(String.IsNullOrEmpty(path)||IsDesktop(p)||Regex.IsMatch(path,@"[\\/]Claude_[0-9.]+_(x64|arm64)__pzs8sxrjxfjjc[\\/]app[\\/]claude\.exe$",RegexOptions.IgnoreCase))return true;
                // The Code CLI is also called claude.exe but has no Desktop resources.
                if(File.Exists(Path.Combine(Path.GetDirectoryName(path),"resources","app.asar")))return true;
            }catch{try{if(!p.HasExited)return true;}catch{return true;}}
        }
        return false;
    }
    internal static bool Managed() {
        foreach(var view in new[]{RegistryView.Registry64,RegistryView.Registry32})
            foreach(var hive in new[]{RegistryHive.LocalMachine,RegistryHive.CurrentUser})
                using(var root=RegistryKey.OpenBaseKey(hive,view))using(var k=root.OpenSubKey(@"SOFTWARE\Policies\Claude"))
                    if(k!=null&&(k.ValueCount>0||k.SubKeyCount>0))return true;
        return false;
    }
    public static string Get(Dict d,string key) { object o; return d!=null && d.TryGetValue(key,out o) ? o as string : null; }
    static string LocalSetting(string file,string key) {
        try {
            var info=new FileInfo(Path.Combine(Data,file));
            if(info.Length>4194304 || (info.Attributes & FileAttributes.ReparsePoint)!=0) return null;
            return Get(Json.Deserialize<Dict>(File.ReadAllText(info.FullName)),key);
        } catch { return null; }
    }
    static bool IsThirdParty() {
        string mode=LocalSetting("claude_desktop_config.json","deploymentMode");
        if(mode!="3p" && mode!="custom-3p") return false;
        string id=LocalSetting(@"configLibrary\_meta.json","appliedId"); Guid guid;
        return Guid.TryParseExact(id,"D",out guid) && File.Exists(Path.Combine(Data,"configLibrary",id+".json"));
    }
    static int OSBuild() {
        using(var k=Registry.LocalMachine.OpenSubKey(@"SOFTWARE\Microsoft\Windows NT\CurrentVersion"))
            return Convert.ToInt32(k.GetValue("CurrentBuildNumber","0"));
    }
    static object Status() {
        bool found=Detect(); bool zh=false; bool? webChinese=null;
        if(found) try { zh=Chinese.HasCatalog(); webChinese=Chinese.HasWebCatalog(); } catch { }
        bool hints=false;
        System.Threading.Mutex m;
        if(System.Threading.Mutex.TryOpenExisting(@"Local\MagpieClaude3PHints-v1",out m)) {using(m) hints=true;}
        bool official=OfficialRunning(),local=Edition.Running(),other=Edition.Running(true),win11=OSBuild()>=22000;
        int matched=found?Edition.Check(false):0;
        return new {installed=found,version=Version,arch=Arch,running=official||local||other,chinese=zh,webChinese=webChinese,hints=hints,
                    platform="win32",editionFolder=Edition.Folder,traditionalMatched=Edition.TraditionalMatched,toolsSwitch=matched>0,
                    editionManagement=matched>0&&Edition.Management,editionStartedAt=local?Edition.StartedAt():0,
                    officialRunning=official,editionRunning=local,otherEditionRunning=other,editionMatched=matched,editionReady=matched>0,editionTools=matched>0,
                    editionTotal=Edition.Total,needsBuild=matched==0,supported=found&&win11,managed=Managed(),win11=win11,active=IsThirdParty()};
    }
    static void Output(object data) {
        byte[] msg=Encoding.UTF8.GetBytes(Json.Serialize(data)); var stdout=Console.OpenStandardOutput();
        stdout.Write(msg,0,msg.Length);stdout.Flush();
    }
    internal static bool CanOpen() { return Detect() && OSBuild()>=22000 && !Managed() && IsThirdParty() && Edition.ProfileSupported(); }
    [STAThread] static int Main(string[] args) {
        string op=args.Length==0 ? "open" : args[0];
        try {
            SetProcessDPIAware(); Application.EnableVisualStyles(); Application.SetCompatibleTextRenderingDefault(false);
            if(op=="--probe") Output(Status());
            else if(op=="--resources") {
                if(!Detect()) return 1;
                Output(new {version=Version,arch=Arch,resources=Path.Combine(App,"resources")});
            }
            else if(op=="--check-dictionary") { if(!Detect()) return 1; Output(Chinese.Check()); }
            else if(op=="--verify-edition") {
                int matched=CanOpen()?Edition.Check(true):0;
                Output(new{ok=matched>0,matched=matched});return matched>0?0:1;
            } else if(op=="open"||op=="--open-edition") {
                var error=Edition.Start();
                if(op=="--open-edition")Output(new{ok=error==null,error=error});
                else if(error!=null){MessageBox.Show(error,"Claude 3P",MessageBoxButtons.OK,MessageBoxIcon.Warning);return 1;}
            } else if(op=="--assist" && CanOpen()) Chinese.Run(true);
            else return 2;
            return 0;
        } catch {
            if(op=="open" || op=="--assist") MessageBox.Show("启动失败，请检查原版安装及 3P 配置。", "Claude 3P", MessageBoxButtons.OK, MessageBoxIcon.Warning);
            else Output(new{error="Windows 操作未完成，请检查原版安装或配置后重试。"});
            return 1;
        }
    }
}
