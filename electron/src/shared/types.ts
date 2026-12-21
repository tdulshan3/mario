export type CollaboratorRole = 'owner' | 'editor' | 'viewer';

export interface Collaborator {
  uid: string;
  email: string;
  role: CollaboratorRole;
}

export interface Notebook {
  id: string;
  name: string;
  ownerId: string;
  collaboratorUids: string[];
  colorIndex: number;
  createdAt: string;
  updatedAt: string;
  collaborators?: Collaborator[];
  invitedEmails?: string[];
}

export interface Section {
  id: string;
  notebookId: string;
  name: string;
  colorIndex: number;
  order: number;
}

export interface NotePage {
  id: string;
  sectionId: string;
  notebookId: string;
  title: string;
  driveFileId: string | null;
  order: number;
  indentLevel: number;
  createdAt: string;
  updatedAt: string;
}

export interface DeltaAttributes {
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  strikethrough?: boolean;
  code?: boolean;
  href?: string | null;
  text_color?: string | null;
  bg_color?: string | null;
  font_size?: number | null;
  font_family?: string | null;
  [key: string]: unknown;
}

export interface DeltaOp {
  insert: string;
  attributes?: DeltaAttributes;
}

export interface StrokePoint {
  x: number;
  y: number;
  p: number;
}

export type StrokeMode = 'pen' | 'highlighter' | 'eraser';

export interface Stroke {
  points: StrokePoint[];
  color: number; // ARGB int e.g. 0xFF000000
  width: number;
  mode: StrokeMode;
}

export interface SheetData {
  name: string;
  rows: number;
  cols: number;
  cells: Record<string, string>;
}

export interface WorkbookData {
  activeIndex: number;
  sheets: SheetData[];
}

export interface AppFlowyNode {
  id?: string; // 6-char runtime block ID for AI prompt & editor keying
  type:
    | 'paragraph'
    | 'heading'
    | 'bulleted_list'
    | 'numbered_list'
    | 'todo_list'
    | 'quote'
    | 'divider'
    | 'table'
    | 'table/cell'
    | 'code'
    | 'math_equation'
    | 'drawing'
    | 'spreadsheet'
    | 'audio_clip'
    | 'image'
    | string;
  data: {
    delta?: DeltaOp[];
    level?: number;
    align?: 'left' | 'center' | 'right';
    checked?: boolean;
    number?: number;
    // code block
    code?: string;
    language?: string;
    // math_equation block
    formula?: string;
    // drawing block
    strokes?: Stroke[];
    width?: number;
    height?: number;
    // spreadsheet block
    workbook?: WorkbookData | string;
    // audio_clip block
    path?: string;
    transcript?: string;
    durationMs?: number;
    // image block
    url?: string;
    drive_id?: string;
    ocr_lines?: string[];
    ocr_dismissed?: boolean;
    // table block
    colsLen?: number;
    rowsLen?: number;
    colWidths?: Record<string, number>;
    rowPosition?: number;
    colPosition?: number;
    [key: string]: unknown;
  };
  children?: AppFlowyNode[];
}

export interface AppFlowyDocument {
  type: 'page';
  children: AppFlowyNode[];
}

export interface PageContent {
  document: AppFlowyDocument;
  title: string;
  createdAt?: string;
  updatedAt?: string;
  strokes?: Stroke[];
  assetIds?: string[];
  rawHtmlOverride?: string;
}

export type MarioThemeMode = 'system' | 'light' | 'white' | 'night' | 'black';
export type CanvasWidth = 'narrow' | 'medium' | 'full';
export type BlockAlign = 'left' | 'center' | 'right' | 'justify';

export interface RecentPageEntry {
  notebookId: string;
  sectionId: string;
  pageId: string;
  openedAt: string;
}

export interface RecentSelectionState {
  notebookId: string | null;
  sectionId: string | null;
  pageId: string | null;
  byNotebook: Record<string, { sectionId: string | null; pageId: string | null }>;
  bySection: Record<string, string>;
  recentPages: RecentPageEntry[];
}

export interface SettingsState {
  themeMode: MarioThemeMode;
  fontScale: number;
  canvasWidth: CanvasWidth;
  autoCorrectMath: boolean;
  spellCheck: boolean;
  holdToRecord: boolean;
  voiceLocale: string;
  offlineMode: boolean;
  recentSelection?: RecentSelectionState;
}

export interface AuthUser {
  uid: string;
  email: string;
  displayName: string;
  photoUrl?: string;
}

export interface SyncStatus {
  pendingChanges: number;
  syncing: boolean;
  lastError?: string | null;
  offlineMode: boolean;
}

export interface TreeSnapshot {
  notebooks: Notebook[];
  sectionsByNotebook: Record<string, Section[]>;
  pagesBySection: Record<string, NotePage[]>; // key: `${notebookId}/${sectionId}`
  syncStatus: SyncStatus;
}

export interface McpServerConfig {
  enabled: boolean;
  port: number;
  requireAuth: boolean;
  authToken: string;
}

export interface McpToolSummary {
  name: string;
  description: string;
}

export interface McpServerStatus {
  enabled: boolean;
  running: boolean;
  host: string;
  port: number;
  endpointUrl: string;
  requireAuth: boolean;
  authToken: string;
  activeSessions: number;
  lastRequestAt: string | null;
  error: string | null;
  tools: McpToolSummary[];
}

export interface McpActivityEntry {
  id: string;
  timestamp: string;
  method: string;
  toolName?: string;
  ok: boolean;
  durationMs: number;
  summary?: string;
}

export interface PageUpdatedEvent {
  pageId: string;
  notebookId: string;
  sectionId: string;
  content: PageContent;
}

export interface NavigateToPageEvent {
  notebookId: string;
  sectionId: string;
  pageId: string;
}
