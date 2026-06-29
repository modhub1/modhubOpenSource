using System.Diagnostics;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Text.Json;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

namespace ModHub;

public sealed class AppForm : Form
{
    private const int WmNcButtonDown = 0x00A1;
    private const int WmNcHitTest = 0x0084;
    private const int HtCaption = 0x0002;
    private const int HtClient = 0x0001;
    private const int HtLeft = 10;
    private const int HtRight = 11;
    private const int HtTop = 12;
    private const int HtTopLeft = 13;
    private const int HtTopRight = 14;
    private const int HtBottom = 15;
    private const int HtBottomLeft = 16;
    private const int HtBottomRight = 17;
    private const int ResizeGripSize = 8;

    private static readonly JsonSerializerOptions Json = new()
    {
        PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
        PropertyNameCaseInsensitive = true
    };

    private readonly Settings _set;
    private readonly Game _game;
    private readonly Bep _bep;
    private readonly ModDb _db;
    private readonly Mods _mods;
    private readonly Auth _auth;
    private readonly WebView2 _web;
    private Cfg _cfg;
    private AuthTokens? _tokens;
    private bool _ready;

    public AppForm()
    {
        _set = new Settings();
        _cfg = _set.Load();
        _game = new Game();
        _bep = new Bep();
        _db = new ModDb(_set.ModsPath);
        _mods = new Mods(_bep, _db);
        _auth = new Auth();
        _web = new WebView2();

        InitUi();
    }

    protected override async void OnLoad(EventArgs e)
    {
        base.OnLoad(e);
        _auth.Start(OnAuth);
        await InitWebAsync();
    }

    protected override void Dispose(bool disposing)
    {
        if (disposing)
        {
            _auth.Dispose();
        }

        base.Dispose(disposing);
    }

    protected override async void OnShown(EventArgs e)
    {
        base.OnShown(e);
        await FirstBepAsync();
    }

    protected override void WndProc(ref Message m)
    {
        if (m.Msg == WmNcHitTest)
        {
            base.WndProc(ref m);
            if ((int)m.Result != HtClient)
            {
                return;
            }

            var cursor = PointToClient(Cursor.Position);
            var left = cursor.X <= ResizeGripSize;
            var right = cursor.X >= ClientSize.Width - ResizeGripSize;
            var top = cursor.Y <= ResizeGripSize;
            var bottom = cursor.Y >= ClientSize.Height - ResizeGripSize;

            m.Result = (IntPtr)(top && left ? HtTopLeft
                : top && right ? HtTopRight
                : bottom && left ? HtBottomLeft
                : bottom && right ? HtBottomRight
                : left ? HtLeft
                : right ? HtRight
                : top ? HtTop
                : bottom ? HtBottom
                : HtClient);
            return;
        }

        base.WndProc(ref m);
    }

    private void InitUi()
    {
        SuspendLayout();

        AutoScaleMode = AutoScaleMode.Font;
        BackColor = ColorTranslator.FromHtml("#0f0f0f");
        ClientSize = new Size(1240, 780);
        DoubleBuffered = true;
        FormBorderStyle = FormBorderStyle.None;
        var processPath = Environment.ProcessPath;
        if (!string.IsNullOrWhiteSpace(processPath) && File.Exists(processPath))
        {
            Icon = Icon.ExtractAssociatedIcon(processPath);
        }
        MinimumSize = new Size(980, 620);
        StartPosition = FormStartPosition.CenterScreen;
        Text = "ModHub";

        _web.AllowExternalDrop = false;
        _web.BackColor = ColorTranslator.FromHtml("#0f0f0f");
        _web.Dock = DockStyle.Fill;
        Controls.Add(_web);

        ResumeLayout(false);
    }

    private async Task InitWebAsync()
    {
        Directory.CreateDirectory(_set.WebDir);
        var environment = await CoreWebView2Environment.CreateAsync(userDataFolder: _set.WebDir);
        await _web.EnsureCoreWebView2Async(environment);

        _web.CoreWebView2.Settings.AreDefaultContextMenusEnabled = false;
        _web.CoreWebView2.Settings.AreDevToolsEnabled = false;
        _web.CoreWebView2.Settings.AreBrowserAcceleratorKeysEnabled = false;
        _web.CoreWebView2.Settings.IsZoomControlEnabled = false;
        _web.CoreWebView2.WebMessageReceived += OnMsg;
        _web.CoreWebView2.NavigationCompleted += OnNav;
        _web.CoreWebView2.NewWindowRequested += OnNewWin;
        _web.CoreWebView2.ScriptDialogOpening += OnDialog;

        ExtractAssets();
        _web.CoreWebView2.SetVirtualHostNameToFolderMapping(
            "app.modhub.local",
            _set.AssetDir,
            CoreWebView2HostResourceAccessKind.Allow);
        _web.Source = new Uri("https://app.modhub.local/index.html");
        _ready = true;
    }

