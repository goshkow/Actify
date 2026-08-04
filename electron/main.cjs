const { app, BrowserWindow, Menu, Tray, ipcMain, shell, net } = require('electron');
const { spawn } = require('child_process');
const http = require('http');
const path = require('path');
const fs = require('fs');
const os = require('os');

app.setName('Actify');

let rpcClient = null;
let mainWindow = null;
let mediaBridge = null;
let currentTrack = null;
let artServer = null;
let artUrl = null;
let discordRetryTimer = null;
let soundCloudClientIdPromise = null;
let lastPresenceAt = 0;
let lastPresenceTrackKey = '';
let lastPresenceSignature = '';
let presenceRetryTimer = null;
let presenceRetryAttempt = 0;
let lastObservedPositionMs = null;
let lastObservedPositionAt = 0;
let currentTrackDetectedAt = 0;
let activeDiscordClientId = null;
let discordConnectPromise = null;
let discordStatus = { connected: false, clientId: null };
let pausedClearTimer = null;
let missingTrackTimer = null;
let tray = null;
let lastWindowOpenAt = 0;
let isQuitting = false;
const metadataRetryTimers = new Map();
const artDirectory = path.join(app.getPath('userData'), 'art');
const configPath = path.join(app.getPath('userData'), 'config.json');
const debugLogPath = path.join(app.getPath('userData'), 'actify-debug.log');
const CONFIG_DEFAULTS = Object.freeze({
  platformsEnabled: {},
  showListenButton: true,
  showWatchButton: true,
  showPausedTrack: false,
  shareActify: true,
  minimizeToTray: true,
  launchAtStartup: false,
  launchInTrayAtStartup: false,
  autoCheckUpdates: true,
  includeBetaUpdates: app.getVersion().includes('-beta'),
  updateRepository: 'goshkow/Actify',
  language: null,
  blockedDomains: [],
  hiddenActivities: [],
});

function debugLog(stage, data = {}) {
  try {
    const record = { at: new Date().toISOString(), stage, ...data };
    fs.appendFileSync(debugLogPath, `${JSON.stringify(record)}\n`, 'utf8');
  } catch { /* logging must never affect playback */ }
}

