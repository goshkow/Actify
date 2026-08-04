using System.Text.Json;
using System.Runtime.InteropServices;
using System.Text.RegularExpressions;
using Windows.Media.Control;
using Windows.Storage.Streams;

static string ForegroundWindowTitle()
{
    var handle = GetForegroundWindow();
    if (handle == IntPtr.Zero) return string.Empty;
    var buffer = new System.Text.StringBuilder(512);
    GetWindowText(handle, buffer, buffer.Capacity);
    return buffer.ToString();
}

static string TrackWindowTitle(string title, string artist, string album)
{
    var titleNeedle = title.Trim().ToLowerInvariant();
    var artistNeedle = artist.Trim().ToLowerInvariant();
    var albumNeedle = (album ?? string.Empty).Trim().ToLowerInvariant();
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
        var hasTrack = (!string.IsNullOrWhiteSpace(titleNeedle) && value.Contains(titleNeedle)) ||
                       (!string.IsNullOrWhiteSpace(artistNeedle) && value.Contains(artistNeedle)) ||
                       (!string.IsNullOrWhiteSpace(albumNeedle) && value.Contains(albumNeedle));
        var hasPlatform = value.Contains("yandex") || value.Contains("яндекс музыка") || value.Contains("apple music") ||
                          value.Contains("music.apple") || value.Contains("soundcloud") || value.Contains("soundcloud.com") ||
                          value.Contains("youtube music") ||
                          value.Contains("music.youtube") || value.Contains("music.yandex") ||
                          value.Contains("vk видео") || value.Contains("vkvideo") || value.Contains("vk.com/video") ||
                          value.Contains("vk музыка") || value.Contains("vk.com/music") || value.Contains("vk.com/audio") ||
                          value.Contains("amazon music") || value.Contains("music.amazon") || value.Contains("deezer") ||
                          value.Contains("tidal") || value.Contains("сбер звук") || value.Contains("zvuk");
        if (hasTrack && hasPlatform)
        {
            found = windowTitle;
            break;
        }
        handle = GetWindow(handle, 5);
    }
    return found;
}

static string PlatformFromSource(string source, string windowTitle)
{
    var value = $"{source} {windowTitle}".ToLowerInvariant();
    if (value.Contains("music.yandex") || value.Contains("yandex music") || value.Contains("яндекс музыка")) return "Яндекс Музыка";
    if (value.Contains("music.apple") || value.Contains("apple music")) return "Apple Music";
    if (value.Contains("soundcloud.com") || value.Contains("soundcloud")) return "SoundCloud";
    if (value.Contains("music.youtube") || value.Contains("youtube music")) return "YouTube Music";
    if (value.Contains("vkvideo") || value.Contains("vk.com/video") || value.Contains("vk видео")) return "VK Видео";
    if (value.Contains("vk музыка") || value.Contains("vk.com/music") || value.Contains("vk.com/audio")) return "VK Музыка";
    if (value.Contains("music.amazon") || value.Contains("amazon music")) return "Amazon Music";
    if (value.Contains("deezer")) return "Deezer";
    if (value.Contains("tidal")) return "Tidal";
    if (value.Contains("zvuk") || value.Contains("сбер звук") || value.Contains("sber zvuk")) return "Сбер Звук";
    if (value.Contains("yandex")) return "Яндекс Музыка";
    if (value.Contains("applemusic") || value.Contains("apple.music")) return "Apple Music";
    if (value.Contains("ytmusic")) return "YouTube Music";
    if (value.Contains("youtube")) return "YouTube";
    if (value.Contains("chrome") || value.Contains("edge") || value.Contains("firefox") || value.Contains("opera")) return "Браузер";
    return "Медиаплеер";
}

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

static async Task<object?> ReadCurrentAsync(GlobalSystemMediaTransportControlsSessionManager manager, string targetDirectory)
{
    try
    {
        // Windows keeps several Chrome media sessions at once. The first item
        // is not necessarily the tab the user is controlling, so prefer the
        // system's current session and use any Playing session only as fallback.
        var preferredSession = manager.GetCurrentSession();
        var session = preferredSession?.GetPlaybackInfo().PlaybackStatus == GlobalSystemMediaTransportControlsSessionPlaybackStatus.Playing
            ? preferredSession
            : manager.GetSessions().FirstOrDefault(item =>
                item.GetPlaybackInfo().PlaybackStatus == GlobalSystemMediaTransportControlsSessionPlaybackStatus.Playing)
                ?? preferredSession;
        if (session is null) return null;
        var playback = session.GetPlaybackInfo();
        var paused = playback.PlaybackStatus == GlobalSystemMediaTransportControlsSessionPlaybackStatus.Paused;
        if (playback.PlaybackStatus != GlobalSystemMediaTransportControlsSessionPlaybackStatus.Playing && !paused) return null;
        var props = await session.TryGetMediaPropertiesAsync();
        var timeline = session.GetTimelineProperties();
        var source = session.SourceAppUserModelId ?? string.Empty;
        var art = await SaveThumbnailAsync(props.Thumbnail, targetDirectory);
        var metadataContext = $"{ForegroundWindowTitle()} {TrackWindowTitle(props.Title, props.Artist, props.AlbumTitle)} {props.Subtitle} {props.AlbumArtist} {string.Join(' ', props.Genres ?? Array.Empty<string>())}";
        var platform = PlatformFromSource(source, metadataContext);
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
            artist = string.IsNullOrWhiteSpace(artist) ? "Неизвестный исполнитель" : artist,
            album,
            platform,
            source,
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

var outputDirectory = args.Length > 0 ? args[0] : Path.Combine(Path.GetTempPath(), "Actify");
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