    private void ExtractAssets()
    {
        Extract("ModHub.Assets.index.html", Path.Combine(_set.AssetDir, "index.html"));
        Extract("ModHub.Assets.styles.css", Path.Combine(_set.AssetDir, "styles.css"));
        Extract("ModHub.Assets.app.js", Path.Combine(_set.AssetDir, "app.js"));
        Extract("ModHub.Assets.logo.png", Path.Combine(_set.AssetDir, "logo.png"));
    }

    private static void Extract(string resourceName, string destinationPath)
    {
        var assembly = Assembly.GetExecutingAssembly();
        using var input = assembly.GetManifestResourceStream(resourceName)
            ?? throw new FileNotFoundException($"Missing embedded resource: {resourceName}");
        using var memory = new MemoryStream();
        input.CopyTo(memory);
        var bytes = memory.ToArray();

        if (File.Exists(destinationPath))
        {
            var existing = File.ReadAllBytes(destinationPath);
            if (existing.SequenceEqual(bytes))
            {
                return;
            }
        }

        Directory.CreateDirectory(Path.GetDirectoryName(destinationPath)!);
        File.WriteAllBytes(destinationPath, bytes);
    }

    private async void OnMsg(object? sender, CoreWebView2WebMessageReceivedEventArgs e)
    {
        HostMsg? request;
        try
        {
            request = JsonSerializer.Deserialize<HostMsg>(e.WebMessageAsJson, Json);
        }
        catch (Exception ex)
        {
            Reply(null, false, null, ex.Message);
            return;
        }

        if (request is null || string.IsNullOrWhiteSpace(request.Type))
        {
            Reply(request?.Id, false, null, "Invalid host message.");
            return;
        }

        try
        {
            var result = await RunHostAsync(request);
            if (!string.IsNullOrWhiteSpace(request.Id))
            {
                Reply(request.Id, true, result, null);
            }
        }
        catch (Exception ex)
        {
            if (!string.IsNullOrWhiteSpace(request.Id))
            {
                Reply(request.Id, false, null, ex.Message);
            }

            Emit("host:error", new { message = ex.Message });
        }
    }

    private async Task<object?> RunHostAsync(HostMsg request)
    {
        switch (request.Type)
        {
            case "app.ready":
                return new
                {
                    config = ClientCfg(),
                    game = await GameStatusAsync()
                };

            case "window.drag":
                Drag();
                return null;

            case "window.minimize":
                WindowState = FormWindowState.Minimized;
                return null;

            case "window.maximize":
                WindowState = WindowState == FormWindowState.Maximized
                    ? FormWindowState.Normal
                    : FormWindowState.Maximized;
                return new { maximized = WindowState == FormWindowState.Maximized };

            case "window.close":
                Close();
                return null;

            case "config.get":
                return ClientCfg();

            case "config.save":
                await SaveCfgAsync(request.Payload);
                return ClientCfg();

            case "game.chooseFolder":
                return await PickGameAsync();

            case "game.status":
                return await GameStatusAsync();

            case "game.launch":
                LaunchGame();
                return null;

            case "bepinex.install":
                return await InstallBepAsync();

            case "mods.getInstalled":
                return _mods.List(_cfg.GorillaTagPath);

            case "mods.download":
                return await DownloadAsync(request.Payload);

            case "plugins.reveal":
                ShowPlugins();
                return null;

            case "external.open":
                OpenUrl(request.Payload);
                return null;

            default:
                throw new NotSupportedException($"Unknown host message: {request.Type}");
        }
    }

    private object ClientCfg()
    {
        return new
        {
            supabaseUrl = _cfg.SupabaseUrl,
            supabaseAnonKey = _cfg.SupabaseAnonKey,
            authCallbackUrl = _auth.Url,
            authCallbackAvailable = _auth.Ready,
            gorillaTagPath = _cfg.GorillaTagPath,
            hasSupabaseConfig = HasCloud(),
            firstRunBepInExPrompted = _cfg.FirstRunBepInExPrompted,
            settingsPath = _set.CfgPath
        };
    }

