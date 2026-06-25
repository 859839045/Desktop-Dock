const { app, BrowserWindow, ipcMain, screen, dialog, shell, Tray, Menu, nativeImage } = require('electron');
const path = require('path');
const fs = require('fs');
const { execFileSync } = require('child_process');

// 数据文件路径（延迟初始化，app.getPath 必须在 app.ready 之后调用）
let DATA_FILE = null;
function getDataFilePath() {
  if (!DATA_FILE) {
    DATA_FILE = path.join(app.getPath('userData'), 'dock-data.json');
  }
  return DATA_FILE;
}

let dockWindow = null;
let settingsWindow = null;
let tray = null;
const iconFailureCache = new Set();
const pendingIconRequests = new Map();

function safeLog(message) {
  try {
    const logFile = path.join(app.getPath('userData'), 'runtime.log');
    fs.appendFileSync(logFile, `[${new Date().toISOString()}] ${message}\n`, 'utf8');
  } catch (e) {
    // 忽略日志写入失败，避免日志本身导致主进程崩溃。
  }
}

function logRuntimeError(message) {
  safeLog(message);
}

function attachRendererLogging(window, name) {
  window.webContents.on('console-message', (_event, level, message, line, sourceId) => {
    if (level >= 2) {
      logRuntimeError(`${name} console: ${message} (${sourceId}:${line})`);
    }
  });
  window.webContents.on('render-process-gone', (_event, details) => {
    logRuntimeError(`${name} render-process-gone: ${JSON.stringify(details)}`);
  });
  window.webContents.on('did-fail-load', (_event, errorCode, errorDescription, validatedURL) => {
    logRuntimeError(`${name} did-fail-load: ${errorCode} ${errorDescription} ${validatedURL}`);
  });
}

// 默认数据结构
const defaultData = {
  categories: [
    {
      id: 'default-1',
      name: '常用',
      icon: '⭐',
      apps: []
    }
  ]
};

const DOCK_BAR_HEIGHT = 56;
const DOCK_WINDOW_HEIGHT = 560;
const DOCK_BOTTOM_MARGIN = 38;
const DOCK_MIN_WIDTH = 760;

// 读取数据
function loadData() {
  try {
    const filePath = getDataFilePath();
    if (fs.existsSync(filePath)) {
      const raw = fs.readFileSync(filePath, 'utf-8');
      return migrateManagedShortcuts(JSON.parse(raw));
    }
  } catch (e) {
    console.error('加载数据失败:', e);
  }
  return JSON.parse(JSON.stringify(defaultData));
}

// 保存数据
function saveData(data) {
  try {
    const filePath = getDataFilePath();
    fs.writeFileSync(filePath, JSON.stringify(data, null, 2), 'utf-8');
    return true;
  } catch (e) {
    console.error('保存数据失败:', e);
    return false;
  }
}

function migrateManagedShortcuts(data) {
  let changed = false;
  for (const category of data.categories || []) {
    for (const appItem of category.apps || []) {
      const ext = path.extname(appItem.path || '').toLowerCase();
      if ((ext === '.lnk' || ext === '.url') && appItem.path && fs.existsSync(appItem.path)) {
        const managedDir = getManagedShortcutDir();
        const currentDir = path.dirname(appItem.path);
        if (path.resolve(currentDir).toLowerCase() !== path.resolve(managedDir).toLowerCase()) {
          try {
            const originalPath = appItem.path;
            appItem.path = moveShortcutToManagedDir(originalPath);
            appItem.sourcePath = appItem.sourcePath || originalPath;
            changed = true;
          } catch (e) {
            safeLog(`迁移快捷方式失败: ${e.message}`);
          }
        }
      }
    }
  }
  if (changed) saveData(data);
  return data;
}

function isPlainObject(value) {
  return Object.prototype.toString.call(value) === '[object Object]';
}

function isValidDockData(data) {
  if (!isPlainObject(data) || !Array.isArray(data.categories)) return false;
  return data.categories.every(category => (
    isPlainObject(category) &&
    typeof category.id === 'string' &&
    typeof category.name === 'string' &&
    (category.icon === undefined || typeof category.icon === 'string') &&
    Array.isArray(category.apps) &&
    category.apps.every(appItem => (
      isPlainObject(appItem) &&
      typeof appItem.name === 'string' &&
      typeof appItem.path === 'string' &&
      (appItem.sourcePath === undefined || typeof appItem.sourcePath === 'string') &&
      (appItem.targetPath === undefined || typeof appItem.targetPath === 'string') &&
      (appItem.iconCache === undefined || typeof appItem.iconCache === 'string' || appItem.iconCache === null)
    ))
  ));
}

