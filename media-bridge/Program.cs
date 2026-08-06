using System.Text.Json;
using System.Runtime.InteropServices;
using System.Text.RegularExpressions;
using System.Diagnostics;
using System.IO;
using System.Windows.Automation;
using Windows.Media.Control;
using Windows.Storage.Streams;

var browserContextCache = new Dictionary<string, (string Context, DateTime Seen)>(StringComparer.OrdinalIgnoreCase);
string? selectedMediaKey = null;
string? selectedSourceGroup = null;
IntPtr lastBrowserForegroundHandle = IntPtr.Zero;

static string ForegroundWindowTitle()
{
    var handle = GetForegroundWindow();
    if (handle == IntPtr.Zero) return string.Empty;
    var buffer = new System.Text.StringBuilder(512);
    GetWindowText(handle, buffer, buffer.Capacity);
    return buffer.ToString();
}

static string[] SignificantTokens(string value)
{
    return Regex.Replace(value ?? string.Empty, @"[^\p{L}\p{N}]+", " ", RegexOptions.CultureInvariant)
        .ToLowerInvariant()
        .Split(' ', StringSplitOptions.RemoveEmptyEntries)
        .Where(item => item.Length >= 3)
        .Where(item => item is not "the" and not "and" and not "watch" and not "live" and not "stream" and not "music" and not "video" and not "google" and not "chrome")
        .Distinct(StringComparer.OrdinalIgnoreCase)
        .ToArray();
}

static int WindowTrackScore(string windowTitle, string title, string artist, string album)
{
    var value = (windowTitle ?? string.Empty).Trim();
    if (string.IsNullOrWhiteSpace(value)) return 0;
    var lower = value.ToLowerInvariant();
    var score = 0;
    foreach (var candidate in new[] { (Value: title, Weight: 100), (Value: artist, Weight: 45), (Value: album, Weight: 45) }
                 .Where(item => !string.IsNullOrWhiteSpace(item.Value)))
    {
        var normalized = candidate.Value!.Trim().ToLowerInvariant();
        if (normalized.Length >= 3 && lower.Contains(normalized, StringComparison.Ordinal))
            score += candidate.Weight;
    }

    var titleTokens = SignificantTokens(title);
    var artistTokens = SignificantTokens(artist);
    var albumTokens = SignificantTokens(album);
    var windowTokens = SignificantTokens(value);
    var titleOverlap = titleTokens.Count(windowTokens.Contains);
    var artistOverlap = artistTokens.Count(windowTokens.Contains);
    var albumOverlap = albumTokens.Count(windowTokens.Contains);
    if (titleOverlap > 0) score += 55 + Math.Min(titleOverlap, 5) * 12;
    if (artistOverlap > 0) score += 35 + Math.Min(artistOverlap, 4) * 10;
    if (albumOverlap > 0) score += Math.Min(albumOverlap, 3) * 8;
    return score;
}

static bool WindowMatchesTrack(string windowTitle, string title, string artist, string album) =>
    WindowTrackScore(windowTitle, title, artist, album) > 0;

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

static bool IsVideoBrowserContext(string value)
{
    value = (value ?? string.Empty).ToLowerInvariant();
    return value.Contains("youtube.com") || value.Contains("vkvideo") || value.Contains("vk video") ||
           value.Contains("rutube") || value.Contains("twitch") || value.Contains("kick") ||
           value.Contains("kinopoisk") || value.Contains("netflix") ||
           value.Contains("disneyplus") || value.Contains("disney+");
}

static bool IsMusicBrowserContext(string value)
{
    value = (value ?? string.Empty).ToLowerInvariant();
    return value.Contains("music.yandex") || value.Contains("yandex music") ||
           value.Contains("music.apple") || value.Contains("apple music") ||
           value.Contains("soundcloud") || value.Contains("spotify") ||
           value.Contains("music.youtube") || value.Contains("youtube music") ||
           value.Contains("vk.com/music") || value.Contains("vk.com/audio") ||
           value.Contains("amazon music") || value.Contains("music.amazon") ||
           value.Contains("deezer") || value.Contains("tidal") || value.Contains("zvuk");
}

