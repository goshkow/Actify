using System.Net.Http;
using System.Net.WebSockets;
using System.IO;
using System.Text;
using System.Text.Json;

internal sealed class BrowserCdpMediaContext
{
    public string Url { get; init; } = string.Empty;
    public string Title { get; init; } = string.Empty;
    public string Artist { get; init; } = string.Empty;
    public string Album { get; init; } = string.Empty;
    public bool Playing { get; init; }
    public bool Paused { get; init; }
    public bool Visible { get; init; }
    public bool Focused { get; init; }
    public long PositionMs { get; init; }
    public long DurationMs { get; init; }
    public int Score { get; init; }
}

internal static class BrowserCdp
{
    private sealed class Target
    {
        public string? type { get; set; }
        public string? url { get; set; }
        public string? title { get; set; }
        public string? webSocketDebuggerUrl { get; set; }
    }

    private static readonly HttpClient Http = new() { Timeout = TimeSpan.FromMilliseconds(350) };
    private static readonly object Gate = new();
    private static DateTime cacheAt = DateTime.MinValue;
    private static BrowserCdpMediaContext[] cache = Array.Empty<BrowserCdpMediaContext>();
    private static DateTime portsAt = DateTime.MinValue;
    private static int[] ports = Array.Empty<int>();
    private static int commandId;

    public static async Task<BrowserCdpMediaContext[]> GetMediaContextsAsync()
    {
        lock (Gate)
        {
            if (DateTime.UtcNow - cacheAt < TimeSpan.FromMilliseconds(600)) return cache;
        }
        var availablePorts = await GetPortsAsync();
        var targets = (await Task.WhenAll(availablePorts.Select(GetTargetsAsync)))
            .SelectMany(item => item)
            .Where(item => item.type == "page" && !string.IsNullOrWhiteSpace(item.webSocketDebuggerUrl))
            .Take(24)
            .ToArray();
        var contexts = (await Task.WhenAll(targets.Select(ReadTargetAsync)))
            .Where(item => item is not null)
            .Cast<BrowserCdpMediaContext>()
            .Where(item => item.Playing || item.PositionMs > 0 || item.DurationMs > 0)
            .ToArray();
        lock (Gate)
        {
            cache = contexts;
            cacheAt = DateTime.UtcNow;
            return cache;
        }
    }

    public static BrowserCdpMediaContext? BestMatch(IEnumerable<BrowserCdpMediaContext> contexts, string title, string artist, string album)
    {
        var matches = contexts
            .Select(item =>
            {
                var score = TrackScore(item.Title, title, artist, album);
                if (!string.IsNullOrWhiteSpace(item.Artist)) score += TrackScore(item.Artist, artist, string.Empty, string.Empty);
                if (item.Playing) score += 50;
                if (item.Visible) score += 25;
                if (item.Focused) score += 100;
                return (Item: item, Score: score);
            })
            .Where(item => item.Score >= 45)
            .OrderByDescending(item => item.Score)
            .FirstOrDefault();
        if (matches.Item is null) return null;
        return new BrowserCdpMediaContext
        {
            Url = matches.Item.Url,
            Title = matches.Item.Title,
            Artist = matches.Item.Artist,
            Album = matches.Item.Album,
            Playing = matches.Item.Playing,
            Paused = matches.Item.Paused,
            Visible = matches.Item.Visible,
            Focused = matches.Item.Focused,
            PositionMs = matches.Item.PositionMs,
            DurationMs = matches.Item.DurationMs,
            Score = matches.Score,
        };
    }

    private static int TrackScore(string windowTitle, string title, string artist, string album)
    {
        var value = (windowTitle ?? string.Empty).Trim();
        if (string.IsNullOrWhiteSpace(value)) return 0;
        var lower = value.ToLowerInvariant();
        var score = 0;
        foreach (var candidate in new[] { (Value: title, Weight: 100), (Value: artist, Weight: 45), (Value: album, Weight: 45) }
                     .Where(item => !string.IsNullOrWhiteSpace(item.Value)))
        {
            var normalized = candidate.Value!.Trim().ToLowerInvariant();
            if (normalized.Length >= 3 && lower.Contains(normalized, StringComparison.Ordinal)) score += candidate.Weight;
        }
        return score;
    }

