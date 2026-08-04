<div align="center">

# Actify

[Русская версия README](README.ru.md)

**Actify brings your music and media activity from almost any source to Discord Rich Presence.**

<p>
  <img src="https://img.shields.io/badge/Windows-10%20%2F%2011-8b5cf6?style=for-the-badge&logo=windows&logoColor=white" alt="Windows 10 and 11">
  <img src="https://img.shields.io/badge/Status-beta-c78de8?style=for-the-badge" alt="Beta">
  <img src="https://img.shields.io/badge/License-MIT-5bbd8d?style=for-the-badge" alt="MIT License">
</p>

</div>

## What is Actify?

Actify helps you show music, video, and livestream activity in Discord from sources including Spotify, SoundCloud, YouTube Music, Twitch, Netflix, Disney+, Kinopoisk, Rutube, and media played in your browser.

It automatically detects what you are currently playing or watching and publishes the title, artist or channel, album, cover art, progress, and a link in Discord. It does not matter whether you use a desktop application or a browser: Actify will try to use the available track or video information from either source.

You are always in control of what gets shared. Enable only the platforms you want, hide specific activities, or add websites to a blocklist so their activity is never sent to Discord.

## Features

- Music support for Yandex Music, Apple Music, SoundCloud, and YouTube Music.
- Music support for VK Music, Amazon Music, Deezer, Tidal, and Sber Zvuk.
- Spotify music activity.
- Separate support for regular YouTube videos.
- Separate support for VK Video.
- Video activity from Rutube, Netflix, Disney+, and Kinopoisk.
- Livestream activity from Twitch, Kick, and Trovo.
- Browser media detection for supported websites and other browser activity.
- Track and video title, artist or channel, album, artwork, duration, and playback progress.
- Pause-aware status updates and timeline synchronization.
- One-click Discord links: “Listen” for music and “Watch” for YouTube videos.
- Per-platform enable/disable switches.
- Activity and domain blocklists for more privacy and control.
- Optional Actify support button in Discord activity.
- System tray mode so synchronization continues after closing the window.
- Optional startup with Windows.
- Stable and beta update channels prepared for GitHub Releases.
- Portable and installer builds with no Node.js or .NET installation required.

Local files opened in ordinary desktop players are not published by default.

## Getting started

1. Download the installer or portable ZIP archive from the Releases page.
2. Install Actify, or extract the portable archive and run `Actify.exe`.
3. Keep Discord Desktop running.
4. Open the **Platforms** page and enable the sources you want to share.
5. Start playing music or watching a video. Actify will update your Discord activity automatically.

For normal use, no additional configuration is required.

## Settings

Actify lets you configure:

- Which platforms are allowed to publish activity.
- Whether Listen, Watch, and Actify buttons appear in Discord.
- Whether paused tracks remain visible.
- Specific activities that should be hidden.
- Domains that should never be shared from the browser.
- Tray behavior and startup with Windows.
- Automatic update checks and beta update participation.

## Installation files

Each beta release can include two independent packages:

- `Actify-<version>-x64-Setup.exe` — a guided Windows installer with an uninstaller, installation directory selection, shortcuts, and startup options.
- `Actify-<version>-win-x64-portable.zip` — a self-contained portable version. Extract it and run `Actify.exe`.

## Updates

Actify is prepared to use GitHub Releases for updates. Once the project repository is configured in the application, Actify can check for stable releases, optionally include pre-releases, show release notes, and direct you to the appropriate download.

## Building from source

```powershell
npm install
npm run dist:beta
```

The build creates an NSIS installer, a standalone portable executable, and a portable ZIP archive in the `release` directory.

## Requirements

- Windows 10 or Windows 11.
- Discord Desktop.
- Internet access for artwork lookup, track links, and update checks.

## Troubleshooting

1. Make sure Discord Desktop is running.
2. Check that the required platform is enabled in Actify.
3. Make sure the website is not included in the blocked domains list.
4. Restart Actify from the system tray.
5. If the problem persists, open an issue with the relevant log details.

## License

Actify is distributed under the [MIT License](LICENSE).
