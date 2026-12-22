// Local-only Windows Speech UI. No network, files, synthetic keystrokes or clipboard.
using System;
using System.Drawing;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Speech.Recognition;
using System.Speech.Synthesis;
using System.Text;
using System.Windows.Forms;

static class Voice {
    [STAThread]
    static int Main(string[] args) {
        if (args.Length != 1) return 2;
        try {
            Console.InputEncoding = Console.OutputEncoding = new UTF8Encoding(false, true);
            if (args[0] == "--self-test") return Check(false);
            if (args[0] == "--inline-self-test") return Check(true);
            if (args[0] == "--inline-stop-self-test") return Check(true, true);
            if (args[0] == "inline") return Inline(null, null);
            Application.EnableVisualStyles();
            if (args[0] == "speak") {
                string text = Console.In.ReadToEnd();
                if (String.IsNullOrWhiteSpace(text) || text.Length > 12000) return 2;
                using (var voice = new SpeechSynthesizer()) {
                    SelectLanguage(voice, text.Any(c => c >= 0x3400 && c <= 0x9fff) ? "zh" : "en");
                    voice.Speak(text);
                }
                return 0;
            }
            if (args[0] != "dictate") return 2;
            using (var window = new Dictation()) {
                if (window.ShowDialog() == DialogResult.OK) Console.Write(window.Result);
            }
            return 0;
        } catch (Exception) { return 1; }
    }
    static void SelectLanguage(SpeechSynthesizer synth, string language) {
        var voice = synth.GetInstalledVoices().FirstOrDefault(v => v.Enabled && v.VoiceInfo.Culture.TwoLetterISOLanguageName == language);
        if (voice != null) synth.SelectVoice(voice.VoiceInfo.Name);
    }
    // The composer starts directly. Its only input is one stop line, or EOF
    // when the owning process disappears. Audio stays in System.Speech.
    static int Inline(Stream sample, RecognizerInfo recognizer, bool testStop = false) {
        if (recognizer == null) {
            var choices = SpeechRecognitionEngine.InstalledRecognizers();
            recognizer = choices.FirstOrDefault(r => r.Culture.Name == CultureInfo.CurrentUICulture.Name) ?? choices.FirstOrDefault();
        }
        if (recognizer == null) return 3;
        using (var done = new System.Threading.ManualResetEvent(false))
        using (var engine = new SpeechRecognitionEngine(recognizer)) {
            var draft = new StringBuilder();
            bool stopping = false, cancelled = false;
            int failure = 0;
            try { engine.LoadGrammar(new DictationGrammar()); }
            catch (Exception) { return 3; }
            engine.SpeechRecognized += delegate(object sender, SpeechRecognizedEventArgs e) {
                string part = e.Result.Text.Trim();
                if (part.Length == 0) return;
                bool space = draft.Length > 0 && recognizer.Culture.TwoLetterISOLanguageName != "zh";
                if (draft.Length + part.Length + (space ? 1 : 0) > 4000) { failure = 7; return; }
                if (space) draft.Append(' ');
                draft.Append(part);
            };
            engine.RecognizeCompleted += delegate(object sender, RecognizeCompletedEventArgs e) {
                if (e.Error != null) failure = 1;
                cancelled = e.Cancelled;
                done.Set();
            };
            try {
                if (sample == null) engine.SetInputToDefaultAudioDevice();
                else engine.SetInputToWaveStream(sample);
                engine.RecognizeAsync(RecognizeMode.Multiple);
            } catch (Exception) { return sample == null ? 5 : 1; }
            Console.Write("ready\n"); Console.Out.Flush();
            if (sample == null || testStop) {
                var stop = System.Threading.Tasks.Task.Run(() => Console.ReadLine());
                int signal = System.Threading.WaitHandle.WaitAny(new System.Threading.WaitHandle[] {
                    done, ((IAsyncResult)stop).AsyncWaitHandle }, 60000);
                if (signal == 1 && stop.Result != "stop") return 1;
                // A disappearing input or a test wave reaching EOF is not a stop.
                if (signal == 0 || done.WaitOne(0)) return sample == null ? 5 : 1;
                if (testStop && signal != 1) return 1;
                stopping = true;
                engine.RecognizeAsyncStop();
            }
            if (!done.WaitOne(8000)) return 6;
            // SAPI also reports Cancelled after a graceful RecognizeAsyncStop.
            // Only our stop line or the 60 s limit may keep the final phrases.
            if (failure != 0) return failure;
            if (cancelled && !stopping) return 1;
            Console.Write(draft.ToString());
            return 0;
        }
    }
    // Offline round trip for diagnostics. Never requests the default audio device.
    static int Check(bool inline, bool testStop = false) {
        var installed = SpeechRecognitionEngine.InstalledRecognizers();
        if (installed.Count == 0) return 3;
        using (var engine = new SpeechRecognitionEngine(installed[0]))
        using (var synth = new SpeechSynthesizer())
        using (var sample = new MemoryStream()) {
            string lang = installed[0].Culture.TwoLetterISOLanguageName;
            SelectLanguage(synth, lang);
            var phrase = lang == "zh" ? "今天天气很好" : "Good morning";
            synth.SetOutputToWaveStream(sample);
            // Leave enough input for a real stdin stop before the end of the wave.
            for (int i = 0; i < (testStop ? 5 : 1); ++i) synth.Speak(phrase);
            synth.SetOutputToNull();
            sample.Position = 0;
            if (inline) return Inline(sample, installed[0], testStop);
            engine.LoadGrammar(new DictationGrammar());
            engine.SetInputToWaveStream(sample);
            var result = engine.Recognize(TimeSpan.FromSeconds(5));
            Console.WriteLine("language={0} waveBytes={1} recognized={2} exact={3}", lang, sample.Length,
              result != null, result != null && result.Text.Replace(" ", "").TrimEnd('.', '。') == phrase.Replace(" ", ""));
            return result == null ? 4 : 0;
        }
    }
}