    private void OnAuth(AuthTokens tokens)
    {
        if (IsDisposed)
        {
            return;
        }

        BeginInvoke(() =>
        {
            if (WindowState == FormWindowState.Minimized)
            {
                WindowState = FormWindowState.Normal;
            }

            Activate();
            _tokens = tokens;
            _web.CoreWebView2?.Navigate("https://app.modhub.local/index.html");
        });
    }

    private void OnNav(object? sender, CoreWebView2NavigationCompletedEventArgs e)
    {
        if (!e.IsSuccess || _tokens is null)
        {
            return;
        }

        var tokens = _tokens;
        _tokens = null;
        Emit("auth:callback", tokens);
    }

    private void OnNewWin(object? sender, CoreWebView2NewWindowRequestedEventArgs e)
    {
        e.Handled = true;
    }

    private void OnDialog(object? sender, CoreWebView2ScriptDialogOpeningEventArgs e)
    {
        var message = string.IsNullOrWhiteSpace(e.Message)
            ? "A browser popup was blocked."
            : e.Message;

        Emit("host:notice", new { message });

        if (e.Kind == CoreWebView2ScriptDialogKind.Alert)
        {
            e.Accept();
        }
    }

    private async Task SaveCfgAsync(JsonElement payload)
    {
        if (payload.TryGetProperty("supabaseUrl", out var supabaseUrl))
        {
            _cfg.SupabaseUrl = Settings.CleanUrl(supabaseUrl.GetString());
        }

        if (payload.TryGetProperty("supabaseAnonKey", out var supabaseAnonKey))
        {
            _cfg.SupabaseAnonKey = supabaseAnonKey.GetString()?.Trim() ?? "";
        }

        if (payload.TryGetProperty("gorillaTagPath", out var gorillaTagPath))
        {
            _cfg.GorillaTagPath = gorillaTagPath.GetString()?.Trim() ?? "";
        }

        await _set.SaveAsync(_cfg);
    }

    private async Task<object> PickGameAsync()
    {
        using var dialog = new FolderBrowserDialog
        {
            Description = "Choose your Gorilla Tag install folder",
            SelectedPath = Directory.Exists(_cfg.GorillaTagPath)
                ? _cfg.GorillaTagPath
                : Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86),
            UseDescriptionForTitle = true
        };

        if (dialog.ShowDialog(this) != DialogResult.OK)
        {
            return await GameStatusAsync();
        }

