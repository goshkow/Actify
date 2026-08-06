import React, { useEffect, useMemo, useState } from 'react';
import { ExternalLink, EyeOff, ListMusic, Music2, Plus, Settings, Trash2 } from 'lucide-react';
import { createRoot } from 'react-dom/client';
import actifyLogo from './assets/activify.svg';
import './styles.css';

const platformDefaults = [
  { key: 'browser', group: 'browser', name: 'Браузер', homeUrl: null, fallbackIconUrl: './platform-icons/browser.png' },
  { key: 'yandex', group: 'music', name: 'Яндекс Музыка', homeUrl: 'https://music.yandex.ru/', fallbackIconUrl: './platform-icons/yandex.png' },
  { key: 'apple', group: 'music', name: 'Apple Music', homeUrl: 'https://music.apple.com/', fallbackIconUrl: './platform-icons/apple.png' },
  { key: 'soundcloud', group: 'music', name: 'SoundCloud', homeUrl: 'https://soundcloud.com/', fallbackIconUrl: './platform-icons/soundcloud.png' },
  { key: 'youtube', group: 'music', name: 'YouTube Music', homeUrl: 'https://music.youtube.com/', fallbackIconUrl: './platform-icons/youtube.png' },
  { key: 'vk-music', group: 'music', name: 'VK Музыка', homeUrl: 'https://vk.com/music', fallbackIconUrl: './platform-icons/vk-music.png' },
  { key: 'amazon-music', group: 'music', name: 'Amazon Music', homeUrl: 'https://music.amazon.com/', fallbackIconUrl: './platform-icons/amazon-music.png' },
  { key: 'deezer', group: 'music', name: 'Deezer', homeUrl: 'https://www.deezer.com/', fallbackIconUrl: './platform-icons/deezer.png' },
  { key: 'tidal', group: 'music', name: 'Tidal', homeUrl: 'https://tidal.com/', fallbackIconUrl: './platform-icons/tidal.png' },
  { key: 'sber-zvuk', group: 'music', name: 'Сбер Звук', homeUrl: 'https://zvuk.com/', fallbackIconUrl: './platform-icons/sber-zvuk.png' },
  { key: 'spotify', group: 'music', name: 'Spotify', homeUrl: 'https://open.spotify.com/', fallbackIconUrl: './platform-icons/spotify.png' },
  { key: 'youtube-video', group: 'video', name: 'YouTube', homeUrl: 'https://www.youtube.com/', fallbackIconUrl: './platform-icons/youtube-video.png' },
  { key: 'vk-video', group: 'video', name: 'VK Видео', homeUrl: 'https://vkvideo.ru/', fallbackIconUrl: './platform-icons/vk-video.png' },
  { key: 'rutube', group: 'video', name: 'Rutube', homeUrl: 'https://rutube.ru/', fallbackIconUrl: './platform-icons/rutube.png' },
  { key: 'disney-plus', group: 'video', name: 'Disney+', homeUrl: 'https://www.disneyplus.com/', fallbackIconUrl: './platform-icons/disney-plus.png' },
  { key: 'netflix', group: 'video', name: 'Netflix', homeUrl: 'https://www.netflix.com/', fallbackIconUrl: './platform-icons/netflix.png' },
  { key: 'kinopoisk', group: 'video', name: 'Кинопоиск', homeUrl: 'https://www.kinopoisk.ru/', fallbackIconUrl: './platform-icons/kinopoisk.png' },
  { key: 'twitch', group: 'streams', name: 'Twitch', homeUrl: 'https://www.twitch.tv/', fallbackIconUrl: './platform-icons/twitch.png' },
  { key: 'kick', group: 'streams', name: 'Kick', homeUrl: 'https://kick.com/', fallbackIconUrl: './platform-icons/kick.png' },
  { key: 'vscode', group: 'development', name: 'Visual Studio Code', homeUrl: 'https://code.visualstudio.com/', fallbackIconUrl: './platform-icons/vscode.svg' },
  { key: 'intellij', group: 'development', name: 'IntelliJ IDEA', homeUrl: 'https://www.jetbrains.com/idea/', fallbackIconUrl: './platform-icons/intellij-idea.png' },
  { key: 'pycharm', group: 'development', name: 'PyCharm', homeUrl: 'https://www.jetbrains.com/pycharm/', fallbackIconUrl: './platform-icons/pycharm.png' },
  { key: 'webstorm', group: 'development', name: 'WebStorm', homeUrl: 'https://www.jetbrains.com/webstorm/', fallbackIconUrl: './platform-icons/webstorm.png' },
  { key: 'rustrover', group: 'development', name: 'RustRover', homeUrl: 'https://www.jetbrains.com/rust/', fallbackIconUrl: './platform-icons/rustrover.png' },
  { key: 'clion', group: 'development', name: 'CLion', homeUrl: 'https://www.jetbrains.com/clion/', fallbackIconUrl: './platform-icons/clion.png' },
  { key: 'goland', group: 'development', name: 'GoLand', homeUrl: 'https://www.jetbrains.com/go/', fallbackIconUrl: './platform-icons/goland.png' },
  { key: 'phpstorm', group: 'development', name: 'PhpStorm', homeUrl: 'https://www.jetbrains.com/phpstorm/', fallbackIconUrl: './platform-icons/phpstorm.png' },
  { key: 'rider', group: 'development', name: 'Rider', homeUrl: 'https://www.jetbrains.com/rider/', fallbackIconUrl: './platform-icons/rider.png' },
  { key: 'rubymine', group: 'development', name: 'RubyMine', homeUrl: 'https://www.jetbrains.com/ruby/', fallbackIconUrl: './platform-icons/rubymine.png' },
  { key: 'datagrip', group: 'development', name: 'DataGrip', homeUrl: 'https://www.jetbrains.com/datagrip/', fallbackIconUrl: './platform-icons/datagrip.png' },
  { key: 'android-studio', group: 'development', name: 'Android Studio', homeUrl: 'https://developer.android.com/studio', fallbackIconUrl: './platform-icons/android-studio.png' },
];