sealed class Dictation : Form {
    readonly Label status = new Label { Dock = DockStyle.Top, Height = 46, Text = "点击“开始听写”后才会使用麦克风。仅在本机识别，最长 60 秒。" };
    readonly ComboBox language = new ComboBox { Width = 124, DropDownStyle = ComboBoxStyle.DropDownList };
    readonly Button listen = new Button { Text = "开始听写", AutoSize = true };
    readonly Button insert = new Button { Text = "插入草稿", Enabled = false, AutoSize = true, DialogResult = DialogResult.OK };
    readonly TextBox draft = new TextBox { Dock = DockStyle.Fill, Multiline = true, MaxLength = 4000, ScrollBars = ScrollBars.Vertical };
    readonly Timer timer = new Timer { Interval = 60000 };
    SpeechRecognitionEngine engine;
    public string Result { get { return draft.Text.Trim(); } }
    public Dictation() {
        Text = "3P Claude · 本机听写"; Padding = new Padding(16); StartPosition = FormStartPosition.CenterScreen;
        Font = SystemFonts.MessageBoxFont; AutoScaleMode = AutoScaleMode.Dpi;
        ClientSize = new Size(492, 252); MinimumSize = new Size(474, 260);
        var cancel = new Button { Text = "取消", AutoSize = true, DialogResult = DialogResult.Cancel };
        CancelButton = cancel;
        var actions = new FlowLayoutPanel { Dock = DockStyle.Bottom, Height = 47, Padding = new Padding(0, 9, 0, 0) };
        actions.Controls.AddRange(new Control[] { language, listen, insert, cancel });
        Controls.Add(draft); Controls.Add(actions); Controls.Add(status);
        foreach (var item in SpeechRecognitionEngine.InstalledRecognizers()) language.Items.Add(item);
        language.DisplayMember = "Name";
        if (language.Items.Count > 0) {
            language.SelectedIndex = 0;
            foreach (RecognizerInfo info in language.Items) if (info.Culture.Name == CultureInfo.CurrentUICulture.Name) language.SelectedItem = info;
        } else {
            status.Text = "未检测到本机识别语言。请安装 Windows 语音包，或在输入框按 Win + H 使用系统听写。";
            listen.Enabled = false;
        }
        draft.TextChanged += delegate { insert.Enabled = engine == null && Result.Length > 0; };
        listen.Click += delegate { if (engine == null) StartListening(); else StopListening(); };
        timer.Tick += delegate { StopListening(); };
        FormClosing += delegate { Release(); timer.Dispose(); };
    }
    void Release() {
        timer.Stop();
        var active = engine; engine = null;
        if (active != null) { active.RecognizeAsyncCancel(); active.Dispose(); }
    }
    void StartListening() {
        try {
            var active = new SpeechRecognitionEngine((RecognizerInfo)language.SelectedItem);
            engine = active;
            active.LoadGrammar(new DictationGrammar());
            active.SpeechRecognized += delegate(object sender, SpeechRecognizedEventArgs e) {
                if (engine != sender || IsDisposed) return;
                var added = (Result.Length > 0 ? " " : "") + e.Result.Text;
                if (draft.TextLength + added.Length <= draft.MaxLength) draft.AppendText(added);
            };
            active.RecognizeCompleted += delegate(object sender, RecognizeCompletedEventArgs e) {
                if (engine != sender || IsDisposed) return;
                timer.Stop(); engine = null; active.Dispose();
                status.Text = e.Error != null ? "听写已停止。请检查麦克风权限和语音包。" : "麦克风已关闭。检查文字后插入草稿，不会自动发送。";
                language.Enabled = listen.Enabled = true; listen.Text = "开始听写";
                insert.Enabled = Result.Length > 0;
            };
            active.SetInputToDefaultAudioDevice(); active.RecognizeAsync(RecognizeMode.Multiple);
            listen.Text = "停止听写"; status.Text = "正在听写 · 最长 60 秒。点停止可检查文字，取消不插入。";
            language.Enabled = insert.Enabled = false; timer.Start();
        } catch (Exception) {
            Release(); status.Text = "无法开始，请检查麦克风权限及听写语言。也可以在输入框按 Win + H。";
        }
    }
    void StopListening() {
        timer.Stop();
        if (engine == null) return;
        listen.Enabled = false; status.Text = "正在结束听写…"; engine.RecognizeAsyncStop();
    }
}
