using System.Text.Json;
using System.Runtime.InteropServices;
using System.Text.RegularExpressions;
using System.Diagnostics;
using System.IO;
using System.Windows.Automation;
using Windows.Media.Control;
using Windows.Storage.Streams;

var browserContextCache = new Dictionary<string, (string Context, DateTime Seen)>(StringComparer.OrdinalIgnoreCase);

static string ForegroundWindowTitle()
{
    var handle = GetForegroundWindow();
    if (handle == IntPtr.Zero) return string.Empty;
    var buffer = new System.Text.StringBuilder(512);
    GetWindowText(handle, buffer, buffer.Capacity);
    return buffer.ToString();
}

static bool WindowMatchesTrack(string windowTitle, string title, string artist, string album)
{
    var value = (windowTitle ?? string.Empty).Trim().ToLowerInvariant();
    if (string.IsNullOrWhiteSpace(value)) return false;
    var needles = new[] { title, artist, album }
        .Where(item => !string.IsNullOrWhiteSpace(item))
        .Select(item => item.Trim().ToLowerInvariant())
        .Where(item => item.Length >= 3);
    return needles.Any(value.Contains);
}

static bool HasPlatformMarker(string value)
{
    value = (value ?? string.Empty).ToLowerInvariant();
    return value.Contains("yandex") || value.Contains("яндекс музыка") || value.Contains("apple music") ||
           value.Contains("music.apple") || value.Contains("soundcloud") || value.Contains("soundcloud.com") ||
           value.Contains("spotify") || value.Contains("open.spotify") || value.Contains("youtube music") ||
           value.Contains("music.youtube") || value.Contains("music.yandex") || value.Contains("vk video") || value.Contains("vkvideo.ru") || value.Contains("vk видео") ||
           value.Contains("vkvideo") || value.Contains("vk.com/video") || value.Contains("vk музыка") ||
           value.Contains("vk.com/music") || value.Contains("vk.com/audio") || value.Contains("amazon music") ||
           value.Contains("music.amazon") || value.Contains("deezer") || value.Contains("tidal") ||
           value.Contains("сбер звук") || value.Contains("zvuk") || value.Contains("twitch") ||
           value.Contains("kick") || value.Contains("rutube") ||
           value.Contains("disney+") || value.Contains("disneyplus") || value.Contains("netflix") ||
           value.Contains("кинопоиск") || value.Contains("kinopoisk");
}

static string TrackWindowTitle(string title, string artist, string album)
{
    var found = string.Empty;
    var handle = GetTopWindow(IntPtr.Zero);
    while (handle != IntPtr.Zero)
    {
        if (!IsWindowVisible(handle))
        {
            handle = GetWindow(handle, 5);
            continue;
        }
        var length = GetWindowTextLength(handle);
        if (length <= 0)
        {
            handle = GetWindow(handle, 5);
            continue;
        }
        var buffer = new System.Text.StringBuilder(length + 1);
        GetWindowText(handle, buffer, buffer.Capacity);
        var windowTitle = buffer.ToString();
        var value = windowTitle.ToLowerInvariant();
        if (WindowMatchesTrack(windowTitle, title, artist, album) && HasPlatformMarker(value))
        {
            found = windowTitle;
            break;
        }
        handle = GetWindow(handle, 5);
    }
    return found;
}

static string PlatformWindowTitle()
{
    var handle = GetTopWindow(IntPtr.Zero);
    while (handle != IntPtr.Zero)
    {
        if (IsWindowVisible(handle))
        {
            var length = GetWindowTextLength(handle);
            if (length > 0)
            {
                var buffer = new System.Text.StringBuilder(length + 1);
                GetWindowText(handle, buffer, buffer.Capacity);
                var windowTitle = buffer.ToString();
                if (HasPlatformMarker(windowTitle)) return windowTitle;
            }
        }
        handle = GetWindow(handle, 5);
    }
    return string.Empty;
}

static bool IsBrowserWindow(IntPtr handle)
{
    try
    {
        GetWindowThreadProcessId(handle, out var processId);
        if (processId == 0) return false;
        using var process = Process.GetProcessById((int)processId);
        var name = process.ProcessName.ToLowerInvariant();
        return name is "chrome" or "msedge" or "firefox" or "opera" or "brave" or "vivaldi" or "yandex";
    }
    catch { return false; }
}