const copy = {
  ru: {
    now: 'Сейчас играет', platforms: 'Платформы', settings: 'Настройки',
    preview: 'Предпросмотр в Discord', profile: 'В профиле', activity: 'В активности',
    listen: 'Слушать', watch: 'Смотреть', share: 'Actify',
    track: 'Трек', video: 'Видео', media: 'Медиа', nothing: 'Сейчас ничего не играет',
    emptyHint: 'Запустите трек или видео в поддерживаемом приложении или браузере — Actify подхватит его автоматически.',
    platformsHint: 'Включайте только источники, которые должны публиковаться в Discord.',
    settingsHint: 'Настройки Actify и публикации медиа-активности.', connected: 'подключён', unavailable: 'недоступен',
    presenceActive: 'Rich Presence активен', waitingDiscord: 'Ожидание Discord',
    unknownArtist: 'Неизвестный исполнитель', noAlbum: 'Альбом не указан',
    enabled: 'Включена', disabled: 'Выключена', playing: 'Играет сейчас', paused: 'На паузе',
    hideActivity: 'Не показывать эту активность',
    updateTitle: 'Обновления', updateSource: 'Проверка обновлений через GitHub', updateNotConfigured: 'Источник обновлений ещё не настроен.',
    check: 'Проверить', checkUpdates: 'Проверить обновления', installing: 'Обновляем…', checking: 'Проверяем…', currentVersion: 'Установлена актуальная версия',
    updateAvailable: 'Доступна версия', updateUnavailable: 'Не удалось проверить обновления', updateLater: 'Позже', openDownload: 'Обновить', close: 'Закрыть',
    language: 'Язык интерфейса', russian: 'Русский', english: 'English',
    listenButton: 'Кнопка «Слушать»', listenHint: 'Показывать ссылку на трек в Discord и предпросмотре.',
    watchButton: 'Кнопка «Смотреть»', watchHint: 'Показывать ссылку на видео YouTube в Discord и предпросмотре.',
    shareActify: 'Делиться Actify', shareHint: 'Показывать дополнительную кнопку Actify в активности Discord.',
    pausedTrack: 'Показывать трек на паузе', pausedHint: 'Если выключено, активность исчезает из Discord при паузе.',
    tray: 'Оставлять в трее при закрытии', trayHint: 'Синхронизация с Discord продолжает работать после закрытия окна.',
    startup: 'Запускать вместе с Windows', startupHint: 'Запускать Actify автоматически после входа в Windows.', startupTray: 'Запускать в трее', startupTrayHint: 'Запускать Actify в фоне без открытия окна. Работает вместе с автозапуском.',
    blockedTitle: 'Исключения сайтов', blockedHint: 'Добавьте домены, активность с которых не нужно публиковать в Discord.',
    domainPlaceholder: 'например, example.com', addSite: 'Добавить сайт', remove: 'Удалить',
    realTime: 'Обновление в реальном времени', realTimeHint: 'Название, исполнитель, обложка и таймлайн поступают из системной медиасессии Windows.',
    hideQuestion: 'Не показывать активность?', hideQuestionHint: 'Actify перестанет публиковать текущую активность в Discord.', cancel: 'Отмена', hideTrack: 'Скрыть этот трек', disableBrowser: 'Отключить браузер', exclude: 'Исключить',
    toastEnabled: 'Настройка включена', toastDisabled: 'Настройка выключена', saveError: 'Не удалось изменить настройку',
    platformChanged: 'Платформа', noSource: 'Источник не указан', musicGroup: 'Музыка', videoGroup: 'Видео', streamsGroup: 'Трансляции', developmentGroup: 'Разработка',
  },
  en: {
    now: 'Now playing', platforms: 'Platforms', settings: 'Settings',
    preview: 'Discord preview', profile: 'In profile', activity: 'In activity',
    listen: 'Listen', watch: 'Watch', share: 'Actify',
    track: 'Track', video: 'Video', media: 'Media', nothing: 'Nothing is playing',
    emptyHint: 'Start a track or video in a supported app or browser — Actify will detect it automatically.',
    platformsHint: 'Enable only the sources that should be published to Discord.',
    settingsHint: 'Actify and media activity settings.', connected: 'connected', unavailable: 'unavailable',
    presenceActive: 'Rich Presence active', waitingDiscord: 'Waiting for Discord',
    unknownArtist: 'Unknown artist', noAlbum: 'No album specified',
    enabled: 'Enabled', disabled: 'Disabled', playing: 'Playing now', paused: 'Paused',
    hideActivity: 'Hide this activity',
    updateTitle: 'Updates', updateSource: 'Update checks through GitHub', updateNotConfigured: 'The update source is not configured yet.',
    check: 'Check', checkUpdates: 'Check for updates', installing: 'Updating…', checking: 'Checking…', currentVersion: 'You are up to date',
    updateAvailable: 'Version available', updateUnavailable: 'Could not check for updates', updateLater: 'Later', openDownload: 'Update', close: 'Close',
    language: 'Interface language', russian: 'Русский', english: 'English',
    listenButton: 'Listen button', listenHint: 'Show the track link in Discord and the preview.',
    watchButton: 'Watch button', watchHint: 'Show the YouTube video link in Discord and the preview.',
    shareActify: 'Share Actify', shareHint: 'Show an additional Actify button in Discord activity.',
    pausedTrack: 'Show paused tracks', pausedHint: 'When disabled, activity disappears from Discord when playback is paused.',
    tray: 'Keep running in the tray', trayHint: 'Discord synchronization continues after the window is closed.',
    startup: 'Launch with Windows', startupHint: 'Start Actify automatically after signing in to Windows.', startupTray: 'Start in the tray', startupTrayHint: 'Start Actify in the background without opening the window. Works with Windows startup.',
    blockedTitle: 'Blocked websites', blockedHint: 'Add domains whose activity should never be published to Discord.',
    domainPlaceholder: 'for example, example.com', addSite: 'Add website', remove: 'Remove',
    realTime: 'Real-time updates', realTimeHint: 'Title, artist, artwork, and timeline come from the Windows media session.',
    hideQuestion: 'Hide this activity?', hideQuestionHint: 'Actify will stop publishing the current activity to Discord.', cancel: 'Cancel', hideTrack: 'Hide this track', disableBrowser: 'Disable browser', exclude: 'Exclude',
    toastEnabled: 'Setting enabled', toastDisabled: 'Setting disabled', saveError: 'Could not change the setting',
    platformChanged: 'Platform', noSource: 'No source specified', musicGroup: 'Music', videoGroup: 'Video', streamsGroup: 'Streams', developmentGroup: 'Development',
  },
};

