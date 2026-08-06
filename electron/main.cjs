const { app, BrowserWindow, Menu, Tray, ipcMain, shell, net, nativeImage } = require('electron');
const { spawn } = require('child_process');
const http = require('http');
const path = require('path');
const fs = require('fs');
const os = require('os');

app.setName('Actify');

// A second portable copy must never start its own bridge/RPC publisher. Two
// Actify processes watching the same browser aggregate are indistinguishable
// to Discord and produce exactly the "Twitch + Kick" split activity symptom.
// Keep one process per user data directory and focus the existing window when
// the user launches the executable again.
if (!app.requestSingleInstanceLock()) {
  app.quit();
  process.exit(0);
}

app.on('second-instance', () => {
  showMainWindow();
});

let rpcClient = null;
const parallelRpcClients = new Map();
let mainWindow = null;
let mediaBridge = null;
let currentTrack = null;
let currentTracks = [];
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
let lastConfirmedBrowserAt = 0;
let activeDiscordClientId = null;
let discordConnectPromise = null;
let discordStatus = { connected: false, clientId: null };
let pausedClearTimer = null;
let missingTrackTimer = null;
let tray = null;
let lastWindowOpenAt = 0;
let isQuitting = false;
const metadataRetryTimers = new Map();
const browserInferenceCache = new Map();
const imageSearchCache = new Map();
const resolvedMetadataCache = new Map();
const artworkValidationCache = new Map();
let pendingBrowserClassification = null;
const artDirectory = path.join(app.getPath('userData'), 'art');
const configPath = path.join(app.getPath('userData'), 'config.json');
const debugLogPath = path.join(app.getPath('userData'), 'actify-debug.log');
const actifyTempRoot = app.getPath('temp');
const ACTIFY_TEMP_MAX_BYTES = 512 * 1024 * 1024;
const ACTIFY_UPDATE_MAX_BYTES = 512 * 1024 * 1024;
const ACTIFY_TEMP_MAX_AGE_MS = 24 * 60 * 60 * 1000;
const ACTIFY_LOG_MAX_BYTES = 8 * 1024 * 1024;
const MANAGED_TEMP_ENTRY = /^Actify(?:-update-[\w.-]+-\d+)?$/i;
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
  acrylicBackdrop: false,
  updateRepository: 'goshkow/Actify',
  language: null,
  blockedDomains: [],
  hiddenActivities: [],
});

function trimDebugLogFile() {
  try {
    const stat = fs.statSync(debugLogPath);
    if (stat.size <= ACTIFY_LOG_MAX_BYTES) return;
    const keepBytes = Math.floor(ACTIFY_LOG_MAX_BYTES * 0.75);
    const fd = fs.openSync(debugLogPath, 'r');
    const buffer = Buffer.alloc(keepBytes);
    fs.readSync(fd, buffer, 0, keepBytes, Math.max(0, stat.size - keepBytes));
    fs.closeSync(fd);
    fs.writeFileSync(debugLogPath, Buffer.concat([Buffer.from('{"stage":"log.rotated"}\n'), buffer]));
  } catch { /* log rotation must never affect playback */ }
}

function debugLog(stage, data = {}) {
  try {
    trimDebugLogFile();
    const record = { at: new Date().toISOString(), stage, ...data };
    fs.appendFileSync(debugLogPath, `${JSON.stringify(record)}\n`, 'utf8');
  } catch { /* logging must never affect playback */ }
}

function managedTempEntryPath(name) {
  const candidate = path.join(actifyTempRoot, name);
  if (path.dirname(candidate) !== actifyTempRoot) return null;
  if (MANAGED_TEMP_ENTRY.test(name)) return candidate;
  // electron-builder's Windows portable launcher extracts the application
  // into a random Temp subdirectory. Interrupted/crashed launches can leave
  // those 300+ MB directories behind, so recognize only folders that contain
  // Actify.exe and its own resources directory. Never scan or remove generic
  // Temp folders.
  const currentExtraction = path.dirname(process.execPath);
  if (candidate === currentExtraction) return null;
  try {
    if (fs.statSync(candidate).isDirectory() &&
        fs.existsSync(path.join(candidate, 'Actify.exe')) &&
        fs.existsSync(path.join(candidate, 'resources'))) return candidate;
  } catch { /* entry disappeared during cleanup */ }
  return null;
}

function directorySize(target) {
  try {
    const stat = fs.lstatSync(target);
    if (stat.isSymbolicLink()) return 0;
    if (!stat.isDirectory()) return stat.size;
    return fs.readdirSync(target, { withFileTypes: true })
      .reduce((total, entry) => total + directorySize(path.join(target, entry.name)), 0);
  } catch { return 0; }
}

function cleanupActifyTemp() {
  const now = Date.now();
  const entries = [];
  try {
    for (const entry of fs.readdirSync(actifyTempRoot, { withFileTypes: true })) {
      const target = managedTempEntryPath(entry.name);
      if (!target) continue;
      const stat = fs.statSync(target);
      entries.push({ name: entry.name, target, size: directorySize(target), lastWrite: stat.mtimeMs });
    }
  } catch (error) {
    debugLog('temp.scan_error', { error: String(error) });
    return;
  }

  const removed = [];
  for (const entry of entries.filter((item) => now - item.lastWrite > ACTIFY_TEMP_MAX_AGE_MS)) {
    try {
      fs.rmSync(entry.target, { recursive: true, force: true });
      removed.push({ name: entry.name, reason: 'old', bytes: entry.size });
    } catch (error) {
      debugLog('temp.remove_error', { name: entry.name, error: String(error) });
    }
  }

  const remaining = entries
    .filter((entry) => !removed.some((item) => item.name === entry.name))
    .sort((left, right) => left.lastWrite - right.lastWrite);
  let total = remaining.reduce((sum, entry) => sum + entry.size, 0);
  for (const entry of remaining) {
    if (total <= ACTIFY_TEMP_MAX_BYTES) break;
    try {
      fs.rmSync(entry.target, { recursive: true, force: true });
      total -= entry.size;
      removed.push({ name: entry.name, reason: 'quota', bytes: entry.size });
    } catch (error) {
      debugLog('temp.remove_error', { name: entry.name, error: String(error) });
    }
  }
  if (removed.length) debugLog('temp.cleaned', { bytes: removed.reduce((sum, item) => sum + item.bytes, 0), entries: removed });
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
  // One user-owned Development application is shared by every supported IDE.
  'Visual Studio Code': '1534356089376739398',
  'IntelliJ IDEA': '1534356089376739398',
  PyCharm: '1534356089376739398',
  WebStorm: '1534356089376739398',
  RustRover: '1534356089376739398',
  CLion: '1534356089376739398',
  GoLand: '1534356089376739398',
  PhpStorm: '1534356089376739398',
  Rider: '1534356089376739398',
  RubyMine: '1534356089376739398',
  DataGrip: '1534356089376739398',
  'Android Studio': '1534356089376739398',
});