static string ReadBrowserUrl(IntPtr handle)
{
    try
    {
        var root = AutomationElement.FromHandle(handle);
        if (root is null) return string.Empty;
        var edits = root.FindAll(TreeScope.Descendants, new OrCondition(
            new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Edit),
            new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.ComboBox)));
        string? urlCandidate = null;
        foreach (AutomationElement edit in edits)
        {
            var automationId = edit.Current.AutomationId ?? string.Empty;
            var name = edit.Current.Name ?? string.Empty;
            if (!automationId.Equals("addressEditBox", StringComparison.OrdinalIgnoreCase) &&
                !name.Contains("address", StringComparison.OrdinalIgnoreCase) &&
                !name.Contains("адрес", StringComparison.OrdinalIgnoreCase) &&
                !name.Contains("search", StringComparison.OrdinalIgnoreCase) &&
                !name.Contains("поиск", StringComparison.OrdinalIgnoreCase)) continue;
            if (!edit.TryGetCurrentPattern(ValuePattern.Pattern, out var pattern)) continue;
            var value = ((ValuePattern)pattern).Current.Value?.Trim() ?? string.Empty;
            if (Uri.TryCreate(value, UriKind.Absolute, out var uri) && !string.IsNullOrWhiteSpace(uri.Host))
            {
                if (automationId.Equals("addressEditBox", StringComparison.OrdinalIgnoreCase) ||
                    name.Contains("address", StringComparison.OrdinalIgnoreCase) ||
                    name.Contains("адрес", StringComparison.OrdinalIgnoreCase)) return uri.ToString();
                urlCandidate ??= uri.ToString();
            }
        }
        return urlCandidate ?? string.Empty;
    }
    catch { }
    return string.Empty;
}

static IEnumerable<(IntPtr Handle, string Title, string Url)> BrowserWindows()
{
    var handle = GetTopWindow(IntPtr.Zero);
    while (handle != IntPtr.Zero)
    {
        if (IsWindowVisible(handle) && IsBrowserWindow(handle))
        {
            var length = GetWindowTextLength(handle);
            var buffer = new System.Text.StringBuilder(Math.Max(length + 1, 512));
            GetWindowText(handle, buffer, buffer.Capacity);
            yield return (handle, buffer.ToString(), ReadBrowserUrl(handle));
        }
        handle = GetWindow(handle, 5);
    }
}

static string BrowserContextForTrack(string title, string artist, string album)
{
    var windows = BrowserWindows().Where(item => !string.IsNullOrWhiteSpace(item.Url)).ToArray();
    if (windows.Length == 0) return string.Empty;
    var foreground = GetForegroundWindow();
    var foregroundMatch = windows.FirstOrDefault(item => item.Handle == foreground);
    if (foregroundMatch.Handle != IntPtr.Zero) return $"{foregroundMatch.Url} {foregroundMatch.Title}";
    var trackMatch = windows.FirstOrDefault(item => WindowMatchesTrack(item.Title, title, artist, album));
    if (trackMatch.Handle != IntPtr.Zero) return $"{trackMatch.Url} {trackMatch.Title}";
    // Browser tab titles often do not contain the media-session title (VK
    // Video, Kick and embedded SoundCloud players are common examples). If
    // there is no exact title match, the active URL is still the strongest
    // source signal available for a browser media session.
    var fallback = windows[0];
    return $"{fallback.Url} {fallback.Title}";
}

static bool IsBrowserSource(string source) =>
    Regex.IsMatch(source ?? string.Empty, "chrome|edge|firefox|opera|brave|vivaldi|yandex", RegexOptions.IgnoreCase);

static string BrowserCacheKey(string source, string title, string artist, string album) =>
    $"{source}\u0000{title}";

static string? ExtractUrl(string value)
{
    var match = Regex.Match(value ?? string.Empty, @"https?://[^\s]+", RegexOptions.IgnoreCase);
    return match.Success ? match.Value.TrimEnd(')', ']', '}', '"', '\'') : null;
}

