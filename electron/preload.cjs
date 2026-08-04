const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('shareMusic', {
  connectDiscord: () => ipcRenderer.invoke('discord:connect'),
  getConfig: () => ipcRenderer.invoke('config:get'),
  saveConfig: (patch) => ipcRenderer.invoke('config:save', patch),
  getPlatforms: () => ipcRenderer.invoke('platforms:get'),
  setPlatformEnabled: (platform, enabled) => ipcRenderer.invoke('platforms:setEnabled', platform, enabled),
  hideActivity: (scope) => ipcRenderer.invoke('activity:hide', scope),
  setPresence: (payload) => ipcRenderer.invoke('discord:setPresence', payload),
  getCurrentTrack: () => ipcRenderer.invoke('track:getCurrent'),
  getDiscordStatus: () => ipcRenderer.invoke('discord:status'),
  getUpdateInfo: () => ipcRenderer.invoke('update:info'),
  checkForUpdates: () => ipcRenderer.invoke('update:check'),
  applyUpdate: (update) => ipcRenderer.invoke('update:apply', update),
  onTrackUpdate: (callback) => {
    const listener = (_event, track) => callback(track);
    ipcRenderer.on('track:update', listener);
    return () => ipcRenderer.removeListener('track:update', listener);
  },
  onDiscordStatus: (callback) => {
    const listener = (_event, status) => callback(status);
    ipcRenderer.on('discord:status', listener);
    return () => ipcRenderer.removeListener('discord:status', listener);
  },
  openUrl: (url) => ipcRenderer.invoke('open:url', url),
  windowMinimize: () => ipcRenderer.send('window:minimize'),
  windowClose: () => ipcRenderer.send('window:close'),
});