static string TrackWindowTitle(string title, string artist, string album)
{
    var matches = new List<(string Title, int Score, string Platform)>();
    var handle = GetTopWindow(IntPtr.Zero);
    while (handle != IntPtr.Zero)
    {
        if (!IsWindowVisible(handle))
        {
            handle = GetWindow(handle, 2); // GW_HWNDNEXT
            continue;
        }
        var length = GetWindowTextLength(handle);
        if (length <= 0)
        {
            handle = GetWindow(handle, 2); // GW_HWNDNEXT
            continue;
        }
        var buffer = new System.Text.StringBuilder(length + 1);
        GetWindowText(handle, buffer, buffer.Capacity);
        var windowTitle = buffer.ToString();
        var value = windowTitle.ToLowerInvariant();
        var score = WindowTrackScore(windowTitle, title, artist, album);
        if (score > 0 && HasPlatformMarker(value))
            matches.Add((windowTitle, score, PlatformFromSource("chrome.exe", windowTitle)));
        handle = GetWindow(handle, 2); // GW_HWNDNEXT
    }
    foreach (var browser in BrowserProcessWindows())
    {
        var score = WindowTrackScore(browser.Title, title, artist, album);
        if (score > 0 && HasPlatformMarker(browser.Title))
            matches.Add((browser.Title, score, PlatformFromSource("chrome.exe", browser.Title)));
    }
    var best = matches.OrderByDescending(item => item.Score).FirstOrDefault();
    if (string.IsNullOrWhiteSpace(best.Title)) return string.Empty;
    var ambiguousPlatforms = matches
        .Where(item => item.Score >= best.Score - 12)
        .Select(item => item.Platform)
        .Where(item => item != "Браузер" && item != "Медиаплеер")
        .Distinct(StringComparer.OrdinalIgnoreCase)
        .ToArray();
    // A shared browser process exposes only one active URL. If equally good
    // windows point to different providers, do not attribute the media to the
    // first window returned by Win32 enumeration.
    return ambiguousPlatforms.Length > 1 ? string.Empty : best.Title;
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

static IEnumerable<(IntPtr Handle, string Title)> BrowserProcessWindows()
{
    var result = new List<(IntPtr Handle, string Title)>();
    var seen = new HashSet<IntPtr>();
    var classNames = new[] { "Chrome_WidgetWin_1", "MozillaWindowClass" };
    foreach (var className in classNames)
    {
        var previous = IntPtr.Zero;
        while (true)
        {
            var handle = FindWindowEx(IntPtr.Zero, previous, className, null);
            if (handle == IntPtr.Zero) break;
            previous = handle;
            if (!IsWindowVisible(handle) || !seen.Add(handle)) continue;
            try
            {
                GetWindowThreadProcessId(handle, out var processId);
                if (processId == 0) continue;
                using var process = Process.GetProcessById((int)processId);
                if (!new[] { "chrome", "msedge", "firefox", "opera", "brave", "vivaldi", "yandex" }
                    .Contains(process.ProcessName, StringComparer.OrdinalIgnoreCase)) continue;
                var length = GetWindowTextLength(handle);
                if (length <= 0) continue;
                var buffer = new System.Text.StringBuilder(length + 1);
                GetWindowText(handle, buffer, buffer.Capacity);
                var title = buffer.ToString().Trim();
                if (!string.IsNullOrWhiteSpace(title)) result.Add((handle, title));
            }
            catch { }
        }
    }
    return result;
}

static IEnumerable<AutomationElement> BrowserChromeElements(AutomationElement root, int maxDepth = 7)
{
    var walker = TreeWalker.ControlViewWalker;
    var pending = new Stack<(AutomationElement Element, int Depth)>();
    pending.Push((root, 0));
    while (pending.Count > 0)
    {
        var (element, depth) = pending.Pop();
        if (depth > 0) yield return element;
        if (depth >= maxDepth || element.Current.ControlType == ControlType.Document) continue;
        AutomationElement? child = null;
        try { child = walker.GetFirstChild(element); } catch { }
        var children = new List<AutomationElement>();
        while (child is not null)
        {
            children.Add(child);
            try { child = walker.GetNextSibling(child); } catch { child = null; }
        }
        for (var index = children.Count - 1; index >= 0; index--)
            pending.Push((children[index], depth + 1));
    }
}

static IEnumerable<AutomationElement> BrowserRawElements(AutomationElement root, int maxDepth = 10)
{
    // Chrome virtualizes much of its chrome UI. ControlView can expose only
    // the active tab, while RawView still contains the tab strip and the
    // omnibox on some builds. Keep this traversal bounded: it is a fallback,
    // not a page-DOM scrape.
    var walker = TreeWalker.RawViewWalker;
    var pending = new Stack<(AutomationElement Element, int Depth)>();
    pending.Push((root, 0));
    while (pending.Count > 0)
    {
        var (element, depth) = pending.Pop();
        if (depth > 0) yield return element;
        if (depth >= maxDepth) continue;
        AutomationElement? child = null;
        try { child = walker.GetFirstChild(element); } catch { }
        var children = new List<AutomationElement>();
        while (child is not null)
        {
            children.Add(child);
            try { child = walker.GetNextSibling(child); } catch { child = null; }
        }
        for (var index = children.Count - 1; index >= 0; index--)
            pending.Push((children[index], depth + 1));
    }
}

static string ReadBrowserUrl(IntPtr handle)
{
    try
    {
        var root = AutomationElement.FromHandle(handle);
        if (root is null) return string.Empty;
        string? urlCandidate = null;
        foreach (var edit in BrowserChromeElements(root).Where(item =>
                     item.Current.ControlType == ControlType.Edit || item.Current.ControlType == ControlType.ComboBox))
        {
            var automationId = edit.Current.AutomationId ?? string.Empty;
            var name = edit.Current.Name ?? string.Empty;
            if (!edit.TryGetCurrentPattern(ValuePattern.Pattern, out var pattern)) continue;
            var value = ((ValuePattern)pattern).Current.Value?.Trim() ?? string.Empty;
            var normalizedValue = NormalizeBrowserUrl(value);
            if (normalizedValue is not null)
            {
                // Chromium does not consistently expose a localized omnibox
                // label. A valid URL is stronger evidence than that label.
                if (automationId.Equals("addressEditBox", StringComparison.OrdinalIgnoreCase) ||
                    name.Contains("address", StringComparison.OrdinalIgnoreCase) ||
                    name.Contains("адрес", StringComparison.OrdinalIgnoreCase) ||
                    name.Contains("search", StringComparison.OrdinalIgnoreCase) ||
                    name.Contains("поиск", StringComparison.OrdinalIgnoreCase)) return normalizedValue;
                urlCandidate ??= normalizedValue;
            }
        }
        if (!string.IsNullOrWhiteSpace(urlCandidate)) return urlCandidate;

        // Chromium's omnibox is not exposed at a stable depth across Chrome,
        // Edge and Chromium forks. Use a narrow descendant query as a second
        // pass; valid absolute URLs filter out page search fields and media
        // controls without reading the page DOM as a whole.
        var editCondition = new OrCondition(
            new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Edit),
            new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.ComboBox));
        foreach (AutomationElement edit in root.FindAll(TreeScope.Descendants, editCondition))
        {
            try
            {
                if (!edit.TryGetCurrentPattern(ValuePattern.Pattern, out var pattern)) continue;
                var value = ((ValuePattern)pattern).Current.Value?.Trim() ?? string.Empty;
                var normalizedValue = NormalizeBrowserUrl(value);
                if (normalizedValue is not null) return normalizedValue;
            }
            catch { }
        }
        foreach (var edit in BrowserRawElements(root))
        {
            try
            {
                var controlType = edit.Current.ControlType;
                if (controlType != ControlType.Edit && controlType != ControlType.ComboBox) continue;
                if (!edit.TryGetCurrentPattern(ValuePattern.Pattern, out var pattern)) continue;
                var value = ((ValuePattern)pattern).Current.Value?.Trim() ?? string.Empty;
                var normalizedValue = NormalizeBrowserUrl(value);
                if (normalizedValue is not null) return normalizedValue;
            }
            catch { }
        }
        return string.Empty;
    }
    catch { }
    return string.Empty;
}

static string? NormalizeBrowserUrl(string value)
{
    var candidate = (value ?? string.Empty).Trim();
    if (string.IsNullOrWhiteSpace(candidate)) return null;
    if (Uri.TryCreate(candidate, UriKind.Absolute, out var absolute) && !string.IsNullOrWhiteSpace(absolute.Host))
        return absolute.ToString();
    // Chrome hides https:// in the omnibox. UI Automation exposes the
    // visible form (for example vkvideo.ru/video-123), which is still strong
    // URL evidence and must not be discarded.
    if (!Regex.IsMatch(candidate, @"^(?:www\.)?[a-z0-9-]+(?:\.[a-z0-9-]+)+(?:\:\d+)?(?:[/?#]|$)", RegexOptions.IgnoreCase))
        return null;
    var withScheme = $"https://{candidate}";
    return Uri.TryCreate(withScheme, UriKind.Absolute, out var normalized) && !string.IsNullOrWhiteSpace(normalized.Host)
        ? normalized.ToString()
        : null;
}

static string[] ReadBrowserTabTitles(IntPtr handle)
{
    try
    {
        var root = AutomationElement.FromHandle(handle);
        if (root is null) return Array.Empty<string>();
        var condition = new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.TabItem);
        var tabElements = BrowserChromeElements(root)
            .Where(item => item.Current.ControlType == ControlType.TabItem)
            .Concat(root.FindAll(TreeScope.Descendants, condition).Cast<AutomationElement>())
            .Concat(BrowserRawElements(root).Where(item => item.Current.ControlType == ControlType.TabItem))
            .ToArray();
        var selected = tabElements
            .Where(item =>
            {
                try
                {
                    return item.TryGetCurrentPattern(SelectionItemPattern.Pattern, out var pattern) &&
                        ((SelectionItemPattern)pattern).Current.IsSelected;
                }
                catch { return false; }
            })
            .Select(item => item.Current.Name?.Trim() ?? string.Empty);
        var candidates = selected.Concat(tabElements.Select(item => item.Current.Name?.Trim() ?? string.Empty))
            .Where(item => !Regex.IsMatch(item, @"(?:uses|использует).*(?:memory|памят)", RegexOptions.IgnoreCase))
            .Distinct(StringComparer.OrdinalIgnoreCase)
            .ToArray();
        if (candidates.Length > 0) return candidates;
        var rootName = root.Current.Name?.Trim() ?? string.Empty;
        return string.IsNullOrWhiteSpace(rootName) ? Array.Empty<string>() : new[] { rootName };
    }
    catch { return Array.Empty<string>(); }
}