Object.assign(copy.ru, {
  acrylic: 'Акриловый фон окна',
  acrylicHint: 'Включает нативный полупрозрачный фон Windows с мягким размытием.',
});
Object.assign(copy.en, {
  acrylic: 'Acrylic window backdrop',
  acrylicHint: 'Use the native Windows translucent backdrop with a soft blur.',
});

const platformNames = {
  'Браузер': { ru: 'Браузер', en: 'Browser' },
  'Яндекс Музыка': { ru: 'Яндекс Музыка', en: 'Yandex Music' },
  'Apple Music': { ru: 'Apple Music', en: 'Apple Music' },
  SoundCloud: { ru: 'SoundCloud', en: 'SoundCloud' },
  'YouTube Music': { ru: 'YouTube Music', en: 'YouTube Music' },
  YouTube: { ru: 'YouTube', en: 'YouTube' },
  'VK Видео': { ru: 'VK Видео', en: 'VK Video' },
  'VK Музыка': { ru: 'VK Музыка', en: 'VK Music' },
  'Amazon Music': { ru: 'Amazon Music', en: 'Amazon Music' },
  Deezer: { ru: 'Deezer', en: 'Deezer' },
  Tidal: { ru: 'Tidal', en: 'Tidal' },
  'Сбер Звук': { ru: 'Сбер Звук', en: 'Sber Zvuk' },
  Spotify: { ru: 'Spotify', en: 'Spotify' }, Twitch: { ru: 'Twitch', en: 'Twitch' }, Kick: { ru: 'Kick', en: 'Kick' },
  Rutube: { ru: 'Rutube', en: 'Rutube' }, 'Disney+': { ru: 'Disney+', en: 'Disney+' }, Netflix: { ru: 'Netflix', en: 'Netflix' }, 'Кинопоиск': { ru: 'Кинопоиск', en: 'Kinopoisk' },
  'Visual Studio Code': { ru: 'Visual Studio Code', en: 'Visual Studio Code' },
  'IntelliJ IDEA': { ru: 'IntelliJ IDEA', en: 'IntelliJ IDEA' },
  PyCharm: { ru: 'PyCharm', en: 'PyCharm' }, WebStorm: { ru: 'WebStorm', en: 'WebStorm' }, RustRover: { ru: 'RustRover', en: 'RustRover' },
  CLion: { ru: 'CLion', en: 'CLion' }, GoLand: { ru: 'GoLand', en: 'GoLand' }, PhpStorm: { ru: 'PhpStorm', en: 'PhpStorm' },
  Rider: { ru: 'Rider', en: 'Rider' }, RubyMine: { ru: 'RubyMine', en: 'RubyMine' }, DataGrip: { ru: 'DataGrip', en: 'DataGrip' },
  'Android Studio': { ru: 'Android Studio', en: 'Android Studio' },
};

