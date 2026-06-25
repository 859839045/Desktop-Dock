const { contextBridge, ipcRenderer } = require('electron');

const allowedInvokeChannels = new Set([
  'load-data',
  'save-data',
  'update-icon-caches',
  'launch-app',
  'open-settings',
  'browse-app',
  'get-app-icon',
  'get-screen-info',
  'add-shortcuts-to-category',
  'remove-app-from-category'
]);

const allowedListenChannels = new Set([
  'data-updated'
]);

contextBridge.exposeInMainWorld('desktopDock', {
  invoke(channel, ...args) {
    if (!allowedInvokeChannels.has(channel)) {
      throw new Error(`IPC channel is not allowed: ${channel}`);
    }
    return ipcRenderer.invoke(channel, ...args);
  },
  on(channel, listener) {
    if (!allowedListenChannels.has(channel)) {
      throw new Error(`IPC channel is not allowed: ${channel}`);
    }
    const wrappedListener = (_event, ...args) => listener(...args);
    ipcRenderer.on(channel, wrappedListener);
    return () => ipcRenderer.removeListener(channel, wrappedListener);
  }
});