function formatPresenceTime(milliseconds) {
  const seconds = Math.max(0, Math.floor((milliseconds || 0) / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

const DEFAULT_DISCORD_CLIENT_IDS = Object.freeze({
  'Браузер': '1534004712423030904',
  'Яндекс Музыка': '1534005166599176202',
  'Apple Music': '1534005775993798817',
  SoundCloud: '1534006054495453226',
  'YouTube Music': '1534006353062924330',
  YouTube: '1534046787969486918',
  'VK Видео': '1534280780367397035',
  'VK Музыка': '1534281158697943160',
  'Amazon Music': '1534282411368644638',
  Deezer: '1534282613286502541',
  Tidal: '1534282981097865237',
  'Сбер Звук': '1534283419209437224',
  Twitch: '1534302014228529283',
  Kick: '1534302251844108328',
  Rutube: '1534303756521443521',
  Spotify: '1534303995655622867',
  'Disney+': '1534304325570924564',
  Netflix: '1534304578919469116',
  'Кинопоиск': '1534304758175891737',
  'Медиаплеер': '1534004712423030904',
});

const PLATFORM_DEFINITIONS = Object.freeze([
  { key: 'browser', name: 'Браузер', clientId: DEFAULT_DISCORD_CLIENT_IDS['Браузер'], homeUrl: null },
  { key: 'yandex', name: 'Яндекс Музыка', clientId: DEFAULT_DISCORD_CLIENT_IDS['Яндекс Музыка'], homeUrl: 'https://music.yandex.ru/' },
  { key: 'apple', name: 'Apple Music', clientId: DEFAULT_DISCORD_CLIENT_IDS['Apple Music'], homeUrl: 'https://music.apple.com/' },
  { key: 'soundcloud', name: 'SoundCloud', clientId: DEFAULT_DISCORD_CLIENT_IDS.SoundCloud, homeUrl: 'https://soundcloud.com/' },
  { key: 'youtube', name: 'YouTube Music', clientId: DEFAULT_DISCORD_CLIENT_IDS['YouTube Music'], homeUrl: 'https://music.youtube.com/' },
  { key: 'youtube-video', name: 'YouTube', clientId: DEFAULT_DISCORD_CLIENT_IDS.YouTube, homeUrl: 'https://www.youtube.com/' },
  { key: 'vk-video', name: 'VK Видео', clientId: DEFAULT_DISCORD_CLIENT_IDS['VK Видео'], homeUrl: 'https://vkvideo.ru/' },
  { key: 'vk-music', name: 'VK Музыка', clientId: DEFAULT_DISCORD_CLIENT_IDS['VK Музыка'], homeUrl: 'https://vk.com/music' },
  { key: 'amazon-music', name: 'Amazon Music', clientId: DEFAULT_DISCORD_CLIENT_IDS['Amazon Music'], homeUrl: 'https://music.amazon.com/' },
  { key: 'deezer', name: 'Deezer', clientId: DEFAULT_DISCORD_CLIENT_IDS.Deezer, homeUrl: 'https://www.deezer.com/' },
  { key: 'tidal', name: 'Tidal', clientId: DEFAULT_DISCORD_CLIENT_IDS.Tidal, homeUrl: 'https://tidal.com/' },
  { key: 'sber-zvuk', name: 'Сбер Звук', clientId: DEFAULT_DISCORD_CLIENT_IDS['Сбер Звук'], homeUrl: 'https://zvuk.com/' },
  { key: 'spotify', name: 'Spotify', clientId: DEFAULT_DISCORD_CLIENT_IDS.Spotify, homeUrl: 'https://open.spotify.com/' },
  { key: 'rutube', name: 'Rutube', clientId: DEFAULT_DISCORD_CLIENT_IDS.Rutube, homeUrl: 'https://rutube.ru/' },
  { key: 'disney-plus', name: 'Disney+', clientId: DEFAULT_DISCORD_CLIENT_IDS['Disney+'], homeUrl: 'https://www.disneyplus.com/' },
  { key: 'netflix', name: 'Netflix', clientId: DEFAULT_DISCORD_CLIENT_IDS.Netflix, homeUrl: 'https://www.netflix.com/' },
  { key: 'kinopoisk', name: 'Кинопоиск', clientId: DEFAULT_DISCORD_CLIENT_IDS['Кинопоиск'], homeUrl: 'https://www.kinopoisk.ru/' },
  { key: 'twitch', name: 'Twitch', clientId: DEFAULT_DISCORD_CLIENT_IDS.Twitch, homeUrl: 'https://www.twitch.tv/' },
  { key: 'kick', name: 'Kick', clientId: DEFAULT_DISCORD_CLIENT_IDS.Kick, homeUrl: 'https://kick.com/' },
]);

function isVideoPlatform(platform) {
  return ['YouTube', 'VK Видео', 'Rutube', 'Disney+', 'Netflix', 'Кинопоиск', 'Twitch', 'Kick'].includes(platform);
}

function isLivePlatform(platform) {
  return platform === 'Twitch' || platform === 'Kick';
}

function platformEnabled(platform) {
  const enabled = readConfig().platformsEnabled;
  return !enabled || enabled[platform] !== false;
}

function isSupportedPlatform(platform) {
  return PLATFORM_DEFINITIONS.some((item) => item.name === platform);
}

function activityKey(track) {
  return `${track.platform}\u0000${track.title}\u0000${track.artist}`;
}

function domainMatches(site, blockedDomains) {
  const value = String(site || '').toLowerCase().replace(/^www\./, '');
  return value && blockedDomains.some((domain) => value === domain || value.endsWith(`.${domain}`));
}

function trackIsHidden(track) {
  const config = readConfig();
  return config.hiddenActivities.includes(activityKey(track)) || domainMatches(track.site, config.blockedDomains);
}

function shouldShowListenButton() {
  return readConfig().showListenButton !== false;
}

function shouldShowWatchButton() {
  return readConfig().showWatchButton !== false;
}

function shouldShowPausedTrack() {
  return readConfig().showPausedTrack === true;
}

function shouldShareActify() {
  return readConfig().shareActify !== false;
}

function schedulePresenceRetry() {
  if (presenceRetryTimer || !currentTrack) return;
  const delays = [350, 900, 1800, 3500, 6000];
  if (presenceRetryAttempt >= delays.length) return;
  const delay = delays[presenceRetryAttempt];
  presenceRetryAttempt += 1;
  presenceRetryTimer = setTimeout(() => {
    presenceRetryTimer = null;
    const latest = currentTrack;
    if (!latest || !rpcClient || (latest.durationMs <= 0 && !isLivePlatform(latest.platform)) || !platformEnabled(latest.platform) || trackIsHidden(latest)) return;
    setPresence(null, latest).catch(() => {});
  }, delay);
  debugLog('discord.retry_scheduled', { attempt: presenceRetryAttempt, delay, title: currentTrack.title, platform: currentTrack.platform });
}

function compareVersions(left, right) {
  const parse = (value) => {
    const [core, prerelease = ''] = String(value || '').replace(/^v/, '').split('-', 2);
    return { core: core.split('.').map((item) => Number(item) || 0), prerelease: prerelease.split('.').filter(Boolean) };
  };
  const a = parse(left); const b = parse(right);
  for (let index = 0; index < Math.max(a.core.length, b.core.length); index += 1) {
    if ((a.core[index] || 0) !== (b.core[index] || 0)) return (a.core[index] || 0) - (b.core[index] || 0);
  }
  if (!a.prerelease.length && b.prerelease.length) return 1;
  if (a.prerelease.length && !b.prerelease.length) return -1;
  for (let index = 0; index < Math.max(a.prerelease.length, b.prerelease.length); index += 1) {
    const leftPart = a.prerelease[index]; const rightPart = b.prerelease[index];
    if (leftPart == null) return -1;
    if (rightPart == null) return 1;
    const leftNumber = /^\d+$/.test(leftPart); const rightNumber = /^\d+$/.test(rightPart);
    if (leftNumber && rightNumber && Number(leftPart) !== Number(rightPart)) return Number(leftPart) - Number(rightPart);
    if (leftNumber !== rightNumber) return leftNumber ? -1 : 1;
    if (leftPart !== rightPart) return leftPart.localeCompare(rightPart);
  }
  return 0;
}

async function checkForUpdates() {
  const config = readConfig();
  const repository = String(config.updateRepository || process.env.ACTIFY_UPDATE_REPOSITORY || '').trim().replace(/^https:\/\/github\.com\//, '').replace(/\/$/, '');
  if (!repository || !/^[\w.-]+\/[\w.-]+$/.test(repository)) return { status: 'unconfigured', version: app.getVersion() };
  let releases;
  try {
    const response = await networkFetch(`https://api.github.com/repos/${repository}/releases?per_page=20`, { headers: { Accept: 'application/vnd.github+json', 'User-Agent': `Actify/${app.getVersion()}` } });
    releases = await response.json();
  } catch (error) {
    debugLog('update.api_fallback', { error: String(error) });
    const feed = await (await networkFetch(`https://github.com/${repository}/releases.atom`)).text();
    releases = [...feed.matchAll(/<entry>[\s\S]*?<link[^>]+href="([^"]+)"[\s\S]*?<title>([^<]+)<\/title>[\s\S]*?<content[^>]*>([\s\S]*?)<\/content>[\s\S]*?<\/entry>/gi)].map((match) => {
      const htmlUrl = decodeXml(match[1]);
      const tag = decodeURIComponent(htmlUrl.split('/').pop() || '').trim();
      return { tag_name: tag, draft: false, prerelease: /(?:beta|alpha|rc)/i.test(tag), body: stripHtml(decodeXml(match[3])), html_url: htmlUrl, assets: [] };
    });
  }
  const candidates = releases.filter((release) => !release.draft && (config.includeBetaUpdates || !release.prerelease));
  const newest = candidates.sort((a, b) => compareVersions(b.tag_name, a.tag_name))[0];
  if (!newest || compareVersions(newest.tag_name, app.getVersion()) <= 0) return { status: 'up-to-date', version: app.getVersion() };
  const normalizedVersion = String(newest.tag_name).replace(/^v/, '');
  const releaseBase = `https://github.com/${repository}/releases/download/${newest.tag_name}`;
  const setupAsset = newest.assets?.find((asset) => /-Setup\.exe$/i.test(asset.name));
  const portableAsset = newest.assets?.find((asset) => /portable\.zip$/i.test(asset.name));
  return { status: 'available', version: app.getVersion(), latestVersion: newest.tag_name, notes: newest.body || '', url: newest.html_url, assetUrl: setupAsset?.browser_download_url || `${releaseBase}/Actify-${normalizedVersion}-x64-Setup.exe`, portableUrl: portableAsset?.browser_download_url || `${releaseBase}/Actify-${normalizedVersion}-win-x64-portable.zip`, prerelease: Boolean(newest.prerelease) };
}

function decodeXml(value) {
  return String(value || '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');
}

function stripHtml(value) {
  return String(value || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
}

async function applyUpdate(_event, update = {}) {
  if (!app.isPackaged) return { status: 'unavailable', reason: 'development' };
  const portableExecutable = String(process.env.PORTABLE_EXECUTABLE_FILE || '').trim();
  const assetUrl = String(portableExecutable ? update.portableUrl : update.assetUrl || '').trim();
  if (!/^https:\/\/(?:github\.com|objects\.githubusercontent\.com)\//i.test(assetUrl)) return { status: 'error', reason: 'invalid_asset_url' };
  const response = await networkFetch(assetUrl, { headers: { Accept: 'application/octet-stream' } });
  const version = String(update.latestVersion || app.getVersion()).replace(/[^\w.-]/g, '_');
  const updateDirectory = path.join(app.getPath('temp'), `Actify-update-${version}-${Date.now()}`);
  fs.mkdirSync(updateDirectory, { recursive: true });
  const payloadPath = path.join(updateDirectory, portableExecutable ? 'update.zip' : 'update.exe');
  fs.writeFileSync(payloadPath, Buffer.from(await response.arrayBuffer()));
  const ps = (value) => `'${String(value).replace(/'/g, "''")}'`;
  const scriptPath = path.join(updateDirectory, 'update.ps1');
  const restartPath = app.getPath('exe');
  const installedScript = [
    `$pidToWait = ${process.pid}`,
    `Wait-Process -Id $pidToWait -ErrorAction SilentlyContinue`,
    `Start-Process -FilePath ${ps(payloadPath)} -ArgumentList '/S' -Wait -WindowStyle Hidden`,
    `Start-Process -FilePath ${ps(restartPath)} -WindowStyle Hidden`,
    `Start-Sleep -Milliseconds 800`,
    `Remove-Item -LiteralPath ${ps(updateDirectory)} -Recurse -Force -ErrorAction SilentlyContinue`,
  ];
  const portableScript = [
    `$pidToWait = ${process.pid}`,
    `Wait-Process -Id $pidToWait -ErrorAction SilentlyContinue`,
    `$extract = Join-Path ${ps(updateDirectory)} 'files'`,
    `Expand-Archive -LiteralPath ${ps(payloadPath)} -DestinationPath $extract -Force`,
    `$newExe = Get-ChildItem -LiteralPath $extract -Recurse -Filter 'Actify.exe' | Select-Object -First 1`,
    `if (-not $newExe) { exit 2 }`,
    `Copy-Item -LiteralPath $newExe.FullName -Destination ${ps(portableExecutable)} -Force`,
    `Start-Process -FilePath ${ps(portableExecutable)} -WindowStyle Hidden`,
    `Remove-Item -LiteralPath ${ps(updateDirectory)} -Recurse -Force -ErrorAction SilentlyContinue`,
  ];
  fs.writeFileSync(scriptPath, `${(portableExecutable ? portableScript : installedScript).join('\r\n')}\r\n`, 'utf8');
  debugLog('update.downloaded', { version: update.latestVersion, path: payloadPath, portable: Boolean(portableExecutable), restartPath });
  isQuitting = true;
  spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', scriptPath], { detached: true, windowsHide: true, stdio: 'ignore' }).unref();
  setTimeout(() => app.quit(), 250);
  return { status: 'started' };
}

function publishDiscordStatus(nextStatus) {
  discordStatus = nextStatus;
  mainWindow?.webContents.send('discord:status', discordStatus);
}

async function networkFetch(url, options) {
  const response = await net.fetch(url, options);
  if (!response.ok) throw new Error(`Network request failed: ${response.status}`);
  return response;
}

async function fetchPlatformApplications() {
  return Promise.all(PLATFORM_DEFINITIONS.map(async (platform) => {
    try {
      const response = await networkFetch(`https://discord.com/api/v10/applications/${platform.clientId}/rpc`);
      const application = await response.json();
      const remoteIconUrl = application.icon
        ? `https://cdn.discordapp.com/app-icons/${platform.clientId}/${application.icon}.png?size=128`
        : null;
      let iconUrl = remoteIconUrl;
      if (remoteIconUrl) {
        try {
          const iconResponse = await networkFetch(remoteIconUrl);
          const bytes = Buffer.from(await iconResponse.arrayBuffer());
          const contentType = iconResponse.headers.get('content-type') || 'image/png';
          iconUrl = `data:${contentType};base64,${bytes.toString('base64')}`;
        } catch (error) { debugLog('platform.icon_download_error', { platform: platform.name, error: String(error) }); }
      }
      debugLog('platform.icon_loaded', { platform: platform.name, cached: iconUrl?.startsWith('data:') || false });
      return { ...platform, iconUrl, applicationName: application.name || platform.name };
    } catch {
      return { ...platform, iconUrl: null, applicationName: platform.name };
    }
  }));
}

function readConfig() {
  try {
    const saved = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    return {
      ...CONFIG_DEFAULTS,
      ...saved,
      updateRepository: saved.updateRepository || CONFIG_DEFAULTS.updateRepository,
      platformsEnabled: saved.platformsEnabled || {},
      blockedDomains: Array.isArray(saved.blockedDomains) ? saved.blockedDomains : [],
      hiddenActivities: Array.isArray(saved.hiddenActivities) ? saved.hiddenActivities : [],
    };
  } catch { return { ...CONFIG_DEFAULTS, platformsEnabled: {}, blockedDomains: [], hiddenActivities: [] }; }
}

function writeConfig(config) {
  fs.writeFileSync(configPath, JSON.stringify(config, null, 2), 'utf8');
}

function applyLoginItemSetting(enabled) {
  const config = readConfig();
  app.setLoginItemSettings({
    openAtLogin: Boolean(enabled),
    path: process.execPath,
    args: config.launchInTrayAtStartup ? ['--hidden'] : [],
  });
}

function appIconPath() {
  return app.isPackaged ? path.join(process.resourcesPath, 'activify.ico') : path.join(__dirname, '..', 'activify.ico');
}

function showMainWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  const now = Date.now();
  if (now - lastWindowOpenAt < 250) return;
  lastWindowOpenAt = now;
  if (mainWindow.isMinimized()) mainWindow.restore();
  if (!mainWindow.isVisible()) mainWindow.show();
  if (!mainWindow.isFocused()) mainWindow.focus();
}

function createTray() {
  tray?.destroy();
  tray = new Tray(appIconPath());
  tray.setToolTip('Actify');
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: 'Открыть Actify', click: showMainWindow },
    { type: 'separator' },
    { label: 'Выйти', click: () => { isQuitting = true; app.quit(); } },
  ]));
  tray.on('click', showMainWindow);
}

