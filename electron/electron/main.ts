import { app, BrowserWindow, dialog, ipcMain, Menu, shell, Tray, nativeImage } from 'electron';
import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  CollaboratorRole,
  McpServerConfig,
  Notebook,
  NotePage,
  PageContent,
  RecentSelectionState,
  Section,
  SettingsState,
} from '../src/shared/types';
import { normalizeRecentSelection } from '../src/shared/recent-selection';
import {
  APP_ID,
  AssetCache,
  atomicWriteFile,
  KeyringStore,
  PageContentCache,
  SharedPreferencesStore,
} from './storage';
import { AuthServiceMain } from './auth';
import { DriveRestClient, FirestoreRestClient } from './cloud';
import { SyncEngine } from './sync';
import { McpHttpServer } from './mcp-server';
import type { ActiveSelection } from './mcp-tools';

const isDemo =
  process.env.MARIO_DEMO === 'true' ||
  process.env.MARIO_DEMO === '1' ||
  process.argv.includes('--demo');

app.setName('mario');
app.setDesktopName?.('mario.desktop');
if (process.platform === 'win32') {
  app.setAppUserModelId(APP_ID);
}

// Services
const prefs = new SharedPreferencesStore();
const keyring = new KeyringStore();
const pageCache = new PageContentCache();
const assetCache = new AssetCache();
const auth = new AuthServiceMain(keyring, isDemo);
const firestore = new FirestoreRestClient(auth);
const drive = new DriveRestClient(auth);

const initialRecent = prefs.loadRecentSelection();
let activeSelection: ActiveSelection = {
  notebookId: initialRecent.notebookId,
  sectionId: initialRecent.sectionId,
  pageId: initialRecent.pageId,
};

function getMinerUBinary(): string {
  const custom = process.env.MARIO_MINERU_PATH;
  if (custom && fs.existsSync(custom)) return custom;
  const homeVenv = path.join(
    os.homedir(),
    '.local',
    'share',
    'com.marionote.app.mario',
    'mineru',
    'venv',
    'bin',
    'mineru',
  );
  if (fs.existsSync(homeVenv)) return homeVenv;
  return 'mineru';
}

function ensureMinerUServerRunning(bin: string): Promise<void> {
  return new Promise((resolve) => {
    execFile(bin, ['server', 'start'], { timeout: 10000 }, () => {
      resolve();
    });
  });
}

function runMinerUOnFile(
  filePath: string,
): Promise<{ success: boolean; markdown: string; error?: string }> {
  const bin = getMinerUBinary();
  return new Promise((resolve) => {
    ensureMinerUServerRunning(bin).finally(() => {
      execFile(
        bin,
        ['parse', filePath, '-f', 'markdown', '--tier', 'flash'],
        { maxBuffer: 10 * 1024 * 1024, timeout: 60000 },
        (err, stdout, stderr) => {
          if (err) {
            execFile(
              bin,
              ['parse', filePath, '-f', 'markdown'],
              { maxBuffer: 10 * 1024 * 1024, timeout: 60000 },
              (err2, stdout2, stderr2) => {
                if (err2) {
                  resolve({
                    success: false,
                    markdown: '',
                    error: (
                      stderr2 ||
                      stderr ||
                      err2.message ||
                      'MinerU parse failed'
                    ).trim(),
                  });
                } else {
                  resolve({
                    success: true,
                    markdown: stdout2.trim(),
                  });
                }
              },
            );
          } else {
            resolve({
              success: true,
              markdown: stdout.trim(),
            });
          }
        },
      );
    });
  });
}

let mainWindow: BrowserWindow | null = null;
let tray: Tray | null = null;
let mcpServer: McpHttpServer | null = null;

const syncEngine = new SyncEngine({
  auth,
  firestore,
  drive,
  pageCache,
  assetCache,
  onTreeChanged: () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('tree:changed', syncEngine.getTreeSnapshot());
    }
    mcpServer?.notifyResourcesChanged();
  },
});