static string PlatformFromSource(string source, string windowTitle)
{
    var value = $"{source} {windowTitle}".ToLowerInvariant();
    if (value.Contains("music.yandex") || value.Contains("yandex music") || value.Contains("яндекс музыка")) return "Яндекс Музыка";
    if (value.Contains("music.apple") || value.Contains("apple music")) return "Apple Music";
    if (value.Contains("soundcloud.com") || value.Contains("soundcloud")) return "SoundCloud";
    if (value.Contains("open.spotify") || value.Contains("spotify")) return "Spotify";
    if (value.Contains("music.youtube") || value.Contains("youtube music")) return "YouTube Music";
    if (value.Contains("vkvideo") || value.Contains("vkvideo.ru") || value.Contains("vk video") || value.Contains("vk Видео") || value.Contains("vk.com/video") || value.Contains("vk видео")) return "VK Видео";
    if (value.Contains("vk музыка") || value.Contains("vk.com/music") || value.Contains("vk.com/audio")) return "VK Музыка";
    if (value.Contains("music.amazon") || value.Contains("amazon music")) return "Amazon Music";
    if (value.Contains("deezer")) return "Deezer";
    if (value.Contains("tidal")) return "Tidal";
    if (value.Contains("zvuk") || value.Contains("сбер звук") || value.Contains("sber zvuk")) return "Сбер Звук";
    if (value.Contains("twitch.tv") || value.Contains("twitch")) return "Twitch";
    if (value.Contains("kick.com") || value.Contains("kick streaming") || value.Contains(" - kick")) return "Kick";
    if (value.Contains("rutube.ru") || value.Contains("rutube")) return "Rutube";
    if (value.Contains("disneyplus.com") || value.Contains("disney+")) return "Disney+";
    if (value.Contains("netflix.com") || value.Contains("netflix")) return "Netflix";
    if (value.Contains("kinopoisk.ru") || value.Contains("кинопоиск") || value.Contains("kinopoisk")) return "Кинопоиск";
    if (value.Contains("yandex")) return "Яндекс Музыка";
    if (value.Contains("applemusic") || value.Contains("apple.music")) return "Apple Music";
    if (value.Contains("ytmusic")) return "YouTube Music";
    if (value.Contains("youtube")) return "YouTube";
    if (value.Contains("chrome") || value.Contains("edge") || value.Contains("firefox") || value.Contains("opera")) return "Браузер";
    return "Медиаплеер";
}

static bool IsVideoPlatform(string platform) => platform is "YouTube" or "VK Видео" or "Rutube" or "Disney+" or "Netflix" or "Кинопоиск" or "Twitch" or "Kick";

static string? DomainFromMetadata(string value)
{
    var match = Regex.Match(value ?? string.Empty, @"(?:https?://)?(?:www\.)?([a-z0-9-]+(?:\.[a-z0-9-]+)+)", RegexOptions.IgnoreCase);
    return match.Success ? match.Groups[1].Value.ToLowerInvariant() : null;
}

static async Task<string?> SaveThumbnailAsync(IRandomAccessStreamReference? reference, string targetDirectory)
{
    if (reference is null) return null;
    try
    {
        using var stream = await reference.OpenReadAsync();
        using var reader = new DataReader(stream.GetInputStreamAt(0));
        await reader.LoadAsync((uint)stream.Size);
        var bytes = new byte[stream.Size];
        reader.ReadBytes(bytes);
        var path = Path.Combine(targetDirectory, "current-art.jpg");
        await File.WriteAllBytesAsync(path, bytes);
        return path;
    }
    catch { return null; }
}

