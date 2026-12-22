using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Reflection;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using Dict=System.Collections.Generic.Dictionary<string,object>;

// Never take a folder, version or digest from a mutable manifest. A launcher
// follows Windows registration for detection but is bound to one exact build.
static class Edition {
    const string Name="Claude-3P";
    const string LegacyName="Claude-3P-Desktop";
    static readonly byte[] Embedded=ReadEmbedded();
    static byte[] ReadEmbedded(){
        using(var s=Assembly.GetExecutingAssembly().GetManifestResourceStream("edition.json"))
        using(var data=new MemoryStream()){s.CopyTo(data);return data.ToArray();}
    }
    internal static readonly string Folder=ReadBuildFolder();
    internal static int TraditionalMatched,Total;
    internal static bool Management;
    static string ReadBuildFolder(){
        var info=Desktop.Json.Deserialize<Dict>(Encoding.UTF8.GetString(Embedded));
        var version=Desktop.Get(info,"version");var folder=Desktop.Get(info,"folder");
        if(version==null||!Regex.IsMatch(version,@"\A[0-9]+\.[0-9]+\.[0-9]+\z")||folder==null||
            !Regex.IsMatch(folder,@"\AClaude-3P-"+Regex.Escape(version)+@"-local-[0-9a-f]{16}\z"))throw new InvalidDataException();
        return folder;
    }
    static readonly string Root=Path.Combine(AppDomain.CurrentDomain.BaseDirectory,Folder);
    static readonly string Exe=Path.Combine(Root,Name+".exe");
    static readonly string Manifest=Path.Combine(Root,"edition.json");
    static readonly string[] Required={Name+".exe","Magpie-Voice.exe","version",@"resources\app.asar",@"resources\ion-dist.asar"};
    internal static bool IsLocal(string path){return String.Equals(path,Exe,StringComparison.OrdinalIgnoreCase);}
    internal static bool Running(bool other=false){
        // The Windows notification shortcut follows a same-named stub. Ignore
        // our launcher, not the program in a build folder or an older edition.
        string stub=Path.Combine(AppDomain.CurrentDomain.BaseDirectory,Name+".exe");
        foreach(string name in new[]{Name,LegacyName})
            foreach(var p in Process.GetProcessesByName(name))using(p){
                try{
                    if(p.HasExited)continue;
                    string path=p.MainModule.FileName;
                    if(String.Equals(path,stub,StringComparison.OrdinalIgnoreCase))continue;
                    if(IsLocal(path)!=other)return true;
                }catch{try{if(other&&!p.HasExited)return true;}catch{if(other)return true;}}
            }
        return false;
    }
    // Use the oldest process for this exact build, not a newer renderer or the stub.
    internal static long StartedAt(){
        long first=0;
        foreach(var p in Process.GetProcessesByName(Name))using(p){
            try{
                if(p.HasExited||!IsLocal(p.MainModule.FileName))continue;
                long ms=(p.StartTime.ToUniversalTime().Ticks-621355968000000000L)/TimeSpan.TicksPerMillisecond;
                if(first==0||ms<first)first=ms;
            }catch{ /* An unavailable start time isn't evidence of a stale connection. */ }
        }
        return first;
    }
    static bool Plain(string p){return (File.GetAttributes(p)&FileAttributes.ReparsePoint)==0;}
    static string Hash(Stream stream){
        using(var h=new SHA256Cng())return BitConverter.ToString(h.ComputeHash(stream)).Replace("-","").ToLowerInvariant();
    }
    static string FileHash(string path){using(var f=File.OpenRead(path))return Hash(f);}
    static void CheckFiles(string folder,Dict expected){
        foreach(string path in Directory.EnumerateFileSystemEntries(folder)){
            if(!Plain(path))throw new InvalidDataException();
            if(Directory.Exists(path)){CheckFiles(path,expected);continue;}
            if(path==Manifest)continue;
            string key=path.Substring(Root.Length+1).Replace('\\','/');
            string sum=Desktop.Get(expected,key);
            if(sum==null || !Regex.IsMatch(sum,@"\A[a-f0-9]{64}\z") || FileHash(path)!=sum)throw new InvalidDataException();
            expected.Remove(key);
        }
    }
    static bool SameSource(Dict info){
        if(Desktop.Get(info,"version")!=Desktop.Version||Desktop.Get(info,"arch")!=Desktop.Arch||
           Desktop.Get(info,"packageFullName")!=Desktop.PackageFullName||Desktop.Get(info,"electron")!=Desktop.Electron)return false;
        var package=Path.GetDirectoryName(Desktop.App);
        return FileHash(Path.Combine(package,"AppxBlockMap.xml"))==Desktop.Get(info,"sourceBlockMap")&&
               FileHash(Path.Combine(package,"AppxSignature.p7x"))==Desktop.Get(info,"sourceSignature");
    }
    internal static int Check(bool full){
        TraditionalMatched=Total=0;
        try{
            if(!Directory.Exists(Root)||!Plain(Root)||!Plain(Path.Combine(Root,"resources"))||!Plain(Manifest))return 0;
            if(new FileInfo(Manifest).Length!=Embedded.LongLength)return 0;
            using(var trusted=new MemoryStream(Embedded))if(FileHash(Manifest)!=Hash(trusted))return 0;
            var info=Desktop.Json.Deserialize<Dict>(Encoding.UTF8.GetString(Embedded));
            if(!SameSource(info)||Desktop.Get(info,"locale")!="zh-Hans"||Desktop.Get(info,"desktopTools")!="local-tools-v2")return 0;
            int matched=(int)info["matched"],traditional=(int)info["traditional"],total=(int)info["total"];
            if(matched<1||matched>total||traditional<1||traditional>total)return 0;
            var expected=(Dict)info["files"];
            foreach(string name in Required){
                string path=Path.Combine(Root,name);
                if(!File.Exists(path)||!Plain(path)||!expected.ContainsKey(name.Replace('\\','/')))return 0;
            }
            if(full){
                if(FileHash(Desktop.Exe)!=Desktop.Get(info,"sourceExe"))return 0;
                CheckFiles(Root,expected);
                if(expected.Count!=0)return 0;
            }
            object manager;
            Management=info.TryGetValue("managerVersion",out manager)&&Object.Equals(manager,1);
            TraditionalMatched=traditional;Total=total;return matched;
        }catch{return 0;}
    }
    static bool Updating(){return File.Exists(Path.Combine(AppDomain.CurrentDomain.BaseDirectory,".mp-build.lock"));}
    internal static string Start(){
        if(Updating())return "请等待本地构建或版本操作完成。";
        if(!Desktop.CanOpen())return "当前原版安装或 3P 配置不适用本地增强版。";
        if(Desktop.OfficialRunning())return "请先在原版选择 File → Exit（文件 → 退出），再打开第三方版。不会自动关闭会话。";
        if(Running(true))return "请先在其他第三方版中选择「文件 → 退出」，再打开增强版。";
        if(Check(true)==0)return "未找到与原版匹配的完整增强版。请检查文件或重新构建。";
        if(!Desktop.CanOpen()||Check(false)==0||Desktop.OfficialRunning()||Running(true)||Updating())return "启动前版本、配置或进程已更改，请刷新后重试。";
        var start=new ProcessStartInfo(Exe){WorkingDirectory=Root,UseShellExecute=true};
        using(var p=Process.Start(start)){
            if(p==null || (p.WaitForExit(2000)&&!Running()))return "第三方版未能保持运行，请先从原版入口打开。";
        }
        return null;
    }
    internal static bool ProfileSupported(){
        try{
            var folder=Path.Combine(Desktop.Data,"configLibrary");
            if(!Plain(Desktop.Data)||!Plain(folder))return false;
            var meta=Path.Combine(folder,"_meta.json");
            if(!Plain(meta)||new FileInfo(meta).Length>4194304)return false;
            var id=Desktop.Get(Desktop.Json.Deserialize<Dict>(File.ReadAllText(meta)),"appliedId");
            Guid parsed;if(!Guid.TryParseExact(id,"D",out parsed))return false;
            var profile=Path.Combine(folder,id+".json");
            if(!Plain(profile)||new FileInfo(profile).Length>4194304)return false;
            var values=Desktop.Json.Deserialize<Dict>(File.ReadAllText(profile));
            foreach(var key in values.Keys)if(Regex.IsMatch(key,"^(bootstrap|inferenceBootstrap|adminConsole|managedOverlay)",RegexOptions.IgnoreCase))return false;
            object host;
            if(values.TryGetValue("selfHostedUrl",out host)&&host!=null&&!String.Equals(host,""))return false;
            return !String.IsNullOrWhiteSpace(Desktop.Get(values,"inferenceProvider"));
        }catch{return false;}
    }
}