const DEVELOPMENT_ICON_URLS = Object.freeze({
  'Visual Studio Code': 'https://raw.githubusercontent.com/awariac/vscode-discord-rich-presence/master/images/logo.png',
  'IntelliJ IDEA': 'https://raw.githubusercontent.com/pandier/intellij-discord-rp/main/icons/application/idea.png',
  PyCharm: 'https://raw.githubusercontent.com/pandier/intellij-discord-rp/main/icons/application/pycharm.png',
  WebStorm: 'https://raw.githubusercontent.com/pandier/intellij-discord-rp/main/icons/application/webstorm.png',
  RustRover: 'https://raw.githubusercontent.com/pandier/intellij-discord-rp/main/icons/application/rustrover.png',
  CLion: 'https://raw.githubusercontent.com/pandier/intellij-discord-rp/main/icons/application/clion.png',
  GoLand: 'https://raw.githubusercontent.com/pandier/intellij-discord-rp/main/icons/application/goland.png',
  PhpStorm: 'https://raw.githubusercontent.com/pandier/intellij-discord-rp/main/icons/application/phpstorm.png',
  Rider: 'https://raw.githubusercontent.com/pandier/intellij-discord-rp/main/icons/application/rider.png',
  RubyMine: 'https://raw.githubusercontent.com/pandier/intellij-discord-rp/main/icons/application/rubymine.png',
  DataGrip: 'https://raw.githubusercontent.com/pandier/intellij-discord-rp/main/icons/application/datagrip.png',
  'Android Studio': 'https://raw.githubusercontent.com/pandier/intellij-discord-rp/main/icons/application/androidstudio.png',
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
  { key: 'vscode', name: 'Visual Studio Code', clientId: DEFAULT_DISCORD_CLIENT_IDS['Visual Studio Code'], homeUrl: 'https://code.visualstudio.com/' },
  { key: 'intellij', name: 'IntelliJ IDEA', clientId: DEFAULT_DISCORD_CLIENT_IDS['IntelliJ IDEA'], homeUrl: 'https://www.jetbrains.com/idea/' },
  { key: 'pycharm', name: 'PyCharm', clientId: DEFAULT_DISCORD_CLIENT_IDS.PyCharm, homeUrl: 'https://www.jetbrains.com/pycharm/' },
  { key: 'webstorm', name: 'WebStorm', clientId: DEFAULT_DISCORD_CLIENT_IDS.WebStorm, homeUrl: 'https://www.jetbrains.com/webstorm/' },
  { key: 'rustrover', name: 'RustRover', clientId: DEFAULT_DISCORD_CLIENT_IDS.RustRover, homeUrl: 'https://www.jetbrains.com/rust/' },
  { key: 'clion', name: 'CLion', clientId: DEFAULT_DISCORD_CLIENT_IDS.CLion, homeUrl: 'https://www.jetbrains.com/clion/' },
  { key: 'goland', name: 'GoLand', clientId: DEFAULT_DISCORD_CLIENT_IDS.GoLand, homeUrl: 'https://www.jetbrains.com/go/' },
  { key: 'phpstorm', name: 'PhpStorm', clientId: DEFAULT_DISCORD_CLIENT_IDS.PhpStorm, homeUrl: 'https://www.jetbrains.com/phpstorm/' },
  { key: 'rider', name: 'Rider', clientId: DEFAULT_DISCORD_CLIENT_IDS.Rider, homeUrl: 'https://www.jetbrains.com/rider/' },
  { key: 'rubymine', name: 'RubyMine', clientId: DEFAULT_DISCORD_CLIENT_IDS.RubyMine, homeUrl: 'https://www.jetbrains.com/ruby/' },
  { key: 'datagrip', name: 'DataGrip', clientId: DEFAULT_DISCORD_CLIENT_IDS.DataGrip, homeUrl: 'https://www.jetbrains.com/datagrip/' },
  { key: 'android-studio', name: 'Android Studio', clientId: DEFAULT_DISCORD_CLIENT_IDS['Android Studio'], homeUrl: 'https://developer.android.com/studio' },
]);

function isVideoPlatform(platform) {
  return ['YouTube', 'VK Видео', 'Rutube', 'Disney+', 'Netflix', 'Кинопоиск', 'Twitch', 'Kick'].includes(platform);
}

function isLivePlatform(platform) {
  return platform === 'Twitch' || platform === 'Kick';
}