function migrateShareMusicData() {
  const legacyDirectory = path.join(app.getPath('appData'), 'sharemusic');
  try {
    if (!fs.existsSync(configPath) && fs.existsSync(path.join(legacyDirectory, 'config.json'))) {
      fs.mkdirSync(path.dirname(configPath), { recursive: true });
      fs.copyFileSync(path.join(legacyDirectory, 'config.json'), configPath);
    }
    const legacyArtDirectory = path.join(legacyDirectory, 'art');
    if (!fs.existsSync(artDirectory) && fs.existsSync(legacyArtDirectory)) fs.cpSync(legacyArtDirectory, artDirectory, { recursive: true });
  } catch (error) { debugLog('migration.error', { error: String(error) }); }
}

function discordClientIdFor(platform = currentTrack?.platform) {
  return DEFAULT_DISCORD_CLIENT_IDS[platform] ||
    DEFAULT_DISCORD_CLIENT_IDS['Браузер'];
}

function startArtServer() {
  fs.mkdirSync(artDirectory, { recursive: true });
  artServer = http.createServer((request, response) => {
    if (new URL(request.url || '/', 'http://127.0.0.1').pathname !== '/current-art.jpg') {
      response.writeHead(404);
      response.end();
      return;
    }
    const imagePath = path.join(artDirectory, 'current-art.jpg');
    if (!fs.existsSync(imagePath)) {
      response.writeHead(404);
      response.end();
      return;
    }
    response.writeHead(200, { 'Content-Type': 'image/jpeg', 'Cache-Control': 'no-store' });
    fs.createReadStream(imagePath).pipe(response);
  });
  return new Promise((resolve) => {
    artServer.once('listening', () => {
      artUrl = `http://127.0.0.1:${artServer.address().port}/current-art.jpg`;
      resolve();
    });
    artServer.listen(0, '127.0.0.1');
  });
}