static IEnumerable<(IntPtr Handle, string Title, string Url, string[] Tabs)> BrowserWindows()
{
    foreach (var browser in BrowserProcessWindows())
        yield return (browser.Handle, browser.Title, ReadBrowserUrl(browser.Handle), ReadBrowserTabTitles(browser.Handle));
}

static IntPtr MostRecentBrowserWindowHandle()
{
    var handle = GetTopWindow(IntPtr.Zero);
    while (handle != IntPtr.Zero)
    {
        if (IsWindowVisible(handle) && IsBrowserWindow(handle)) return handle;
        handle = GetWindow(handle, 2); // GW_HWNDNEXT
    }
    return IntPtr.Zero;
}

static string BrowserContextForTrack(string title, string artist, string album, bool isPreferred,
    (IntPtr Handle, string Title, string Url, string[] Tabs)[] windows,
    IntPtr preferredBrowserHandle = default,
    string? cachedContext = null)
{
    if (windows.Length == 0) return string.Empty;
    if (isPreferred && preferredBrowserHandle != IntPtr.Zero)
    {
        var preferredWindow = windows.FirstOrDefault(item => item.Handle == preferredBrowserHandle);
        if (preferredWindow.Handle != IntPtr.Zero)
        {
            // The foreground browser window may be unrelated to the media
            // session. Accept its provider only when its title/tab matches
            // this exact media item; this prevents Kinopoisk from relabelling
            // a Yandex/SoundCloud session just because it is focused.
            var preferredWindowScore = WindowTrackScore(preferredWindow.Title, title, artist, album);
            var preferredTabScore = preferredWindow.Tabs
                .Select(tab => WindowTrackScore(tab, title, artist, album))
                .DefaultIfEmpty(0)
                .Max();
            // A Chromium window can contain unrelated tabs. Keep only the
            // selected tab (the bridge orders it first), not the whole tab
            // strip, in the preferred provider context.
            var preferredTab = preferredWindow.Tabs.FirstOrDefault() ?? string.Empty;
            var preferredContext = $"{preferredWindow.Url} {preferredWindow.Title} {preferredTab}".Trim();
            var preferredPlatform = PlatformFromSource("chrome.exe", preferredContext);
            if (Math.Max(preferredWindowScore, preferredTabScore) >= 55 &&
                preferredPlatform != "Браузер" && preferredPlatform != "Медиаплеер")
                return preferredContext;
            // Chromium often exposes the site name but not the active tab URL
            // or media title. When the browser window is the user's explicit
            // foreground choice, use that provider marker as a source hint,
            // but never let an unrelated video site relabel a music session
            // (or a music site relabel a video session).
            var looksLikeMusic = !string.IsNullOrWhiteSpace(artist) || !string.IsNullOrWhiteSpace(album);
            var preferredIsVideo = IsVideoBrowserContext(preferredContext);
            var preferredIsMusic = IsMusicBrowserContext(preferredContext);
            if (preferredPlatform != "Браузер" && preferredPlatform != "Медиаплеер" &&
                ((!looksLikeMusic && !preferredIsMusic) || (looksLikeMusic && !preferredIsVideo)))
                return preferredContext;
            // Do not fall through to an unrelated background tab when this
            // browser session does not match the currently selected window.
            if (!string.IsNullOrWhiteSpace(cachedContext)) return cachedContext;
            return string.Empty;
        }
    }
    // This cache is keyed by the exact GSMTC session/timeline. Keep a
    // confirmed provider while focus moves to another browser window.
    if (!string.IsNullOrWhiteSpace(cachedContext)) return cachedContext;

    var tabMatches = windows
        .SelectMany(window => window.Tabs.Select(tab => (Window: window, Tab: tab,
            Score: WindowTrackScore(tab, title, artist, album),
            Platform: PlatformFromSource("chrome.exe", $"{window.Url} {tab}"))))
        .Where(item => item.Score > 0)
        .OrderByDescending(item => item.Score)
        .ToArray();
    var tabMatch = tabMatches.FirstOrDefault();
    if (!string.IsNullOrWhiteSpace(tabMatch.Tab))
    {
        var ambiguousPlatforms = tabMatches
            .Where(item => item.Score >= tabMatch.Score - 12)
            .Select(item => item.Platform)
            .Where(item => item != "Браузер" && item != "Медиаплеер")
            .Distinct(StringComparer.OrdinalIgnoreCase)
            .ToArray();
        if (ambiguousPlatforms.Length > 1) return string.Empty;
        var windowScore = WindowTrackScore(tabMatch.Window.Title, title, artist, album);
        if (windowScore >= tabMatch.Score && !string.IsNullOrWhiteSpace(tabMatch.Window.Url))
            return $"{tabMatch.Window.Url} {tabMatch.Tab}".Trim();
        return tabMatch.Tab;
    }
    var titleMatches = windows
        .Select(item => (Window: item, Score: WindowTrackScore(item.Title, title, artist, album),
            Platform: PlatformFromSource("chrome.exe", $"{item.Url} {item.Title}")))
        .Where(item => item.Score > 0)
        .OrderByDescending(item => item.Score)
        .ToArray();
    var titleMatch = titleMatches.FirstOrDefault();
    var titleAmbiguousPlatforms = titleMatches
        .Where(item => item.Score >= titleMatch.Score - 12)
        .Select(item => item.Platform)
        .Where(item => item != "Браузер" && item != "Медиаплеер")
        .Distinct(StringComparer.OrdinalIgnoreCase)
        .ToArray();
    if (titleAmbiguousPlatforms.Length > 1) return string.Empty;
    if (titleMatch.Window.Handle != IntPtr.Zero) return $"{titleMatch.Window.Url} {titleMatch.Window.Title}".Trim();
    return string.Empty;
}

static bool IsBrowserSource(string source) =>
    Regex.IsMatch(source ?? string.Empty, "chrome|edge|firefox|opera|brave|vivaldi|yandex", RegexOptions.IgnoreCase);

static bool IsDevelopmentProcess(string processName) =>
    Regex.IsMatch(processName ?? string.Empty,
        "^(code|code-insiders|idea|idea64|pycharm|pycharm64|webstorm|webstorm64|rider|rider64|clion|clion64|goland|goland64|phpstorm|phpstorm64|rubymine|rubymine64|datagrip|datagrip64|studio|studio64)$",
        RegexOptions.IgnoreCase);

static (string Process, string Title)? DevelopmentWindow()
{
    var foreground = GetForegroundWindow();
    var handles = new List<IntPtr>();
    var handle = GetTopWindow(IntPtr.Zero);
    while (handle != IntPtr.Zero)
    {
        if (IsWindowVisible(handle)) handles.Add(handle);
        handle = GetWindow(handle, 2); // GW_HWNDNEXT
    }
    handles.Sort((left, right) => left == foreground ? -1 : right == foreground ? 1 : 0);
    foreach (var window in handles)
    {
        try
        {
            GetWindowThreadProcessId(window, out var processId);
            if (processId == 0) continue;
            using var process = Process.GetProcessById((int)processId);
            if (!IsDevelopmentProcess(process.ProcessName)) continue;
            var length = GetWindowTextLength(window);
            if (length <= 0) continue;
            var buffer = new System.Text.StringBuilder(length + 1);
            GetWindowText(window, buffer, buffer.Capacity);
            return (process.ProcessName, buffer.ToString());
        }
        catch { }
    }
    return null;
}