    private static async Task<int[]> GetPortsAsync()
    {
        lock (Gate)
        {
            if (DateTime.UtcNow - portsAt < TimeSpan.FromSeconds(10)) return ports;
        }
        var candidates = Enumerable.Range(9222, 19).ToArray();
        var found = (await Task.WhenAll(candidates.Select(async port =>
        {
            try
            {
                using var response = await Http.GetAsync($"http://127.0.0.1:{port}/json/version");
                return response.IsSuccessStatusCode ? port : 0;
            }
            catch { return 0; }
        }))).Where(item => item > 0).ToArray();
        lock (Gate)
        {
            ports = found;
            portsAt = DateTime.UtcNow;
            return ports;
        }
    }

    private static async Task<Target[]> GetTargetsAsync(int port)
    {
        try
        {
            var json = await Http.GetStringAsync($"http://127.0.0.1:{port}/json/list");
            return JsonSerializer.Deserialize<Target[]>(json) ?? Array.Empty<Target>();
        }
        catch { return Array.Empty<Target>(); }
    }

    private static async Task<BrowserCdpMediaContext?> ReadTargetAsync(Target target)
    {
        if (string.IsNullOrWhiteSpace(target.webSocketDebuggerUrl)) return null;
        using var socket = new ClientWebSocket();
        using var cancellation = new CancellationTokenSource(TimeSpan.FromMilliseconds(450));
        try
        {
            await socket.ConnectAsync(new Uri(target.webSocketDebuggerUrl), cancellation.Token);
            var id = Interlocked.Increment(ref commandId);
            var command = JsonSerializer.Serialize(new
            {
                id,
                method = "Runtime.evaluate",
                @params = new
                {
                    expression = "(() => { const media = [...document.querySelectorAll('audio,video')]; const active = media.filter(x => !x.paused && x.readyState > 0); const current = active[0] || media.find(x => x.currentTime > 0) || null; const metadata = navigator.mediaSession && navigator.mediaSession.metadata; return { title: (metadata && metadata.title) || document.title || '', artist: (metadata && metadata.artist) || '', album: (metadata && metadata.album) || '', playing: active.length > 0, paused: current ? !!current.paused : true, positionMs: current ? Math.round((current.currentTime || 0) * 1000) : 0, durationMs: current && Number.isFinite(current.duration) ? Math.round(current.duration * 1000) : 0, visible: document.visibilityState === 'visible', focused: document.hasFocus() }; })()",
                    returnByValue = true,
                    awaitPromise = true,
                },
            });
            await socket.SendAsync(Encoding.UTF8.GetBytes(command), WebSocketMessageType.Text, true, cancellation.Token);
            using var stream = new MemoryStream();
            var buffer = new byte[8192];
            WebSocketReceiveResult result;
            do
            {
                result = await socket.ReceiveAsync(buffer, cancellation.Token);
                stream.Write(buffer, 0, result.Count);
            } while (!result.EndOfMessage);
            using var document = JsonDocument.Parse(stream.ToArray());
            if (!document.RootElement.TryGetProperty("result", out var resultElement) ||
                !resultElement.TryGetProperty("result", out var remoteResult) ||
                !remoteResult.TryGetProperty("value", out var value)) return null;
            return new BrowserCdpMediaContext
            {
                Url = target.url ?? string.Empty,
                Title = value.TryGetProperty("title", out var title) ? title.GetString() ?? target.title ?? string.Empty : target.title ?? string.Empty,
                Artist = value.TryGetProperty("artist", out var artist) ? artist.GetString() ?? string.Empty : string.Empty,
                Album = value.TryGetProperty("album", out var album) ? album.GetString() ?? string.Empty : string.Empty,
                Playing = value.TryGetProperty("playing", out var playing) && playing.GetBoolean(),
                Paused = !value.TryGetProperty("playing", out var active) || !active.GetBoolean(),
                Visible = value.TryGetProperty("visible", out var visible) && visible.GetBoolean(),
                Focused = value.TryGetProperty("focused", out var focused) && focused.GetBoolean(),
                PositionMs = value.TryGetProperty("positionMs", out var position) ? position.GetInt64() : 0,
                DurationMs = value.TryGetProperty("durationMs", out var duration) ? duration.GetInt64() : 0,
            };
        }
        catch { return null; }
    }
}
