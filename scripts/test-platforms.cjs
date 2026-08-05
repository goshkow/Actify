const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const backend = fs.readFileSync(path.join(root, 'electron', 'main.cjs'), 'utf8');
const frontend = fs.readFileSync(path.join(root, 'src', 'main.jsx'), 'utf8');
const bridge = fs.readFileSync(path.join(root, 'media-bridge', 'Program.cs'), 'utf8');
const browserCdp = fs.readFileSync(path.join(root, 'media-bridge', 'BrowserCdp.cs'), 'utf8');
const hintStart = backend.indexOf('function browserPlatformHint');
const hintEnd = backend.indexOf('\n}\n\nfunction canDeferBrowserClassification', hintStart) + 2;
if (hintStart < 0 || hintEnd <= hintStart) throw new Error('Browser hint function cannot be isolated for testing');
const browserPlatformHint = new Function('PLATFORM_DEFINITIONS', `${backend.slice(hintStart, hintEnd)}; return browserPlatformHint;`)([
  { key: 'yandex', name: 'Yandex Music' },
  { key: 'apple', name: 'Apple Music' },
  { key: 'soundcloud', name: 'SoundCloud' },
  { key: 'youtube', name: 'YouTube Music' },
  { key: 'vk-video', name: 'VK Video' },
  { key: 'vk-music', name: 'VK Music' },
  { key: 'rutube', name: 'Rutube' },
  { key: 'kinopoisk', name: 'Kinopoisk' },
  { key: 'kick', name: 'Kick' },
  { key: 'twitch', name: 'Twitch' },
  { key: 'youtube-video', name: 'YouTube' },
  { key: 'spotify', name: 'Spotify' },
]);
const platforms = [
  ['Visual Studio Code', '1534356089376739398', 'vscode.svg'],
  ['IntelliJ IDEA', '1534356089376739398', 'intellij-idea.png'],
  ['PyCharm', '1534356089376739398', 'pycharm.png'],
  ['WebStorm', '1534356089376739398', 'webstorm.png'],
  ['RustRover', '1534356089376739398', 'rustrover.png'],
  ['CLion', '1534356089376739398', 'clion.png'],
  ['GoLand', '1534356089376739398', 'goland.png'],
  ['PhpStorm', '1534356089376739398', 'phpstorm.png'],
  ['Rider', '1534356089376739398', 'rider.png'],
  ['RubyMine', '1534356089376739398', 'rubymine.png'],
  ['DataGrip', '1534356089376739398', 'datagrip.png'],
  ['Android Studio', '1534356089376739398', 'android-studio.png'],
  ['Яндекс Музыка', '1534005166599176202', 'yandex.png'],
  ['SoundCloud', '1534006054495453226', 'soundcloud.png'],
  ['VK Видео', '1534280780367397035', 'vk-video.png'],
  ['VK Музыка', '1534281158697943160', 'vk-music.png'],
  ['Amazon Music', '1534282411368644638', 'amazon-music.png'],
  ['Deezer', '1534282613286502541', 'deezer.png'],
  ['Tidal', '1534282981097865237', 'tidal.png'],
  ['Сбер Звук', '1534283419209437224', 'sber-zvuk.png'],
  ['Spotify', '1534303995655622867', 'spotify.png'],
  ['Twitch', '1534302014228529283', 'twitch.png'],
  ['Kick', '1534302251844108328', 'kick.png'],
  ['Rutube', '1534303756521443521', 'rutube.png'],
  ['Disney+', '1534304325570924564', 'disney-plus.png'],
  ['Netflix', '1534304578919469116', 'netflix.png'],
  ['Кинопоиск', '1534304758175891737', 'kinopoisk.png'],
];

for (const [name, clientId, icon] of platforms) {
  if (!backend.includes(clientId)) throw new Error(`${name}: Discord Application ID отсутствует`);
  if (!backend.includes(`name: '${name}'`)) throw new Error(`${name}: платформа отсутствует в backend-каталоге`);
  if (!frontend.includes(`name: '${name}'`)) throw new Error(`${name}: платформа отсутствует в интерфейсе`);
  const iconPath = path.join(root, 'public', 'platform-icons', icon);
  if (!fs.existsSync(iconPath) || fs.statSync(iconPath).size < 100) throw new Error(`${name}: fallback-иконка отсутствует`);
}

if (!bridge.includes('foregroundPlatformMatches') || !bridge.includes('foreground-window')) {
  throw new Error('VK Видео: fallback по активному заголовку окна не включён');
}