mcpServer = new McpHttpServer({
  config: prefs.loadMcpConfig(),
  backend: {
    getTreeSnapshot: () => syncEngine.getTreeSnapshot(),
    getActiveSelection: () => ({ ...activeSelection }),
    createNotebook: (name, colorIndex) => syncEngine.createNotebook(name, colorIndex),
    updateNotebook: (nb) => syncEngine.updateNotebook(nb),
    deleteNotebook: (notebookId) => syncEngine.deleteNotebook(notebookId),
    createSection: (notebookId, name, colorIndex) =>
      syncEngine.createSection(notebookId, name, colorIndex),
    updateSection: (sec) => syncEngine.updateSection(sec),
    deleteSection: (notebookId, sectionId) =>
      syncEngine.deleteSection(notebookId, sectionId),
    createPage: (notebookId, sectionId, title, initialContent) =>
      syncEngine.createPage(notebookId, sectionId, title, initialContent),
    updatePage: (page) => syncEngine.updatePage(page),
    deletePage: (notebookId, sectionId, pageId) =>
      syncEngine.deletePage(notebookId, sectionId, pageId),
    loadPageContent: (pageId, driveFileId, title) =>
      syncEngine.loadPageContent(pageId, driveFileId, title),
    savePageContent: (pageId, driveFileId, content) =>
      syncEngine.savePageContent(pageId, driveFileId, content),
    syncNow: async () => {
      await syncEngine.flushOutbox();
      return syncEngine.refreshFromServer();
    },
    notifyPageUpdated: (event) => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('page:changed', event);
      }
    },
    notifyNavigateToPage: (event) => {
      activeSelection = {
        notebookId: event.notebookId,
        sectionId: event.sectionId,
        pageId: event.pageId,
      };
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('page:navigate', event);
      }
    },
  },
  onStatusChanged: (status) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('mcp:statusChanged', status);
    }
  },
  onActivity: (entry) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('mcp:activity', entry);
    }
  },
});

// Apply initial offlineMode from preferences
const initialSettings = prefs.loadSettings();
syncEngine.setOfflineMode(initialSettings.offlineMode);

function loadNativeIcon(candidates: string[]): Electron.NativeImage | undefined {
  for (const p of candidates) {
    try {
      if (!p || !fs.existsSync(p)) continue;
      const buf = fs.readFileSync(p);
      const img = nativeImage.createFromBuffer(buf);
      if (!img.isEmpty()) return img;
      const fromPath = nativeImage.createFromPath(p);
      if (!fromPath.isEmpty()) return fromPath;
    } catch {
      // try next candidate
    }
  }
  return undefined;
}

function createMainWindow(): void {
  const pngCandidates = [
    path.join(__dirname, '..', 'public', 'assets', 'logo', 'mario_mark.png'),
    path.join(__dirname, '..', 'dist', 'assets', 'logo', 'mario_mark.png'),
    path.join(__dirname, '..', '..', 'assets', 'logo', 'mario_mark.png'),
  ];
  const icoCandidates = [
    path.join(path.dirname(process.execPath), 'mario.ico'),
    process.resourcesPath ? path.join(process.resourcesPath, 'mario.ico') : '',
    path.join(__dirname, '..', 'public', 'assets', 'logo', 'mario.ico'),
    path.join(__dirname, '..', 'dist', 'assets', 'logo', 'mario.ico'),
    path.join(__dirname, '..', '..', 'assets', 'logo', 'mario.ico'),
  ].filter(Boolean);
  const windowIcon = loadNativeIcon(
    process.platform === 'win32'
      ? [...icoCandidates, ...pngCandidates]
      : [...pngCandidates, ...icoCandidates],
  );
  const trayIcon = loadNativeIcon([...pngCandidates, ...icoCandidates]);
  const iconCandidates = [
    path.join(__dirname, '..', 'public', 'assets', 'logo', 'mario_mark.png'),
    path.join(__dirname, '..', 'dist', 'assets', 'logo', 'mario_mark.png'),
    path.join(__dirname, '..', '..', 'assets', 'logo', 'mario_mark.png'),
  ];
  const iconPath = iconCandidates.find((p) => fs.existsSync(p));

  mainWindow = new BrowserWindow({
    width: 1320,
    height: 840,
    minWidth: 800,
    minHeight: 600,
    title: 'Mario',
    icon: windowIcon ?? iconPath,
    autoHideMenuBar: true,
    backgroundColor: '#1e1e1e',
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      spellcheck: initialSettings.spellCheck,
    },
  });

  if (windowIcon && (process.platform === 'win32' || process.platform === 'linux')) {
    try {
      mainWindow.setIcon(windowIcon);
    } catch {
      // ignore if unsupported by platform window manager
    }
  }

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('http://') || url.startsWith('https://')) {
      void shell.openExternal(url);
    }
    return { action: 'deny' };
  });

  // Mario is a single page: a link followed inside it would replace the whole app
  // with the website. Reloads of the app itself are fine; anything else opens in
  // the browser.
  mainWindow.webContents.on('will-navigate', (event, url) => {
    const current = mainWindow?.webContents.getURL() ?? '';
    if (url.split('#')[0] === current.split('#')[0]) return;
    event.preventDefault();
    if (/^(https?|mailto):/i.test(url)) void shell.openExternal(url);
  });

  const devServerUrl = process.env.VITE_DEV_SERVER_URL;
  if (devServerUrl) {
    void mainWindow.loadURL(devServerUrl);
  } else {
    const indexHtml = path.join(__dirname, '..', 'dist', 'index.html');
    void mainWindow.loadFile(indexHtml);
  }

  if ((trayIcon || iconPath) && !tray) {
    try {
      const img = (trayIcon ?? nativeImage.createFromPath(iconPath!)).resize({ width: 18, height: 18 });
      tray = new Tray(img);
      tray.setToolTip('Mario — your notes, your world');
      const contextMenu = Menu.buildFromTemplate([
        {
          label: 'Show Mario',
          click: () => {
            mainWindow?.show();
            mainWindow?.focus();
          },
        },
        { type: 'separator' },
        {
          label: 'Quit Mario',
          click: () => app.quit(),
        },
      ]);
      tray.setContextMenu(contextMenu);
      tray.on('click', () => {
        mainWindow?.show();
        mainWindow?.focus();
      });
    } catch {
      // Tray optional on headless Xvfb
    }
  }
}