function isStringArray(value) {
  return Array.isArray(value) && value.every(item => typeof item === 'string');
}

function isIconCacheUpdateArray(value) {
  return Array.isArray(value) && value.every(item => (
    isPlainObject(item) &&
    typeof item.path === 'string' &&
    typeof item.iconCache === 'string' &&
    item.iconCache.startsWith('data:image/')
  ));
}

function getManagedShortcutDir() {
  const dir = path.join(app.getPath('userData'), 'shortcuts');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function getAvailableManagedPath(filePath) {
  const dir = getManagedShortcutDir();
  const parsed = path.parse(filePath);
  const safeName = parsed.name.replace(/[<>:"/\\|?*]/g, '_') || 'shortcut';
  let targetPath = path.join(dir, `${safeName}${parsed.ext}`);
  let index = 2;
  while (fs.existsSync(targetPath)) {
    targetPath = path.join(dir, `${safeName}-${index}${parsed.ext}`);
    index += 1;
  }
  return targetPath;
}

function moveShortcutToManagedDir(filePath) {
  const targetPath = getAvailableManagedPath(filePath);
  try {
    fs.renameSync(filePath, targetPath);
  } catch (e) {
    fs.copyFileSync(filePath, targetPath);
    try {
      fs.unlinkSync(filePath);
    } catch (unlinkError) {
      safeLog(`原快捷方式未能删除: ${unlinkError.message}`);
    }
  }
  return targetPath;
}

function getShortcutIconPath(shortcut, fallbackPath) {
  if (shortcut && shortcut.iconLocation) {
    const iconPath = expandWindowsPath(shortcut.iconLocation.split(',')[0].trim().replace(/^"|"$/g, ''));
    if (iconPath && fs.existsSync(iconPath)) return iconPath;
  }
  if (shortcut && shortcut.targetPath) {
    const targetPath = expandWindowsPath(shortcut.targetPath.replace(/^"|"$/g, ''));
    if (fs.existsSync(targetPath)) return targetPath;
  }
  return fallbackPath;
}

function expandWindowsPath(filePath) {
  return filePath.replace(/%([^%]+)%/g, (_, name) => process.env[name] || `%${name}%`);
}

// 解析 .lnk 快捷方式文件，提取目标路径和名称
function parseShortcut(lnkPath) {
  try {
    // 使用 PowerShell WScript.Shell COM 对象解析 .lnk
    const escapedPath = lnkPath.replace(/'/g, "''");
    const psCmd = `[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; $s = New-Object -ComObject WScript.Shell; $l = $s.CreateShortcut('${escapedPath}'); Write-Output ($l.TargetPath + '|' + $l.Arguments + '|' + $l.WorkingDirectory + '|' + $l.IconLocation + '|' + $l.Description)`;
    const result = execFileSync('powershell', ['-NoProfile', '-Command', psCmd], { encoding: 'utf8', timeout: 5000 }).trim();
    const parts = result.split('|');
    return {
      targetPath: parts[0] || '',
      arguments: parts[1] || '',
      workingDir: parts[2] || '',
      iconLocation: parts[3] || '',
      description: parts[4] || ''
    };
  } catch (e) {
    safeLog(`解析快捷方式失败: ${e.message}`);
    return null;
  }
}

// 处理拖入的文件，返回可用于 dock 的 app 信息数组
async function processDroppedFiles(filePaths, categoryId) {
  const data = loadData();
  const cat = data.categories.find(c => c.id === categoryId);
  if (!cat) return { success: false, error: '分类不存在' };

  const addedApps = [];

  for (const filePath of filePaths) {
    const ext = path.extname(filePath).toLowerCase();
    let appEntry = null;

    if (ext === '.lnk') {
      const lnkName = path.basename(filePath, '.lnk');
      const duplicateShortcut = cat.apps.some(a => a.sourcePath === filePath || a.path === filePath);
      if (duplicateShortcut) continue;
      const managedPath = moveShortcutToManagedDir(filePath);
      appEntry = {
        name: lnkName,
        path: managedPath,
        sourcePath: filePath,
        iconCache: null
      };
    } else if (ext === '.exe') {
      // 直接 exe 文件
      const exeName = path.basename(filePath, '.exe');
      appEntry = {
        name: exeName,
        path: filePath,
        iconCache: null
      };
    } else if (ext === '.url') {
      // Internet 快捷方式
      const urlName = path.basename(filePath, '.url');
      const duplicateUrl = cat.apps.some(a => a.sourcePath === filePath || a.path === filePath);
      if (duplicateUrl) continue;
      const managedPath = moveShortcutToManagedDir(filePath);
      appEntry = {
        name: urlName,
        path: managedPath,
        sourcePath: filePath,
        iconCache: null
      };
    } else {
      // 其他文件类型，尝试用 shell 打开
      const fileName = path.basename(filePath, ext);
      appEntry = {
        name: fileName,
        path: filePath,
        iconCache: null
      };
    }

    // 检查是否已存在（避免重复添加）
    const exists = cat.apps.some(a => (
      a.path === appEntry.path ||
      a.sourcePath === filePath ||
      (appEntry.targetPath && a.targetPath === appEntry.targetPath)
    ));
    if (!exists && appEntry) {
      cat.apps.push(appEntry);
      addedApps.push(appEntry);
    }
  }

  // 保存数据
  saveData(data);

  // 通知 dock 刷新
  if (dockWindow) {
    dockWindow.webContents.send('data-updated');
    resizeDock();
  }
  // 通知设置窗口刷新
  if (settingsWindow) {
    settingsWindow.webContents.send('data-updated');
  }

  return { success: true, added: addedApps };
}

// 获取应用图标 dataURL
async function getAppIcon(filePath) {
  try {
    if (iconFailureCache.has(filePath)) return null;
    const icon = await app.getFileIcon(filePath, { size: 'normal' });
    return icon.toDataURL();
  } catch (e) {
    iconFailureCache.add(filePath);
    return null;
  }
}

// 创建主悬浮栏窗口
function createDockWindow() {
  const { width: screenWidth, height: screenHeight } = screen.getPrimaryDisplay().workAreaSize;

  const data = loadData();
  const categoryCount = data.categories.length;
  const dockWidth = Math.min(Math.max(categoryCount * 70 + 40, DOCK_MIN_WIDTH), screenWidth * 0.9);
  const dockHeight = DOCK_WINDOW_HEIGHT;

  dockWindow = new BrowserWindow({
    width: dockWidth,
    height: dockHeight,
    x: Math.round((screenWidth - dockWidth) / 2),
    y: screenHeight - dockHeight - DOCK_BOTTOM_MARGIN,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    resizable: false,
    skipTaskbar: true,
    alwaysOnTop: false,
    type: 'toolbar',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: false
    }
  });

  dockWindow.setAlwaysOnTop(false);
  attachRendererLogging(dockWindow, 'dock');
  dockWindow.loadFile(path.join(__dirname, 'renderer', 'dock.html'));

  dockWindow.on('closed', () => {
    dockWindow = null;
  });

  dockWindow.on('move', () => {
    const [, currentY] = dockWindow.getPosition();
    const expectedY = screenHeight - dockHeight - DOCK_BOTTOM_MARGIN;
    if (Math.abs(currentY - expectedY) > 50) {
      dockWindow.setPosition(Math.round((screenWidth - dockWidth) / 2), expectedY);
    }
  });
}

// 创建设置窗口
function createSettingsWindow() {
  if (settingsWindow) {
    settingsWindow.focus();
    return;
  }

  settingsWindow = new BrowserWindow({
    width: 720,
    height: 580,
    title: '桌面导航栏 - 设置',
    frame: true,
    resizable: true,
    skipTaskbar: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: false
    }
  });

  attachRendererLogging(settingsWindow, 'settings');
  settingsWindow.loadFile(path.join(__dirname, 'renderer', 'settings.html'));
  settingsWindow.setMenu(null);

  settingsWindow.on('closed', () => {
    settingsWindow = null;
  });
}

// 根据分类数量重新调整 dock 宽度
function resizeDock() {
  if (!dockWindow) return;
  const { width: screenWidth, height: screenHeight } = screen.getPrimaryDisplay().workAreaSize;
  const data = loadData();
  const categoryCount = data.categories.length;
  const dockWidth = Math.min(Math.max(categoryCount * 70 + 40, DOCK_MIN_WIDTH), screenWidth * 0.9);
  const dockHeight = DOCK_WINDOW_HEIGHT;
  dockWindow.setSize(dockWidth, dockHeight);
  dockWindow.setPosition(Math.round((screenWidth - dockWidth) / 2), screenHeight - dockHeight - DOCK_BOTTOM_MARGIN);
}

// 系统托盘
function createTray() {
  const iconPath = path.join(__dirname, 'assets', 'tray-icon.png');
  const icon = nativeImage.createFromPath(iconPath);
  tray = new Tray(icon);

  const contextMenu = Menu.buildFromTemplate([
    {
      label: '打开设置',
      click: () => createSettingsWindow()
    },
    {
      label: '显示/隐藏导航栏',
      click: () => {
        if (dockWindow) {
          if (dockWindow.isVisible()) {
            dockWindow.hide();
          } else {
            dockWindow.show();
          }
        }
      }
    },
    { type: 'separator' },
    {
      label: '退出',
      click: () => app.quit()
    }
  ]);

  tray.setToolTip('桌面导航栏');
  tray.setContextMenu(contextMenu);
  tray.on('double-click', () => createSettingsWindow());
}

// ============ IPC 通信处理 ============

ipcMain.handle('load-data', () => loadData());

ipcMain.handle('save-data', (_, data) => {
  if (!isValidDockData(data)) {
    return false;
  }
  const result = saveData(data);
  if (result) {
    if (dockWindow) {
      dockWindow.webContents.send('data-updated');
      resizeDock();
    }
    if (settingsWindow) {
      settingsWindow.webContents.send('data-updated');
    }
  }
  return result;
});

ipcMain.handle('update-icon-caches', (_, updates) => {
  if (!isIconCacheUpdateArray(updates)) {
    return false;
  }
  const updatesByPath = new Map(updates.map(item => [item.path, item.iconCache]));
  const data = loadData();
  let changed = false;
  for (const category of data.categories || []) {
    for (const appItem of category.apps || []) {
      const iconCache = updatesByPath.get(appItem.path);
      if (iconCache && appItem.iconCache !== iconCache) {
        appItem.iconCache = iconCache;
        changed = true;
      }
    }
  }
  return changed ? saveData(data) : true;
});

ipcMain.handle('launch-app', async (_, execPath) => {
  if (typeof execPath !== 'string' || !execPath) {
    return { success: false, error: '无效的程序路径' };
  }
  try {
    const error = await shell.openPath(execPath);
    return error ? { success: false, error } : { success: true };
  } catch (e) {
    return { success: false, error: e.message };
  }
});

ipcMain.handle('open-settings', () => {
  createSettingsWindow();
});

ipcMain.handle('browse-app', async () => {
  const result = await dialog.showOpenDialog({
    title: '选择程序',
    filters: [
      { name: '程序文件', extensions: ['exe', 'lnk'] },
      { name: '所有文件', extensions: ['*'] }
    ],
    properties: ['openFile']
  });
  if (!result.canceled && result.filePaths.length > 0) {
    return result.filePaths[0];
  }
  return null;
});

ipcMain.handle('get-app-icon', async (_, execPath) => {
  if (typeof execPath !== 'string' || !execPath) return null;
  try {
    if (pendingIconRequests.has(execPath)) {
      return await pendingIconRequests.get(execPath);
    }
    const request = getAppIcon(execPath).finally(() => pendingIconRequests.delete(execPath));
    pendingIconRequests.set(execPath, request);
    return await request;
  } catch (e) {
    safeLog(`获取图标失败: ${e.message}`);
    return null;
  }
});

ipcMain.handle('get-screen-info', () => {
  const { width, height } = screen.getPrimaryDisplay().workAreaSize;
  return { width, height };
});

// 核心：拖拽添加快捷方式到分类
ipcMain.handle('add-shortcuts-to-category', async (_, filePaths, categoryId) => {
  if (!isStringArray(filePaths) || typeof categoryId !== 'string') {
    return { success: false, error: '无效的添加参数' };
  }
  return await processDroppedFiles(filePaths, categoryId);
});

// 从分类中移除程序
ipcMain.handle('remove-app-from-category', async (_, categoryId, appPath) => {
  if (typeof categoryId !== 'string' || typeof appPath !== 'string') {
    return { success: false, error: '无效的移除参数' };
  }
  const data = loadData();
  const cat = data.categories.find(c => c.id === categoryId);
  if (!cat) return { success: false, error: '分类不存在' };
  cat.apps = cat.apps.filter(a => a.path !== appPath);
  saveData(data);
  if (dockWindow) {
    dockWindow.webContents.send('data-updated');
    resizeDock();
  }
  if (settingsWindow) {
    settingsWindow.webContents.send('data-updated');
  }
  return { success: true };
});

// App 生命周期
app.whenReady().then(() => {
  createDockWindow();
  createTray();
});

app.on('window-all-closed', () => {
  // 保持运行（托盘驻留）
});

app.on('activate', () => {
  if (!dockWindow) createDockWindow();
});