function isDevelopmentPlatform(platform) {
  return ['Visual Studio Code', 'IntelliJ IDEA', 'PyCharm', 'WebStorm', 'RustRover', 'CLion', 'GoLand', 'PhpStorm', 'Rider', 'RubyMine', 'DataGrip', 'Android Studio'].includes(platform);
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

function safeActivityUrl(value) {
  if (!/^https?:\/\//i.test(String(value || ''))) return null;
  try {
    const url = new URL(value);
    ['utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content', 'from', 'ref', 'source'].forEach((key) => url.searchParams.delete(key));
    let normalized = url.toString();
    if (normalized.length <= 512) return normalized;
    url.search = '';
    url.hash = '';
    normalized = url.toString();
    return normalized.length <= 512 ? normalized : `${url.origin}/`;
  } catch {
    return null;
  }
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
  cleanupActifyTemp();
  const response = await networkFetch(assetUrl, { headers: { Accept: 'application/octet-stream' } });
  const declaredSize = Number(response.headers.get('content-length') || 0);
  if (declaredSize > ACTIFY_UPDATE_MAX_BYTES) {
    debugLog('update.rejected_too_large', { bytes: declaredSize, maxBytes: ACTIFY_UPDATE_MAX_BYTES });
    return { status: 'error', reason: 'update_too_large' };
  }
  const payload = Buffer.from(await response.arrayBuffer());
  if (payload.length > ACTIFY_UPDATE_MAX_BYTES) {
    debugLog('update.rejected_too_large', { bytes: payload.length, maxBytes: ACTIFY_UPDATE_MAX_BYTES });
    return { status: 'error', reason: 'update_too_large' };
  }
  const version = String(update.latestVersion || app.getVersion()).replace(/[^\w.-]/g, '_');
  const updateDirectory = path.join(app.getPath('temp'), `Actify-update-${version}-${Date.now()}`);
  fs.mkdirSync(updateDirectory, { recursive: true });
  const payloadPath = path.join(updateDirectory, portableExecutable ? 'update.zip' : 'update.exe');
  fs.writeFileSync(payloadPath, payload);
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
  // Older development builds created several differently named Run entries
  // (electron.app.Electron, electron.app.Actify and Actify). Leaving those
  // entries behind makes Windows start both Electron and Actify, sometimes
  // with and without --hidden. Keep one canonical packaged entry only.
  const launchItems = app.getLoginItemSettings().launchItems || [];
  for (const item of launchItems) {
    const itemName = String(item.name || '');
    const itemPath = String(item.path || '');
    if (/actify|electron/i.test(itemName) || /[\\/]Actify(?:\.exe)?$|[\\/]electron\.exe$/i.test(itemPath)) {
      app.setLoginItemSettings({
        name: item.name,
        path: item.path,
        args: Array.isArray(item.args) ? item.args : [],
        openAtLogin: false,
      });
    }
  }
  const startupName = 'Actify';
  if (!app.isPackaged) {
    app.setLoginItemSettings({ name: startupName, openAtLogin: false });
    return;
  }
  app.setLoginItemSettings({
    name: startupName,
    openAtLogin: Boolean(enabled),
    path: process.env.PORTABLE_EXECUTABLE_FILE || app.getPath('exe'),
    args: config.launchInTrayAtStartup ? ['--hidden'] : [],
    enabled: true,
  });
  debugLog('startup.configured', {
    enabled: Boolean(enabled),
    hidden: Boolean(config.launchInTrayAtStartup),
    path: process.env.PORTABLE_EXECUTABLE_FILE || app.getPath('exe'),
    launchItems: app.getLoginItemSettings().launchItems || [],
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

function applyWindowBackdrop(enabled = readConfig().acrylicBackdrop) {
  // Kept as a compatibility hook for old config files. Beta 7 used a plain
  // transparent host; applying a native material here can paint a white
  // rectangle behind the renderer on some Windows builds.
  void enabled;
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

function trackArtUrl(track) {
  // IDE snapshots do not own a Windows media thumbnail. Never reuse the
  // previous Telegram/player thumbnail for development activity; its artwork
  // is resolved from the IDE application icon instead.
  return isDevelopmentPlatform(track?.platform) ? null : localArtUrl();
}

function samePlatformArt(track, previousTrack = currentTrack) {
  if (!track || !previousTrack || track.platform !== previousTrack.platform) return undefined;
  return previousTrack.art || undefined;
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

function browserPlatformHint(track) {
  const sourceUrlValue = `${track?.sourceUrl || ''} ${track?.site || ''}`.toLowerCase();
  // The selected page URL is stronger evidence than words in a tab title.
  // Resolve it before the broader context rules below so a Kick URL titled
  // "Watch Live on Twitch" cannot be classified as Twitch.
  const sourceUrlRules = [
    [/music\.yandex|yandex music/, 'yandex'],
    [/music\.apple|apple music/, 'apple'],
    [/soundcloud(?:\.com)?|soundcloud/, 'soundcloud'],
    [/music\.youtube|youtube music|ytmusic/, 'youtube'],
    [/vkvideo|vk\.com\/video/, 'vk-video'],
    [/vk\.com\/(?:music|audio)/, 'vk-music'],
    [/rutube/, 'rutube'],
    [/kinopoisk/, 'kinopoisk'],
    [/kick(?:\.com)?/, 'kick'],
    [/twitch(?:\.tv)?/, 'twitch'],
    [/youtube\.com|youtube/, 'youtube-video'],
    [/spotify|open\.spotify/, 'spotify'],
  ];
  const directUrlKey = sourceUrlRules.find(([pattern]) => pattern.test(sourceUrlValue))?.[1];
  const directUrlHint = directUrlKey
    ? PLATFORM_DEFINITIONS.find((item) => item.key === directUrlKey)?.name
    : null;
  if (directUrlHint) return directUrlHint;
  if (/https?:\/\//i.test(sourceUrlValue))
    return PLATFORM_DEFINITIONS.find((item) => item.key === 'browser')?.name || null;
  const sourceContextValue = String(track?.sourceContext || '').toLowerCase();
  if (/kick(?:\.com)?|watch live on kick/.test(sourceContextValue)) return 'Kick';
  if (/twitch(?:\.tv)?/.test(sourceContextValue)) return 'Twitch';
  const value = `${track?.sourceUrl || ''} ${track?.site || ''} ${track?.sourceContext || ''}`.toLowerCase();
  const rules = [
    [/music\.yandex|yandex music|яндекс музыка/, 'Яндекс Музыка'],
    [/music\.apple|apple music/, 'Apple Music'],
    [/soundcloud(?:\.com)?|soundcloud/, 'SoundCloud'],
    [/music\.youtube|youtube music|ytmusic/, 'YouTube Music'],
    [/vkvideo|vk видео|vk video|vk\.com\/video/, 'VK Видео'],
    [/vk\.com\/(?:music|audio)|vk музыка/, 'VK Музыка'],
    [/rutube/, 'Rutube'],
    [/kinopoisk|кинопоиск/, 'Кинопоиск'],
    [/twitch(?:\.tv)?/, 'Twitch'],
    [/kick(?:\.com)?|watch live on kick/, 'Kick'],
    [/youtube\.com|youtube/, 'YouTube'],
    [/spotify|open\.spotify/, 'Spotify'],
  ];
  return rules.find(([pattern]) => pattern.test(value))?.[1] || null;
}

function canDeferBrowserClassification(track) {
  const title = normalizedMetadata(track?.title);
  return title.length >= 3 && (normalizedMetadata(track?.artist).length >= 2 || Number(track?.durationMs || 0) > 0);
}

function cancelBrowserClassification() {
  if (!pendingBrowserClassification) return;
  clearTimeout(pendingBrowserClassification.timeout);
  pendingBrowserClassification = null;
}

function externalMatchScore(title, artist, candidateTitle, candidateArtist, durationMs = 0, candidateDurationMs = 0) {
  const wantedTitle = normalizedMetadata(title);
  const foundTitle = normalizedMetadata(candidateTitle);
  if (!wantedTitle || !foundTitle) return 0;
  const titleScore = foundTitle === wantedTitle
    ? 120
    : (foundTitle.includes(wantedTitle) || wantedTitle.includes(foundTitle) ? 55 : 0);
  if (!titleScore) return 0;
  const wantedArtist = normalizedMetadata(artist);
  const foundArtist = normalizedMetadata(candidateArtist);
  if (!wantedArtist) return titleScore - 20;
  const artistTokens = wantedArtist.split(' ').filter((item) => item.length >= 3);
  const artistMatch = artistTokens.some((token) => foundArtist.includes(token));
  const durationMatch = Number(durationMs) > 0 && Number(candidateDurationMs) > 0 && Math.abs(Number(durationMs) - Number(candidateDurationMs)) <= 2500;
  return titleScore + (artistMatch ? 55 : durationMatch ? 35 : 0);
}

async function inferBrowserPlatform(track) {
  const contextHint = browserPlatformHint(track);
  // URL/selected-tab context is source evidence. Never replace it with a
  // catalog search result: the same title can exist on many providers.
  if (contextHint) return contextHint;
  if (contextHint && !['VK Видео', 'Rutube', 'Кинопоиск', 'Twitch', 'Kick', 'YouTube'].includes(contextHint)) return contextHint;
  // A title/artist search is not proof of the source: the same release can
  // exist in Yandex, YouTube Music, SoundCloud and Apple Music at once. Do
  // not relabel a browser from an unrelated catalog hit when Chromium did not
  // provide a page/window context; the bridge will retry after the active
  // browser window exposes a provider marker.
  if (!contextHint) {
    debugLog('browser.inference_skipped_no_source_context', { title: track.title, artist: track.artist });
    return null;
  }
  // A title/artist pair is not a source identity: the same release can be
  // playing in Yandex Music, YouTube Music and SoundCloud at once. Scope the
  // inference cache to the confirmed browser context and never reuse an
  // ambiguous context-free result across providers.
  const contextKey = normalizedMetadata(track.sourceContext || track.sourceUrl || '');
  const key = contextKey
    ? `${track.sessionKey || ''}\u0000${normalizedMetadata(track.title)}\u0000${normalizedMetadata(track.artist)}\u0000${Number(track.durationMs || 0)}\u0000${contextKey}`
    : null;
  const cached = key ? browserInferenceCache.get(key) : null;
  if (cached && cached.expiresAt > Date.now()) return cached.platform;
  const miss = (ttl = 15000) => {
    if (key) browserInferenceCache.set(key, { platform: null, expiresAt: Date.now() + ttl });
    return null;
  };
  if (!track.title || !track.artist) return miss();
  const query = encodeURIComponent(`${track.title} ${track.artist}`);
  const probes = [
    (async () => {
      const result = await (await networkFetch(`https://api.music.yandex.net/search?text=${query}&type=track&page=0`)).json();
      const hit = (result.result?.tracks?.results || [])
        .map((item) => ({ item, score: externalMatchScore(track.title, track.artist, item.title, (item.artists || []).map((artist) => artist.name).join(' '), track.durationMs, item.durationMs || 0) }))
        .sort((left, right) => right.score - left.score)[0];
      const yandexName = PLATFORM_DEFINITIONS.find((item) => item.key === 'yandex')?.name || 'Yandex Music';
      return hit && hit.score >= 145 ? { platform: yandexName, score: hit.score } : null;
    })(),
    (async () => {
      const result = await (await networkFetch(`https://itunes.apple.com/search?term=${query}&entity=song&limit=10`)).json();
      const hit = (result.results || [])
        .map((item) => ({ item, score: externalMatchScore(track.title, track.artist, item.trackName, item.artistName, track.durationMs, item.trackTimeMillis || 0) }))
        .sort((left, right) => right.score - left.score)[0];
      return hit && hit.score >= 145 ? { platform: 'Apple Music', score: hit.score } : null;
    })(),
    (async () => {
      const clientId = await getSoundCloudClientId();
      if (!clientId) return null;
      const result = await (await networkFetch(`https://api-v2.soundcloud.com/search/tracks?q=${query}&limit=10&client_id=${clientId}`)).json();
      const hit = (result.collection || [])
        .map((item) => ({ item, score: externalMatchScore(track.title, track.artist, item.title, `${item.publisher_metadata?.artist || ''} ${item.user?.username || ''}`, track.durationMs, item.duration || 0) }))
        .sort((left, right) => right.score - left.score)[0];
      return hit && hit.score >= 145 ? { platform: 'SoundCloud', score: hit.score } : null;
    })(),
  ];
  const results = (await Promise.allSettled(probes))
    .filter((result) => result.status === 'fulfilled' && result.value)
    .map((result) => result.value)
    .sort((left, right) => right.score - left.score);
  const contextualWinner = contextHint && results.find((result) => result.platform === contextHint)?.platform;
  const scoreGap = results.length > 1 ? results[0].score - results[1].score : Number.POSITIVE_INFINITY;
  // A common track can exist on several services. Do not guess Yandex/Apple/
  // SoundCloud solely because a public search returned the same title: a
  // wrong platform is worse than a short-lived generic browser status.
  const winner = contextualWinner || (results[0] && results[0].score >= 145 && scoreGap >= 20 ? results[0].platform : null);
  if (key) browserInferenceCache.set(key, { platform: winner, expiresAt: Date.now() + (winner ? 10 * 60_000 : 30_000) });
  if (winner) debugLog('browser.platform_inferred', { title: track.title, artist: track.artist, platform: winner, score: results[0].score });
  else debugLog('browser.platform_unresolved', { title: track.title, artist: track.artist });
  return winner;
}

async function inferBrowserVideoPlatform(track) {
  const contextual = browserPlatformHint(track);
  if (contextual && ['VK Видео', 'Rutube', 'Кинопоиск', 'Twitch', 'Kick', 'YouTube'].includes(contextual)) return contextual;
  const value = `${track?.title || ''} ${track?.artist || ''}`.toLowerCase();
  const titleRules = [
    [/\bwatch live on kick\b|\bstream\s*-\s*watch\b.*\bkick\b/, 'Kick'],
    [/\bkick\.com\b/, 'Kick'],
    [/\btwitch(?:\.tv)?\b|\bstream\s*-\s*watch\b.*\btwitch\b/, 'Twitch'],
    [/\brutube(?:\.ru)?\b|\brutube\b/, 'Rutube'],
    [/\bvkvideo(?:\.ru)?\b|\bvk видео\b|\bvk video\b/, 'VK Видео'],
    [/\bкинопоиск\b|\bkinopoisk(?:\.ru)?\b/, 'Кинопоиск'],
    [/\byoutube\.com\b|\byoutube\b/, 'YouTube'],
  ];
  return titleRules.find(([pattern]) => pattern.test(value))?.[1] || null;
}

function startBrowserClassification(track, trackKey) {
  if (!canDeferBrowserClassification(track)) return false;
  if (pendingBrowserClassification?.key === trackKey) return true;
  cancelBrowserClassification();
  const state = { key: trackKey, timeout: null, released: false };
  pendingBrowserClassification = state;
  const finish = async (platform, reason) => {
    if (pendingBrowserClassification !== state || state.released) return;
    state.released = true;
    clearTimeout(state.timeout);
    pendingBrowserClassification = null;
    if (!currentTrack || metadataTrackKey(currentTrack) !== trackKey) return;
    if (platform && currentTrack.platform === PLATFORM_DEFINITIONS.find((item) => item.key === 'browser')?.name) {
      const inferredTracks = currentTracks.map((item) => sameSessionItem(item, currentTrack) ? { ...item, platform } : item);
      debugLog('browser.platform_upgrade', { title: currentTrack.title, from: currentTrack.platform, to: platform, reason });
      // This is an explicit reclassification of the same browser session,
      // not a new uncorrelated browser candidate. Keep it out of the generic
      // source-hold guard below or the upgrade would immediately be rejected.
      await handleTrack({ ...currentTrack, platform, allTracks: inferredTracks, providerUpgrade: true });
      return;
    }
    if (!platform && currentTrack.platform === PLATFORM_DEFINITIONS.find((item) => item.key === 'browser')?.name) {
      debugLog('browser.classification_timeout', { title: currentTrack.title, waitMs: 1400 });
      await handleTrack({ ...currentTrack, allTracks: currentTracks });
    }
  };
  state.timeout = setTimeout(() => finish(null, 'timeout').catch((error) => debugLog('browser.classification_error', { error: String(error) })), 1400);
  Promise.allSettled([inferBrowserPlatform(track), inferBrowserVideoPlatform(track)])
    .then((results) => {
      const platforms = results
        .filter((result) => result.status === 'fulfilled' && result.value)
        .map((result) => result.value);
      const contextual = browserPlatformHint(track);
      return finish(contextual || platforms[0] || null, contextual ? 'source_context' : (platforms[0] ? 'provider' : 'unresolved'));
    })
    .catch((error) => debugLog('browser.classification_error', { title: track.title, error: String(error) }));
  debugLog('browser.classification_deferred', { title: track.title, artist: track.artist, waitMs: 1400 });
  return true;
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
  if (track?.sourceUrl && isLivePlatform(track.platform) && !isPlatformSourceUrl(track.platform, track.sourceUrl)) {
    debugLog('metadata.live_source_url_mismatch', {
      platform: track.platform,
      title: track.title,
      sourceUrl: track.sourceUrl,
    });
    return null;
  }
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
  const kickChannel = track.platform === 'Kick'
    ? String(track.title || '').match(/^(.+?)\s+Stream\s+-\s+Watch Live on Kick$/i)?.[1]?.trim()
    : null;
  const twitchChannel = track.platform === 'Twitch' && track.artist && !/неизвест/i.test(track.artist)
    ? String(track.artist).trim()
    : null;
  const directPlatformUrl = kickChannel
    ? `https://kick.com/${encodeURIComponent(kickChannel)}`
    : twitchChannel
      ? `https://www.twitch.tv/${encodeURIComponent(twitchChannel)}`
      : null;
  const searchUrl = sourceUrl || directPlatformUrl || targets[track.platform];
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
      'VK Видео': ['vkvideo.ru', 'vk.com'],
      Rutube: ['rutube.ru'],
      'Кинопоиск': ['kinopoisk.ru'],
      Twitch: ['twitch.tv'],
      Kick: ['kick.com'],
      SoundCloud: ['soundcloud.com'],
      YouTube: ['youtube.com', 'youtu.be'],
      'YouTube Music': ['music.youtube.com'],
      Spotify: ['open.spotify.com', 'spotify.com'],
      'Яндекс Музыка': ['music.yandex.ru', 'music.yandex.com'],
      'Apple Music': ['music.apple.com'],
      'VK Музыка': ['vk.com'],
      'Amazon Music': ['music.amazon.com', 'amazonmusic.com'],
      Deezer: ['deezer.com'],
      Tidal: ['tidal.com'],
      'Сбер Звук': ['zvuk.com'],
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

function imageFingerprint(buffer) {
  try {
    const image = nativeImage.createFromBuffer(buffer);
    if (image.isEmpty()) return null;
    const resized = image.resize({ width: 24, height: 24, quality: 'good' });
    const bitmap = resized.toBitmap();
    if (!bitmap || bitmap.length < 24 * 24 * 4) return null;
    const values = [];
    let mean = [0, 0, 0];
    for (let index = 0; index < 24 * 24; index += 1) {
      const offset = index * 4;
      const alpha = bitmap[offset + 3] / 255;
      const pixel = [bitmap[offset + 2] * alpha, bitmap[offset + 1] * alpha, bitmap[offset] * alpha];
      values.push(pixel);
      mean = mean.map((item, channel) => item + pixel[channel]);
    }
    mean = mean.map((item) => item / values.length);
    const spread = [0, 0, 0];
    for (const pixel of values) for (let channel = 0; channel < 3; channel += 1) spread[channel] += (pixel[channel] - mean[channel]) ** 2;
    return { values, mean, spread: spread.map((item) => Math.sqrt(item / values.length) || 1) };
  } catch { return null; }
}

function imageFingerprintDistance(left, right) {
  if (!left || !right || left.values.length !== right.values.length) return Number.POSITIVE_INFINITY;
  let distance = 0;
  for (let index = 0; index < left.values.length; index += 1) {
    for (let channel = 0; channel < 3; channel += 1) {
      const a = (left.values[index][channel] - left.mean[channel]) / left.spread[channel];
      const b = (right.values[index][channel] - right.mean[channel]) / right.spread[channel];
      distance += Math.min(4, Math.abs(a - b));
    }
  }
  return distance / (left.values.length * 3);
}

async function downloadImageFingerprint(url) {
  try {
    const response = await networkFetch(url, { headers: { 'User-Agent': `Actify/${app.getVersion()}` } });
    const contentType = String(response.headers.get('content-type') || '').toLowerCase();
    const bytes = Buffer.from(await response.arrayBuffer());
    if (bytes.length < 256 || bytes.length > 8 * 1024 * 1024 || (contentType && !contentType.startsWith('image/'))) return null;
    const fingerprint = imageFingerprint(bytes);
    return fingerprint ? { url, fingerprint } : null;
  } catch { return null; }
}

async function resolveImageSearchArt(track) {
  try {
    const cacheKey = [
      track.platform,
      normalizedMetadata(track.title),
      normalizedMetadata(track.artist),
      normalizedMetadata(track.album),
      track.sourceUrl || '',
      normalizedMetadata(track.sourceContext),
    ].join('\u0000');
    const cached = imageSearchCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) return cached.url;
    const query = encodeURIComponent(`${track.title} ${track.artist || ''} ${track.platform}`);
    const html = await (await networkFetch(`https://www.bing.com/images/search?q=${query}`, { headers: { 'User-Agent': `Actify/${app.getVersion()}` } })).text();
    const matches = [...html.matchAll(/"murl":"(https?:\/\/[^"\\]+)"/gi)]
      .map((match) => decodeURIComponent(match[1].replace(/\\\//g, '/')))
      .filter((url) => /^https?:\/\//i.test(url));
    const candidates = [...new Set(matches)].slice(0, 16);
    if (candidates.length === 0) return null;
    const localPath = path.join(artDirectory, 'current-art.jpg');
    const localFingerprint = fs.existsSync(localPath) ? imageFingerprint(fs.readFileSync(localPath)) : null;
    let selected = candidates[0];
    if (localFingerprint) {
      const downloaded = (await Promise.all(candidates.slice(0, 8).map(downloadImageFingerprint))).filter(Boolean);
      downloaded.sort((left, right) => imageFingerprintDistance(localFingerprint, left.fingerprint) - imageFingerprintDistance(localFingerprint, right.fingerprint));
      if (downloaded[0]) {
        selected = downloaded[0].url;
        debugLog('metadata.image_match', { platform: track.platform, title: track.title, candidates: downloaded.length, distance: Number(imageFingerprintDistance(localFingerprint, downloaded[0].fingerprint).toFixed(3)) });
      }
    }
    imageSearchCache.set(cacheKey, { url: selected, expiresAt: Date.now() + 6 * 60 * 60_000 });
    return selected;
  } catch (error) {
    debugLog('metadata.image_search_error', { platform: track.platform, title: track.title, error: String(error) });
    return null;
  }
}

async function validateRemoteArtwork(url) {
  if (!/^https?:\/\//i.test(String(url || ''))) return false;
  try {
    const parsed = new URL(url);
    if (['localhost', '127.0.0.1', '::1'].includes(parsed.hostname)) return false;
  } catch { return false; }
  const key = String(url);
  const cached = artworkValidationCache.get(key);
  if (cached && cached.expiresAt > Date.now()) return cached.valid;
  let valid = false;
  try {
    let response = await net.fetch(url, {
      method: 'HEAD',
      headers: { 'User-Agent': `Actify/${app.getVersion()}`, Accept: 'image/*' },
    });
    let contentType = String(response.headers.get('content-type') || '').toLowerCase();
    if (!response.ok || (!contentType.startsWith('image/') && contentType !== '')) {
      response = await net.fetch(url, {
        headers: {
          'User-Agent': `Actify/${app.getVersion()}`,
          Accept: 'image/*',
          Range: 'bytes=0-65535',
        },
      });
      contentType = String(response.headers.get('content-type') || '').toLowerCase();
    }
    valid = response.ok && (contentType.startsWith('image/') || /\.(?:png|jpe?g|webp|gif)(?:\?|$)/i.test(url));
  } catch (error) {
    debugLog('metadata.art_validation_error', { url, error: String(error) });
  }
  artworkValidationCache.set(key, { valid, expiresAt: Date.now() + (valid ? 15 * 60_000 : 30_000) });
  return valid;
}

async function resolveCrossProviderMusicMetadata(track) {
  if (!track?.title || !track?.artist || isVideoPlatform(track.platform) || isDevelopmentPlatform(track.platform)) return null;
  const query = encodeURIComponent(`${track.title} ${track.artist}`);
  const probes = [
    (async () => {
      const result = await (await networkFetch(`https://itunes.apple.com/search?term=${query}&entity=song&limit=10`)).json();
      return (result.results || []).map((item) => ({
        score: externalMatchScore(track.title, track.artist, item.trackName, item.artistName, track.durationMs, item.trackTimeMillis || 0),
        artist: item.artistName,
        album: item.collectionName,
        art: item.artworkUrl100 ? normalizeAppleArtworkUrl(item.artworkUrl100) : null,
        url: item.collectionViewUrl || item.trackViewUrl || null,
      }));
    })(),
    (async () => {
      const result = await (await networkFetch(`https://api.music.yandex.net/search?text=${query}&type=track&page=0`)).json();
      return (result.result?.tracks?.results || []).map((item) => {
        const album = item.albums?.[0];
        return {
          score: externalMatchScore(track.title, track.artist, item.title, (item.artists || []).map((artist) => artist.name).join(' '), track.durationMs, item.durationMs || 0),
          artist: (item.artists || []).map((artist) => artist.name).join(', '),
          album: album?.title || null,
          art: item.coverUri ? `https://${item.coverUri.replace('%%', '600x600')}` : null,
          url: album?.id ? `https://music.yandex.ru/album/${album.id}` : null,
        };
      });
    })(),
  ];
  const candidates = (await Promise.allSettled(probes))
    .filter((result) => result.status === 'fulfilled')
    .flatMap((result) => result.value)
    .sort((left, right) => right.score - left.score);
  const best = candidates[0];
  return best && best.score >= 145 ? best : null;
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
        const snapshot = JSON.parse(line);
        const track = snapshot && Array.isArray(snapshot.tracks)
          ? { ...snapshot, allTracks: snapshot.tracks }
          : snapshot;
        debugLog('bridge.track', track ? {
          title: track.title,
          artist: track.artist,
          platform: track.platform,
          source: track.source,
          sourceContext: track.sourceContext || null,
          browserWindowCount: track.browserWindowCount || 0,
          browserWindows: track.browserWindows || null,
          candidateDiagnostics: track.candidateDiagnostics || null,
          sourceUrl: track.sourceUrl || null,
          site: track.site || null,
          positionMs: track.positionMs,
          durationMs: track.durationMs,
          activeSessions: Array.isArray(track.allTracks) ? track.allTracks.length : 1,
        } : { empty: true });
        handleTrack(track);
      } catch (error) { debugLog('bridge.parse_error', { error: String(error) }); }
    }
  });
  mediaBridge.on('error', () => { mediaBridge = null; });
}

function resolvedMetadataKey(track) {
  return [
    track?.sessionKey || '',
    track?.platform || '',
    normalizedMetadata(track?.title || ''),
    normalizedMetadata(track?.artist || ''),
    normalizedMetadata(track?.album || ''),
    track?.sourceUrl || '',
    normalizedMetadata(track?.sourceContext || ''),
  ].join('\u0000');
}

async function resolveTrackInfoUncached(track) {
  const query = encodeURIComponent(`${track.title} ${track.artist}`);
  const browserName = PLATFORM_DEFINITIONS.find((item) => item.key === 'browser')?.name;
  const sourceUrlMatchesPlatform = isPlatformSourceUrl(track.platform, track.sourceUrl);
  const info = { url: null, art: null, album: null };
  if (track.sourceUrl && (track.platform === browserName || sourceUrlMatchesPlatform)) info.url = track.sourceUrl;
  else if (track.sourceUrl) debugLog('metadata.source_url_rejected', { platform: track.platform, title: track.title, sourceUrl: track.sourceUrl });
  if (isDevelopmentPlatform(track.platform)) {
    info.art = DEVELOPMENT_ICON_URLS[track.platform] || null;
    return info;
  }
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
        if (info.art) return info;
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
        if (info.art) return info;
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
        if (info.art) return info;
      }
    }
    if (track.platform === 'SoundCloud') {
      const page = await resolveSoundCloudPageMetadata(track);
      if (page) {
        info.art = page.art || info.art;
        info.url = page.url || info.url;
        if (page.album) info.album = page.album;
        if (page.artist) info.artist = page.artist;
        if (info.art) return info;
      }
      const clientId = await getSoundCloudClientId();
      if (clientId) {
        const titleQuery = encodeURIComponent(track.title);
        const result = await (await networkFetch(`https://api-v2.soundcloud.com/search/tracks?q=${titleQuery}&limit=10&client_id=${clientId}`)).json();
        const wantedTitle = normalizedMetadata(track.title);
        const wantedArtist = normalizedMetadata(track.artist);
        const hits = result.collection || [];
        const hit = hits
          .map((item) => {
            const title = normalizedMetadata(item.title);
            const artists = normalizedMetadata(`${item.publisher_metadata?.artist || ''} ${item.user?.username || ''}`);
            let score = title === wantedTitle ? 100 : title.includes(wantedTitle) || wantedTitle.includes(title) ? 50 : 0;
            if (wantedArtist && artists.includes(wantedArtist)) score += 20;
            return { item, score };
          })
          .sort((left, right) => right.score - left.score)[0]?.item;
        if (hit?.publisher_metadata?.album_title || hit?.display_name) info.album = hit.publisher_metadata?.album_title || hit.display_name;
        if (hit?.artwork_url) info.art = hit.artwork_url.replace('-large', '-t500x500');
        if (hit?.publisher_metadata?.artist || hit?.user?.username) info.artist = hit.publisher_metadata?.artist || hit.user.username;
        if (hit?.permalink_url) {
          info.url = hit.permalink_url;
          if (info.art) return info;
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
  if (!info.art) {
    try {
      const universal = await resolveCrossProviderMusicMetadata(track);
      if (universal) Object.assign(info, universal);
    } catch (error) { debugLog('metadata.cross_provider_error', { platform: track.platform, title: track.title, error: String(error) }); }
  }
  if (!info.art) info.art = await resolveImageSearchArt(track);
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

async function resolveTrackInfo(track) {
  const key = resolvedMetadataKey(track);
  const cached = resolvedMetadataCache.get(key);
  if (cached && cached.expiresAt > Date.now()) return { ...cached.value };
  const value = await resolveTrackInfoUncached(track);
  if (value?.art && !(await validateRemoteArtwork(value.art))) {
    debugLog('metadata.art_rejected_for_discord', { title: track.title, platform: track.platform, art: value.art });
    value.art = null;
  }
  if (!value?.art) {
    const fallbackArt = await resolveImageSearchArt(track);
    if (fallbackArt && await validateRemoteArtwork(fallbackArt)) {
      value.art = fallbackArt;
      debugLog('metadata.art_fallback_accepted', { title: track.title, platform: track.platform, art: fallbackArt });
    }
  }
  // Successful provider data is stable for the duration of a track. Keep a
  // short negative cache so parallel publishers do not hammer APIs, while
  // still allowing artwork to appear quickly after a transient failure.
  const hasConfirmedMetadata = Boolean(value?.art || value?.url || value?.album || value?.artist);
  resolvedMetadataCache.set(key, {
    value: { ...value },
    expiresAt: Date.now() + (hasConfirmedMetadata ? 5 * 60_000 : 1500),
  });
  return value;
}

function resolveAndApplyTrackMetadata(track, trackKey, attempt = 0) {
  return resolveTrackInfo(track).then((resolved) => {
    // Artist strings from browser media sessions are frequently incomplete
    // (SoundCloud can briefly report the uploader). They must not invalidate
    // a metadata response for the very same track.
    const actualKey = currentTrack && metadataTrackKey(currentTrack);
    if (actualKey !== trackKey) return;
    currentTrack = {
      ...currentTrack,
      artist: resolved.artist || currentTrack.artist,
      album: currentTrack.album || resolved.album || undefined,
      art: trackArtUrl(track) || resolved.art || samePlatformArt(track) || undefined,
      discordArt: resolved.art || currentTrack.discordArt || undefined,
      url: resolved.url || currentTrack.url,
    };
    debugLog('metadata.resolved', { title: track.title, platform: track.platform, attempt, publicArt: Boolean(resolved.art), url: Boolean(resolved.url) });
    mainWindow?.webContents.send('track:update', currentTrack);
    const classificationPending = pendingBrowserClassification?.key === trackKey && !pendingBrowserClassification.released;
    if (!classificationPending && rpcClient && (currentTrack.durationMs > 0 || isLivePlatform(currentTrack.platform) || isDevelopmentPlatform(currentTrack.platform)) && platformEnabled(currentTrack.platform)) {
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
      // GSMTC can briefly drop a browser session when its window is
      // minimized, backgrounded, or a tab changes media metadata. Keep the
      // last confirmed item long enough for the next snapshot to restore the
      // same session instead of flashing a generic browser/empty activity.
      missingTrackTimer = setTimeout(() => {
        missingTrackTimer = null;
        currentTrack = null;
        handleTrack(null).catch(() => {});
      }, 30000);
      debugLog('bridge.empty_grace_period', { title: currentTrack.title, platform: currentTrack.platform });
      return;
    }
    clearTimeout(pausedClearTimer);
    pausedClearTimer = null;
    clearTimeout(presenceRetryTimer);
    presenceRetryTimer = null;
    presenceRetryAttempt = 0;
    currentTrack = null;
    currentTracks = [];
    lastConfirmedBrowserAt = 0;
    cancelBrowserClassification();
    mainWindow?.webContents.send('track:update', null);
    lastPresenceAt = 0;
    lastPresenceTrackKey = '';
    lastPresenceSignature = '';
    lastObservedPositionMs = null;
    lastObservedPositionAt = 0;
    if (rpcClient) await rpcClient.clearActivity().catch(() => {});
    for (const clientId of [...parallelRpcClients.keys()]) await clearParallelRpcClient(clientId);
    return;
  }
  if (missingTrackTimer) {
    clearTimeout(missingTrackTimer);
    missingTrackTimer = null;
  }
  track = choosePrimaryObservedTrack(track);
  const browserPlatformName = PLATFORM_DEFINITIONS.find((item) => item.key === 'browser')?.name;
  const observedTracks = Array.isArray(track.allTracks) && track.allTracks.length > 0
    ? track.allTracks
    : [track];
  const observedDesktopTracks = observedTracks.filter((item) => !isBrowserTrack(item));
  if (currentTrack && isBrowserTrack(currentTrack)) {
    // Chromium/Firefox can expose delayed records for several tabs through a
    // shared GSMTC source. Only the record correlated with the selected
    // session/page is allowed to inherit the confirmed provider label. An
    // unrelated browser record is not a second activity and must not inherit
    // Twitch, Kick, Yandex, SoundCloud, or any other provider by position.
    const correlatedBrowserTrack = observedTracks
      .filter((item) => isBrowserTrack(item))
      .find((item) => item.providerUpgrade || sameBrowserSource(currentTrack, item));
    const selectedBrowserTrack = correlatedBrowserTrack
      ? (currentTrack.platform !== browserPlatformName && !correlatedBrowserTrack.providerUpgrade
        ? {
          ...correlatedBrowserTrack,
          platform: currentTrack.platform,
          sourceContext: correlatedBrowserTrack.sourceContext || currentTrack.sourceContext,
          sourceUrl: correlatedBrowserTrack.sourceUrl || currentTrack.sourceUrl,
          url: currentTrack.url || correlatedBrowserTrack.url,
          discordArt: currentTrack.discordArt || correlatedBrowserTrack.discordArt,
        }
        : correlatedBrowserTrack)
      : currentTrack;
    currentTracks = [...observedDesktopTracks, selectedBrowserTrack];
  } else {
    currentTracks = observedTracks;
  }
  if (!isSupportedPlatform(track.platform)) {
    debugLog('track.ignored_unsupported_source', { title: track.title, platform: track.platform, source: track.source });
    await handleTrack(null);
    return;
  }
  // A title is not a session identity: the same track can be open in two
  // browser windows or on two providers at once. Keep position/artwork
  // updates inside the same GSMTC session only, otherwise metadata from one
  // window can overwrite another window's activity.
  const sameTrack = currentTrack && currentTrack.platform === track.platform && sameSessionItem(currentTrack, track);
  const browserName = browserPlatformName;
  const classificationKey = metadataTrackKey(track);
  const browserSource = (value) => /chrome|edge|firefox|opera|brave|vivaldi|yandex/i.test(String(value || ''));
  const selectedBrowserPage = currentTrack && (currentTrack.sourceUrl || currentTrack.sourceContext || '');
  const incomingBrowserPage = track && (track.sourceUrl || track.sourceContext || '');
  const sameSelectedBrowserPage = currentTrack && track &&
    currentTrack.platform === track.platform &&
    (selectedBrowserPage && incomingBrowserPage
      ? sameSourcePage(selectedBrowserPage, incomingBrowserPage)
      : sameMediaItem(currentTrack, track));
  const browserSelectionHold = currentTrack &&
    isBrowserTrack(currentTrack) &&
    currentTrack.platform !== browserName &&
    isBrowserTrack(track) &&
    !track.providerUpgrade &&
    !track.foreground &&
    !sameSelectedBrowserPage;
  if (browserSelectionHold) {
    // Chromium exposes several tabs through one aggregate GSMTC session.
    // A background tab can therefore arrive as a different provider even
    // though the user still has the previously selected browser source.
    // Only an explicitly foreground browser update may switch it.
    const sameMedia = sameMediaItem(currentTrack, track);
    if (sameMedia) {
      currentTrack = {
        ...currentTrack,
        positionMs: track.positionMs,
        durationMs: track.durationMs,
        paused: Boolean(track.paused),
        sourceUrl: track.sourceUrl || currentTrack.sourceUrl,
        sourceContext: currentTrack.sourceContext,
        art: trackArtUrl(track) || currentTrack.art || undefined,
      };
    }
    debugLog('track.browser_selection_held', {
      currentTitle: currentTrack.title,
      incomingTitle: track.title,
      currentPlatform: currentTrack.platform,
      incomingPlatform: track.platform,
      foreground: Boolean(track.foreground),
    });
    currentTracks = [currentTrack];
    mainWindow?.webContents.send('track:update', currentTrack);
    scheduleParallelPublish();
    return;
  }
  const browserFallbackReplacement = !track.providerUpgrade && currentTrack && track.platform === browserName &&
    currentTrack.platform !== browserName && browserSource(currentTrack.source) && browserSource(track.source) &&
    !track.sourceContext && !track.foreground &&
    !sameMediaItem(currentTrack, track) &&
    Date.now() - lastConfirmedBrowserAt < 30_000;
  if (browserFallbackReplacement) {
    // A browser session can briefly expose a different generic media item
    // while its real provider metadata is unavailable. Do not let that
    // transient fallback erase a recently confirmed Yandex/YouTube Music/
    // SoundCloud activity; wait for provider evidence or session expiry.
    debugLog('track.generic_browser_replacement_held', {
      previousTitle: currentTrack.title,
      incomingTitle: track.title,
      previousPlatform: currentTrack.platform,
      holdMs: Math.max(0, 30_000 - (Date.now() - lastConfirmedBrowserAt)),
    });
    // Do not pass the unverified generic item to the parallel publisher,
    // otherwise Discord could show a second Browser activity beside the
    // confirmed provider we are deliberately keeping.
    currentTracks = [currentTrack];
    mainWindow?.webContents.send('track:update', currentTrack);
    scheduleParallelPublish();
    return;
  }
  const isBrowserDowngrade = currentTrack && track.platform === browserName && currentTrack.platform !== browserName &&
    browserSource(currentTrack.source) && browserSource(track.source) &&
    sameMediaItem(currentTrack, track) &&
    (!track.sourceUrl || !currentTrack.sourceUrl || sameSourcePage(currentTrack.sourceUrl, track.sourceUrl));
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
      sourceContext: currentTrack.sourceContext,
      art: trackArtUrl(track) || currentTrack.art || undefined,
    };
    debugLog('track.browser_downgrade_ignored', { title: track.title, platform: currentTrack.platform });
  } else if (sameTrack) {
    const previousSourceContext = currentTrack.sourceContext;
    currentTrack = {
      ...currentTrack,
      positionMs: track.positionMs,
      durationMs: track.durationMs,
      paused: Boolean(track.paused),
      site: track.site || currentTrack.site,
      sourceUrl: track.sourceUrl || currentTrack.sourceUrl,
      sourceContext: track.sourceContext || currentTrack.sourceContext,
      sessionKey: track.sessionKey || currentTrack.sessionKey,
      source: track.source || currentTrack.source,
      album: track.album || currentTrack.album,
      art: trackArtUrl(track) || samePlatformArt(track) || undefined,
    };
    // UI Automation may expose the URL/title one polling cycle later. Once
    // it appears, re-run provider classification for this same media session
    // instead of keeping the earlier generic Browser result forever.
    if (currentTrack.platform === browserName &&
        currentTrack.sourceContext && currentTrack.sourceContext !== previousSourceContext)
      startBrowserClassification(currentTrack, metadataTrackKey(currentTrack));
  } else {
    if (currentTrack && isBrowserTrack(currentTrack) && isBrowserTrack(track) && !sameTrack) {
      // Browser GSMTC is one aggregate source. Never leave a previous
      // provider's parallel RPC card alive while switching the selected tab
      // from Twitch to Kick (or Yandex/SoundCloud and back).
      for (const clientId of [...parallelRpcClients.keys()]) await clearParallelRpcClient(clientId);
      debugLog('discord.browser_parallel_reset', {
        previousPlatform: currentTrack.platform,
        nextPlatform: track.platform,
        previousTitle: currentTrack.title,
        nextTitle: track.title,
      });
    }
    if (track.platform !== browserName) cancelBrowserClassification();
    currentTrack = {
      ...track,
      paused: Boolean(track.paused),
      album: track.album || undefined,
      art: trackArtUrl(track) || undefined,
      discordArt: undefined,
      url: undefined,
      sourceUrl: track.sourceUrl || undefined,
    };
    currentTrackDetectedAt = Date.now();
    if (browserSource(currentTrack.source) && currentTrack.platform !== browserName)
      lastConfirmedBrowserAt = Date.now();
    clearTimeout(presenceRetryTimer);
    presenceRetryTimer = null;
    presenceRetryAttempt = 0;
    lastPresenceSignature = '';
    const trackKey = metadataTrackKey(track);
    debugLog('track.changed', { title: track.title, artist: track.artist, platform: track.platform });
    resolveAndApplyTrackMetadata(track, trackKey);
    if (currentTrack.platform === browserName) startBrowserClassification(track, classificationKey);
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
  const classificationPending = currentTrack.platform === browserName &&
    pendingBrowserClassification?.key === metadataTrackKey(currentTrack) && !pendingBrowserClassification.released;
  if (classificationPending) {
    // Do not publish a generic Browser activity while provider correlation is
    // still in flight. The UI may show the provisional session, but Discord
    // receives only the resolved provider or the browser fallback after the
    // short timeout.
    debugLog('discord.publish_deferred_for_classification', { title: currentTrack.title, platform: currentTrack.platform });
    return;
  }
  if (!platformEnabled(currentTrack.platform) || trackIsHidden(currentTrack)) {
    if (rpcClient) await rpcClient.clearActivity().catch(() => {});
    debugLog('discord.cleared_by_filter', { title: currentTrack.title, platform: currentTrack.platform, hidden: trackIsHidden(currentTrack) });
    scheduleParallelPublish();
    return;
  }
  if (currentTrack.paused && !shouldShowPausedTrack()) {
    lastPresenceSignature = '';
    if (rpcClient) await rpcClient.clearActivity().catch(() => {});
    debugLog('discord.cleared_paused_by_preference', { title: currentTrack.title, platform: currentTrack.platform });
    scheduleParallelPublish();
    return;
  }
  const desiredClientId = discordClientIdFor(currentTrack.platform);
  if (!rpcClient || activeDiscordClientId !== desiredClientId) await connectDiscord(desiredClientId).catch(() => {});
  if (rpcClient && (currentTrack.durationMs > 0 || isLivePlatform(currentTrack.platform) || isDevelopmentPlatform(currentTrack.platform))) await setPresence(null, currentTrack).catch(() => {});
  scheduleParallelPublish();
}

function sameSourcePage(left, right) {
  if (!left || !right) return false;
  try {
    const extract = (value) => {
      const text = String(value);
      const match = text.match(/https?:\/\/[^\s)\]}"']+/i);
      return new URL(match ? match[0] : text);
    };
    const leftUrl = extract(left);
    const rightUrl = extract(right);
    return leftUrl.hostname.toLowerCase() === rightUrl.hostname.toLowerCase() && leftUrl.pathname === rightUrl.pathname;
  }
  catch { return false; }
}

function normalizedMediaTitle(value) {
  return String(value || '').toLocaleLowerCase('ru-RU').replace(/\s+/g, ' ').trim();
}

function sameMediaItem(left, right) {
  if (!left || !right || normalizedMediaTitle(left.title) !== normalizedMediaTitle(right.title)) return false;
  const leftDuration = Number(left.durationMs || 0);
  const rightDuration = Number(right.durationMs || 0);
  return !leftDuration || !rightDuration || Math.abs(leftDuration - rightDuration) < 2500;
}

function sameSessionItem(left, right) {
  if (!left || !right) return false;
  if (left.sessionKey && right.sessionKey) return left.sessionKey === right.sessionKey;
  return String(left.source || '') === String(right.source || '') && sameMediaItem(left, right);
}

function sameBrowserSource(left, right) {
  if (!left || !right || !isBrowserTrack(left) || !isBrowserTrack(right)) return false;
  const leftPage = left.sourceUrl || left.sourceContext || '';
  const rightPage = right.sourceUrl || right.sourceContext || '';
  // A Chromium aggregate may reuse the same session key for two tabs when
  // their media metadata is identical. Page identity is stronger evidence;
  // otherwise Twitch and Kick can inherit one another's artwork/title.
  const hasLeftUrl = /https?:\/\//i.test(String(leftPage));
  const hasRightUrl = /https?:\/\//i.test(String(rightPage));
  if (hasLeftUrl || hasRightUrl) return hasLeftUrl && hasRightUrl && sameSourcePage(leftPage, rightPage);
  if (left.sessionKey && right.sessionKey) return left.sessionKey === right.sessionKey;
  return sameMediaItem(left, right);
}

function isBrowserTrack(track) {
  const browserName = PLATFORM_DEFINITIONS.find((item) => item.key === 'browser')?.name;
  return Boolean(track?.source && /chrome|edge|firefox|opera|brave|vivaldi|yandex/i.test(String(track.source))) ||
    track?.platform === browserName || Boolean(track?.sourceGroup?.startsWith?.('browser:'));
}

function sourceGroupForTrack(track) {
  if (!track) return '';
  // Windows exposes Chromium media as one aggregate GSMTC source. Provider
  // inference is a label for that source, not a second session identity.
  // Keeping one stable browser group prevents an unrelated desktop-player
  // update from replacing the selected browser activity.
  if (isBrowserTrack(track)) return 'browser';
  return String(track.sourceGroup || track.source || track.platform || '');
}

function choosePrimaryObservedTrack(snapshot) {
  const candidates = Array.isArray(snapshot?.allTracks) && snapshot.allTracks.length > 0
    ? snapshot.allTracks
    : [snapshot];
  if (!currentTrack || snapshot?.providerUpgrade || (candidates.length < 2 && sourceGroupForTrack(snapshot) === sourceGroupForTrack(currentTrack))) return snapshot;

  const currentGroup = sourceGroupForTrack(currentTrack);
  const sameGroup = candidates.find((candidate) => sourceGroupForTrack(candidate) === currentGroup);
  if (sameGroup && !(isBrowserTrack(currentTrack) && isBrowserTrack(sameGroup) && !sameBrowserSource(currentTrack, sameGroup)))
    return { ...sameGroup, allTracks: candidates };

  // If the current browser source is still selected, an uncorrelated GSMTC
  // update is usually another background tab in the same Chromium aggregate.
  // Keep the confirmed activity until a foreground URL/title correlation
  // arrives. Independent desktop apps are allowed to switch.
  if (isBrowserTrack(currentTrack) && isBrowserTrack(snapshot) && !snapshot.foreground && !snapshot.sourceContext) {
    const sameMedia = sameMediaItem(currentTrack, snapshot);
    debugLog('track.browser_source_hold', {
      currentTitle: currentTrack.title,
      incomingTitle: snapshot.title,
      currentPlatform: currentTrack.platform,
      incomingPlatform: snapshot.platform,
    });
    return {
      ...currentTrack,
      ...(sameMedia ? { positionMs: snapshot.positionMs, durationMs: snapshot.durationMs, paused: Boolean(snapshot.paused) } : {}),
      allTracks: currentTracks.length > 0 ? currentTracks : [currentTrack],
    };
  }
  return snapshot;
}

let parallelPublishTimer = null;
let parallelPublishSerial = Promise.resolve();
let parallelPublishGeneration = 0;

async function connectParallelRpcClient(clientId) {
  const existing = parallelRpcClients.get(clientId);
  if (existing?.client) return existing.client;
  const DiscordRPC = require('discord-rpc');
  const record = { client: new DiscordRPC.Client({ transport: 'ipc' }), signature: '' };
  record.client.on('error', () => {
    if (parallelRpcClients.get(clientId) === record) parallelRpcClients.delete(clientId);
  });
  record.client.on('disconnected', () => {
    if (parallelRpcClients.get(clientId) === record) parallelRpcClients.delete(clientId);
  });
  await record.client.login({ clientId });
  parallelRpcClients.set(clientId, record);
  debugLog('discord.parallel_connected', { clientId });
  return record.client;
}

async function clearParallelRpcClient(clientId) {
  const record = parallelRpcClients.get(clientId);
  if (!record) return;
  parallelRpcClients.delete(clientId);
  await record.client.clearActivity().catch(() => {});
  await record.client.destroy().catch(() => {});
  debugLog('discord.parallel_cleared', { clientId });
}

function scheduleParallelPublish() {
  clearTimeout(parallelPublishTimer);
  parallelPublishTimer = setTimeout(() => {
    parallelPublishTimer = null;
    const snapshot = currentTracks.slice();
    const generation = ++parallelPublishGeneration;
    parallelPublishSerial = parallelPublishSerial
      .then(() => publishParallelActivities(snapshot, generation))
      .catch((error) => debugLog('discord.parallel_error', { error: String(error) }));
  }, 120);
}

async function publishParallelActivities(tracks, generation = parallelPublishGeneration) {
  if (generation !== parallelPublishGeneration) return;
  if (!rpcClient || !Array.isArray(tracks) || tracks.length < 2) {
    for (const clientId of [...parallelRpcClients.keys()]) await clearParallelRpcClient(clientId);
    return;
  }
  const selectedClientId = discordClientIdFor(currentTrack?.platform);
  const currentIsBrowser = isBrowserTrack(currentTrack);
  const desired = new Map();
  for (const track of tracks) {
    // One Chromium/Firefox aggregate is one logical browser source. Even if
    // a delayed snapshot still contains an older provider label, it must not
    // become a second Discord activity beside the currently selected browser
    // provider. Standalone desktop apps remain eligible for parallel RPC.
    if (currentIsBrowser && isBrowserTrack(track)) continue;
    if (!track?.platform || track.platform === currentTrack?.platform || (currentTrack && sameSessionItem(track, currentTrack) && currentTrack.platform !== PLATFORM_DEFINITIONS.find((item) => item.key === 'browser')?.name)) continue;
    if (!isSupportedPlatform(track.platform) || !platformEnabled(track.platform) || trackIsHidden(track)) continue;
    const clientId = discordClientIdFor(track.platform);
    if (!clientId || clientId === selectedClientId || desired.has(clientId)) continue;
    desired.set(clientId, track);
  }
  for (const clientId of [...parallelRpcClients.keys()]) {
    if (!desired.has(clientId)) await clearParallelRpcClient(clientId);
  }
  for (const [clientId, rawTrack] of desired) {
    if (generation !== parallelPublishGeneration) return;
    let track = rawTrack;
    try {
      const resolved = await resolveTrackInfo(rawTrack);
      // Metadata requests can outlive the media session that started them.
      // Never publish a completed request if the same client now represents
      // another title/provider (the common Twitch/Kick cross-over case).
      const stillCurrent = generation === parallelPublishGeneration && currentTracks.some((candidate) =>
        metadataTrackKey(candidate) === metadataTrackKey(rawTrack));
      if (!stillCurrent) {
        debugLog('discord.parallel_stale_drop', {
          title: rawTrack.title,
          platform: rawTrack.platform,
          clientId,
        });
        return;
      }
      track = { ...rawTrack, ...resolved, discordArt: resolved.art || rawTrack.discordArt };
      const client = await connectParallelRpcClient(clientId);
      await setPresence(null, track, client);
      debugLog('discord.parallel_dispatch', { title: track.title, platform: track.platform, clientId });
    } catch (error) {
      debugLog('discord.parallel_dispatch_error', { title: track.title, platform: track.platform, clientId, error: String(error) });
    }
  }
}

function metadataTrackKey(track) {
  return `${track?.sessionKey || ''}\u0000${normalizedMediaTitle(track?.title)}\u0000${track?.platform || ''}\u0000${track?.sourceUrl || ''}\u0000${normalizedMetadata(track?.sourceContext || '')}`;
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

async function setPresence(_event, payload, clientOverride = null) {
  const targetClient = clientOverride || rpcClient;
  if (!targetClient) return { connected: false };
  const parallelRecord = clientOverride
    ? [...parallelRpcClients.values()].find(item => item.client === clientOverride)
    : null;
  const trackKey = `${payload.title}\u0000${payload.artist}\u0000${payload.platform}`;
  const positionMs = payload.positionMs || payload.progressMs || 0;
  const durationMs = payload.durationMs || 0;
  const signature = [trackKey, payload.sessionKey || '', payload.sourceContext || '', payload.album || '', payload.discordArt || '', payload.url || '', Boolean(payload.paused), durationMs].join('\u0000');
  // Timestamps progress in the Discord client themselves. Re-sending each media
  // poll only spends the 5 updates / 20 seconds RPC allowance and delays changes.
  if (signature === (parallelRecord ? parallelRecord.signature : lastPresenceSignature)) return { connected: true };
  const startTimestamp = isDevelopmentPlatform(payload.platform) ? (currentTrackDetectedAt || Date.now()) : Date.now() - positionMs;
  // When setting RPC, send the public image URL itself. Discord uses an `mp:`
  // prefix only when it later exposes the proxied asset through Gateway events.
  const externalArt = payload.discordArt && /^https?:\/\//i.test(payload.discordArt)
    ? payload.discordArt
    : undefined;
  const details = String(payload.title || 'Медиа').trim().length >= 2
    ? String(payload.title || 'Медиа').trim()
    : `${String(payload.title || 'Медиа').trim()} `;
  const assets = externalArt ? {
    large_image: externalArt,
    large_text: payload.paused
      ? `На паузе · ${formatPresenceTime(positionMs)} / ${formatPresenceTime(durationMs)}`
      : (payload.album || payload.title),
  } : undefined;
  debugLog('discord.dispatch', { title: payload.title, platform: payload.platform, positionMs, durationMs, paused: Boolean(payload.paused), publicArt: Boolean(externalArt) });
  try {
    await targetClient.request('SET_ACTIVITY', {
      pid: process.pid,
      activity: {
         type: isDevelopmentPlatform(payload.platform) ? 0 : isVideoPlatform(payload.platform) ? 3 : 2,
        details,
        state: payload.artist || payload.platform || 'Медиа',
        ...(assets ? { assets } : {}),
        ...(() => {
          const buttons = [];
          const activityUrl = safeActivityUrl(payload.url);
          if ((isVideoPlatform(payload.platform) ? shouldShowWatchButton() : shouldShowListenButton()) && activityUrl) {
            buttons.push({ label: isVideoPlatform(payload.platform) ? 'Смотреть' : 'Слушать', url: activityUrl });
          }
          if (shouldShareActify()) buttons.push({ label: 'Actify', url: 'https://github.com/goshkow/Actify' });
          return buttons.length ? { buttons } : {};
        })(),
        ...(isDevelopmentPlatform(payload.platform)
          ? { timestamps: { start: startTimestamp } }
          : payload.paused
          ? { timestamps: {} }
          : (durationMs > positionMs ? { timestamps: { start: startTimestamp, end: startTimestamp + durationMs } } : { timestamps: {} })),
        instance: false,
      },
    });
  } catch (error) {
    debugLog('discord.dispatch_error', { title: payload.title, error: String(error) });
    if (parallelRecord) parallelRecord.signature = '';
    else {
      lastPresenceSignature = '';
      schedulePresenceRetry();
    }
    throw error;
  }
  debugLog('discord.ack', { title: payload.title });
  if (parallelRecord) parallelRecord.signature = signature;
  else {
    lastPresenceAt = Date.now();
    lastPresenceTrackKey = trackKey;
    lastPresenceSignature = signature;
    clearTimeout(presenceRetryTimer);
    presenceRetryTimer = null;
    presenceRetryAttempt = 0;
  }
  return { connected: true };
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 774,
    height: 472,
    title: 'Actify',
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
  cleanupActifyTemp();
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
    if (Object.prototype.hasOwnProperty.call(patch, 'acrylicBackdrop')) applyWindowBackdrop(config.acrylicBackdrop);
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
  // Capture the user's real foreground browser before showing Actify. If the
  // window is created first, Chromium loses foreground ownership and the
  // bridge cannot reliably associate its aggregate GSMTC session with the
  // selected provider on the first poll.
  startMediaBridge();
  createWindow();
  createTray();
  applyLoginItemSetting(readConfig().launchAtStartup);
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