function localArtUrl() {
  const imagePath = path.join(artDirectory, 'current-art.jpg');
  if (!artUrl || !fs.existsSync(imagePath)) return null;
  const version = fs.statSync(imagePath).mtimeMs;
  return `${artUrl}?v=${version}`;
}

function helperPath() {
  if (app.isPackaged) return path.join(process.resourcesPath, 'media-bridge', 'ShareMusic.MediaBridge.exe');
  const candidates = [
    path.join(__dirname, '..', 'media-bridge', 'bin', 'Release', 'net8.0-windows10.0.22621.0', 'win-x64', 'publish', 'ShareMusic.MediaBridge.exe'),
    path.join(__dirname, 'resources', 'media-bridge', 'ShareMusic.MediaBridge.exe'),
  ];
  return candidates.find((candidate) => fs.existsSync(candidate)) || candidates[0];
}

async function getSoundCloudClientId() {
  if (!soundCloudClientIdPromise) {
    soundCloudClientIdPromise = (async () => {
      const html = await (await networkFetch('https://soundcloud.com')).text();
      const scripts = [...html.matchAll(/<script[^>]+src="([^"]+)/g)].map((match) => new URL(match[1], 'https://soundcloud.com').href);
      for (const scriptUrl of scripts.slice(-20)) {
        const script = await (await networkFetch(scriptUrl)).text();
        const match = script.match(/client[_-]?id[^A-Za-z0-9_-]{0,10}([A-Za-z0-9_-]{20,})/i);
        if (match?.[1]) return match[1];
      }
      return null;
    })().catch(() => null);
  }
  return soundCloudClientIdPromise;
}

