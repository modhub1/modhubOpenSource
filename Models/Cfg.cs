namespace ModHub;

public sealed class Cfg
{
    public string SupabaseUrl { get; set; } = "";

    public string SupabaseAnonKey { get; set; } = "";

    public string GorillaTagPath { get; set; } = "";

    public bool FirstRunBepInExPrompted { get; set; }
}