async Task<object?> ReadCurrentAsync(GlobalSystemMediaTransportControlsSessionManager manager, string targetDirectory)
{
    try
    {
        var preferredSession = manager.GetCurrentSession();
        var foreground = ForegroundWindowTitle();
        var candidates = new List<(GlobalSystemMediaTransportControlsSession Session, GlobalSystemMediaTransportControlsSessionMediaProperties Props, string Window, string Platform, int Score)>();
        foreach (var item in manager.GetSessions())
        {
            var info = item.GetPlaybackInfo();
            var isPlaying = info.PlaybackStatus == GlobalSystemMediaTransportControlsSessionPlaybackStatus.Playing;
            var isPaused = info.PlaybackStatus == GlobalSystemMediaTransportControlsSessionPlaybackStatus.Paused;
            if (!isPlaying && !isPaused) continue;
            var itemProps = await item.TryGetMediaPropertiesAsync();
            if (string.IsNullOrWhiteSpace(itemProps.Title)) continue;
            var matchingWindow = TrackWindowTitle(itemProps.Title, itemProps.Artist, itemProps.AlbumTitle);
            var browserContext = IsBrowserSource(item.SourceAppUserModelId ?? string.Empty)
                ? BrowserContextForTrack(itemProps.Title, itemProps.Artist, itemProps.AlbumTitle)
                : string.Empty;
            var cacheKey = BrowserCacheKey(item.SourceAppUserModelId ?? string.Empty, itemProps.Title, itemProps.Artist, itemProps.AlbumTitle);
            if (!string.IsNullOrWhiteSpace(browserContext))
            {
                browserContextCache[cacheKey] = (browserContext, DateTime.UtcNow);
            }
            else if (browserContextCache.TryGetValue(cacheKey, out var cachedBrowserContext))
            {
                browserContext = cachedBrowserContext.Context;
            }
            if (!string.IsNullOrWhiteSpace(browserContext)) matchingWindow = $"{matchingWindow} {browserContext}".Trim();
            if (string.IsNullOrWhiteSpace(matchingWindow) && ReferenceEquals(item, preferredSession))
                matchingWindow = PlatformWindowTitle();
            var context = $"{matchingWindow} {itemProps.Subtitle} {itemProps.AlbumArtist} {string.Join(' ', itemProps.Genres ?? Array.Empty<string>())}";
            var foregroundMatchesTrack = WindowMatchesTrack(foreground, itemProps.Title, itemProps.Artist, itemProps.AlbumTitle);
            var foregroundHasPlatform = HasPlatformMarker(foreground);
            if (foregroundMatchesTrack || (ReferenceEquals(item, preferredSession) && foregroundHasPlatform)) context = $"{context} {foreground}";
            var itemPlatform = PlatformFromSource(item.SourceAppUserModelId ?? string.Empty, context);
            var score = isPlaying ? 100 : 10;
            if (ReferenceEquals(item, preferredSession)) score += 35;
            if (!string.IsNullOrWhiteSpace(matchingWindow)) score += 45;
            if (foregroundMatchesTrack) score += 30;
            else if (ReferenceEquals(item, preferredSession) && foregroundHasPlatform) score += 18;
            if (itemPlatform != "Браузер" && itemPlatform != "Медиаплеер") score += 20;
            candidates.Add((item, itemProps, matchingWindow, itemPlatform, score));
        }
        var selected = candidates.OrderByDescending(item => item.Score).FirstOrDefault();
        var session = selected.Session;
        if (session is null) return null;
        var playback = session.GetPlaybackInfo();
        var paused = playback.PlaybackStatus == GlobalSystemMediaTransportControlsSessionPlaybackStatus.Paused;
        if (playback.PlaybackStatus != GlobalSystemMediaTransportControlsSessionPlaybackStatus.Playing && !paused) return null;
        var props = selected.Props;
        var timeline = session.GetTimelineProperties();
        var source = session.SourceAppUserModelId ?? string.Empty;
        var art = await SaveThumbnailAsync(props.Thumbnail, targetDirectory);
        var metadataContext = $"{selected.Window} {props.Subtitle} {props.AlbumArtist} {string.Join(' ', props.Genres ?? Array.Empty<string>())}";
        var platform = selected.Platform;
        var artist = props.Artist ?? string.Empty;
        var album = props.AlbumTitle ?? string.Empty;
        if (platform == "Apple Music" && string.IsNullOrWhiteSpace(album))
        {
            var separator = artist.IndexOf(" — ", StringComparison.Ordinal);
            if (separator < 0) separator = artist.IndexOf(" - ", StringComparison.Ordinal);
            if (separator > 0)
            {
                album = artist[(separator + 3)..].Trim();
                artist = artist[..separator].Trim();
            }
        }
        return new
        {
            title = string.IsNullOrWhiteSpace(props.Title) ? "Без названия" : props.Title,
            artist = IsVideoPlatform(platform) ? string.Empty : (string.IsNullOrWhiteSpace(artist) ? "Неизвестный исполнитель" : artist),
            album,
            platform,
            source,
            sourceUrl = ExtractUrl(metadataContext),
            site = DomainFromMetadata(metadataContext),
            art,
            paused,
            positionMs = (long)timeline.Position.TotalMilliseconds,
            durationMs = (long)timeline.EndTime.TotalMilliseconds,
        };
    }
    catch { return null; }
}

