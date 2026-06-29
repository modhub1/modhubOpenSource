using System.Text.Json;

namespace ModHub;

public sealed class ModDb
{
    private static readonly JsonSerializerOptions Json = new()
    {
        WriteIndented = true,
        PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
        PropertyNameCaseInsensitive = true
    };

    private readonly string _path;

    public ModDb(string path)
    {
        _path = path;
    }

    public IReadOnlyList<Mod> Load()
    {
        if (!File.Exists(_path))
        {
            return Array.Empty<Mod>();
        }

        try
        {
            var json = File.ReadAllText(_path);
            return JsonSerializer.Deserialize<List<Mod>>(json, Json) ?? new List<Mod>();
        }
        catch
        {
            return Array.Empty<Mod>();
        }
    }

    public async Task UpsertAsync(Mod mod, CancellationToken cancellationToken = default)
    {
        var mods = Load().ToList();
        var index = mods.FindIndex(item =>
            (!string.IsNullOrWhiteSpace(mod.Id) && string.Equals(item.Id, mod.Id, StringComparison.OrdinalIgnoreCase))
            || (!string.IsNullOrWhiteSpace(mod.LocalPath) && string.Equals(item.LocalPath, mod.LocalPath, StringComparison.OrdinalIgnoreCase))
            || (!string.IsNullOrWhiteSpace(mod.FileName) && string.Equals(item.FileName, mod.FileName, StringComparison.OrdinalIgnoreCase)));

        if (index >= 0)
        {
            mods[index] = mod;
        }
        else
        {
            mods.Add(mod);
        }

        Directory.CreateDirectory(Path.GetDirectoryName(_path)!);
        var json = JsonSerializer.Serialize(mods.OrderBy(item => item.Name), Json);
        await File.WriteAllTextAsync(_path, json, cancellationToken);
    }
}
