using System.Text.RegularExpressions;
using Microsoft.Win32;

namespace ModHub;

public sealed partial class Game
{
    private const string AppId = "1533390";

    public string? Find()
    {
        foreach (var library in SteamDirs())
        {
            var manifestPath = Path.Combine(library, "steamapps", $"appmanifest_{AppId}.acf");
            if (File.Exists(manifestPath))
            {
                var installDir = Acf(manifestPath, "installdir");
                if (!string.IsNullOrWhiteSpace(installDir))
                {
                    var manifestInstallPath = Path.Combine(library, "steamapps", "common", installDir);
                    if (Directory.Exists(manifestInstallPath))
                    {
                        return manifestInstallPath;
                    }
                }
            }

            var commonPath = Path.Combine(library, "steamapps", "common", "Gorilla Tag");
            if (Directory.Exists(commonPath))
            {
                return commonPath;
            }
        }

        return null;
    }

    private static IEnumerable<string> SteamDirs()
    {
        var candidates = new HashSet<string>(StringComparer.OrdinalIgnoreCase);

        Add(candidates, Reg(Registry.CurrentUser, @"Software\Valve\Steam", "SteamPath"));
        Add(candidates, Reg(Registry.CurrentUser, @"Software\Valve\Steam", "InstallPath"));
        Add(candidates, Reg(Registry.LocalMachine, @"SOFTWARE\WOW6432Node\Valve\Steam", "InstallPath"));

        var programFilesX86 = Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86);
        if (!string.IsNullOrWhiteSpace(programFilesX86))
        {
            Add(candidates, Path.Combine(programFilesX86, "Steam"));
        }

        foreach (var steamRoot in candidates.ToArray())
        {
            var libraryFile = Path.Combine(steamRoot, "steamapps", "libraryfolders.vdf");
            if (!File.Exists(libraryFile))
            {
                continue;
            }

            foreach (var path in ReadDirs(libraryFile))
            {
                Add(candidates, path);
            }
        }

        return candidates;
    }

    private static IEnumerable<string> ReadDirs(string libraryFile)
    {
        var text = File.ReadAllText(libraryFile);
        foreach (Match match in SteamRx().Matches(text))
        {
            var path = match.Groups[1].Value.Replace(@"\\", @"\");
            if (Directory.Exists(Path.Combine(path, "steamapps")))
            {
                yield return path;
            }
        }
    }

    private static string? Acf(string path, string key)
    {
        var text = File.ReadAllText(path);
        var match = Regex.Match(text, $@"""{Regex.Escape(key)}""\s+""([^""]+)""", RegexOptions.IgnoreCase);
        return match.Success ? match.Groups[1].Value : null;
    }

    private static string? Reg(RegistryKey root, string subKey, string name)
    {
        try
        {
            using var key = root.OpenSubKey(subKey);
            return key?.GetValue(name) as string;
        }
        catch
        {
            return null;
        }
    }

    private static void Add(HashSet<string> paths, string? path)
    {
        if (string.IsNullOrWhiteSpace(path))
        {
            return;
        }

        var normalized = path.Replace('/', Path.DirectorySeparatorChar);
        if (Directory.Exists(normalized))
        {
            paths.Add(Path.GetFullPath(normalized));
        }
    }

    [GeneratedRegex(@"""path""\s+""([^""]+)""", RegexOptions.IgnoreCase)]
    private static partial Regex SteamRx();
}
