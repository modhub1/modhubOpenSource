using System.Net;
using System.Net.Sockets;
using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;

namespace ModHub;

public sealed class Auth : IDisposable
{
    private const int Port = 3000;
    private static readonly int[] Ports = [3000, 3080, 3081, 3082, 3083, 3084, 3085, 3086, 3087, 3088, 3089, 3090];

    private readonly List<TcpListener> _list = [];
    private CancellationTokenSource? _cts;
    private Action<AuthTokens>? _done;
    private int _port = Port;

    public bool Ready { get; private set; }

    public string Url => $"http://localhost:{_port}/";

    public bool Start(Action<AuthTokens> onTokens)
    {
        if (Ready)
        {
            return true;
        }

        _done = onTokens;
        _cts = new CancellationTokenSource();

        foreach (var port in Ports)
        {
            Listen(IPAddress.Loopback, port);
            Listen(IPAddress.IPv6Loopback, port);

            if (_list.Count > 0)
            {
                _port = port;
                break;
            }
        }

        Ready = _list.Count > 0;
        foreach (var listener in _list)
        {
            _ = Task.Run(() => LoopAsync(listener, _cts.Token));
        }

        return Ready;
    }

    public void Dispose()
    {
        _cts?.Cancel();
        foreach (var listener in _list)
        {
            try
            {
                listener.Stop();
            }
            catch
            {
            }
        }

        _list.Clear();
        _cts?.Dispose();
        Ready = false;
    }

    private void Listen(IPAddress address, int port)
    {
        try
        {
            var listener = new TcpListener(address, port);
            listener.Start();
            _list.Add(listener);
        }
        catch
        {
        }
    }

    private async Task LoopAsync(TcpListener listener, CancellationToken cancellationToken)
    {
        while (!cancellationToken.IsCancellationRequested)
        {
            TcpClient? client = null;
            try
            {
                client = await listener.AcceptTcpClientAsync(cancellationToken);
                _ = Task.Run(() => ClientAsync(client, cancellationToken), cancellationToken);
            }
            catch (OperationCanceledException)
            {
                client?.Dispose();
                return;
            }
            catch
            {
                client?.Dispose();
            }
        }
    }

    private async Task ClientAsync(TcpClient client, CancellationToken cancellationToken)
    {
        using var _ = client;
        using var stream = client.GetStream();

        try
        {
            var request = await ReadAsync(stream, cancellationToken);
            if (request is null)
            {
                return;
            }

            if (request.Method == "OPTIONS")
            {
                await WriteAsync(stream, "{}", "application/json", cancellationToken);
                return;
            }

            if (request.Method == "POST" && request.Path.Equals("/auth-callback", StringComparison.OrdinalIgnoreCase))
            {
                var tokens = Tokens(request.Body);
                if (!string.IsNullOrWhiteSpace(tokens.AccessToken) && !string.IsNullOrWhiteSpace(tokens.RefreshToken))
                {
                    _done?.Invoke(tokens);
                    await WriteAsync(stream, "{\"ok\":true}", "application/json", cancellationToken);
                    return;
                }

                await WriteAsync(stream, "{\"ok\":false}", "application/json", cancellationToken, HttpStatusCode.BadRequest);
                return;
            }

            await WriteAsync(stream, Page, "text/html; charset=utf-8", cancellationToken);
        }
        catch
        {
        }
    }

    private static async Task<Req?> ReadAsync(NetworkStream stream, CancellationToken cancellationToken)
    {
        using var buffer = new MemoryStream();
        var temp = new byte[4096];
        var headerEnd = -1;

        while (headerEnd < 0 && buffer.Length < 64 * 1024)
        {
            var read = await stream.ReadAsync(temp, cancellationToken);
            if (read <= 0)
            {
                return null;
            }

            buffer.Write(temp, 0, read);
            headerEnd = IndexOf(buffer.GetBuffer(), (int)buffer.Length, "\r\n\r\n"u8.ToArray());
        }

        if (headerEnd < 0)
        {
            return null;
        }

        var bytes = buffer.ToArray();
        var headerText = Encoding.ASCII.GetString(bytes, 0, headerEnd);
        var lines = headerText.Split("\r\n");
        var requestLine = lines.FirstOrDefault()?.Split(' ');
        if (requestLine is null || requestLine.Length < 2)
        {
            return null;
        }

        var headers = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        foreach (var line in lines.Skip(1))
        {
            var separator = line.IndexOf(':');
            if (separator > 0)
            {
                headers[line[..separator].Trim()] = line[(separator + 1)..].Trim();
            }
        }

        var contentLength = headers.TryGetValue("Content-Length", out var lengthText)
            && int.TryParse(lengthText, out var parsedLength)
            ? parsedLength
            : 0;

        var bodyOffset = headerEnd + 4;
        var availableBodyBytes = bytes.Length - bodyOffset;
        using var body = new MemoryStream();
        if (availableBodyBytes > 0)
        {
            body.Write(bytes, bodyOffset, Math.Min(availableBodyBytes, contentLength));
        }

        while (body.Length < contentLength)
        {
            var remaining = Math.Min(temp.Length, contentLength - (int)body.Length);
            var read = await stream.ReadAsync(temp.AsMemory(0, remaining), cancellationToken);
            if (read <= 0)
            {
                break;
            }

            body.Write(temp, 0, read);
        }

        return new Req(
            requestLine[0].ToUpperInvariant(),
            requestLine[1],
            headers,
            Encoding.UTF8.GetString(body.ToArray()));
    }

