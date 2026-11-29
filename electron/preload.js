const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('electronAPI', {
  isElectron: true,
  platform: process.platform,
  openExternal: (url) => ipcRenderer.invoke('open-external', url),
  projectFolder: {
    status: id => ipcRenderer.invoke('project-folder:status', id),
    pick: id => ipcRenderer.invoke('project-folder:pick', id),
    clear: id => ipcRenderer.invoke('project-folder:clear', id),
    open: id => ipcRenderer.invoke('project-folder:open', id),
  },
  desktopOptions: {
    get: () => ipcRenderer.invoke('desktop:get-options'),
    set: (key, value) => ipcRenderer.invoke('desktop:set-option', key, value),
  },
  windowControls: {
    minimize: () => ipcRenderer.invoke('window:minimize'),
    toggleMaximize: () => ipcRenderer.invoke('window:toggle-maximize'),
    isMaximized: () => ipcRenderer.invoke('window:is-maximized'),
    onMaximizedChange: (callback) => {
      const listener = (_event, isMaximized) => callback(isMaximized);
      ipcRenderer.on('window:maximized-change', listener);
      return () => ipcRenderer.removeListener('window:maximized-change', listener);
    },
    close: () => ipcRenderer.invoke('window:close'),
    flashFrame: () => ipcRenderer.invoke('window:flash-frame'),
  },
  readClipboardText: () => ipcRenderer.invoke('clipboard:read-text'),
  installUpdate: () => ipcRenderer.invoke('update:install'),
  onUpdateDownloaded: (callback) => {
    const listener = (_event, update) => callback(update);
    ipcRenderer.on('update-downloaded', listener);
    return () => ipcRenderer.removeListener('update-downloaded', listener);
  },
});
