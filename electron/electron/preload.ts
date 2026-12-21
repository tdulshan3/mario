import { contextBridge, ipcRenderer } from 'electron';
import {
  AuthUser,
  CollaboratorRole,
  McpActivityEntry,
  McpServerConfig,
  McpServerStatus,
  NavigateToPageEvent,
  Notebook,
  NotePage,
  PageContent,
  PageUpdatedEvent,
  RecentSelectionState,
  Section,
  SettingsState,
  TreeSnapshot,
} from '../src/shared/types';

export interface MarioElectronApi {
  auth: {
    restore: () => Promise<AuthUser | null>;
    signIn: () => Promise<AuthUser>;
    signInOffline: () => Promise<AuthUser>;
    signOut: () => Promise<void>;
  };
  tree: {
    getSnapshot: () => Promise<TreeSnapshot>;
    refresh: () => Promise<TreeSnapshot>;
    syncNow: () => Promise<TreeSnapshot>;
    createNotebook: (name: string, colorIndex?: number) => Promise<Notebook>;
    updateNotebook: (nb: Notebook) => Promise<Notebook>;
    deleteNotebook: (notebookId: string) => Promise<void>;
    createSection: (
      notebookId: string,
      name: string,
      colorIndex?: number,
    ) => Promise<Section>;
    updateSection: (sec: Section) => Promise<Section>;
    deleteSection: (notebookId: string, sectionId: string) => Promise<void>;
    createPage: (
      notebookId: string,
      sectionId: string,
      title?: string,
      initialContent?: PageContent,
    ) => Promise<NotePage>;
    updatePage: (page: NotePage) => Promise<NotePage>;
    deletePage: (
      notebookId: string,
      sectionId: string,
      pageId: string,
    ) => Promise<void>;
    onChanged: (cb: (snap: TreeSnapshot) => void) => () => void;
  };
  page: {
    loadContent: (
      pageId: string,
      driveFileId: string | null,
      title?: string,
    ) => Promise<PageContent>;
    saveContent: (
      pageId: string,
      driveFileId: string | null,
      content: PageContent,
    ) => Promise<void>;
    onChanged: (cb: (ev: PageUpdatedEvent) => void) => () => void;
    onNavigate: (cb: (ev: NavigateToPageEvent) => void) => () => void;
    setActiveSelection: (sel: {
      notebookId: string | null;
      sectionId: string | null;
      pageId: string | null;
    }) => Promise<void>;
  };
  share: {
    inviteCollaborator: (
      notebookId: string,
      email: string,
      role: CollaboratorRole,
    ) => Promise<void>;
  };
  asset: {
    pickImage: () => Promise<{
      localPath: string;
      driveId: string;
      dataUrl: string;
    } | null>;
    savePastedImage: (
      dataUrl: string,
    ) => Promise<{ assetPath: string; driveId: string }>;
    resolveImage: (url?: string, driveId?: string) => Promise<string | null>;
  };
  ocr: {
    runMinerU: (
      target: string,
    ) => Promise<{ success: boolean; markdown: string; error?: string }>;
    pickAndRunMinerU: () => Promise<{
      success: boolean;
      markdown: string;
      error?: string;
    } | null>;
  };
  settings: {
    load: () => Promise<SettingsState>;
    save: (next: SettingsState) => Promise<SettingsState>;
    loadRecent: () => Promise<RecentSelectionState>;
    saveRecent: (recent: RecentSelectionState) => Promise<RecentSelectionState>;
  };
  mcp: {
    getStatus: () => Promise<McpServerStatus>;
    getConfig: () => Promise<McpServerConfig>;
    updateConfig: (next: McpServerConfig) => Promise<McpServerStatus>;
    regenerateToken: () => Promise<McpServerStatus>;
    getActivity: () => Promise<McpActivityEntry[]>;
    clearActivity: () => Promise<void>;
    onStatusChanged: (cb: (status: McpServerStatus) => void) => () => void;
    onActivity: (cb: (entry: McpActivityEntry) => void) => () => void;
  };
  exportFile: {
    markdown: (defaultFilename: string, markdownContent: string) => Promise<boolean>;
    pdf: (defaultFilename: string, htmlDocument: string) => Promise<boolean>;
  };
}