for (const domain of ['vkvideo.ru', 'rutube.ru', 'kick.com', 'soundcloud.com', 'youtube.com', 'music.youtube.com']) {
  if (!bridge.includes(domain)) throw new Error(`${domain}: domain is missing from source detection`);
}
if (!bridge.includes('A valid URL is stronger evidence')) {
  throw new Error('UI Automation URL fallback is missing');
}
if (!backend.includes('sameMediaItem(currentTrack, track)') || !backend.includes('metadataTrackKey')) {
  throw new Error('Stable media-session matching is missing');
}

if (!bridge.includes('publishedCandidates') || !bridge.includes('Take(1)')) {
  throw new Error('Browser activity grouping is missing');
}
if (!bridge.includes('directForegroundChoice')) {
  throw new Error('Explicit foreground source selection is missing');
}
if (!backend.includes('resolvedMetadataKey') || !backend.includes('sourceContext !== previousSourceContext')) {
  throw new Error('Session-scoped metadata cache/reclassification is missing');
}
if (!backend.includes('const details = String(payload.title') || !backend.includes('choosePrimaryObservedTrack')) {
  throw new Error('Discord payload validation or primary-source selection is missing');
}
if (!backend.includes('providerUpgrade: true') || !backend.includes("return 'browser'")) {
  throw new Error('Browser provider reclassification/source isolation is missing');
}
if (!backend.includes('inference_skipped_no_source_context')) {
  throw new Error('Context-free browser provider guessing is still enabled');
}
if (!backend.includes('validateRemoteArtwork') || !backend.includes('art_rejected_for_discord')) {
  throw new Error('Discord artwork validation/fallback is missing');
}
if (!bridge.includes('MostRecentBrowserWindowHandle') || !bridge.includes('IsMusicBrowserContext')) {
  throw new Error('Browser foreground/provider context fallback is missing');
}
if (!backend.includes('browserSelectionHold') || !backend.includes('sameSelectedBrowserPage')) {
  throw new Error('Selected browser page isolation is missing');
}
if (!backend.includes('const sourceUrlRules') || !backend.includes('const directUrlHint') ||
    !backend.includes('watch live on kick') || !bridge.includes('unsupportedUrlPlatform')) {
  throw new Error('Browser URL-first provider classification is missing');
}
const hintCases = [
  [{ sourceUrl: 'https://kick.com/jesusavgn', sourceContext: 'JesusAVGN Stream - Watch Live on Twitch' }, 'Kick'],
  [{ sourceUrl: 'https://soundcloud.com/wwoowwoo/villian', sourceContext: 'VILLIAN, madk1d' }, 'SoundCloud'],
  [{ sourceUrl: 'https://music.yandex.ru/album/1/track/2', sourceContext: 'Kinopoisk - похожи' }, 'Yandex Music'],
  [{ sourceUrl: 'https://music.youtube.com/watch?v=1', sourceContext: 'YouTube' }, 'YouTube Music'],
];
for (const [track, expected] of hintCases) {
  const actual = browserPlatformHint(track);
  if (actual !== expected) throw new Error(`URL-first browser hint failed: expected ${expected}, got ${actual}`);
}
if (!backend.includes('parallelPublishGeneration') || !backend.includes('discord.parallel_stale_drop')) {
  throw new Error('Stale parallel Discord publication guard is missing');
}
if (!backend.includes('requestSingleInstanceLock') || !backend.includes('discord.browser_parallel_reset') || !backend.includes('currentIsBrowser && isBrowserTrack(track)')) {
  throw new Error('Single-instance/browser parallel isolation is missing');
}
if (!backend.includes('sameBrowserSource(currentTrack, item)') || !backend.includes('observedDesktopTracks') ||
    !backend.includes('Page identity is stronger evidence') || !backend.includes('if (contextHint) return contextHint;')) {
  throw new Error('Browser candidate correlation is missing');
}
if (!backend.includes('metadata.live_source_url_mismatch') || !backend.includes('metadata.source_url_rejected')) {
  throw new Error('Provider URL consistency guard is missing');
}
if (!bridge.includes('SelectionItemPattern') || !bridge.includes('browserIsForeground')) {
  throw new Error('Active browser tab prioritization is missing');
}
if (!bridge.includes('var preferredTab = preferredWindow.Tabs.FirstOrDefault()') ||
    !bridge.includes('selectedKickTabContext')) {
  throw new Error('Selected browser tab provider isolation is missing');
}
if (!bridge.includes('browserContextPlatform') || !bridge.includes('cdpContextPlatform')) {
  throw new Error('CDP provider mismatch guard is missing');
}
if (!bridge.includes('candidateDiagnostics') || !backend.includes('candidateDiagnostics')) {
  throw new Error('Candidate-level source diagnostics are missing');
}
if (!bridge.includes('BrowserCdp.GetMediaContextsAsync') || !browserCdp.includes('Runtime.evaluate')) {
  throw new Error('Optional per-tab CDP integration is missing');
}

console.log(`Проверено платформ: ${platforms.length}`);