        _cfg.GorillaTagPath = dialog.SelectedPath;
        await _set.SaveAsync(_cfg);
        return await GameStatusAsync();
    }

    private async Task<object> GameStatusAsync()
    {
        if (string.IsNullOrWhiteSpace(_cfg.GorillaTagPath) || !Directory.Exists(_cfg.GorillaTagPath))
        {
            var detected = _game.Find();
            if (!string.IsNullOrWhiteSpace(detected))
            {
                _cfg.GorillaTagPath = detected;
                await _set.SaveAsync(_cfg);
            }
        }

        var gameFound = Directory.Exists(_cfg.GorillaTagPath);
        return new
        {
            gameFound,
            gamePath = _cfg.GorillaTagPath,
            hasBepInEx = _bep.Has(_cfg.GorillaTagPath),
            pluginsPath = gameFound ? _bep.Plugins(_cfg.GorillaTagPath) : "",
            loaderFolderName = gameFound ? _bep.Loader(_cfg.GorillaTagPath) : "BepInEx"
        };
    }

    private async Task<object> InstallBepAsync()
    {
        await NeedGameAsync();

        if (_bep.Has(_cfg.GorillaTagPath))
        {
            return await GameStatusAsync();
        }

        var progress = new Progress<string>(message => Emit("bepinex:progress", new { message }));
        await _bep.InstallAsync(_cfg.GorillaTagPath, progress);
        Emit("host:notice", new { message = "BepInEx installed successfully." });
        return await GameStatusAsync();
    }

    private async Task<Mod> DownloadAsync(JsonElement payload)
    {
        await NeedGameAsync();
        if (!_bep.Has(_cfg.GorillaTagPath))
        {
            throw new InvalidOperationException("Install BepInEx before downloading mods. If your loader folder is named WeapInEx, ModHub will use it automatically.");
        }

        var request = payload.Deserialize<ModReq>(Json)
            ?? throw new InvalidOperationException("Invalid mod download request.");

        var installed = await _mods.InstallAsync(_cfg.GorillaTagPath, request);
        Emit("mods:installed", installed);
        return installed;
    }

    private async Task NeedGameAsync()
    {
        if (Directory.Exists(_cfg.GorillaTagPath))
        {
            return;
        }

        var detected = _game.Find();
        if (!string.IsNullOrWhiteSpace(detected))
        {
            _cfg.GorillaTagPath = detected;
            await _set.SaveAsync(_cfg);
            return;
        }

        throw new DirectoryNotFoundException("Gorilla Tag was not found. Choose the install folder in Settings.");
    }

    private void ShowPlugins()
    {
        if (string.IsNullOrWhiteSpace(_cfg.GorillaTagPath) || !Directory.Exists(_cfg.GorillaTagPath))
        {
            throw new DirectoryNotFoundException("Choose your Gorilla Tag folder first.");
        }

        var pluginsPath = _bep.Plugins(_cfg.GorillaTagPath);
        Directory.CreateDirectory(pluginsPath);
        Process.Start(new ProcessStartInfo
        {
            FileName = pluginsPath,
            UseShellExecute = true
        });
    }

    private static void LaunchGame()
    {
        Process.Start(new ProcessStartInfo
        {
            FileName = "steam://run/1533390",
            UseShellExecute = true
        });
    }

    private static void OpenUrl(JsonElement payload)
    {
        if (!payload.TryGetProperty("url", out var urlProperty))
        {
            throw new InvalidOperationException("Missing URL.");
        }

        var url = urlProperty.GetString();
        if (!Uri.TryCreate(url, UriKind.Absolute, out var uri)
            || (uri.Scheme != Uri.UriSchemeHttp && uri.Scheme != Uri.UriSchemeHttps))
        {
            throw new InvalidOperationException("Only http and https links can be opened.");
        }

        Process.Start(new ProcessStartInfo
        {
            FileName = uri.ToString(),
            UseShellExecute = true
        });
    }

    private async Task FirstBepAsync()
    {
        while (!_ready)
        {
            await Task.Delay(100);
        }

        if (_cfg.FirstRunBepInExPrompted)
        {
            return;
        }

        if (string.IsNullOrWhiteSpace(_cfg.GorillaTagPath) || !Directory.Exists(_cfg.GorillaTagPath))
        {
            var detected = _game.Find();
            if (!string.IsNullOrWhiteSpace(detected))
            {
                _cfg.GorillaTagPath = detected;
            }
        }

        if (string.IsNullOrWhiteSpace(_cfg.GorillaTagPath) || !Directory.Exists(_cfg.GorillaTagPath))
        {
            Emit("host:notice", new { message = "Choose your Gorilla Tag folder in Settings." });
            return;
        }

        if (_bep.Has(_cfg.GorillaTagPath))
        {
            _cfg.FirstRunBepInExPrompted = true;
            await _set.SaveAsync(_cfg);
            return;
        }

        _cfg.FirstRunBepInExPrompted = true;
        await _set.SaveAsync(_cfg);
        Emit("host:notice", new { message = "No BepInEx found. Install it from Settings when you're ready." });
    }

    private bool HasCloud()
    {
        return Uri.TryCreate(_cfg.SupabaseUrl, UriKind.Absolute, out _)
            && !string.IsNullOrWhiteSpace(_cfg.SupabaseAnonKey);
    }

    private void Reply(string? id, bool ok, object? payload, string? error)
    {
        if (_web.CoreWebView2 is null)
        {
            return;
        }

        var response = JsonSerializer.Serialize(new
        {
            id,
            ok,
            payload,
            error
        }, Json);
        _web.CoreWebView2.PostWebMessageAsJson(response);
    }

    private void Emit(string type, object payload)
    {
        if (_web.CoreWebView2 is null)
        {
            return;
        }

        var message = JsonSerializer.Serialize(new
        {
            type,
            payload
        }, Json);
        _web.CoreWebView2.PostWebMessageAsJson(message);
    }

    private void Drag()
    {
        if (WindowState == FormWindowState.Maximized)
        {
            WindowState = FormWindowState.Normal;
        }

        ReleaseCapture();
        SendMessage(Handle, WmNcButtonDown, HtCaption, 0);
    }

    [DllImport("user32.dll")]
    private static extern bool ReleaseCapture();

    [DllImport("user32.dll")]
    private static extern IntPtr SendMessage(IntPtr hWnd, int msg, int wParam, int lParam);

    private sealed class HostMsg
    {
        public string? Id { get; set; }

        public string? Type { get; set; }

        public JsonElement Payload { get; set; }
    }
}