static bool IsDevelopmentForeground()
{
    try
    {
        var handle = GetForegroundWindow();
        if (handle == IntPtr.Zero) return false;
        GetWindowThreadProcessId(handle, out var processId);
        using var process = Process.GetProcessById((int)processId);
        return IsDevelopmentProcess(process.ProcessName);
    }
    catch { return false; }
}

static (string File, string Project, string Ide) ParseDevelopmentTitle(string process, string title)
{
    var value = (title ?? string.Empty).Trim();
    var ide = process.StartsWith("code", StringComparison.OrdinalIgnoreCase)
        ? "Visual Studio Code"
        : "JetBrains IDE";
    var suffixes = process.StartsWith("code", StringComparison.OrdinalIgnoreCase)
        ? new[] { " - Visual Studio Code", " - Visual Studio Code - Insiders", " — Visual Studio Code", " — Visual Studio Code - Insiders" }
        : new[] { " - IntelliJ IDEA", " - Android Studio", " - PyCharm", " - WebStorm", " - RustRover", " - Rider", " - CLion", " - GoLand", " - PhpStorm", " - RubyMine", " - DataGrip", " – IntelliJ IDEA", " – Android Studio", " – PyCharm", " – WebStorm", " – RustRover", " – Rider", " – CLion", " – GoLand", " – PhpStorm", " – RubyMine", " – DataGrip" };
    foreach (var suffix in suffixes)
    {
        if (!value.EndsWith(suffix, StringComparison.OrdinalIgnoreCase)) continue;
        ide = suffix.TrimStart(' ', '-', '—', '–').Trim();
        value = value[..^suffix.Length].Trim();
        break;
    }
    var parts = Regex.Split(value, "\\s+[—–-]\\s+").Where(item => !string.IsNullOrWhiteSpace(item)).ToArray();
    if (parts.Length >= 2)
        return (parts[0].Trim(), parts[^1].Trim(), ide);
    return (value, value, ide);
}

static object? ReadDevelopmentCurrent()
{
    var window = DevelopmentWindow();
    if (window is null) return null;
    var parsed = ParseDevelopmentTitle(window.Value.Process, window.Value.Title);
    if (string.IsNullOrWhiteSpace(parsed.File) && string.IsNullOrWhiteSpace(parsed.Project)) return null;
    var platform = window.Value.Process.StartsWith("code", StringComparison.OrdinalIgnoreCase)
        ? "Visual Studio Code"
        : window.Value.Process.ToLowerInvariant() switch
        {
            var value when value.StartsWith("pycharm") => "PyCharm",
            var value when value.StartsWith("webstorm") => "WebStorm",
            var value when value.StartsWith("rustrover") => "RustRover",
            var value when value.StartsWith("clion") => "CLion",
            var value when value.StartsWith("goland") => "GoLand",
            var value when value.StartsWith("phpstorm") => "PhpStorm",
            var value when value.StartsWith("rider") => "Rider",
            var value when value.StartsWith("rubymine") => "RubyMine",
            var value when value.StartsWith("datagrip") => "DataGrip",
            var value when value.StartsWith("studio") => "Android Studio",
            _ => "IntelliJ IDEA",
        };
    return new
    {
        title = string.IsNullOrWhiteSpace(parsed.File) ? parsed.Project : parsed.File,
        artist = parsed.Project,
        album = parsed.Ide,
        platform,
        source = window.Value.Process,
        sourceUrl = (string?)null,
        site = (string?)null,
        art = (string?)null,
        paused = false,
        positionMs = 0L,
        durationMs = 0L,
    };
}

static string BrowserCacheKey(string source, string title, string artist, string album, string? sessionKey = null) =>
    $"{sessionKey ?? string.Empty}\u0000{source}\u0000{title}\u0000{artist}\u0000{album}";

static string MediaSessionKey(string source, GlobalSystemMediaTransportControlsSessionMediaProperties props, long durationMs) =>
    $"{source}\u0000{props.Title}\u0000{props.Artist}\u0000{props.AlbumTitle}\u0000{durationMs}";

static string SessionGroupKey(string source, string platform) =>
    IsBrowserSource(source)
        ? $"browser:{platform}"
        : (string.IsNullOrWhiteSpace(source) ? platform : source);

static T[] PublishedCandidates<T>(IEnumerable<T> candidates, Func<T, bool> isBrowser, Func<T, int> score)
{
    var items = candidates.ToArray();
    return items
        .Where(item => !isBrowser(item))
        .Concat(items.Where(isBrowser).OrderByDescending(score).Take(1))
        .OrderByDescending(score)
        .ToArray();
}

static string? ExtractUrl(string value)
{
    var match = Regex.Match(value ?? string.Empty, @"https?://[^\s]+", RegexOptions.IgnoreCase);
    return match.Success ? match.Value.TrimEnd(')', ']', '}', '"', '\'') : null;
}