function tx(locale, key) { return copy[locale]?.[key] || copy.en[key] || key; }
function platformLabel(name, locale) { return platformNames[name]?.[locale] || name; }
function isVideoPlatform(name) { return ['YouTube', 'VK Видео', 'Rutube', 'Disney+', 'Netflix', 'Кинопоиск', 'Twitch', 'Kick'].includes(name); }
function isDevelopmentPlatform(name) { return ['Visual Studio Code', 'IntelliJ IDEA', 'PyCharm', 'WebStorm', 'RustRover', 'CLion', 'GoLand', 'PhpStorm', 'Rider', 'RubyMine', 'DataGrip', 'Android Studio'].includes(name); }
function systemLocale() { return String(navigator.language || '').toLowerCase().startsWith('ru') ? 'ru' : 'en'; }

function formatTime(value) {
  const seconds = Math.max(0, Math.floor((value || 0) / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

function albumLabel(track, progress, locale) {
  if (track?.paused) return `${tx(locale, 'paused')} · ${formatTime(progress)} / ${formatTime(track.durationMs)}`;
  return track?.album || tx(locale, 'noAlbum');
}

function openUrl(url) {
  if (!url) return;
  if (window.shareMusic?.openUrl) window.shareMusic.openUrl(url);
  else window.open(url, '_blank', 'noopener,noreferrer');
}

function Artwork({ art, title, className }) {
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => { setFailed(false); setAttempt(0); }, [art]);
  if (!art || failed) return <div className={`${className} art-empty`} aria-label={title ? `Artwork unavailable: ${title}` : undefined} />;
  const source = `${art}${art.includes('?') ? '&' : '?'}retry=${attempt}`;
  return <img className={className} src={source} alt={title ? `Artwork: ${title}` : ''} onError={() => {
    if (attempt < 3) window.setTimeout(() => setAttempt((value) => value + 1), 350);
    else setFailed(true);
  }} />;
}

function PlatformIcon({ platform }) {
  const [failed, setFailed] = useState(false);
  const [fallback, setFallback] = useState(false);
  useEffect(() => { setFailed(false); setFallback(false); }, [platform?.iconUrl, platform?.fallbackIconUrl]);
  const source = fallback ? platform?.fallbackIconUrl : (platform?.iconUrl || platform?.fallbackIconUrl);
  if (!source || failed) return <span className="platform-icon platform-icon-empty" aria-hidden="true" />;
  return <img className="platform-icon" src={source} alt="" onError={() => {
    if (!fallback && platform?.fallbackIconUrl && source !== platform.fallbackIconUrl) setFallback(true);
    else setFailed(true);
  }} />;
}

function Progress({ track, progress, locale }) {
  if (!track?.durationMs) return null;
  const percent = Math.min(100, Math.max(0, (progress / track.durationMs) * 100));
  return <div className="track-progress" aria-label={locale === 'ru' ? 'Прогресс воспроизведения' : 'Playback progress'}><div className="track-progress-bar"><span style={{ width: `${percent}%` }} /></div><div className="track-progress-time"><span>{formatTime(progress)}</span><span>{formatTime(track.durationMs)}</span></div></div>;
}

function DiscordPreview({ track, progress, locale, showListenButton, showWatchButton, shareActify, onTogglePreference }) {
  if (!track) return null;
  const isVideo = isVideoPlatform(track.platform);
  const verb = isVideo ? (locale === 'ru' ? 'Смотрит' : 'Watching') : (locale === 'ru' ? 'Слушает' : 'Listening to');
  const action = isVideo ? tx(locale, 'watch') : tx(locale, 'listen');
  const showAction = isVideo ? showWatchButton : showListenButton;
  return <section className="discord-preview-section">
    <div className="preview-heading"><h3>{tx(locale, 'preview')}</h3><span>Rich Presence</span></div>
    <div className="preview-variants">
      <div className="preview-variant"><span className="preview-label">{tx(locale, 'profile')}</span><div className="discord-card profile-preview-card"><span className="discord-listening">{verb} {platformLabel(track.platform, locale)}</span><div className="discord-card-top"><Artwork className="discord-art" art={track.art} title={track.title} /><div className="discord-copy"><strong title={track.title}>{track.title}</strong>{!isVideo && <span className="discord-artist" title={track.artist}>{track.artist || tx(locale, 'unknownArtist')}</span>}{!isVideo && <span className="discord-album" title={track.album}>{albumLabel(track, progress, locale)}</span>}<Progress track={track} progress={progress} locale={locale} /></div></div></div></div>
      <div className="preview-variant"><span className="preview-label">{tx(locale, 'activity')}</span><div className="compact-discord-card"><span className="compact-eyebrow">{isVideo ? (locale === 'ru' ? 'Сейчас смотрит' : 'Watching now') : (locale === 'ru' ? 'Сейчас слушает' : 'Listening now')}</span><div className="compact-track"><Artwork className="compact-art" art={track.art} title={track.title} /><div><strong title={track.platform}>{platformLabel(track.platform, locale)}</strong><span title={track.title}>{track.title}</span>{!isVideo && <span title={track.artist}>{track.artist || tx(locale, 'unknownArtist')}</span>}</div></div>{showAction && track.url && <div className="preview-action"><button className="preview-listen" onClick={() => openUrl(track.url)}>{action}</button><button className="preview-delete" aria-label={`${locale === 'ru' ? 'Отключить' : 'Disable'} ${action}`} title={locale === 'ru' ? 'Отключить кнопку' : 'Disable button'} onClick={() => onTogglePreference?.(isVideo ? 'showWatchButton' : 'showListenButton')}><Trash2 size={13} /></button></div>}{shareActify && <div className="preview-action"><button className="preview-listen preview-share" onClick={() => openUrl('https://github.com/goshkow/Actify')}>{tx(locale, 'share')}</button><button className="preview-delete" aria-label={`${locale === 'ru' ? 'Отключить' : 'Disable'} Actify`} title={locale === 'ru' ? 'Отключить кнопку' : 'Disable button'} onClick={() => onTogglePreference?.('shareActify')}><Trash2 size={13} /></button></div>}</div></div>
    </div>
  </section>;
}

function App() {
  const [locale, setLocale] = useState(systemLocale());
  const [activeNav, setActiveNav] = useState('now');
  const [track, setTrack] = useState(null);
  const [discordConnected, setDiscordConnected] = useState(false);
  const [platforms, setPlatforms] = useState(platformDefaults);
  const [enabled, setEnabled] = useState({});
  const [preferences, setPreferences] = useState({ showListenButton: true, showWatchButton: true, showPausedTrack: false, shareActify: true, minimizeToTray: true, launchAtStartup: false, launchInTrayAtStartup: false, acrylicBackdrop: false, autoCheckUpdates: true, includeBetaUpdates: true, blockedDomains: [] });
  const [progress, setProgress] = useState(0);
  const [toast, setToast] = useState('');
  const [hideDialog, setHideDialog] = useState(false);
  const [domainDraft, setDomainDraft] = useState('');
  const [updateInfo, setUpdateInfo] = useState({ version: '0.1.0-beta.1', sourceConfigured: true });
  const [updateResult, setUpdateResult] = useState(null);
  const [checkingUpdates, setCheckingUpdates] = useState(false);
  const [applyingUpdate, setApplyingUpdate] = useState(false);
  const currentPlatform = useMemo(() => track ? platforms.find((item) => item.name === track.platform) || null : null, [platforms, track]);
  const nav = [['now', ListMusic], ['platforms', Music2], ['settings', Settings]];

  useEffect(() => {
    const loadPlatforms = () => window.shareMusic?.getPlatforms?.().then((result) => {
      if (Array.isArray(result)) setPlatforms(result.map((item) => ({ ...platformDefaults.find((fallback) => fallback.key === item.key), ...item })));
    }).catch(() => {});
    window.shareMusic?.getCurrentTrack?.().then((current) => setTrack(current || null));
    window.shareMusic?.getConfig?.().then((config) => {
      setEnabled(config?.platformsEnabled || {});
      if (config?.language === 'ru' || config?.language === 'en') setLocale(config.language);
      const nextPreferences = { showListenButton: config?.showListenButton !== false, showWatchButton: config?.showWatchButton !== false, showPausedTrack: config?.showPausedTrack === true, shareActify: config?.shareActify !== false, minimizeToTray: config?.minimizeToTray !== false, launchAtStartup: config?.launchAtStartup === true, launchInTrayAtStartup: config?.launchInTrayAtStartup === true, acrylicBackdrop: config?.acrylicBackdrop === true, autoCheckUpdates: config?.autoCheckUpdates !== false, includeBetaUpdates: config?.includeBetaUpdates !== false, blockedDomains: Array.isArray(config?.blockedDomains) ? config.blockedDomains : [] };
      setPreferences(nextPreferences);
      if (nextPreferences.autoCheckUpdates) window.shareMusic?.checkForUpdates?.().then((result) => { if (result?.status === 'available') setUpdateResult(result); }).catch(() => {});
    });
    window.shareMusic?.getUpdateInfo?.().then((info) => info && setUpdateInfo(info));
    window.shareMusic?.getDiscordStatus?.().then((status) => setDiscordConnected(Boolean(status?.connected)));
    loadPlatforms();
    const refreshTimer = window.setInterval(loadPlatforms, 30 * 1000);
    const unsubscribeTrack = window.shareMusic?.onTrackUpdate?.((current) => setTrack(current || null));
    const unsubscribeDiscord = window.shareMusic?.onDiscordStatus?.((status) => setDiscordConnected(Boolean(status?.connected)));
    window.shareMusic?.connectDiscord?.().then((status) => setDiscordConnected(Boolean(status?.connected))).catch(() => setDiscordConnected(false));
    return () => { window.clearInterval(refreshTimer); unsubscribeTrack?.(); unsubscribeDiscord?.(); };
  }, []);

  useEffect(() => {
    document.documentElement.dataset.backdrop = preferences.acrylicBackdrop ? 'acrylic' : 'solid';
  }, [preferences.acrylicBackdrop]);

  useEffect(() => {
    const sourcePosition = track?.positionMs ?? 0;
    setProgress(sourcePosition);
    if (!track?.durationMs || track?.paused) return undefined;
    const capturedAt = Date.now();
    const timer = window.setInterval(() => setProgress(Math.min(track.durationMs, sourcePosition + Date.now() - capturedAt)), 250);
    return () => window.clearInterval(timer);
  }, [track?.positionMs, track?.durationMs, track?.title, track?.artist, track?.paused]);

  useEffect(() => {
    if (!toast) return undefined;
    const timer = window.setTimeout(() => setToast(''), 2600);
    return () => window.clearTimeout(timer);
  }, [toast]);

  useEffect(() => {
    document.querySelector('.main-content')?.scrollTo({ top: 0, behavior: 'auto' });
  }, [activeNav]);

  async function changeLocale(nextLocale) {
    setLocale(nextLocale);
    await window.shareMusic?.saveConfig?.({ language: nextLocale });
  }

  async function togglePlatform(platform) {
    const next = enabled[platform.name] === false;
    setEnabled((current) => ({ ...current, [platform.name]: next }));
    try {
      await window.shareMusic?.setPlatformEnabled?.(platform.name, next);
      setToast(`${platformLabel(platform.name, locale)}: ${next ? tx(locale, 'enabled').toLowerCase() : tx(locale, 'disabled').toLowerCase()}`);
    } catch {
      setEnabled((current) => ({ ...current, [platform.name]: !next }));
      setToast(tx(locale, 'saveError'));
    }
  }

  async function togglePreference(key) {
    const next = !preferences[key];
    setPreferences((current) => ({ ...current, [key]: next }));
    try { await window.shareMusic?.saveConfig?.({ [key]: next }); setToast(next ? tx(locale, 'toastEnabled') : tx(locale, 'toastDisabled')); }
    catch { setPreferences((current) => ({ ...current, [key]: !next })); setToast(tx(locale, 'saveError')); }
  }

  async function addBlockedDomain(event) {
    event.preventDefault();
    const domain = domainDraft.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '').split('/')[0];
    if (!domain) return;
    const blockedDomains = [...new Set([...preferences.blockedDomains, domain])];
    setPreferences((current) => ({ ...current, blockedDomains }));
    setDomainDraft('');
    await window.shareMusic?.saveConfig?.({ blockedDomains });
  }

  async function removeBlockedDomain(domain) {
    const blockedDomains = preferences.blockedDomains.filter((item) => item !== domain);
    setPreferences((current) => ({ ...current, blockedDomains }));
    await window.shareMusic?.saveConfig?.({ blockedDomains });
  }

  async function hideActivity(scope) {
    const config = await window.shareMusic?.hideActivity?.(scope);
    if (config) { setEnabled(config.platformsEnabled || {}); setPreferences((current) => ({ ...current, blockedDomains: config.blockedDomains || current.blockedDomains })); }
    setHideDialog(false);
    setToast(tx(locale, 'hideActivity'));
  }

  async function checkForUpdates() {
    setCheckingUpdates(true);
    try {
      const result = await window.shareMusic?.checkForUpdates?.();
      setUpdateResult(result || { status: 'error' });
    } catch {
      setUpdateResult({ status: 'error' });
    } finally { setCheckingUpdates(false); }
  }

  function platformState(platform) {
    if (enabled[platform.name] === false) return 'disabled';
    if (track?.platform === platform.name) return track.paused ? 'paused' : 'playing';
    return 'enabled';
  }

  const isEmpty = !track;
  const isVideo = isVideoPlatform(track?.platform);
  const mediaType = isDevelopmentPlatform(track?.platform) ? tx(locale, 'developmentGroup') : isVideo ? tx(locale, 'video') : track?.platform ? tx(locale, 'track') : tx(locale, 'media');
  const pageTitle = activeNav === 'now' ? tx(locale, 'now') : activeNav === 'platforms' ? tx(locale, 'platforms') : tx(locale, 'settings');
  const pageHint = activeNav === 'now' ? '' : activeNav === 'platforms' ? tx(locale, 'platformsHint') : tx(locale, 'settingsHint');
  const stateLabel = (state) => state === 'disabled' ? tx(locale, 'disabled') : state === 'playing' ? tx(locale, 'playing') : state === 'paused' ? tx(locale, 'paused') : tx(locale, 'enabled');
  const renderPlatformList = (group) => <div className="platform-list">{platforms.filter((platform) => platform.group === group).map((platform) => { const state = platformState(platform); return <div className={`platform-row ${state === 'disabled' ? 'is-disabled' : ''}`} key={platform.key}><button className="toggle-hitbox" aria-label={`${platformLabel(platform.name, locale)}: ${stateLabel(state)}`} onClick={() => togglePlatform(platform)}><span className={`toggle ${state !== 'disabled' ? 'is-on' : ''}`}><span /></span></button><PlatformIcon platform={platform} /><div className="platform-copy"><strong>{platformLabel(platform.name, locale)}</strong><span className={state === 'playing' ? 'is-playing' : ''}>{stateLabel(state)}</span></div>{platform.homeUrl && <button className="platform-open" aria-label={`${locale === 'ru' ? 'Открыть' : 'Open'} ${platformLabel(platform.name, locale)}`} onClick={() => openUrl(platform.homeUrl)}><ExternalLink size={16} /></button>}</div>; })}</div>;

  return <div className="app-shell">
    <header className="window-bar">
      <div className="window-brand"><img className="brand-mark" src={actifyLogo} alt="Actify" draggable="false" /><span>Actify</span></div>
      <div className="window-controls">
        <button aria-label={locale === 'ru' ? 'Свернуть' : 'Minimize'} onClick={() => window.shareMusic?.windowMinimize?.()}>−</button>
        <button className="window-close" aria-label={locale === 'ru' ? 'Закрыть' : 'Close'} onClick={() => window.shareMusic?.windowClose?.()}>×</button>
      </div>
    </header>
    <div className="app-body">
      <aside className="sidebar"><nav aria-label="Main navigation">{nav.map(([key, Icon]) => <button key={key} className={`nav-item ${activeNav === key ? 'is-active' : ''}`} onClick={() => setActiveNav(key)}><Icon size={19} /><span>{tx(locale, key)}</span></button>)}</nav><div className="discord-status"><span className={`status-dot ${discordConnected ? 'is-online' : ''}`} /><div><strong>Discord {discordConnected ? tx(locale, 'connected') : tx(locale, 'unavailable')}</strong><span>{discordConnected ? tx(locale, 'presenceActive') : tx(locale, 'waitingDiscord')}</span></div></div></aside>
      <main className="main-content"><div className="page-heading"><div><h1>{pageTitle}</h1><p>{pageHint}</p></div></div>
        <div className="page-stage" key={activeNav}>
          {activeNav === 'now' && (isEmpty ? <section className="empty-state"><span className="empty-orb"><Music2 size={25} /></span><h2>{tx(locale, 'nothing')}</h2><p>{tx(locale, 'emptyHint')}</p></section> : <><section className="now-playing"><Artwork className="album-art" art={track.art} title={track.title} /><div className="track-meta"><span className="eyebrow">{mediaType}</span><h2 title={track.title}>{track.title}</h2>{!isVideo && <p className="artist" title={track.artist}>{track.artist || tx(locale, 'unknownArtist')}</p>}{!isVideo && <p className="album" title={track.album}>{albumLabel(track, progress, locale)}</p>}<div className="platform-line"><PlatformIcon platform={currentPlatform} /><span>{platformLabel(track.platform, locale)}</span></div><Progress track={track} progress={progress} locale={locale} /></div></section><button className="hide-activity-button" onClick={() => setHideDialog(true)}><EyeOff size={15} />{tx(locale, 'hideActivity')}</button><DiscordPreview track={track} progress={progress} locale={locale} showListenButton={preferences.showListenButton} showWatchButton={preferences.showWatchButton} shareActify={preferences.shareActify} onTogglePreference={togglePreference} /></>) }
          {activeNav === 'platforms' && <section className="platforms-page platform-groups"><div className="platform-group platform-browser-group">{renderPlatformList('browser')}</div>{[['music', 'musicGroup'], ['video', 'videoGroup'], ['streams', 'streamsGroup'], ['development', 'developmentGroup']].map(([group, label]) => <div className="platform-group" key={group}><h2>{tx(locale, label)}</h2>{renderPlatformList(group)}</div>)}</section>}
          {activeNav === 'settings' && <section className="settings-section">
             <section className="update-card update-card-priority"><div><strong>{tx(locale, 'updateTitle')} · Actify {updateInfo.version}</strong><small>{updateInfo.sourceConfigured ? tx(locale, 'updateSource') : tx(locale, 'updateNotConfigured')}</small></div><button className="update-check-button" onClick={checkForUpdates} disabled={checkingUpdates || applyingUpdate}>{checkingUpdates ? tx(locale, 'checking') : tx(locale, 'checkUpdates')}</button></section>
             <button className="settings-switch-card" onClick={() => togglePreference('autoCheckUpdates')}><span className={`toggle ${preferences.autoCheckUpdates ? 'is-on' : ''}`}><span /></span><span><strong>{locale === 'ru' ? 'Проверять обновления автоматически' : 'Check for updates automatically'}</strong><small>{locale === 'ru' ? 'Проверять новую версию при запуске Actify.' : 'Check for a new version when Actify starts.'}</small></span></button>
             <button className="settings-switch-card" onClick={() => togglePreference('includeBetaUpdates')}><span className={`toggle ${preferences.includeBetaUpdates ? 'is-on' : ''}`}><span /></span><span><strong>{locale === 'ru' ? 'Получать beta-версии' : 'Include beta versions'}</strong><small>{locale === 'ru' ? 'Стабильные версии также будут предлагаться.' : 'Stable versions will still be offered.'}</small></span></button>
             <div className="settings-switch-card language-card"><span><strong>{tx(locale, 'language')}</strong><small>{locale === 'ru' ? tx(locale, 'russian') : tx(locale, 'english')}</small></span><select value={locale} onChange={(event) => changeLocale(event.target.value)} aria-label={tx(locale, 'language')}><option value="ru">{tx(locale, 'russian')}</option><option value="en">{tx(locale, 'english')}</option></select></div>
             <div className="settings-group"><h2>{locale === 'ru' ? 'Приложение' : 'Application'}</h2>{[[`minimizeToTray`, 'tray', 'trayHint'], [`launchAtStartup`, 'startup', 'startupHint'], [`launchInTrayAtStartup`, 'startupTray', 'startupTrayHint', true], [`acrylicBackdrop`, 'acrylic', 'acrylicHint']].map(([key, title, hint, requiresStartup]) => <button className="settings-switch-card" key={key} disabled={requiresStartup && !preferences.launchAtStartup} onClick={() => { if (!(requiresStartup && !preferences.launchAtStartup)) togglePreference(key); }}><span className={`toggle ${preferences[key] ? 'is-on' : ''}`}><span /></span><span><strong>{tx(locale, title)}</strong><small>{tx(locale, hint)}</small></span></button>)}</div><div className="settings-group"><h2>{locale === 'ru' ? 'Интеграция с Discord' : 'Discord integration'}</h2>{[[`showListenButton`, 'listenButton', 'listenHint'], [`showWatchButton`, 'watchButton', 'watchHint'], [`shareActify`, 'shareActify', 'shareHint'], [`showPausedTrack`, 'pausedTrack', 'pausedHint']].map(([key, title, hint]) => <button className="settings-switch-card" key={key} onClick={() => togglePreference(key)}><span className={`toggle ${preferences[key] ? 'is-on' : ''}`}><span /></span><span><strong>{tx(locale, title)}</strong><small>{tx(locale, hint)}</small></span></button>)}</div>
            <form className="blocked-sites" onSubmit={addBlockedDomain}><div><strong>{tx(locale, 'blockedTitle')}</strong><small>{tx(locale, 'blockedHint')}</small></div><div className="blocked-sites-entry"><input value={domainDraft} onChange={(event) => setDomainDraft(event.target.value)} placeholder={tx(locale, 'domainPlaceholder')} aria-label={tx(locale, 'blockedTitle')} /><button type="submit" aria-label={tx(locale, 'addSite')}><Plus size={16} /></button></div>{preferences.blockedDomains.length > 0 && <div className="blocked-domain-list">{preferences.blockedDomains.map((domain) => <span key={domain}>{domain}<button type="button" aria-label={`${tx(locale, 'remove')} ${domain}`} onClick={() => removeBlockedDomain(domain)}><Trash2 size={13} /></button></span>)}</div>}</form>
          </section>}
        </div>{toast && <div className="toast" role="status">{toast}</div>}
      </main>
    </div>
    {hideDialog && <div className="modal-backdrop" role="presentation"><div className="confirm-modal" role="dialog" aria-modal="true" aria-labelledby="hide-activity-title"><EyeOff size={20} /><h2 id="hide-activity-title">{tx(locale, 'hideQuestion')}</h2><p>{tx(locale, 'hideQuestionHint')}</p><div className="modal-actions"><button className="modal-secondary" onClick={() => setHideDialog(false)}>{tx(locale, 'cancel')}</button><button className="modal-danger" onClick={() => hideActivity('track')}>{tx(locale, 'hideTrack')}</button>{track?.platform === 'Браузер' && <button className="modal-danger" onClick={() => hideActivity('platform')}>{tx(locale, 'disableBrowser')}</button>}{track?.site && <button className="modal-danger" onClick={() => hideActivity('site')}>{tx(locale, 'exclude')} {track.site}</button>}</div></div></div>}
    {updateResult?.status === 'available' && <div className="modal-backdrop"><div className="confirm-modal update-modal" role="dialog" aria-modal="true"><h2>{tx(locale, 'updateAvailable')} {updateResult.latestVersion}</h2><div className="update-notes">{updateResult.notes || tx(locale, 'updateNotConfigured')}</div><div className="modal-actions"><button className="modal-secondary" onClick={() => setUpdateResult(null)}>{tx(locale, 'updateLater')}</button><button className="modal-danger" disabled={applyingUpdate} onClick={async () => { setApplyingUpdate(true); try { const result = await window.shareMusic?.applyUpdate?.(updateResult); if (result?.status !== 'started') setUpdateResult({ status: 'error' }); } catch { setUpdateResult({ status: 'error' }); } finally { setApplyingUpdate(false); } }}>{applyingUpdate ? tx(locale, 'installing') : tx(locale, 'openDownload')}</button></div></div></div>}
    {updateResult && updateResult.status !== 'available' && <div className="modal-backdrop"><div className="confirm-modal" role="dialog" aria-modal="true"><h2>{updateResult.status === 'up-to-date' ? tx(locale, 'currentVersion') : tx(locale, 'updateUnavailable')}</h2><div className="modal-actions"><button className="modal-secondary" onClick={() => setUpdateResult(null)}>{tx(locale, 'close')}</button></div></div></div>}
  </div>;
}

createRoot(document.getElementById('root')).render(<App />);