const api: MarioElectronApi = {
  auth: {
    restore: () => ipcRenderer.invoke('auth:restore'),
    signIn: () => ipcRenderer.invoke('auth:signIn'),
    signInOffline: () => ipcRenderer.invoke('auth:signInOffline'),
    signOut: () => ipcRenderer.invoke('auth:signOut'),
  },
  tree: {
    getSnapshot: () => ipcRenderer.invoke('tree:getSnapshot'),
    refresh: () => ipcRenderer.invoke('tree:refresh'),
    syncNow: () => ipcRenderer.invoke('tree:syncNow'),
    createNotebook: (name, colorIndex) =>
      ipcRenderer.invoke('tree:createNotebook', name, colorIndex),
    updateNotebook: (nb) => ipcRenderer.invoke('tree:updateNotebook', nb),
    deleteNotebook: (notebookId) =>
      ipcRenderer.invoke('tree:deleteNotebook', notebookId),
    createSection: (notebookId, name, colorIndex) =>
      ipcRenderer.invoke('tree:createSection', notebookId, name, colorIndex),
    updateSection: (sec) => ipcRenderer.invoke('tree:updateSection', sec),
    deleteSection: (notebookId, sectionId) =>
      ipcRenderer.invoke('tree:deleteSection', notebookId, sectionId),
    createPage: (notebookId, sectionId, title, initialContent) =>
      ipcRenderer.invoke(
        'tree:createPage',
        notebookId,
        sectionId,
        title,
        initialContent,
      ),
    updatePage: (page) => ipcRenderer.invoke('tree:updatePage', page),
    deletePage: (notebookId, sectionId, pageId) =>
      ipcRenderer.invoke('tree:deletePage', notebookId, sectionId, pageId),
    onChanged: (cb) => {
      const listener = (_: unknown, snap: TreeSnapshot) => cb(snap);
      ipcRenderer.on('tree:changed', listener);
      return () => ipcRenderer.removeListener('tree:changed', listener);
    },
  },
  page: {
    loadContent: (pageId, driveFileId, title) =>
      ipcRenderer.invoke('page:loadContent', pageId, driveFileId, title),
    saveContent: (pageId, driveFileId, content) =>
      ipcRenderer.invoke('page:saveContent', pageId, driveFileId, content),
    onChanged: (cb) => {
      const listener = (_: unknown, ev: PageUpdatedEvent) => cb(ev);
      ipcRenderer.on('page:changed', listener);
      return () => ipcRenderer.removeListener('page:changed', listener);
    },
    onNavigate: (cb) => {
      const listener = (_: unknown, ev: NavigateToPageEvent) => cb(ev);
      ipcRenderer.on('page:navigate', listener);
      return () => ipcRenderer.removeListener('page:navigate', listener);
    },
    setActiveSelection: (sel) => ipcRenderer.invoke('app:setActiveSelection', sel),
  },
  share: {
    inviteCollaborator: (notebookId, email, role) =>
      ipcRenderer.invoke('share:inviteCollaborator', notebookId, email, role),
  },
  asset: {
    pickImage: () => ipcRenderer.invoke('asset:pickImage'),
    savePastedImage: (dataUrl) =>
      ipcRenderer.invoke('asset:savePastedImage', dataUrl),
    resolveImage: (url, driveId) =>
      ipcRenderer.invoke('asset:resolveImage', url, driveId),
  },
  ocr: {
    runMinerU: (target) => ipcRenderer.invoke('ocr:runMinerU', target),
    pickAndRunMinerU: () => ipcRenderer.invoke('ocr:pickAndRunMinerU'),
  },
  settings: {
    load: () => ipcRenderer.invoke('settings:load'),
    save: (next) => ipcRenderer.invoke('settings:save', next),
    loadRecent: () => ipcRenderer.invoke('settings:loadRecent'),
    saveRecent: (recent) => ipcRenderer.invoke('settings:saveRecent', recent),
  },
  mcp: {
    getStatus: () => ipcRenderer.invoke('mcp:getStatus'),
    getConfig: () => ipcRenderer.invoke('mcp:getConfig'),
    updateConfig: (next) => ipcRenderer.invoke('mcp:updateConfig', next),
    regenerateToken: () => ipcRenderer.invoke('mcp:regenerateToken'),
    getActivity: () => ipcRenderer.invoke('mcp:getActivity'),
    clearActivity: () => ipcRenderer.invoke('mcp:clearActivity'),
    onStatusChanged: (cb) => {
      const listener = (_: unknown, status: McpServerStatus) => cb(status);
      ipcRenderer.on('mcp:statusChanged', listener);
      return () => ipcRenderer.removeListener('mcp:statusChanged', listener);
    },
    onActivity: (cb) => {
      const listener = (_: unknown, entry: McpActivityEntry) => cb(entry);
      ipcRenderer.on('mcp:activity', listener);
      return () => ipcRenderer.removeListener('mcp:activity', listener);
    },
  },
  exportFile: {
    markdown: (defaultFilename, markdownContent) =>
      ipcRenderer.invoke('export:markdown', defaultFilename, markdownContent),
    pdf: (defaultFilename, htmlDocument) =>
      ipcRenderer.invoke('export:pdf', defaultFilename, htmlDocument),
  },
};

contextBridge.exposeInMainWorld('mario', api);