static string PlatformFromSource(string source, string windowTitle)
{
    var sourceValue = (source ?? string.Empty).ToLowerInvariant();
    var value = $"{source} {windowTitle}".ToLowerInvariant();
    // A browser tab title may contain another provider's marketing text (for
    // example, a Twitch title can say "Watch Live on Kick"). The actual URL
    // is authoritative and must win over every title/metadata hint.
    var urlMatch = Regex.Match(windowTitle ?? string.Empty, @"https?://[^\s]+", RegexOptions.IgnoreCase);
    if (urlMatch.Success && Uri.TryCreate(urlMatch.Value.TrimEnd(')', ']', '}', '"', '\''), UriKind.Absolute, out var pageUrl))
    {
        var host = pageUrl.Host.ToLowerInvariant();
        if (host.StartsWith("www.", StringComparison.Ordinal)) host = host[4..];
        if (host == "twitch.tv" || host.EndsWith(".twitch.tv", StringComparison.Ordinal)) return "Twitch";
        if (host == "kick.com" || host.EndsWith(".kick.com", StringComparison.Ordinal)) return "Kick";
        if (host == "vkvideo.ru" || host.EndsWith(".vkvideo.ru", StringComparison.Ordinal)) return "VK Видео";
        if (host == "rutube.ru" || host.EndsWith(".rutube.ru", StringComparison.Ordinal)) return "Rutube";
        if (host == "kinopoisk.ru" || host.EndsWith(".kinopoisk.ru", StringComparison.Ordinal)) return "Кинопоиск";
        if (host == "music.yandex.ru" || host == "music.yandex.com" || host.EndsWith(".music.yandex.ru", StringComparison.Ordinal)) return "Яндекс Музыка";
        if (host == "music.apple.com" || host.EndsWith(".music.apple.com", StringComparison.Ordinal)) return "Apple Music";
        if (host == "soundcloud.com" || host.EndsWith(".soundcloud.com", StringComparison.Ordinal)) return "SoundCloud";
        if (host == "open.spotify.com" || host == "spotify.com" || host.EndsWith(".spotify.com", StringComparison.Ordinal)) return "Spotify";
        if (host == "music.youtube.com") return "YouTube Music";
        if (host == "youtube.com" || host == "www.youtube.com" || host.EndsWith(".youtube.com", StringComparison.Ordinal)) return "YouTube";
    }
    // A real URL on an unsupported host is still a browser, even if the page
    // title happens to contain another provider's marketing text. Do not let
    // a GitHub article titled "Yandex Music" relabel the browser session.
    if (urlMatch.Success && (sourceValue.Contains("chrome") || sourceValue.Contains("edge") ||
        sourceValue.Contains("firefox") || sourceValue.Contains("opera") || sourceValue.Contains("brave") ||
        sourceValue.Contains("vivaldi")))
        return "Р‘СЂР°СѓР·РµСЂ";
    // Desktop players must be identified from their own AUMID/process first.
    // The foreground window can belong to a completely different browser
    // tab, so it must never override a reliable application source marker.
    if (sourceValue.Contains("applemusic") || sourceValue.Contains("apple.music")) return "Apple Music";
    if (sourceValue.Contains("yandexmusic") || sourceValue.Contains("yandex.music")) return "РЇРЅРґРµРєСЃ РњСѓР·С‹РєР°";
    if (sourceValue.Contains("spotify")) return "Spotify";
    if (sourceValue.Contains("soundcloud")) return "SoundCloud";
    if (sourceValue.Contains("youtube.music") || sourceValue.Contains("youtubemusic")) return "YouTube Music";
    if (sourceValue.Contains("amazonmusic")) return "Amazon Music";
    if (sourceValue.Contains("deezer")) return "Deezer";
    if (sourceValue.Contains("tidal")) return "Tidal";
    if (sourceValue.Contains("zvuk")) return "РЎР±РµСЂ Р—РІСѓРє";
    // Check the most specific host/name markers first. In particular, a
    // YouTube Music title must never fall through to ordinary YouTube and a
    // browser window named Yandex must not be treated as Yandex Music.
    if (value.Contains("music.yandex") || value.Contains("yandex music") || value.Contains("яндекс музыка")) return "Яндекс Музыка";
    if (value.Contains("music.apple") || value.Contains("apple music") || value.Contains("applemusic")) return "Apple Music";
    if (value.Contains("soundcloud.com") || Regex.IsMatch(value, @"\bsoundcloud\b")) return "SoundCloud";
    if (value.Contains("open.spotify") || Regex.IsMatch(value, @"\bspotify\b")) return "Spotify";
    if (value.Contains("music.youtube") || value.Contains("youtube music") || value.Contains("ytmusic")) return "YouTube Music";
    if (value.Contains("vkvideo") || value.Contains("vk video") || value.Contains("vk видео") || value.Contains("vk.com/video")) return "VK Видео";
    if (value.Contains("vk музыка") || value.Contains("vk.com/music") || value.Contains("vk.com/audio")) return "VK Музыка";
    if (value.Contains("music.amazon") || value.Contains("amazon music")) return "Amazon Music";
    if (Regex.IsMatch(value, @"\bdeezer\b")) return "Deezer";
    if (Regex.IsMatch(value, @"\btidal\b")) return "Tidal";
    if (value.Contains("zvuk") || value.Contains("сбер звук") || value.Contains("sber zvuk")) return "Сбер Звук";
    if (value.Contains("twitch.tv") || Regex.IsMatch(value, @"\btwitch\b")) return "Twitch";
    if (value.Contains("kick.com") || value.Contains("kick streaming") || value.Contains(" - kick") || value.Contains("on kick") || value.Contains("watch live on kick")) return "Kick";
    if (value.Contains("rutube.ru") || Regex.IsMatch(value, @"\brutube\b")) return "Rutube";
    if (value.Contains("disneyplus.com") || value.Contains("disney+")) return "Disney+";
    if (value.Contains("netflix.com") || Regex.IsMatch(value, @"\bnetflix\b")) return "Netflix";
    if (value.Contains("kinopoisk.ru") || value.Contains("кинопоиск") || Regex.IsMatch(value, @"\bkinopoisk\b")) return "Кинопоиск";
    if (value.Contains("youtube.com") || value.Contains("youtube")) return "YouTube";
    if (value.Contains("chrome") || value.Contains("edge") || value.Contains("firefox") || value.Contains("opera") || value.Contains("brave") || value.Contains("vivaldi")) return "Браузер";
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
        var development = ReadDevelopmentCurrent();
        var preferredSession = manager.GetCurrentSession();
        var foreground = ForegroundWindowTitle();
        var foregroundHandle = GetForegroundWindow();
        var browserIsForeground = foregroundHandle != IntPtr.Zero && IsBrowserWindow(foregroundHandle);
        if (foregroundHandle != IntPtr.Zero && IsBrowserWindow(foregroundHandle))
            lastBrowserForegroundHandle = foregroundHandle;
        else if (lastBrowserForegroundHandle == IntPtr.Zero)
            // On the first poll Actify itself may be foreground. Use the
            // topmost visible browser as a best-effort initial selection;
            // subsequent polls retain the last browser the user focused.
            lastBrowserForegroundHandle = MostRecentBrowserWindowHandle();
        var browserWindows = BrowserWindows().ToArray();
        var cdpContexts = await BrowserCdp.GetMediaContextsAsync();
        foreach (var staleKey in browserContextCache
                     .Where(item => DateTime.UtcNow - item.Value.Seen > TimeSpan.FromMinutes(10))
                     .Select(item => item.Key)
                     .ToArray())
            browserContextCache.Remove(staleKey);
        var sessions = manager.GetSessions().ToArray();
        // A paused GSMTC record can remain alive long after the user stopped
        // listening. It must not hide an IDE activity. Prefer the IDE when it
        // is foreground, or when there is no genuinely playing media session.
        // If another player is actually playing, keep the media activity as
        // the primary presence instead of replacing it with a background IDE.
        var hasPlayingMedia = sessions.Any(item =>
        {
            try { return item.GetPlaybackInfo().PlaybackStatus == GlobalSystemMediaTransportControlsSessionPlaybackStatus.Playing; }
            catch { return false; }
        });
        if (development is not null && (IsDevelopmentForeground() || !hasPlayingMedia)) return development;
        var browserSessionCount = sessions.Count(item => IsBrowserSource(item.SourceAppUserModelId ?? string.Empty));
        var candidates = new List<(GlobalSystemMediaTransportControlsSession Session, GlobalSystemMediaTransportControlsSessionMediaProperties Props, string Window, string Platform, string Key, string Group, int Score, bool IsPlaying, bool IsPaused, bool DirectForeground)>();
        foreach (var item in sessions)
        {
            var info = item.GetPlaybackInfo();
            var isPlaying = info.PlaybackStatus == GlobalSystemMediaTransportControlsSessionPlaybackStatus.Playing;
            var isPaused = info.PlaybackStatus == GlobalSystemMediaTransportControlsSessionPlaybackStatus.Paused;
            if (!isPlaying && !isPaused) continue;
            var itemProps = await item.TryGetMediaPropertiesAsync();
            if (string.IsNullOrWhiteSpace(itemProps.Title)) continue;
            var itemTimeline = item.GetTimelineProperties();
            var itemKey = MediaSessionKey(item.SourceAppUserModelId ?? string.Empty, itemProps, (long)itemTimeline.EndTime.TotalMilliseconds);
            var isPreferred = ReferenceEquals(item, preferredSession);
            var browserSource = IsBrowserSource(item.SourceAppUserModelId ?? string.Empty);
            // For browser sessions, a top-level window title is only the
            // currently selected tab. It is not evidence for a background
            // media tab and can incorrectly relabel Yandex/SoundCloud as an
            // unrelated Kinopoisk/Rutube tab with the same media title.
            var matchingWindow = IsBrowserSource(item.SourceAppUserModelId ?? string.Empty)
                ? string.Empty
                : TrackWindowTitle(itemProps.Title, itemProps.Artist, itemProps.AlbumTitle);
            var cacheKey = BrowserCacheKey(item.SourceAppUserModelId ?? string.Empty, itemProps.Title, itemProps.Artist, itemProps.AlbumTitle, itemKey);
            var cachedBrowserContext = browserContextCache.TryGetValue(cacheKey, out var cachedEntry)
                ? cachedEntry.Context
                : null;
            var browserContext = browserSource
                // If there is only one active browser media session, the
                // current browser tab is safe evidence even when another
                // desktop player is the GSMTC preferred session.
                ? BrowserContextForTrack(itemProps.Title, itemProps.Artist, itemProps.AlbumTitle,
                    isPreferred || browserSessionCount == 1, browserWindows, lastBrowserForegroundHandle,
                    cachedBrowserContext)
                : string.Empty;
            var cdpContext = browserSource
                ? BrowserCdp.BestMatch(cdpContexts, itemProps.Title, itemProps.Artist, itemProps.AlbumTitle)
                : null;
            if (cdpContext is not null && (string.IsNullOrWhiteSpace(browserContext) || cdpContext.Score >= 120))
            {
                // CDP sees every page in a debugging-enabled Chromium
                // instance. Do not let a focused Twitch/Kick page overwrite a
                // stronger UIA URL from another provider's media session.
                var browserContextPlatform = PlatformFromSource("chrome.exe", browserContext);
                var cdpContextPlatform = PlatformFromSource("chrome.exe", cdpContext.Url);
                var browserContextIsGeneric = browserContextPlatform is "Р‘СЂР°СѓР·РµСЂ" or "РњРµРґРёР°РїР»РµРµСЂ";
                var cdpContextIsGeneric = cdpContextPlatform is "Р‘СЂР°СѓР·РµСЂ" or "РњРµРґРёР°РїР»РµРµСЂ";
                if (string.IsNullOrWhiteSpace(browserContext) || browserContextIsGeneric || cdpContextIsGeneric ||
                    string.Equals(browserContextPlatform, cdpContextPlatform, StringComparison.OrdinalIgnoreCase))
                    browserContext = $"{cdpContext.Url} {cdpContext.Title} {cdpContext.Artist} {cdpContext.Album}".Trim();
            }
            var hasBrowserContext = !string.IsNullOrWhiteSpace(browserContext);
            if (!string.IsNullOrWhiteSpace(browserContext))
            {
                browserContextCache[cacheKey] = (browserContext, DateTime.UtcNow);
            }
            if (!string.IsNullOrWhiteSpace(browserContext)) matchingWindow = $"{matchingWindow} {browserContext}".Trim();
            var context = $"{matchingWindow} {itemProps.Title} {itemProps.Artist} {itemProps.AlbumTitle} {itemProps.Subtitle} {itemProps.AlbumArtist} {string.Join(' ', itemProps.Genres ?? Array.Empty<string>())}";
            var foregroundMatchesTrack = !browserSource && WindowMatchesTrack(foreground, itemProps.Title, itemProps.Artist, itemProps.AlbumTitle);
            var foregroundHasPlatform = !browserSource && HasPlatformMarker(foreground);
            var foregroundPlatform = foregroundHasPlatform
                // Do not include the candidate's own AUMID here. The point of
                // this comparison is to verify the foreground window
                // independently; otherwise every non-browser candidate would
                // appear to match simply because its source name is present.
                ? PlatformFromSource("foreground-window", foreground)
                : string.Empty;
            var foregroundPlatformMatches = !string.IsNullOrWhiteSpace(foregroundPlatform) &&
                foregroundPlatform == PlatformFromSource(item.SourceAppUserModelId ?? string.Empty, context);
            if (!browserSource && foregroundMatchesTrack)
                context = $"{context} {foreground}";
            var itemPlatform = PlatformFromSource(item.SourceAppUserModelId ?? string.Empty, context);
            var itemGroup = SessionGroupKey(item.SourceAppUserModelId ?? string.Empty, itemPlatform);
            var score = isPlaying ? 100 : 10;
            if (isPreferred) score += 70;
            if (!string.IsNullOrWhiteSpace(matchingWindow)) score += 55;
            if (foregroundMatchesTrack) score += 55;
            else if (isPreferred && foregroundPlatformMatches) score += 25;
            if (itemPlatform != "Браузер" && itemPlatform != "Медиаплеер") score += 20;
            // A title/domain correlation is stronger evidence than GSMTC's
            // preferred-session ordering. This prevents an old Apple Music
            // session from winning over the SoundCloud/Kick tab that actually
            // matches the current media item.
            if (hasBrowserContext) score += 120;
            if (cdpContext is not null) score += cdpContext.Score;
            if (itemKey == selectedMediaKey) score += 90;
            // A selected source is sticky against background changes, but a
            // direct foreground match is an explicit user choice. Let that
            // choice switch the priority to another browser tab/window or a
            // standalone player without letting an unrelated background
            // session steal it.
            var directForegroundChoice = browserSource
                // A browser provider is an explicit choice only while the
                // browser window is actually foreground. GSMTC may report a
                // different background tab through the same aggregate
                // Chromium session; that must not replace the selected
                // provider in Actify/Discord.
                ? isPreferred && (browserIsForeground || cdpContext?.Focused == true) && hasBrowserContext
                : isPreferred && (foregroundMatchesTrack || foregroundPlatformMatches);
            if (directForegroundChoice &&
                !string.IsNullOrWhiteSpace(selectedSourceGroup) &&
                itemGroup != selectedSourceGroup)
                score += 500;
            // Keep the selected source stable when another independent app
            // changes its track. A focused/preferred candidate can still win
            // deliberately, but a background session change cannot steal the
            // main activity merely because its title was updated.
            var keepsSelectedBrowserGroup = IsBrowserSource(item.SourceAppUserModelId ?? string.Empty) &&
                (itemPlatform == "Браузер" || itemPlatform == "Медиаплеер") &&
                selectedSourceGroup?.StartsWith("browser:", StringComparison.OrdinalIgnoreCase) == true;
            if (!string.IsNullOrWhiteSpace(selectedSourceGroup) &&
                (itemGroup == selectedSourceGroup || keepsSelectedBrowserGroup))
                score += isPreferred ? 330 : 250;
            candidates.Add((item, itemProps, matchingWindow, itemPlatform, itemKey, itemGroup, score, isPlaying, isPaused, directForegroundChoice));
        }
        // GSMTC deliberately keeps paused sessions alive. They are useful when
        // nothing else is playing, but must not become a second activity while
        // another browser tab/source is actively playing.
        var playingCandidates = candidates.Where(item => item.IsPlaying).ToArray();
        var visibleCandidates = playingCandidates.Length > 0
            ? playingCandidates
            : candidates.Where(item => item.IsPaused).Take(1).ToArray();
        var selected = visibleCandidates.OrderByDescending(item => item.Score).FirstOrDefault();
        var session = selected.Session;
        if (session is null) return ReadDevelopmentCurrent();
        selectedMediaKey = selected.Key;
        selectedSourceGroup = selected.Group;
        var playback = session.GetPlaybackInfo();
        var paused = playback.PlaybackStatus == GlobalSystemMediaTransportControlsSessionPlaybackStatus.Paused;
        if (playback.PlaybackStatus != GlobalSystemMediaTransportControlsSessionPlaybackStatus.Playing && !paused) return null;
        var props = selected.Props;
        var timeline = session.GetTimelineProperties();
        var source = session.SourceAppUserModelId ?? string.Empty;
        var art = await SaveThumbnailAsync(props.Thumbnail, targetDirectory);
        var metadataContext = $"{selected.Window} {props.Title} {props.Artist} {props.AlbumTitle} {props.Subtitle} {props.AlbumArtist} {string.Join(' ', props.Genres ?? Array.Empty<string>())}";
        var platform = selected.Platform;
        var diagnostics = Environment.GetEnvironmentVariable("ACTIFY_BRIDGE_DIAGNOSTICS") == "1";
        // A browser may expose several GSMTC records while tabs are being
        // switched. They all belong to one browser source from the user's
        // point of view, so publishing every record creates duplicate or
        // cross-wired Discord activities. Keep only the best browser record;
        // independent desktop players remain available in parallel.
        var publishedCandidates = PublishedCandidates(
            visibleCandidates,
            item => IsBrowserSource(item.Session.SourceAppUserModelId ?? string.Empty),
            item => item.Score);
        var allTracks = publishedCandidates
            .OrderByDescending(item => item.Score)
            .Select(item =>
            {
                var candidateTimeline = item.Session.GetTimelineProperties();
                var candidatePlayback = item.Session.GetPlaybackInfo();
                var candidatePaused = candidatePlayback.PlaybackStatus == GlobalSystemMediaTransportControlsSessionPlaybackStatus.Paused;
                var candidateArtist = item.Props.Artist ?? string.Empty;
                var candidateAlbum = item.Props.AlbumTitle ?? string.Empty;
                if (item.Platform == "Apple Music" && string.IsNullOrWhiteSpace(candidateAlbum))
                {
                    var separator = candidateArtist.IndexOf(" — ", StringComparison.Ordinal);
                    if (separator < 0) separator = candidateArtist.IndexOf(" - ", StringComparison.Ordinal);
                    if (separator > 0)
                    {
                        candidateAlbum = candidateArtist[(separator + 3)..].Trim();
                        candidateArtist = candidateArtist[..separator].Trim();
                    }
                }
                var candidateMetadata = $"{item.Window} {item.Props.Title} {candidateArtist} {candidateAlbum}";
                return new
                {
                    sessionKey = item.Key,
                    title = item.Props.Title,
                    artist = IsVideoPlatform(item.Platform) ? string.Empty : candidateArtist,
                    album = candidateAlbum,
                    platform = item.Platform,
                    sourceGroup = item.Group,
                    source = item.Session.SourceAppUserModelId ?? string.Empty,
                    sourceContext = item.Window,
                    sourceUrl = ExtractUrl(candidateMetadata),
                    site = DomainFromMetadata(candidateMetadata),
                    foreground = item.DirectForeground,
                    playing = candidatePlayback.PlaybackStatus == GlobalSystemMediaTransportControlsSessionPlaybackStatus.Playing,
                    paused = candidatePaused,
                    positionMs = (long)candidateTimeline.Position.TotalMilliseconds,
                    durationMs = (long)candidateTimeline.EndTime.TotalMilliseconds,
                };
            })
            .ToArray();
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
            sourceGroup = selected.Group,
            sessionKey = selected.Key,
            source,
            sourceContext = selected.Window,
            browserContext = diagnostics ? selected.Window : null,
            foreground = selected.DirectForeground,
            browserWindowCount = diagnostics ? browserWindows.Length : 0,
            browserWindows = diagnostics
                ? browserWindows.Select(item => new { title = item.Title, url = item.Url, tabs = item.Tabs.Take(12).ToArray() }).ToArray()
                : null,
            sourceUrl = ExtractUrl(metadataContext),
            site = DomainFromMetadata(metadataContext),
            art,
            playing = playback.PlaybackStatus == GlobalSystemMediaTransportControlsSessionPlaybackStatus.Playing,
            paused,
            positionMs = (long)timeline.Position.TotalMilliseconds,
            durationMs = (long)timeline.EndTime.TotalMilliseconds,
            candidateDiagnostics = diagnostics
                ? candidates.Select(item => new
                {
                    title = item.Props.Title,
                    artist = item.Props.Artist,
                    platform = item.Platform,
                    source = item.Session.SourceAppUserModelId ?? string.Empty,
                    sourceContext = item.Window,
                    group = item.Group,
                    score = item.Score,
                    foreground = item.DirectForeground,
                    playing = item.IsPlaying,
                    paused = item.IsPaused,
                }).ToArray()
                : null,
            tracks = allTracks,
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
static extern IntPtr FindWindowEx(IntPtr parentHandle, IntPtr childAfter, string? className, string? windowTitle);

[DllImport("user32.dll", CharSet = CharSet.Unicode)]
static extern int GetWindowTextLength(IntPtr hWnd);

[DllImport("user32.dll")]
static extern IntPtr GetTopWindow(IntPtr hWnd);

[DllImport("user32.dll")]
static extern IntPtr GetWindow(IntPtr hWnd, uint command);

[DllImport("user32.dll")]
static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint processId);

