namespace ModHub;

public sealed class Mod
{
    public string Id { get; set; } = "";

    public string Name { get; set; } = "";

    public string Version { get; set; } = "";

    public string FileName { get; set; } = "";

    public string SourceUrl { get; set; } = "";

    public string ImageUrl { get; set; } = "";

    public string Description { get; set; } = "";

    public string InstalledAt { get; set; } = DateTimeOffset.UtcNow.ToString("O");

    public string LocalPath { get; set; } = "";

    public bool Exists { get; set; } = true;
}