// ── IPC Handlers ────────────────────────────────────────────────────────────

function registerIpcHandlers(): void {
  // Auth
  ipcMain.handle('auth:restore', async () => {
    const user = await auth.restoreSession();
    if (user && !auth.isDemo()) {
      void (async () => {
        await syncEngine.flushOutbox();
        await syncEngine.refreshFromServer();
      })();
    }
    return user;
  });

  ipcMain.handle('auth:signIn', async () => {
    const user = await auth.signInInteractive((url) => shell.openExternal(url));
    await syncEngine.refreshFromServer();
    void syncEngine.flushOutbox();
    return user;
  });

  ipcMain.handle('auth:signInOffline', async () => {
    const user = auth.signInOffline();
    await syncEngine.refreshFromServer();
    return user;
  });

  ipcMain.handle('auth:signOut', async () => {
    await auth.signOut();
  });

  // Tree & Sync
  ipcMain.handle('tree:getSnapshot', () => syncEngine.getTreeSnapshot());
  ipcMain.handle('tree:refresh', () => syncEngine.refreshFromServer());
  ipcMain.handle('tree:syncNow', async () => {
    await syncEngine.flushOutbox();
    return syncEngine.refreshFromServer();
  });

  ipcMain.handle(
    'tree:createNotebook',
    (_, name: string, colorIndex?: number) =>
      syncEngine.createNotebook(name, colorIndex),
  );
  ipcMain.handle('tree:updateNotebook', (_, nb: Notebook) =>
    syncEngine.updateNotebook(nb),
  );
  ipcMain.handle('tree:deleteNotebook', (_, notebookId: string) =>
    syncEngine.deleteNotebook(notebookId),
  );

  ipcMain.handle(
    'tree:createSection',
    (_, notebookId: string, name: string, colorIndex?: number) =>
      syncEngine.createSection(notebookId, name, colorIndex),
  );
  ipcMain.handle('tree:updateSection', (_, sec: Section) =>
    syncEngine.updateSection(sec),
  );
  ipcMain.handle(
    'tree:deleteSection',
    (_, notebookId: string, sectionId: string) =>
      syncEngine.deleteSection(notebookId, sectionId),
  );

  ipcMain.handle(
    'tree:createPage',
    (
      _,
      notebookId: string,
      sectionId: string,
      title?: string,
      initialContent?: PageContent,
    ) => syncEngine.createPage(notebookId, sectionId, title, initialContent),
  );
  ipcMain.handle('tree:updatePage', (_, page: NotePage) =>
    syncEngine.updatePage(page),
  );
  ipcMain.handle(
    'tree:deletePage',
    (_, notebookId: string, sectionId: string, pageId: string) =>
      syncEngine.deletePage(notebookId, sectionId, pageId),
  );

  // Page Content
  ipcMain.handle(
    'page:loadContent',
    (_, pageId: string, driveFileId: string | null, title?: string) =>
      syncEngine.loadPageContent(pageId, driveFileId, title),
  );
  ipcMain.handle(
    'page:saveContent',
    (_, pageId: string, driveFileId: string | null, content: PageContent) =>
      syncEngine.savePageContent(pageId, driveFileId, content),
  );

  // Sharing
  ipcMain.handle(
    'share:inviteCollaborator',
    async (
      _,
      notebookId: string,
      email: string,
      role: CollaboratorRole,
    ) => {
      const cleanEmail = email.trim().toLowerCase();
      if (!cleanEmail || auth.isDemo()) return;
      await firestore.arrayUnion(`notebooks/${notebookId}`, 'collaborators', [
        { uid: '', email: cleanEmail, role },
      ]);
      await firestore.arrayUnion(`notebooks/${notebookId}`, 'invitedEmails', [
        cleanEmail,
      ]);
      await syncEngine.refreshFromServer();
    },
  );

  // Assets (Image picker & resolver)
  ipcMain.handle('asset:pickImage', async () => {
    if (!mainWindow) return null;
    const res = await dialog.showOpenDialog(mainWindow, {
      title: 'Insert Image',
      properties: ['openFile'],
      filters: [
        {
          name: 'Images',
          extensions: ['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg'],
        },
      ],
    });
    if (res.canceled || res.filePaths.length === 0) return null;
    const sourcePath = res.filePaths[0];
    const { localPath, sha256 } = assetCache.copyIntoImagesDir(sourcePath);
    const bytes = fs.readFileSync(localPath);
    const ext = path.extname(localPath).toLowerCase();
    const mime =
      ext === '.jpg' || ext === '.jpeg'
        ? 'image/jpeg'
        : ext === '.gif'
          ? 'image/gif'
          : ext === '.webp'
            ? 'image/webp'
            : ext === '.svg'
              ? 'image/svg+xml'
              : 'image/png';
    const dataUrl = `data:${mime};base64,${bytes.toString('base64')}`;

    // Check existing hash or upload in background
    const idx = assetCache.readIndex();
    let driveId = idx.hashes[sha256] || '';
    if (!driveId && !auth.isDemo() && auth.getCurrentUser()) {
      try {
        driveId = await drive.uploadBinaryAsset(
          `mario-asset-${sha256.slice(0, 16)}${ext || '.png'}`,
          mime,
          bytes,
        );
        idx.hashes[sha256] = driveId;
        idx.assets[driveId] = path.basename(localPath);
        assetCache.writeIndex(idx);
      } catch (err) {
        console.warn('Background image upload deferred:', err);
      }
    }

    return { localPath, driveId, dataUrl };
  });

  ipcMain.handle(
    'asset:resolveImage',
    async (_, url?: string, driveId?: string): Promise<string | null> => {
      if (url && (url.startsWith('data:') || url.startsWith('http://') || url.startsWith('https://'))) {
        return url;
      }
      const toDataUrl = (filePath: string): string => {
        const bytes = fs.readFileSync(filePath);
        const ext = path.extname(filePath).toLowerCase();
        const mime =
          ext === '.jpg' || ext === '.jpeg'
            ? 'image/jpeg'
            : ext === '.gif'
              ? 'image/gif'
              : ext === '.webp'
                ? 'image/webp'
                : ext === '.svg'
                  ? 'image/svg+xml'
                  : 'image/png';
        return `data:${mime};base64,${bytes.toString('base64')}`;
      };

      if (url && fs.existsSync(url)) {
        return toDataUrl(url);
      }
      if (driveId) {
        const cachedPath = assetCache.pathFor(driveId);
        if (cachedPath && fs.existsSync(cachedPath)) {
          return toDataUrl(cachedPath);
        }
        if (!auth.isDemo() && auth.getCurrentUser()) {
          try {
            const bytes = await drive.downloadBinaryAsset(driveId);
            const ext = url ? path.extname(url) || '.png' : '.png';
            const saved = assetCache.storeDownloaded(driveId, bytes, ext);
            return toDataUrl(saved);
          } catch {
            return null;
          }
        }
      }
      return null;
    },
  );

  ipcMain.handle('asset:savePastedImage', async (_, dataUrl: string) => {
    const match = /^data:(image\/[a-zA-Z0-9+.-]+);base64,(.+)$/.exec(dataUrl);
    if (!match) throw new Error('Invalid image data URL');
    const mime = match[1];
    const buffer = Buffer.from(match[2], 'base64');
    const ext =
      mime === 'image/jpeg' || mime === 'image/jpg'
        ? '.jpg'
        : mime === 'image/gif'
          ? '.gif'
          : mime === 'image/webp'
            ? '.webp'
            : '.png';
    const tmpName = `pasted-${Date.now()}-${Math.random().toString(36).slice(2, 8)}${ext}`;
    const tmpPath = path.join(os.tmpdir(), tmpName);
    fs.writeFileSync(tmpPath, buffer);
    const { localPath } = assetCache.copyIntoImagesDir(tmpPath);
    try {
      fs.unlinkSync(tmpPath);
    } catch {
      // ignore
    }
    return { assetPath: localPath, driveId: '' };
  });

  // Local MinerU OCR handlers
  ipcMain.handle('ocr:runMinerU', async (_, target: string) => {
    let targetPath = target;
    let isTemp = false;

    if (target.startsWith('data:image/')) {
      const match = /^data:(image\/[a-zA-Z0-9+.-]+);base64,(.+)$/.exec(target);
      if (!match) throw new Error('Invalid image data URL');
      const ext = match[1].includes('jpeg')
        ? '.jpg'
        : match[1].includes('png')
          ? '.png'
          : '.webp';
      targetPath = path.join(os.tmpdir(), `mario-ocr-${Date.now()}${ext}`);
      fs.writeFileSync(targetPath, Buffer.from(match[2], 'base64'));
      isTemp = true;
    } else if (!fs.existsSync(targetPath)) {
      const assetPath = path.join(assetCache.dir, path.basename(target));
      if (fs.existsSync(assetPath)) {
        targetPath = assetPath;
      }
    }

    try {
      return await runMinerUOnFile(targetPath);
    } finally {
      if (isTemp) {
        try {
          fs.unlinkSync(targetPath);
        } catch {
          // ignore
        }
      }
    }
  });

  ipcMain.handle('ocr:pickAndRunMinerU', async () => {
    if (!mainWindow) return null;
    const res = await dialog.showOpenDialog(mainWindow, {
      title: 'Select Document or Image to OCR with MinerU',
      properties: ['openFile'],
      filters: [
        {
          name: 'Documents & Images',
          extensions: ['pdf', 'png', 'jpg', 'jpeg', 'webp', 'bmp', 'tiff'],
        },
      ],
    });
    if (res.canceled || res.filePaths.length === 0) return null;
    const filePath = res.filePaths[0];
    return await runMinerUOnFile(filePath);
  });

  // Settings
  ipcMain.handle('settings:load', () => prefs.loadSettings());
  ipcMain.handle('settings:save', (_, next: SettingsState) => {
    const saved = prefs.saveSettings(next);
    syncEngine.setOfflineMode(saved.offlineMode);
    return saved;
  });
  ipcMain.handle('settings:loadRecent', () => prefs.loadRecentSelection());
  ipcMain.handle('settings:saveRecent', (_, recent: RecentSelectionState) => {
    const normalized = normalizeRecentSelection(recent);
    activeSelection = {
      notebookId: normalized.notebookId,
      sectionId: normalized.sectionId,
      pageId: normalized.pageId,
    };
    if (isDemo) return normalized;
    return prefs.saveRecentSelection(recent);
  });
  ipcMain.handle('app:setActiveSelection', (_, sel: ActiveSelection) => {
    activeSelection = {
      notebookId: sel?.notebookId ?? null,
      sectionId: sel?.sectionId ?? null,
      pageId: sel?.pageId ?? null,
    };
  });

  // MCP Server
  ipcMain.handle('mcp:getStatus', () => mcpServer!.getStatus());
  ipcMain.handle('mcp:getConfig', () => prefs.loadMcpConfig());
  ipcMain.handle('mcp:updateConfig', async (_, next: McpServerConfig) => {
    const saved = prefs.saveMcpConfig(next);
    return await mcpServer!.reconfigure(saved);
  });
  ipcMain.handle('mcp:regenerateToken', async () => {
    const current = prefs.loadMcpConfig();
    const saved = prefs.saveMcpConfig({
      ...current,
      authToken: crypto.randomBytes(24).toString('hex'),
    });
    return await mcpServer!.reconfigure(saved);
  });
  ipcMain.handle('mcp:getActivity', () => mcpServer!.getActivity());
  ipcMain.handle('mcp:clearActivity', () => {
    mcpServer!.clearActivity();
  });

  // Export (Markdown & Native Chromium PDF)
  ipcMain.handle(
    'export:markdown',
    async (_, defaultFilename: string, markdownContent: string) => {
      if (!mainWindow) return false;
      const res = await dialog.showSaveDialog(mainWindow, {
        title: 'Export as Markdown',
        defaultPath: defaultFilename.endsWith('.md')
          ? defaultFilename
          : `${defaultFilename}.md`,
        filters: [{ name: 'Markdown', extensions: ['md'] }],
      });
      if (res.canceled || !res.filePath) return false;
      atomicWriteFile(res.filePath, markdownContent);
      return true;
    },
  );

  ipcMain.handle(
    'export:pdf',
    async (_, defaultFilename: string, htmlDocument: string) => {
      if (!mainWindow) return false;
      const res = await dialog.showSaveDialog(mainWindow, {
        title: 'Export as PDF',
        defaultPath: defaultFilename.endsWith('.pdf')
          ? defaultFilename
          : `${defaultFilename}.pdf`,
        filters: [{ name: 'PDF Document', extensions: ['pdf'] }],
      });
      if (res.canceled || !res.filePath) return false;

      const pdfWin = new BrowserWindow({
        show: false,
        width: 900,
        height: 1200,
        webPreferences: {
          contextIsolation: true,
          nodeIntegration: false,
        },
      });

      try {
        await pdfWin.loadURL(
          `data:text/html;charset=utf-8,${encodeURIComponent(htmlDocument)}`,
        );
        const pdfBytes = await pdfWin.webContents.printToPDF({
          printBackground: true,
          pageSize: 'A4',
          margins: { top: 0.6, bottom: 0.6, left: 0.6, right: 0.6 },
        });
        atomicWriteFile(res.filePath, pdfBytes);
        return true;
      } finally {
        pdfWin.destroy();
      }
    },
  );
}