async function resolveAppleMusicWebSearch(track) {
  const term = encodeURIComponent(`${track.title} ${track.artist}`);
  const html = await (await networkFetch(`https://music.apple.com/ru/search?term=${term}`)).text();
  const match = html.match(/href="(https:\/\/music\.apple\.com\/ru\/album\/[^"?]+\/\d+\?i=\d+)"[\s\S]{0,5000}?srcset="(https:[^"\s,]+?\.jpg)[^"\r\n]*"/i);
  if (!match) return null;
  const url = match[1].replace(/&amp;/g, '&');
  const baseArtUrl = match[2].replace(/&amp;/g, '&');
  const art = normalizeAppleArtworkUrl(baseArtUrl);
  const albumMatch = url.match(/\/album\/([^/]+)\//i);
  return { url, art, album: albumMatch ? decodeURIComponent(albumMatch[1]).replace(/-/g, ' ') : null };
}

function normalizeAppleArtworkUrl(value) {
  const url = String(value || '').trim();
  if (!/^https?:\/\//i.test(url)) return null;
  // Apple sometimes returns a bare `cover.jpg` URL. It is not a usable image
  // endpoint by itself and responds with 404; the size suffix is required.
  if (/\/\d+x\d+bb(?:-[^/]+)?\.(?:jpg|jpeg|png|webp)$/i.test(url)) {
    return url.replace(/\/\d+x\d+bb(?:-[^/]+)?\.(jpg|jpeg|png|webp)$/i, '/600x600bb.$1');
  }
  if (/\.(?:jpg|jpeg|png|webp)$/i.test(url)) return `${url}/600x600bb.jpg`;
  return url;
}

function normalizedMetadata(value) {
  return String(value || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

function decodeHtml(value) {
  return String(value || '')
    .replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>');
}

function htmlMeta(html, property) {
  const safe = property.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = String(html || '').match(new RegExp(`<meta[^>]+(?:property|name)=["']${safe}["'][^>]+content=["']([^"']+)["']`, 'i')) ||
    String(html || '').match(new RegExp(`<meta[^>]+content=["']([^"']+)["'][^>]+(?:property|name)=["']${safe}["']`, 'i'));
  return match ? decodeHtml(match[1]) : null;
}

async function resolveVideoWebMetadata(track) {
  const query = encodeURIComponent(track.title);
  const targets = {
    'Кинопоиск': `https://www.kinopoisk.ru/index.php?kp_query=${query}`,
    Rutube: `https://rutube.ru/search/?query=${query}`,
    'VK Видео': `https://vkvideo.ru/search?q=${query}`,
    Twitch: `https://www.twitch.tv/search?term=${query}`,
    Kick: `https://kick.com/search?query=${query}`,
    'Disney+': `https://www.disneyplus.com/search?q=${query}`,
    Netflix: `https://www.netflix.com/search?q=${query}`,
  };
  const sourceUrl = isPlatformSourceUrl(track.platform, track.sourceUrl) ? track.sourceUrl : null;
  const searchUrl = sourceUrl || targets[track.platform];
  if (!searchUrl) return null;
  try {
    let response = await networkFetch(searchUrl, { headers: { 'User-Agent': `Actify/${app.getVersion()}` } });
    let html = await response.text();
    let pageUrl = response.url || searchUrl;
    if (track.platform === 'Rutube' && /\/search\//i.test(pageUrl)) {
      const videoPath = html.match(/href=["'](\/video\/[a-z0-9]+\/)["']/i)?.[1];
      if (videoPath) {
        pageUrl = new URL(videoPath, 'https://rutube.ru').href;
        response = await networkFetch(pageUrl, { headers: { 'User-Agent': `Actify/${app.getVersion()}` } });
        html = await response.text();
      }
    }
    const art = htmlMeta(html, 'og:image') || htmlMeta(html, 'twitter:image');
    const title = htmlMeta(html, 'og:title');
    const canonical = htmlMeta(html, 'og:url') || pageUrl;
    const generic = /^(?:поиск|search|кинопоиск|rutube|vk видео)/i.test(String(title || '').trim());
    if (!art && !title) return null;
    return { url: canonical, art: art || null, album: null, title: generic ? null : title };
  } catch (error) {
    debugLog('metadata.web_provider_error', { platform: track.platform, title: track.title, error: String(error) });
    return null;
  }
}

function isPlatformSourceUrl(platform, value) {
  if (!value) return false;
  try {
    const host = new URL(value).hostname.toLowerCase().replace(/^www\./, '');
    const hosts = {
      'VK Р’РёРґРµРѕ': ['vkvideo.ru', 'vk.com'],
      Rutube: ['rutube.ru'],
      'РљРёРЅРѕРїРѕРёСЃРє': ['kinopoisk.ru'],
      Twitch: ['twitch.tv'],
      Kick: ['kick.com'],
      SoundCloud: ['soundcloud.com'],
    }[platform] || [];
    return hosts.some((item) => host === item || host.endsWith(`.${item}`));
  } catch { return false; }
}

async function resolveSoundCloudPageMetadata(track) {
  if (!isPlatformSourceUrl('SoundCloud', track.sourceUrl)) return null;
  try {
    const html = await (await networkFetch(track.sourceUrl, { headers: { 'User-Agent': `Actify/${app.getVersion()}` } })).text();
    const artist = html.match(/"publisher_metadata"\s*:\s*\{[\s\S]{0,700}?"artist"\s*:\s*"([^"]+)"/i)?.[1];
    const title = htmlMeta(html, 'og:title');
    const art = htmlMeta(html, 'og:image') || htmlMeta(html, 'twitter:image');
    const canonical = htmlMeta(html, 'og:url') || track.sourceUrl;
    if (!artist && !title && !art) return null;
    return { artist: artist ? decodeHtml(artist) : null, title: title || null, art, url: canonical, album: null };
  } catch (error) {
    debugLog('metadata.soundcloud_page_error', { title: track.title, url: track.sourceUrl, error: String(error) });
    return null;
  }
}

async function resolveImageSearchArt(track) {
  try {
    const query = encodeURIComponent(`${track.title} ${track.platform}`);
    const html = await (await networkFetch(`https://www.bing.com/images/search?q=${query}`, { headers: { 'User-Agent': `Actify/${app.getVersion()}` } })).text();
    const matches = [...html.matchAll(/"murl":"(https?:\/\/[^"\\]+)"/gi)]
      .map((match) => decodeURIComponent(match[1].replace(/\\\//g, '/')))
      .filter((url) => /\.(?:jpg|jpeg|png|webp)(?:\?|$)/i.test(url));
    return matches[0] || null;
  } catch (error) {
    debugLog('metadata.image_search_error', { platform: track.platform, title: track.title, error: String(error) });
    return null;
  }
}

function startMediaBridge() {
  const executable = helperPath();
  if (!fs.existsSync(executable)) return;
  mediaBridge = spawn(executable, [artDirectory], { windowsHide: true });
  let buffer = '';
  mediaBridge.stdout.on('data', (chunk) => {
    buffer += chunk.toString();
    const lines = buffer.split(/\r?\n/);
    buffer = lines.pop() || '';
    for (const line of lines) {
      if (!line.trim()) continue;
      try {
        const track = JSON.parse(line);
        debugLog('bridge.track', track ? { title: track.title, artist: track.artist, platform: track.platform, source: track.source, positionMs: track.positionMs, durationMs: track.durationMs } : { empty: true });
        handleTrack(track);
      } catch (error) { debugLog('bridge.parse_error', { error: String(error) }); }
    }
  });
  mediaBridge.on('error', () => { mediaBridge = null; });
}

async function resolveTrackInfo(track) {
  const query = encodeURIComponent(`${track.title} ${track.artist}`);
  const info = { url: null, art: null, album: null };
  if (track.sourceUrl) info.url = track.sourceUrl;
  try {
    if (track.platform === 'Яндекс Музыка') {
      const result = await (await networkFetch(`https://api.music.yandex.net/search?text=${query}&type=track&page=0`)).json();
      const hit = result.result?.tracks?.results?.[0];
      const album = hit?.albums?.[0];
      if (album?.title) info.album = album.title;
      if (hit?.coverUri) info.art = `https://${hit.coverUri.replace('%%', '600x600')}`;
      if (hit?.id && album?.id) {
        info.url = album.trackCount > 1
          ? `https://music.yandex.ru/album/${album.id}`
          : `https://music.yandex.ru/album/${album.id}/track/${hit.id}`;
        return info;
      }
    }
    if (track.platform === 'Apple Music') {
      const result = await (await networkFetch(`https://itunes.apple.com/search?term=${query}&entity=song&limit=10`)).json();
      const wantedTitle = normalizedMetadata(track.title);
      const wantedArtist = normalizedMetadata(track.artist).split(' ')[0];
      const hit = result.results?.find((item) => normalizedMetadata(item.trackName) === wantedTitle && normalizedMetadata(item.artistName).includes(wantedArtist));
      if (hit?.collectionName) info.album = hit.collectionName;
      if (hit?.artworkUrl100) info.art = normalizeAppleArtworkUrl(hit.artworkUrl100);
      if (hit?.trackViewUrl) {
        info.url = hit.trackCount > 1 ? (hit.collectionViewUrl || hit.trackViewUrl) : hit.trackViewUrl;
        return info;
      }
      const fallback = await resolveAppleMusicWebSearch(track);
      if (fallback) return { ...info, ...fallback };
    }
    if (track.platform === 'YouTube Music' || track.platform === 'YouTube') {
      const html = await (await networkFetch(`https://www.youtube.com/results?search_query=${query}`)).text();
      const hit = html.match(/"videoRenderer":\{"videoId":"([^"]+)"/);
      if (hit?.[1]) {
        info.url = track.platform === 'YouTube Music'
          ? `https://music.youtube.com/watch?v=${hit[1]}`
          : `https://www.youtube.com/watch?v=${hit[1]}`;
        info.art = `https://i.ytimg.com/vi/${hit[1]}/hqdefault.jpg`;
        return info;
      }
    }
    if (track.platform === 'SoundCloud') {
      const page = await resolveSoundCloudPageMetadata(track);
      if (page) {
        info.art = page.art || info.art;
        info.url = page.url || info.url;
        if (page.album) info.album = page.album;
        if (page.artist) info.artist = page.artist;
        return info;
      }
      const clientId = await getSoundCloudClientId();
      if (clientId) {
        const result = await (await networkFetch(`https://api-v2.soundcloud.com/search/tracks?q=${query}&limit=1&client_id=${clientId}`)).json();
        const hit = result.collection?.[0];
        if (hit?.publisher_metadata?.album_title || hit?.display_name) info.album = hit.publisher_metadata?.album_title || hit.display_name;
        if (hit?.artwork_url) info.art = hit.artwork_url.replace('-large', '-t500x500');
        if (hit?.permalink_url) {
          info.url = hit.permalink_url;
          return info;
        }
      }
    }
    if (['VK Видео', 'Rutube', 'Кинопоиск', 'Twitch', 'Kick', 'Disney+', 'Netflix'].includes(track.platform)) {
      const web = await resolveVideoWebMetadata(track);
      if (web) return { ...info, ...web, art: web.art || await resolveImageSearchArt(track) };
      const art = await resolveImageSearchArt(track);
      if (art) return { ...info, art };
    }
  } catch (error) { debugLog('metadata.provider_error', { platform: track.platform, title: track.title, error: String(error) }); }
  const targets = {
    'Яндекс Музыка': `https://music.yandex.ru/search?text=${query}`,
    'SoundCloud': `https://soundcloud.com/search?q=${query}`,
    'YouTube Music': `https://music.youtube.com/search?q=${query}`,
    YouTube: `https://www.youtube.com/results?search_query=${query}`,
    'VK Видео': `https://vkvideo.ru/search?q=${query}`,
    'VK Музыка': `https://vk.com/audio?q=${query}`,
    'Amazon Music': `https://music.amazon.com/search/${query}`,
    Deezer: `https://www.deezer.com/search/${query}`,
    Tidal: `https://tidal.com/search?q=${query}`,
    'Сбер Звук': `https://zvuk.com/search?query=${query}`,
    Spotify: `https://open.spotify.com/search/${query}`,
    Twitch: `https://www.twitch.tv/search?term=${query}`,
    Kick: `https://kick.com/search?query=${query}`,
    Rutube: `https://rutube.ru/search/?query=${query}`,
    'Disney+': `https://www.disneyplus.com/search?q=${query}`,
    Netflix: `https://www.netflix.com/search?q=${query}`,
    'Кинопоиск': `https://www.kinopoisk.ru/index.php?kp_query=${query}`,
    'Браузер': `https://www.google.com/search?q=${query}`,
    'Медиаплеер': `https://www.google.com/search?q=${query}`,
  };
  info.url = targets[track.platform] || targets['Медиаплеер'];
  return info;
}

function resolveAndApplyTrackMetadata(track, trackKey, attempt = 0) {
  return resolveTrackInfo(track).then((resolved) => {
    const actualKey = currentTrack && `${currentTrack.title}\u0000${currentTrack.artist}\u0000${currentTrack.platform}`;
    if (actualKey !== trackKey) return;
    currentTrack = {
      ...currentTrack,
      artist: resolved.artist || currentTrack.artist,
      album: currentTrack.album || resolved.album || undefined,
      art: localArtUrl() || resolved.art || currentTrack.art || undefined,
      discordArt: resolved.art || currentTrack.discordArt || undefined,
      url: resolved.url || currentTrack.url,
    };
    debugLog('metadata.resolved', { title: track.title, platform: track.platform, attempt, publicArt: Boolean(resolved.art), url: Boolean(resolved.url) });
    mainWindow?.webContents.send('track:update', currentTrack);
    if (rpcClient && (currentTrack.durationMs > 0 || isLivePlatform(currentTrack.platform)) && platformEnabled(currentTrack.platform)) {
      if (currentTrack.paused && !shouldShowPausedTrack()) {
        lastPresenceSignature = '';
        rpcClient.clearActivity().catch(() => {});
        debugLog('discord.metadata_clear_paused_by_preference', { title: currentTrack.title, platform: currentTrack.platform });
      } else {
        setPresence(null, currentTrack).catch(() => {});
      }
    }
    if (!currentTrack.discordArt && attempt < 3) {
      const delay = [2000, 5000, 15000][attempt];
      clearTimeout(metadataRetryTimers.get(trackKey));
      metadataRetryTimers.set(trackKey, setTimeout(() => resolveAndApplyTrackMetadata(track, trackKey, attempt + 1), delay));
      debugLog('metadata.retry_scheduled', { title: track.title, attempt: attempt + 1, delay });
    }
  }).catch((error) => debugLog('metadata.unhandled_error', { title: track.title, attempt, error: String(error) }));
}

async function handleTrack(track) {
  if (!track) {
    // Media sessions can briefly disappear when a browser window is minimized,
    // hidden, or loses focus. Keep the last confirmed activity for a short
    // grace period instead of clearing Discord immediately.
    if (currentTrack) {
      if (missingTrackTimer) clearTimeout(missingTrackTimer);
      missingTrackTimer = setTimeout(() => {
        missingTrackTimer = null;
        currentTrack = null;
        handleTrack(null).catch(() => {});
      }, 5000);
      debugLog('bridge.empty_grace_period', { title: currentTrack.title, platform: currentTrack.platform });
      return;
    }
    clearTimeout(pausedClearTimer);
    pausedClearTimer = null;
    clearTimeout(presenceRetryTimer);
    presenceRetryTimer = null;
    presenceRetryAttempt = 0;
    currentTrack = null;
    mainWindow?.webContents.send('track:update', null);
    lastPresenceAt = 0;
    lastPresenceTrackKey = '';
    lastPresenceSignature = '';
    lastObservedPositionMs = null;
    lastObservedPositionAt = 0;
    if (rpcClient) await rpcClient.clearActivity().catch(() => {});
    return;
  }
  if (missingTrackTimer) {
    clearTimeout(missingTrackTimer);
    missingTrackTimer = null;
  }
  if (!isSupportedPlatform(track.platform)) {
    debugLog('track.ignored_unsupported_source', { title: track.title, platform: track.platform, source: track.source });
    await handleTrack(null);
    return;
  }
  const sameTrack = currentTrack && currentTrack.title === track.title && currentTrack.artist === track.artist && currentTrack.platform === track.platform;
  const browserName = PLATFORM_DEFINITIONS.find((item) => item.key === 'browser').name;
  const browserSource = (value) => /chrome|edge|firefox|opera|brave|vivaldi|yandex/i.test(String(value || ''));
  const isBrowserDowngrade = currentTrack && track.platform === browserName && currentTrack.platform !== browserName &&
    browserSource(currentTrack.source) && browserSource(track.source) &&
    (currentTrack.title === track.title && (currentTrack.artist === track.artist || sameSourcePage(currentTrack.sourceUrl, track.sourceUrl)) ||
      sameSourcePage(currentTrack.sourceUrl, track.sourceUrl) || Date.now() - currentTrackDetectedAt < 12000);
  if (isBrowserDowngrade) {
    // Chrome sometimes loses the tab title for a polling cycle. Keep a verified
    // music platform rather than publishing a second, generic browser activity.
    currentTrack = {
      ...currentTrack,
      positionMs: track.positionMs,
      durationMs: track.durationMs,
      paused: Boolean(track.paused),
      site: track.site || currentTrack.site,
      sourceUrl: track.sourceUrl || currentTrack.sourceUrl,
      art: localArtUrl() || currentTrack.art || undefined,
    };
    debugLog('track.browser_downgrade_ignored', { title: track.title, platform: currentTrack.platform });
  } else if (sameTrack) currentTrack = {
    ...currentTrack,
    positionMs: track.positionMs,
    durationMs: track.durationMs,
    paused: Boolean(track.paused),
    site: track.site || currentTrack.site,
    sourceUrl: track.sourceUrl || currentTrack.sourceUrl,
    album: track.album || currentTrack.album,
    art: localArtUrl() || currentTrack.art || undefined,
  };
  else {
    currentTrack = {
      ...track,
      paused: Boolean(track.paused),
      album: track.album || undefined,
      art: localArtUrl() || undefined,
      discordArt: undefined,
      url: undefined,
      sourceUrl: track.sourceUrl || undefined,
    };
    currentTrackDetectedAt = Date.now();
    clearTimeout(presenceRetryTimer);
    presenceRetryTimer = null;
    presenceRetryAttempt = 0;
    lastPresenceSignature = '';
    const trackKey = `${track.title}\u0000${track.artist}\u0000${track.platform}`;
    debugLog('track.changed', { title: track.title, artist: track.artist, platform: track.platform });
    resolveAndApplyTrackMetadata(track, trackKey);
  }
  const observedAt = Date.now();
  if (lastObservedPositionMs !== null && !currentTrack.paused && !track.paused) {
    const expectedPosition = lastObservedPositionMs + (observedAt - lastObservedPositionAt);
    const drift = Math.abs(track.positionMs - expectedPosition);
    if (drift > 1500) {
      lastPresenceSignature = '';
      debugLog('track.seek_detected', { title: currentTrack.title, fromMs: lastObservedPositionMs, toMs: track.positionMs, driftMs: Math.round(drift) });
    }
  }
  lastObservedPositionMs = track.positionMs;
  lastObservedPositionAt = observedAt;
  clearTimeout(pausedClearTimer);
  pausedClearTimer = null;
  if (currentTrack.paused) {
    const pausedKey = `${currentTrack.title}\u0000${currentTrack.artist}\u0000${currentTrack.platform}`;
    pausedClearTimer = setTimeout(() => {
      const actualKey = currentTrack && `${currentTrack.title}\u0000${currentTrack.artist}\u0000${currentTrack.platform}`;
      if (actualKey === pausedKey && currentTrack?.paused) handleTrack(null).catch(() => {});
    }, 60_000);
  }
  mainWindow?.webContents.send('track:update', currentTrack);
  if (!platformEnabled(currentTrack.platform) || trackIsHidden(currentTrack)) {
    if (rpcClient) await rpcClient.clearActivity().catch(() => {});
    debugLog('discord.cleared_by_filter', { title: currentTrack.title, platform: currentTrack.platform, hidden: trackIsHidden(currentTrack) });
    return;
  }
  if (currentTrack.paused && !shouldShowPausedTrack()) {
    lastPresenceSignature = '';
    if (rpcClient) await rpcClient.clearActivity().catch(() => {});
    debugLog('discord.cleared_paused_by_preference', { title: currentTrack.title, platform: currentTrack.platform });
    return;
  }
  const desiredClientId = discordClientIdFor(currentTrack.platform);
  if (!rpcClient || activeDiscordClientId !== desiredClientId) await connectDiscord(desiredClientId).catch(() => {});
  if (rpcClient && (currentTrack.durationMs > 0 || isLivePlatform(currentTrack.platform))) await setPresence(null, currentTrack).catch(() => {});
}

function sameSourcePage(left, right) {
  if (!left || !right) return false;
  try { return new URL(left).hostname === new URL(right).hostname && new URL(left).pathname === new URL(right).pathname; }
  catch { return false; }
}

function connectDiscord(clientIdOverride) {
  if (discordConnectPromise) return discordConnectPromise;
  discordConnectPromise = connectDiscordInner(clientIdOverride).finally(() => {
    discordConnectPromise = null;
  });
  return discordConnectPromise;
}

async function connectDiscordInner(clientIdOverride) {
  const clientId = clientIdOverride || discordClientIdFor();
  try {
    if (rpcClient && activeDiscordClientId === clientId) {
      if (currentTrack && (currentTrack.durationMs > 0 || isLivePlatform(currentTrack.platform)) && (!currentTrack.paused || shouldShowPausedTrack())) await setPresence(null, currentTrack).catch(() => {});
      return { connected: true };
    }
    if (rpcClient) {
      await rpcClient.clearActivity().catch(() => {});
      await rpcClient.destroy().catch(() => {});
    }
    rpcClient = null;
    activeDiscordClientId = null;
    const DiscordRPC = require('discord-rpc');
    rpcClient = new DiscordRPC.Client({ transport: 'ipc' });
    const activeClient = rpcClient;
    activeClient.on('error', () => {
      if (rpcClient === activeClient) {
        rpcClient = null;
        activeDiscordClientId = null;
        publishDiscordStatus({ connected: false, clientId: null });
      }
    });
    activeClient.on('disconnected', () => {
      if (rpcClient === activeClient) {
        rpcClient = null;
        activeDiscordClientId = null;
        publishDiscordStatus({ connected: false, clientId: null });
      }
    });
    await rpcClient.login({ clientId });
    activeDiscordClientId = clientId;
    publishDiscordStatus({ connected: true, clientId });
    lastPresenceAt = 0;
    lastPresenceSignature = '';
    if (currentTrack && (currentTrack.durationMs > 0 || isLivePlatform(currentTrack.platform)) && (!currentTrack.paused || shouldShowPausedTrack())) await setPresence(null, currentTrack).catch(() => {});
    return { connected: true };
  } catch (error) {
    rpcClient = null;
    activeDiscordClientId = null;
    publishDiscordStatus({ connected: false, clientId: null });
    schedulePresenceRetry();
    return { connected: false, reason: 'Discord не запущен или недоступен' };
  }
}

async function setPresence(_event, payload) {
  if (!rpcClient) return { connected: false };
  const trackKey = `${payload.title}\u0000${payload.artist}\u0000${payload.platform}`;
  const positionMs = payload.positionMs || payload.progressMs || 0;
  const durationMs = payload.durationMs || 0;
  const signature = [trackKey, payload.album || '', payload.discordArt || '', payload.url || '', Boolean(payload.paused), durationMs].join('\u0000');
  // Timestamps progress in the Discord client themselves. Re-sending each media
  // poll only spends the 5 updates / 20 seconds RPC allowance and delays changes.
  if (signature === lastPresenceSignature) return { connected: true };
  const startTimestamp = Date.now() - positionMs;
  // When setting RPC, send the public image URL itself. Discord uses an `mp:`
  // prefix only when it later exposes the proxied asset through Gateway events.
  const externalArt = payload.discordArt && /^https?:\/\//i.test(payload.discordArt)
    ? payload.discordArt
    : undefined;
  const assets = externalArt ? {
    large_image: externalArt,
    large_text: payload.paused
      ? `На паузе · ${formatPresenceTime(positionMs)} / ${formatPresenceTime(durationMs)}`
      : (payload.album || payload.title),
  } : undefined;
  debugLog('discord.dispatch', { title: payload.title, platform: payload.platform, positionMs, durationMs, paused: Boolean(payload.paused), publicArt: Boolean(externalArt) });
  try {
    await rpcClient.request('SET_ACTIVITY', {
      pid: process.pid,
      activity: {
         type: isVideoPlatform(payload.platform) ? 3 : 2,
        details: payload.title,
        state: payload.artist || payload.platform || 'Медиа',
        ...(assets ? { assets } : {}),
        ...(() => {
          const buttons = [];
          if ((isVideoPlatform(payload.platform) ? shouldShowWatchButton() : shouldShowListenButton()) && payload.url) {
            buttons.push({ label: isVideoPlatform(payload.platform) ? 'Смотреть' : 'Слушать', url: payload.url });
          }
          if (shouldShareActify()) buttons.push({ label: 'Actify', url: 'https://github.com/goshkow/Actify' });
          return buttons.length ? { buttons } : {};
        })(),
        ...(payload.paused
          ? { timestamps: {} }
          : (durationMs > positionMs ? { timestamps: { start: startTimestamp, end: startTimestamp + durationMs } } : { timestamps: {} })),
        instance: false,
      },
    });
  } catch (error) {
    debugLog('discord.dispatch_error', { title: payload.title, error: String(error) });
    lastPresenceSignature = '';
    schedulePresenceRetry();
    throw error;
  }
  debugLog('discord.ack', { title: payload.title });
  lastPresenceAt = Date.now();
  lastPresenceTrackKey = trackKey;
  lastPresenceSignature = signature;
  clearTimeout(presenceRetryTimer);
  presenceRetryTimer = null;
  presenceRetryAttempt = 0;
  return { connected: true };
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 774,
    height: 472,
    frame: false,
    resizable: false,
    maximizable: false,
    fullscreenable: false,
    transparent: true,
    backgroundColor: '#00000000',
    hasShadow: false,
    icon: appIconPath(),
    show: !process.argv.includes('--hidden'),
    webPreferences: { preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true },
  });
  mainWindow.setMenuBarVisibility(false);
  mainWindow.on('close', (event) => {
    if (!isQuitting && readConfig().minimizeToTray) {
      event.preventDefault();
      mainWindow.hide();
      debugLog('window.hidden_to_tray');
    }
  });
  if (app.isPackaged) mainWindow.loadFile(path.join(__dirname, '..', 'dist', 'index.html'));
  else mainWindow.loadURL('http://127.0.0.1:5173');
}

app.whenReady().then(async () => {
  Menu.setApplicationMenu(null);
  ipcMain.handle('discord:connect', connectDiscord);
  ipcMain.handle('config:get', () => readConfig());
  ipcMain.handle('platforms:get', fetchPlatformApplications);
  ipcMain.handle('platforms:setEnabled', async (_event, platform, enabled) => {
    const config = readConfig();
    config.platformsEnabled = { ...(config.platformsEnabled || {}), [platform]: Boolean(enabled) };
    writeConfig(config);
    if (!enabled && currentTrack?.platform === platform && rpcClient) await rpcClient.clearActivity().catch(() => {});
    if (enabled && currentTrack?.platform === platform) await handleTrack(currentTrack);
    return { platformsEnabled: config.platformsEnabled, connected: Boolean(rpcClient) };
  });
  ipcMain.handle('config:save', async (_event, patch = {}) => {
    const config = { ...readConfig(), ...(patch || {}) };
    if (patch.blockedDomains) config.blockedDomains = [...new Set(patch.blockedDomains.map((item) => String(item).trim().toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '').split('/')[0]).filter(Boolean))];
    writeConfig(config);
    if (Object.prototype.hasOwnProperty.call(patch, 'launchAtStartup') || Object.prototype.hasOwnProperty.call(patch, 'launchInTrayAtStartup')) applyLoginItemSetting(config.launchAtStartup);
    if (currentTrack) {
      lastPresenceSignature = '';
      if (currentTrack.paused && !shouldShowPausedTrack()) {
        if (rpcClient) await rpcClient.clearActivity().catch(() => {});
      } else if (rpcClient && platformEnabled(currentTrack.platform) && !trackIsHidden(currentTrack)) {
        await setPresence(null, currentTrack).catch(() => {});
      }
    }
    return config;
  });
  ipcMain.handle('activity:hide', async (_event, scope) => {
    if (!currentTrack) return readConfig();
    const config = readConfig();
    if (scope === 'platform') {
      config.platformsEnabled = { ...config.platformsEnabled, [currentTrack.platform]: false };
    } else if (scope === 'site' && currentTrack.site) {
      const site = String(currentTrack.site).toLowerCase().replace(/^www\./, '');
      config.blockedDomains = [...new Set([...config.blockedDomains, site])];
    } else {
      config.hiddenActivities = [...new Set([...config.hiddenActivities, activityKey(currentTrack)])];
    }
    writeConfig(config);
    lastPresenceSignature = '';
    if (rpcClient) await rpcClient.clearActivity().catch(() => {});
    mainWindow?.webContents.send('track:update', { ...currentTrack, hidden: true });
    debugLog('activity.hidden', { scope, title: currentTrack.title, platform: currentTrack.platform, site: currentTrack.site });
    return config;
  });
  ipcMain.handle('discord:setPresence', setPresence);
  ipcMain.handle('track:getCurrent', () => currentTrack);
  ipcMain.handle('discord:status', () => discordStatus);
  ipcMain.handle('update:check', async () => {
    try { return await checkForUpdates(); }
    catch (error) { debugLog('update.check_error', { error: String(error) }); return { status: 'error', version: app.getVersion() }; }
  });
  ipcMain.handle('update:apply', applyUpdate);
  ipcMain.handle('update:info', () => ({ version: app.getVersion(), sourceConfigured: Boolean(readConfig().updateRepository || process.env.ACTIFY_UPDATE_REPOSITORY) }));
  ipcMain.handle('open:url', (_event, url) => shell.openExternal(url));
  ipcMain.on('window:minimize', () => mainWindow?.minimize());
  ipcMain.on('window:close', () => mainWindow?.close());
  migrateShareMusicData();
  await startArtServer();
  createWindow();
  createTray();
  applyLoginItemSetting(readConfig().launchAtStartup);
  startMediaBridge();
  discordRetryTimer = setInterval(() => {
    if (!rpcClient) connectDiscord().catch(() => {});
  }, 5000);
});

app.on('window-all-closed', () => {
  // The tray keeps the background synchronisation alive after the window is hidden.
});

app.on('before-quit', () => {
  isQuitting = true;
  if (discordRetryTimer) clearInterval(discordRetryTimer);
  mediaBridge?.kill();
  artServer?.close();
  tray?.destroy();
});

app.on('activate', showMainWindow);
