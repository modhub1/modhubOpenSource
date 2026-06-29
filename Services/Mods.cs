using System.IO.Compression;
using System.Net.Http.Headers;

namespace ModHub;

public sealed class Mods
{
    private readonly Bep _bep;
    private readonly ModDb _registry;

    public Mods(Bep bepInExInstaller, ModDb registry)
    {
        _bep = bepInExInstaller;
        _registry = registry;
    }

    public async Task<Mod> InstallAsync(
        string gamePath,
        ModReq request,
        CancellationToken cancellationToken = default)
    {
        if (string.IsNullOrWhiteSpace(gamePath) || !Directory.Exists(gamePath))
        {
            throw new DirectoryNotFoundException("Choose your Gorilla Tag folder before downloading mods.");
        }

        if (string.IsNullOrWhiteSpace(request.DownloadUrl))
        {
            throw new InvalidOperationException("This mod does not have a download URL.");
        }

        var pluginsPath = _bep.Plugins(gamePath);
        Directory.CreateDirectory(pluginsPath);

        var fileName = SafeName(request.FileName);
        if (string.IsNullOrWhiteSpace(fileName))
        {
            fileName = SafeName($"{request.Name}.dll");
        }

        var extension = Path.GetExtension(fileName);
        if (string.IsNullOrWhiteSpace(extension))
        {
            extension = ".dll";
            fileName += extension;
        }

        var tempPath = Path.Combine(Path.GetTempPath(), $"ModHub-{Guid.NewGuid():N}{extension}");
        try
        {
            using var client = Http();
            await using (var input = await client.GetStreamAsync(request.DownloadUrl, cancellationToken))
            await using (var output = File.Create(tempPath))
            {
                await input.CopyToAsync(output, cancellationToken);
            }

            string localPath;
            if (extension.Equals(".zip", StringComparison.OrdinalIgnoreCase))
            {
                Unzip(tempPath, pluginsPath);
                localPath = pluginsPath;
            }
            else
            {
                localPath = Path.Combine(pluginsPath, fileName);
                File.Copy(tempPath, localPath, overwrite: true);
            }

            var installed = new Mod
            {
                Id = request.Id,
                Name = string.IsNullOrWhiteSpace(request.Name) ? Path.GetFileNameWithoutExtension(fileName) : request.Name,
                Version = request.Version,
                FileName = fileName,
                SourceUrl = request.DownloadUrl,
                ImageUrl = request.ImageUrl,
                Description = request.Description,
                InstalledAt = DateTimeOffset.UtcNow.ToString("O"),
                LocalPath = localPath,
                Exists = true
            };

            await _registry.UpsertAsync(installed, cancellationToken);
            return installed;
        }
        finally
        {
            Del(tempPath);
        }
    }

    public IReadOnlyList<Mod> List(string? gamePath)
    {
        var mods = _registry.Load()
            .Select(item =>
            {
                item.Exists = string.IsNullOrWhiteSpace(item.LocalPath)
                    || Directory.Exists(item.LocalPath)
                    || File.Exists(item.LocalPath);
                return item;
            })
            .ToList();

        if (string.IsNullOrWhiteSpace(gamePath) || !Directory.Exists(gamePath))
        {
            return mods;
        }

        var pluginsPath = _bep.Plugins(gamePath);
        if (!Directory.Exists(pluginsPath))
        {
            return mods;
        }

        foreach (var file in Directory.EnumerateFiles(pluginsPath, "*.dll", SearchOption.AllDirectories))
        {
            if (mods.Any(item => string.Equals(item.LocalPath, file, StringComparison.OrdinalIgnoreCase)
                || string.Equals(item.FileName, Path.GetFileName(file), StringComparison.OrdinalIgnoreCase)))
            {
                continue;
            }

            mods.Add(new Mod
            {
                Name = Path.GetFileNameWithoutExtension(file),
                FileName = Path.GetFileName(file),
                LocalPath = file,
                InstalledAt = File.GetLastWriteTimeUtc(file).ToString("O"),
                Exists = true
            });
        }

        return mods.OrderBy(item => item.Name).ToList();
    }

    private static void Unzip(string zipPath, string pluginsPath)
    {
        var destinationRoot = Path.GetFullPath(pluginsPath);
        using var archive = ZipFile.OpenRead(zipPath);

        foreach (var entry in archive.Entries)
        {
            var normalized = entry.FullName.Replace('\\', '/');
            if (string.IsNullOrWhiteSpace(normalized) || normalized.Contains("../", StringComparison.Ordinal))
            {
                continue;
            }

            const string bepinexPluginPrefix = "BepInEx/plugins/";
            const string weapinexPluginPrefix = "WeapInEx/plugins/";
            if (normalized.StartsWith(bepinexPluginPrefix, StringComparison.OrdinalIgnoreCase))
            {
                normalized = normalized[bepinexPluginPrefix.Length..];
            }
            else if (normalized.StartsWith(weapinexPluginPrefix, StringComparison.OrdinalIgnoreCase))
            {
                normalized = normalized[weapinexPluginPrefix.Length..];
            }

            if (string.IsNullOrWhiteSpace(normalized))
            {
                continue;
            }

            var targetPath = Path.GetFullPath(Path.Combine(destinationRoot, normalized.Replace('/', Path.DirectorySeparatorChar)));
            if (!Inside(destinationRoot, targetPath))
            {
                throw new InvalidOperationException("A mod zip entry tried to extract outside the plugins folder.");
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

    private static string SafeName(string? fileName)
    {
        if (string.IsNullOrWhiteSpace(fileName))
        {
            return "";
        }

        var invalid = Path.GetInvalidFileNameChars();
        var safe = new string(fileName.Select(ch => invalid.Contains(ch) ? '-' : ch).ToArray());
        return safe.Trim();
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