// Capture the foreground browser immediately when the bridge process starts.
// Actify creates its own window after launching this process; waiting until
// the first GSMTC poll would otherwise lose the user's original browser focus.
var initialForegroundHandle = GetForegroundWindow();
lastBrowserForegroundHandle = IsBrowserWindow(initialForegroundHandle)
    ? initialForegroundHandle
    : MostRecentBrowserWindowHandle();

var outputDirectory = args.Length > 0 ? args[0] : Path.Combine(Path.GetTempPath(), "Actify");
if (args.Contains("--browser-test"))
{
    foreach (var window in BrowserWindows())
        Console.WriteLine(JsonSerializer.Serialize(new { title = window.Title, url = window.Url, tabs = window.Tabs, platform = PlatformFromSource("chrome.exe", $"{window.Url} {window.Title}") }));
    foreach (var context in await BrowserCdp.GetMediaContextsAsync())
        Console.WriteLine(JsonSerializer.Serialize(new { cdp = true, title = context.Title, artist = context.Artist, album = context.Album, url = context.Url, context.Playing, context.Paused, context.Visible, context.Focused, context.PositionMs, context.DurationMs }));
    return;
}
if (args.Contains("--window-test"))
{
    var handle = GetTopWindow(IntPtr.Zero);
    while (handle != IntPtr.Zero)
    {
        if (IsWindowVisible(handle) && GetWindowTextLength(handle) > 0)
        {
            GetWindowThreadProcessId(handle, out var processId);
            var buffer = new System.Text.StringBuilder(GetWindowTextLength(handle) + 1);
            GetWindowText(handle, buffer, buffer.Capacity);
            string processName;
            try { using var process = Process.GetProcessById((int)processId); processName = process.ProcessName; }
            catch { processName = string.Empty; }
            Console.WriteLine(JsonSerializer.Serialize(new { processName, title = buffer.ToString(), browser = IsBrowserWindow(handle) }));
        }
        handle = GetWindow(handle, 2); // GW_HWNDNEXT
    }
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
    cases = cases.Concat(new[]
    {
        ("AppleMusic.exe", "Kinopoisk - unrelated foreground window", "Apple Music"),
        ("YandexMusic", "Kick - unrelated foreground window", "РЇРЅРґРµРєСЃ РњСѓР·С‹РєР°"),
    }).ToArray();
    var failures = cases.Where(item => PlatformFromSource(item.Source, item.Context) != item.Expected).ToArray();
    foreach (var failure in failures) Console.Error.WriteLine($"{failure.Context}: expected {failure.Expected}, got {PlatformFromSource(failure.Source, failure.Context)}");
    var unsupportedUrlPlatform = PlatformFromSource("chrome.exe", "https://github.com/DarkPlayOff/YandexMusicExtMod Yandex Music - mod");
    var genericBrowserPlatform = PlatformFromSource("chrome.exe", "https://github.com/unknown.example");
    var unsupportedUrlFailure = unsupportedUrlPlatform != genericBrowserPlatform;
    if (unsupportedUrlFailure) Console.Error.WriteLine($"unsupported URL host was classified as {unsupportedUrlPlatform}");
    var developmentCases = new (string Process, string Title, string File, string Project)[]
    {
        ("Code", "main.ts — Actify - Visual Studio Code", "main.ts", "Actify"),
        ("idea64", "Main.kt – Actify – IntelliJ IDEA", "Main.kt", "Actify"),
    };
    var developmentFailures = developmentCases.Where(item =>
    {
        var parsed = ParseDevelopmentTitle(item.Process, item.Title);
        return parsed.File != item.File || parsed.Project != item.Project;
    }).ToArray();
    foreach (var failure in developmentFailures) Console.Error.WriteLine($"{failure.Title}: development title parsing failed");
    var browserUrlFailures = new[] { "vkvideo.ru/video-123", "rutube.ru/video/abc/", "kick.com/channel", "soundcloud.com/artist/track" }
        .Where(item => NormalizeBrowserUrl(item) is null)
        .ToArray();
    foreach (var failure in browserUrlFailures) Console.Error.WriteLine($"{failure}: browser URL normalization failed");
    var browserWindows = new[]
    {
        (new IntPtr(1), "Яндекс Музыка — Google Chrome", "https://music.yandex.ru/home", new[]
        {
            "ДИНАСТИЯ by VILLIAN, madk1d | SoundCloud",
            "JesusAVGN Stream - Watch Live on Kick",
            "Яндекс Музыка — собираем музыку и подкасты для вас",
            "никогда о прошлом — Яндекс Музыка",
        }),
    };
    var browserCases = new (string Title, string Artist, bool Preferred, string Expected)[]
    {
        ("ДИНАСТИЯ", "wo", false, "SoundCloud"),
        ("JesusAVGN Stream - Watch Live on Kick", "", false, "Kick"),
        ("никогда о прошлом", "cold carti", true, "Яндекс Музыка"),
    };
    var browserFailures = browserCases.Where(item =>
    {
        var context = BrowserContextForTrack(item.Title, item.Artist, string.Empty, item.Preferred, browserWindows);
        return PlatformFromSource("chrome.exe", $"{context} {item.Title} {item.Artist}") != item.Expected;
    }).ToArray();
    foreach (var failure in browserFailures) Console.Error.WriteLine($"{failure.Title}: browser platform correlation failed");
    var multiWindowContext = BrowserContextForTrack("похожи", "whylo", string.Empty, true,
        new[]
        {
            (new IntPtr(1), "Яндекс Музыка — похожи — Google Chrome", "https://music.yandex.ru/home", new[] { "похожи" }),
            (new IntPtr(2), "Кинопоиск — похожи", "https://hd.kinopoisk.ru/", new[] { "похожи" }),
        }, new IntPtr(1));
    var expectedYandexPlatform = PlatformFromSource("chrome.exe", "music.yandex.ru");
    if (PlatformFromSource("chrome.exe", multiWindowContext) != expectedYandexPlatform)
        Console.Error.WriteLine($"multi-window preferred browser correlation failed: {multiWindowContext} => {PlatformFromSource("chrome.exe", multiWindowContext)}, expected {expectedYandexPlatform}");
    var focusedMusicContext = BrowserContextForTrack("свали", "kochneva", "свали", true,
        new[]
        {
            (new IntPtr(1), "Яндекс Музыка — Google Chrome", "https://music.yandex.ru/", Array.Empty<string>()),
            (new IntPtr(2), "Кинопоиск — Google Chrome", "https://hd.kinopoisk.ru/", Array.Empty<string>()),
        }, new IntPtr(1));
    var focusedVideoRejected = BrowserContextForTrack("свали", "kochneva", "свали", true,
        new[]
        {
            (new IntPtr(1), "Яндекс Музыка — Google Chrome", "https://music.yandex.ru/", Array.Empty<string>()),
            (new IntPtr(2), "Кинопоиск — Google Chrome", "https://hd.kinopoisk.ru/", Array.Empty<string>()),
        }, new IntPtr(2));
    var kickUrlWinsOverTitle = PlatformFromSource("chrome.exe",
        "https://kick.com/jesusavgn JesusAVGN Stream - Watch Live on Twitch");
    var selectedKickTabContext = BrowserContextForTrack("JesusAVGN Stream - Watch Live on Kick", string.Empty, string.Empty, true,
        new[]
        {
            (new IntPtr(1), "Google Chrome", string.Empty, new[] { "JesusAVGN Stream - Watch Live on Kick", "JesusAVGN Stream - Watch Live on Twitch" }),
        }, new IntPtr(1));
    var selectedKickTabFailure = PlatformFromSource("chrome.exe", selectedKickTabContext) != "Kick";
    var focusedContextFailure = PlatformFromSource("chrome.exe", focusedMusicContext) != expectedYandexPlatform ||
        !string.IsNullOrWhiteSpace(focusedVideoRejected) ||
        kickUrlWinsOverTitle != "Kick" || selectedKickTabFailure;
    if (focusedContextFailure) Console.Error.WriteLine($"focused browser provider fallback failed: music={focusedMusicContext}, video={focusedVideoRejected}, kick={kickUrlWinsOverTitle}");
    var policyCandidates = PublishedCandidates(
        new[]
        {
            (Source: "Chrome", Browser: true, Score: 100),
            (Source: "AppleMusic", Browser: false, Score: 80),
            (Source: "Chrome", Browser: true, Score: 300),
            (Source: "YandexMusic", Browser: false, Score: 70),
        },
        item => item.Browser,
        item => item.Score);
    var policyFailure = policyCandidates.Count(item => item.Browser) != 1 || policyCandidates.Length != 3;
    if (policyFailure) Console.Error.WriteLine("browser candidate grouping policy failed");
    Environment.ExitCode = failures.Length == 0 && !unsupportedUrlFailure && developmentFailures.Length == 0 && browserUrlFailures.Length == 0 && browserFailures.Length == 0 && !policyFailure && !focusedContextFailure &&
        PlatformFromSource("chrome.exe", multiWindowContext) == expectedYandexPlatform ? 0 : 1;
    return;
}
Directory.CreateDirectory(outputDirectory);
var manager = await GlobalSystemMediaTransportControlsSessionManager.RequestAsync();
if (args.Contains("--once"))
{
    Console.WriteLine(JsonSerializer.Serialize(await ReadCurrentAsync(manager, outputDirectory)));
    return;
}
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
