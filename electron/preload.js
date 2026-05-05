const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('cc', {
  // Persistent store (encrypted at rest by OS keychain when possible)
  storeGet: (key) => ipcRenderer.invoke('store.get', key),
  storeSet: (key, value) => ipcRenderer.invoke('store.set', key, value),
  storeDelete: (key) => ipcRenderer.invoke('store.delete', key),

  // Window control
  openControl: () => ipcRenderer.invoke('open-control'),
  openOverlay: () => ipcRenderer.invoke('open-overlay'),
  hideOverlay: () => ipcRenderer.invoke('hide-overlay'),

  // File picker for scripts / training modules
  pickFile: () => ipcRenderer.invoke('pick-file'),

  // Cross-window broadcast: control window pushes coaching events to the overlay
  broadcastCoachEvent: (payload) => ipcRenderer.invoke('coach.broadcast', payload),
  onCoachEvent: (cb) => {
    const listener = (_e, payload) => cb(payload);
    ipcRenderer.on('coach.event', listener);
    return () => ipcRenderer.removeListener('coach.event', listener);
  },

  onClickThroughChanged: (cb) => {
    ipcRenderer.on('click-through-changed', (_e, v) => cb(v));
  },
  onOpacityDelta: (cb) => {
    ipcRenderer.on('opacity-delta', (_e, v) => cb(v));
  }
});
