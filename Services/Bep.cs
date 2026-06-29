using System.IO.Compression;
using System.Net.Http.Headers;
using System.Text.Json;

namespace ModHub;

public sealed class Bep
{
    private const string BepDir = "BepInEx";
    private const string WeapDir = "WeapInEx";
    private const string Releases = "https://api.github.com/repos/BepInEx/BepInEx/releases";
    private const string Fallback =
        "https://github.com/BepInEx/BepInEx/releases/download/v5.4.23.3/BepInEx_win_x64_5.4.23.3.zip";

    public bool Has(string? gamePath)
    {
        if (string.IsNullOrWhiteSpace(gamePath) || !Directory.Exists(gamePath))
        {
            return false;
        }

        return File.Exists(Path.Combine(gamePath, BepDir, "core", "BepInEx.dll"))
            || File.Exists(Path.Combine(gamePath, WeapDir, "core", "BepInEx.dll"))
            || File.Exists(Path.Combine(gamePath, "winhttp.dll"));
    }

    public string Plugins(string gamePath)
    {
        return Path.Combine(gamePath, Loader(gamePath), "plugins");
    }

    public string Loader(string? gamePath)
    {
        if (!string.IsNullOrWhiteSpace(gamePath)
            && Directory.Exists(Path.Combine(gamePath, WeapDir)))
        {
            return WeapDir;
        }

        return BepDir;
    }

    public async Task InstallAsync(
        string gamePath,
        IProgress<string>? progress = null,
        CancellationToken cancellationToken = default)
    {
        if (string.IsNullOrWhiteSpace(gamePath) || !Directory.Exists(gamePath))
        {
            throw new DirectoryNotFoundException("The Gorilla Tag folder could not be found.");
        }

        Directory.CreateDirectory(gamePath);
        progress?.Report("Finding BepInEx 5 x64 release...");
        var downloadUrl = await UrlAsync(cancellationToken);

        var tempZip = Path.Combine(Path.GetTempPath(), $"ModHub-BepInEx-{Guid.NewGuid():N}.zip");
        try
        {
            progress?.Report("Downloading BepInEx...");
            using var client = Http();
            await using (var input = await client.GetStreamAsync(downloadUrl, cancellationToken))
            await using (var output = File.Create(tempZip))
            {
                await input.CopyToAsync(output, cancellationToken);
            }

            progress?.Report("Installing BepInEx...");
            UnzipSafe(tempZip, gamePath);
            Directory.CreateDirectory(Plugins(gamePath));
            progress?.Report($"{Loader(gamePath)} is installed.");
        }
        finally
        {
            Del(tempZip);
        }
    }

    private static async Task<string> UrlAsync(CancellationToken cancellationToken)
    {
        try
        {
            using var client = Http();
            await using var stream = await client.GetStreamAsync(Releases, cancellationToken);
            using var doc = await JsonDocument.ParseAsync(stream, cancellationToken: cancellationToken);

            foreach (var release in doc.RootElement.EnumerateArray())
            {
                if (release.TryGetProperty("prerelease", out var prerelease) && prerelease.GetBoolean())
                {
                    continue;
                }

                var tag = release.GetProperty("tag_name").GetString() ?? "";
                if (!tag.StartsWith("v5.", StringComparison.OrdinalIgnoreCase))
                {
                    continue;
                }

                foreach (var asset in release.GetProperty("assets").EnumerateArray())
                {
                    var name = asset.GetProperty("name").GetString() ?? "";
                    if (!name.Contains("win_x64", StringComparison.OrdinalIgnoreCase)
                        || !name.EndsWith(".zip", StringComparison.OrdinalIgnoreCase))
                    {
                        continue;
                    }

                    var url = asset.GetProperty("browser_download_url").GetString();
                    if (!string.IsNullOrWhiteSpace(url))
                    {
                        return url;
                    }
                }
            }
        }
        catch
        {
        }

        return Fallback;
    }

    internal static void UnzipSafe(string zipPath, string destinationDirectory)
    {
        var destinationRoot = Path.GetFullPath(destinationDirectory);
        Directory.CreateDirectory(destinationRoot);

        using var archive = ZipFile.OpenRead(zipPath);
        foreach (var entry in archive.Entries)
        {
            var entryName = entry.FullName.Replace('\\', '/');
            if (string.IsNullOrWhiteSpace(entryName) || entryName.Contains("../", StringComparison.Ordinal))
            {
                continue;
            }

            var targetPath = Path.GetFullPath(Path.Combine(destinationRoot, entryName.Replace('/', Path.DirectorySeparatorChar)));
            if (!Inside(destinationRoot, targetPath))
            {
                throw new InvalidOperationException("A zip entry tried to extract outside the target folder.");
            }

            if (string.IsNullOrEmpty(entry.Name))
            {
                Directory.CreateDirectory(targetPath);
                continue;
            }

            Directory.CreateDirectory(Path.GetDirectoryName(targetPath)!);
            entry.ExtractToFile(targetPath, overwrite: true);
        }
    }

    private static HttpClient Http()
    {
        var client = new HttpClient();
        client.DefaultRequestHeaders.UserAgent.Add(new ProductInfoHeaderValue("ModHub", "1.0"));
        return client;
    }

    private static bool Inside(string root, string path)
    {
        var normalizedRoot = Path.GetFullPath(root).TrimEnd(Path.DirectorySeparatorChar) + Path.DirectorySeparatorChar;
        var normalizedPath = Path.GetFullPath(path);
        return normalizedPath.StartsWith(normalizedRoot, StringComparison.OrdinalIgnoreCase);
    }

    private static void Del(string path)
    {
        try
        {
            if (File.Exists(path))
            {
                File.Delete(path);
            }
        }
        catch
        {
        }
    }
}