[DllImport("user32.dll", CharSet = CharSet.Unicode)]
static extern IntPtr GetForegroundWindow();

[DllImport("user32.dll", CharSet = CharSet.Unicode)]
static extern int GetWindowText(IntPtr hWnd, System.Text.StringBuilder text, int count);

[DllImport("user32.dll")]
static extern bool IsWindowVisible(IntPtr hWnd);

[DllImport("user32.dll", CharSet = CharSet.Unicode)]
static extern int GetWindowTextLength(IntPtr hWnd);

[DllImport("user32.dll")]
static extern IntPtr GetTopWindow(IntPtr hWnd);

[DllImport("user32.dll")]
static extern IntPtr GetWindow(IntPtr hWnd, uint command);

[DllImport("user32.dll")]
static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint processId);

var outputDirectory = args.Length > 0 ? args[0] : Path.Combine(Path.GetTempPath(), "Actify");
if (args.Contains("--browser-test"))
{
    foreach (var window in BrowserWindows())
        Console.WriteLine(JsonSerializer.Serialize(new { title = window.Title, url = window.Url, platform = PlatformFromSource("chrome.exe", window.Url) }));
    return;
}
if (args.Contains("--self-test"))
{
    var cases = new (string Source, string Context, string Expected)[]
    {
        ("chrome.exe", "track — SoundCloud soundcloud.com", "SoundCloud"),
        ("chrome.exe", "open.spotify.com", "Spotify"),
        ("chrome.exe", "music.apple.com", "Apple Music"),
        ("chrome.exe", "music.youtube.com", "YouTube Music"),
        ("chrome.exe", "www.youtube.com/watch?v=test", "YouTube"),
        ("chrome.exe", "music.yandex.ru", "Яндекс Музыка"),
        ("chrome.exe", "vkvideo.ru", "VK Видео"),
        ("chrome.exe", "VK Видео — смотреть онлайн бесплатно", "VK Видео"),
        ("chrome.exe", "vk.com/audio", "VK Музыка"),
        ("chrome.exe", "music.amazon.com", "Amazon Music"),
        ("chrome.exe", "deezer.com", "Deezer"),
        ("chrome.exe", "tidal.com", "Tidal"),
        ("chrome.exe", "zvuk.com", "Сбер Звук"),
        ("chrome.exe", "twitch.tv", "Twitch"),
        ("chrome.exe", "kick.com", "Kick"),
        ("chrome.exe", "rutube.ru", "Rutube"),
        ("chrome.exe", "Чистота понимания LIVE - смотреть видео онлайн на RUTUBE", "Rutube"),
        ("chrome.exe", "disneyplus.com", "Disney+"),
        ("chrome.exe", "netflix.com", "Netflix"),
        ("chrome.exe", "kinopoisk.ru", "Кинопоиск"),
        ("chrome.exe", "Коп-звезда (2026) смотреть сериал онлайн — Кинопоиск", "Кинопоиск"),
        ("chrome.exe", "unknown.example", "Браузер"),
    };
    var failures = cases.Where(item => PlatformFromSource(item.Source, item.Context) != item.Expected).ToArray();
    foreach (var failure in failures) Console.Error.WriteLine($"{failure.Context}: expected {failure.Expected}, got {PlatformFromSource(failure.Source, failure.Context)}");
    Environment.ExitCode = failures.Length == 0 ? 0 : 1;
    return;
}
Directory.CreateDirectory(outputDirectory);
var manager = await GlobalSystemMediaTransportControlsSessionManager.RequestAsync();
string? previous = null;
while (true)
{
    var current = await ReadCurrentAsync(manager, outputDirectory);
    var json = JsonSerializer.Serialize(current);
    if (json != previous)
    {
        Console.WriteLine(json);
        Console.Out.Flush();
        previous = json;
    }
    await Task.Delay(350);
}
