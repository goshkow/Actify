const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const backend = fs.readFileSync(path.join(root, 'electron', 'main.cjs'), 'utf8');
const frontend = fs.readFileSync(path.join(root, 'src', 'main.jsx'), 'utf8');
const bridge = fs.readFileSync(path.join(root, 'media-bridge', 'Program.cs'), 'utf8');
const platforms = [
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
  ['Trovo', '1534302497185730620', 'trovo.png'],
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

if (!bridge.includes('ReferenceEquals(item, preferredSession) && foregroundHasPlatform')) {
  throw new Error('VK Видео: fallback по активному заголовку окна не включён');
}

console.log(`Проверено платформ: ${platforms.length}`);
