using System.Text.Json;

namespace ModHub;

public sealed class Settings
{
    private const string SupabaseUrl = "https://qjupiylsdfhdpofbwndy.supabase.co";
    private const string SupabaseKey = "sb_publishable_8ZV4icghrAJhGCJ3taPAXw_S3NUghFG";

    private static readonly JsonSerializerOptions Json = new()
    {
        WriteIndented = true,
        PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
        PropertyNameCaseInsensitive = true
    };

    public Settings()
    {
        AppDir = Path.Combine(
            Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData),
            "ModHub");
        CfgPath = Path.Combine(AppDir, "settings.json");
        ModsPath = Path.Combine(AppDir, "installed-mods.json");
        WebDir = Path.Combine(
            Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
            "ModHub",
            "WebView2");
        AssetDir = Path.Combine(
            Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
            "ModHub",
            "WebAssets");

        Directory.CreateDirectory(AppDir);
        Directory.CreateDirectory(Path.GetDirectoryName(WebDir)!);
        Directory.CreateDirectory(AssetDir);
    }

    public string AppDir { get; }

    public string CfgPath { get; }

    public string ModsPath { get; }

    public string WebDir { get; }

    public string AssetDir { get; }

    public Cfg Load()
    {
        if (!File.Exists(CfgPath))
        {
            return Defaults(new Cfg());
        }

        try
        {
            var json = File.ReadAllText(CfgPath);
            return Defaults(JsonSerializer.Deserialize<Cfg>(json, Json) ?? new Cfg());
        }
        catch
        {
            return Defaults(new Cfg());
        }
    }

    public async Task SaveAsync(Cfg settings, CancellationToken cancellationToken = default)
    {
        Directory.CreateDirectory(AppDir);
        settings.SupabaseUrl = CleanUrl(settings.SupabaseUrl);
        var json = JsonSerializer.Serialize(settings, Json);
        await File.WriteAllTextAsync(CfgPath, json, cancellationToken);
    }

    public static string CleanUrl(string? value)
    {
        var url = value?.Trim() ?? "";
        if (string.IsNullOrWhiteSpace(url))
        {
            return "";
        }

        if (Uri.TryCreate(url, UriKind.Absolute, out var uri)
            && uri.Host.Equals("supabase.com", StringComparison.OrdinalIgnoreCase))
        {
            var parts = uri.AbsolutePath.Split('/', StringSplitOptions.RemoveEmptyEntries);
            var projectIndex = Array.FindIndex(parts, part => part.Equals("project", StringComparison.OrdinalIgnoreCase));
            if (projectIndex >= 0 && projectIndex + 1 < parts.Length)
            {
                return $"https://{parts[projectIndex + 1]}.supabase.co";
            }
        }

        return url.TrimEnd('/');
    }

    private static Cfg Defaults(Cfg settings)
    {
        var envUrl = Environment.GetEnvironmentVariable("SUPABASE_URL");
        var envAnonKey = Environment.GetEnvironmentVariable("SUPABASE_ANON_KEY")
            ?? Environment.GetEnvironmentVariable("SUPABASE_PUBLISHABLE_KEY");

        settings.SupabaseUrl = CleanUrl(
            string.IsNullOrWhiteSpace(settings.SupabaseUrl) ? envUrl ?? SupabaseUrl : settings.SupabaseUrl);
        settings.SupabaseAnonKey = string.IsNullOrWhiteSpace(settings.SupabaseAnonKey)
            ? envAnonKey ?? SupabaseKey
            : settings.SupabaseAnonKey.Trim();

        return settings;
    }
}
