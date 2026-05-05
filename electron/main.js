const { app, BrowserWindow, ipcMain, globalShortcut, screen, systemPreferences, dialog, desktopCapturer, session } = require('electron');
const path = require('path');
const fs = require('fs');
const Store = require('electron-store');

const store = new Store({ name: 'closer-coach' });

let overlayWindow = null;
let controlWindow = null;
let clickThrough = false;

function createOverlayWindow() {
  const display = screen.getPrimaryDisplay();
  const { width, height } = display.workAreaSize;

  overlayWindow = new BrowserWindow({
    width: 460,
    height: 560,
    x: width - 480,
    y: 80,
    frame: false,
    transparent: true,
    resizable: true,
    alwaysOnTop: true,
    skipTaskbar: true,
    hasShadow: false,
    fullscreenable: false,
    minimizable: false,
    maximizable: false,
    focusable: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false
    }
  });

  // The critical bit: hide this window from screen capture / screen share.
  // Windows: WDA_EXCLUDEFROMCAPTURE. macOS: NSWindowSharingNone.
  overlayWindow.setContentProtection(true);

  // Float above fullscreen apps (Zoom, Meet, Teams in fullscreen).
  overlayWindow.setAlwaysOnTop(true, 'screen-saver');
  overlayWindow.setVisibleOnAllWorkspaces(true, { visibleOnFullScreenWindows: true });

  overlayWindow.loadFile(path.join(__dirname, '..', 'src', 'overlay.html'));

  overlayWindow.on('closed', () => {
    overlayWindow = null;
  });
}

function createControlWindow() {
  controlWindow = new BrowserWindow({
    width: 980,
    height: 720,
    show: false,
    title: 'Closer Coach',
    webPreferences: {
      // Control window runs trusted local code only and needs Node access
      // for the Anthropic SDK, crypto, and Deepgram WebSocket plumbing.
      // The overlay window stays locked down — see createOverlayWindow().
      contextIsolation: false,
      nodeIntegration: true,
      sandbox: false,
      webSecurity: true
    }
  });

  // Control window is also protected so configured API keys never leak via screen share.
  controlWindow.setContentProtection(true);

  const isLoggedIn = !!store.get('auth.user');
  const startPage = isLoggedIn ? 'dashboard.html' : 'login.html';
  controlWindow.loadFile(path.join(__dirname, '..', 'src', startPage));

  controlWindow.once('ready-to-show', () => controlWindow.show());

  controlWindow.on('closed', () => {
    controlWindow = null;
  });
}

function registerShortcuts() {
  // Toggle overlay visibility
  globalShortcut.register('CommandOrControl+Shift+Space', () => {
    if (!overlayWindow) return;
    if (overlayWindow.isVisible()) overlayWindow.hide();
    else overlayWindow.show();
  });

  // Toggle click-through (so the overlay never steals clicks during a call)
  globalShortcut.register('CommandOrControl+Shift+L', () => {
    if (!overlayWindow) return;
    clickThrough = !clickThrough;
    overlayWindow.setIgnoreMouseEvents(clickThrough, { forward: true });
    overlayWindow.webContents.send('click-through-changed', clickThrough);
  });

  // Show control panel
  globalShortcut.register('CommandOrControl+Shift+K', () => {
    if (!controlWindow) createControlWindow();
    else controlWindow.show();
  });

  // Nudge overlay opacity
  globalShortcut.register('CommandOrControl+Shift+Up', () => {
    overlayWindow?.webContents.send('opacity-delta', +0.1);
  });
  globalShortcut.register('CommandOrControl+Shift+Down', () => {
    overlayWindow?.webContents.send('opacity-delta', -0.1);
  });
}

app.whenReady().then(async () => {
  // Ask for mic permission early on macOS so the user grants it before a live call.
  if (process.platform === 'darwin') {
    try { await systemPreferences.askForMediaAccess('microphone'); } catch (_) {}
  }

  // Modern Electron requires an explicit handler for getDisplayMedia. Without
  // this the renderer's call to navigator.mediaDevices.getDisplayMedia()
  // silently fails. We forward to the OS picker by enumerating sources and
  // letting Electron present its built-in picker.
  session.defaultSession.setDisplayMediaRequestHandler(async (_request, callback) => {
    const sources = await desktopCapturer.getSources({
      types: ['window', 'screen'],
      fetchWindowIcons: true
    });
    // Hand back the first source — Electron will surface the system picker
    // before this resolves on platforms that support it. With useSystemPicker
    // not enabled we just give the renderer the first available source as a
    // sane default; the renderer can re-call to switch.
    callback({ video: sources[0], audio: 'loopback' });
  }, { useSystemPicker: true });

  createOverlayWindow();
  createControlWindow();
  registerShortcuts();
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

app.on('will-quit', () => {
  globalShortcut.unregisterAll();
});

// ---------- IPC: settings / auth ----------
ipcMain.handle('store.get', (_e, key) => store.get(key));
ipcMain.handle('store.set', (_e, key, value) => { store.set(key, value); return true; });
ipcMain.handle('store.delete', (_e, key) => { store.delete(key); return true; });

ipcMain.handle('open-control', () => {
  if (!controlWindow) createControlWindow();
  else controlWindow.show();
});

ipcMain.handle('open-overlay', () => {
  if (!overlayWindow) createOverlayWindow();
  else overlayWindow.show();
});

ipcMain.handle('hide-overlay', () => overlayWindow?.hide());

// Forward suggestion / transcript events from the control window's coaching
// engine to the overlay window where they're rendered.
ipcMain.handle('coach.broadcast', (_e, payload) => {
  overlayWindow?.webContents.send('coach.event', payload);
  return true;
});

// File pickers for script / training-module upload
ipcMain.handle('pick-file', async () => {
  const result = await dialog.showOpenDialog({
    properties: ['openFile'],
    filters: [
      { name: 'Scripts & Training', extensions: ['txt', 'md', 'pdf'] }
    ]
  });
  if (result.canceled || !result.filePaths[0]) return null;
  const filePath = result.filePaths[0];
  const ext = path.extname(filePath).toLowerCase();
  let text = '';
  if (ext === '.pdf') {
    const pdfParse = require('pdf-parse');
    const buf = fs.readFileSync(filePath);
    const parsed = await pdfParse(buf);
    text = parsed.text;
  } else {
    text = fs.readFileSync(filePath, 'utf8');
  }
  return { name: path.basename(filePath), text };
});