    private static int IndexOf(byte[] source, int count, byte[] pattern)
    {
        for (var i = 0; i <= count - pattern.Length; i++)
        {
            var found = true;
            for (var j = 0; j < pattern.Length; j++)
            {
                if (source[i + j] != pattern[j])
                {
                    found = false;
                    break;
                }
            }

            if (found)
            {
                return i;
            }
        }

        return -1;
    }

    private static AuthTokens Tokens(string body)
    {
        if (string.IsNullOrWhiteSpace(body))
        {
            return new AuthTokens();
        }

        try
        {
            return JsonSerializer.Deserialize<AuthTokens>(body) ?? new AuthTokens();
        }
        catch
        {
            var values = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
            foreach (var part in body.Split('&', StringSplitOptions.RemoveEmptyEntries))
            {
                var pair = part.Split('=', 2);
                if (pair.Length == 2)
                {
                    values[WebUtility.UrlDecode(pair[0])] = WebUtility.UrlDecode(pair[1]);
                }
            }

            values.TryGetValue("access_token", out var accessToken);
            values.TryGetValue("refresh_token", out var refreshToken);
            values.TryGetValue("expires_at", out var expiresAt);
            values.TryGetValue("expires_in", out var expiresIn);
            values.TryGetValue("token_type", out var tokenType);
            values.TryGetValue("type", out var type);

            return new AuthTokens
            {
                AccessToken = accessToken,
                RefreshToken = refreshToken,
                ExpiresAt = expiresAt,
                ExpiresIn = expiresIn,
                TokenType = tokenType,
                Type = type
            };
        }
    }

    private static async Task WriteAsync(
        NetworkStream stream,
        string body,
        string contentType,
        CancellationToken cancellationToken,
        HttpStatusCode statusCode = HttpStatusCode.OK)
    {
        var bodyBytes = Encoding.UTF8.GetBytes(body);
        var header = Encoding.ASCII.GetBytes(
            $"HTTP/1.1 {(int)statusCode} {statusCode}\r\n" +
            $"Content-Type: {contentType}\r\n" +
            $"Content-Length: {bodyBytes.Length}\r\n" +
            "Access-Control-Allow-Origin: *\r\n" +
            "Access-Control-Allow-Headers: content-type\r\n" +
            "Connection: close\r\n\r\n");

        await stream.WriteAsync(header, cancellationToken);
        await stream.WriteAsync(bodyBytes, cancellationToken);
    }

    private const string Page = """
<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>ModHub Login</title>
  <style>
    :root{color-scheme:dark;font-family:Segoe UI,Arial,sans-serif;background:#0f0f0f;color:#f3f3f3}
    body{margin:0;min-height:100vh;display:grid;place-items:center;background:#0f0f0f}
    main{width:min(440px,calc(100vw - 32px));border:1px solid #2a2a2a;border-radius:8px;background:#151515;padding:28px;box-shadow:0 24px 70px rgb(0 0 0 / 40%)}
    h1{margin:0;font-size:28px}
    p{color:#cfcfcf;line-height:1.5}
    .accent{color:#00c8ff}
  </style>
</head>
<body>
  <main>
    <h1>ModHub</h1>
    <p id="status">Finishing login. Keep ModHub open.</p>
  </main>
  <script>
    (async () => {
      const status = document.getElementById("status");
      const hash = new URLSearchParams(location.hash.replace(/^#/, ""));
      const query = new URLSearchParams(location.search);
      const read = key => hash.get(key) || query.get(key) || "";
      const payload = {
        access_token: read("access_token"),
        refresh_token: read("refresh_token"),
        expires_at: read("expires_at"),
        expires_in: read("expires_in"),
        token_type: read("token_type"),
        type: read("type")
      };

      if (!payload.access_token || !payload.refresh_token) {
        status.textContent = "No login token was found. Reopen the latest ModHub email while the app is running, or paste the code in ModHub.";
        return;
      }

      try {
        await fetch("/auth-callback", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload)
        });
        status.innerHTML = "Login sent to <span class=\"accent\">ModHub</span>. You can return to the app.";
        setTimeout(() => window.close(), 1200);
      } catch {
        status.textContent = "Could not reach ModHub. Make sure the app is open, then try the email again.";
      }
    })();
  </script>
</body>
</html>
""";

    private sealed record Req(string Method, string Path, Dictionary<string, string> Headers, string Body);
}

public sealed class AuthTokens
{
    [JsonPropertyName("access_token")]
    public string? AccessToken { get; set; }

    [JsonPropertyName("refresh_token")]
    public string? RefreshToken { get; set; }

    [JsonPropertyName("expires_at")]
    public string? ExpiresAt { get; set; }

    [JsonPropertyName("expires_in")]
    public string? ExpiresIn { get; set; }

    [JsonPropertyName("token_type")]
    public string? TokenType { get; set; }

    [JsonPropertyName("type")]
    public string? Type { get; set; }
}