app.whenReady().then(() => {
  registerIpcHandlers();
  createMainWindow();
  void mcpServer?.start();

  const screenshotDir = process.env.MARIO_SCREENSHOT_DIR;
  if (screenshotDir && mainWindow) {
    fs.mkdirSync(screenshotDir, { recursive: true });
    mainWindow.webContents.once('did-finish-load', async () => {
      try {
        const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
        await sleep(1600);
        if (!mainWindow || mainWindow.isDestroyed()) return;

        // 1. Main editor (Dark mode)
        const shot1 = await mainWindow.webContents.capturePage();
        fs.writeFileSync(path.join(screenshotDir, '01-editor-dark.png'), shot1.toPNG());

        // 2. Click "Newton's Laws of Motion" in sidebar and open MCP Server inspector
        await mainWindow.webContents.executeJavaScript(`
          (() => {
            const btns = Array.from(document.querySelectorAll('button'));
            const newtonBtn = btns.find(el => el.textContent && el.textContent.includes("Newton's Laws"));
            if (newtonBtn) newtonBtn.click();
            const mcpBtn = document.querySelector('button[title*="MCP Server"]');
            if (mcpBtn) mcpBtn.click();
          })()
        `);
        await sleep(700);
        const shot2 = await mainWindow.webContents.capturePage();
        fs.writeFileSync(path.join(screenshotDir, '02-blocks-scrolled.png'), shot2.toPNG());

        // 3. Open Settings modal and switch to MCP Server tab
        await mainWindow.webContents.executeJavaScript(`
          (() => {
            const settingsBtn = document.querySelector('button[title*="Settings"]');
            if (settingsBtn) settingsBtn.click();
          })()
        `);
        await sleep(400);
        await mainWindow.webContents.executeJavaScript(`
          (() => {
            const btns = Array.from(document.querySelectorAll('button'));
            const mcpTabBtn = btns.find(el => el.textContent && el.textContent.includes('MCP Server'));
            if (mcpTabBtn) mcpTabBtn.click();
          })()
        `);
        await sleep(500);
        const shot3 = await mainWindow.webContents.capturePage();
        fs.writeFileSync(path.join(screenshotDir, '03-settings-modal.png'), shot3.toPNG());
      } catch (err) {
        console.error('Screenshot capture error:', err);
      } finally {
        app.quit();
      }
    });
  }

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createMainWindow();
    }
  });
});

app.on('before-quit', () => {
  void mcpServer?.stop();
});

app.on('window-all-closed', () => {
  void mcpServer?.stop();
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

