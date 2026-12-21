import type {
  AppFlowyNode,
  NavigateToPageEvent,
  Notebook,
  NotePage,
  PageContent,
  PageUpdatedEvent,
  Section,
  TreeSnapshot,
  WorkbookData,
} from '../src/shared/types';
import {
  documentToMarkdown,
  ensureNodeIds,
  makeCodeNode,
  makeDividerNode,
  makeHeadingNode,
  makeHtmlNode,
  makeListNode,
  makeMathNode,
  makeParagraphNode,
  makeQuoteNode,
  makeSpreadsheetNode,
  makeTableNode,
  markdownToDocument,
  markdownToNodes,
  normalizeWorkbook,
  renderBlocksForPrompt,
} from '../src/shared/document-codec';

export interface ActiveSelection {
  notebookId: string | null;
  sectionId: string | null;
  pageId: string | null;
}

export interface McpBackend {
  getTreeSnapshot(): TreeSnapshot;
  getActiveSelection(): ActiveSelection;
  createNotebook(name: string, colorIndex?: number): Notebook;
  updateNotebook(nb: Notebook): Notebook;
  deleteNotebook(notebookId: string): void;
  createSection(notebookId: string, name: string, colorIndex?: number): Section;
  updateSection(sec: Section): Section;
  deleteSection(notebookId: string, sectionId: string): void;
  createPage(
    notebookId: string,
    sectionId: string,
    title?: string,
    initialContent?: PageContent,
  ): NotePage;
  updatePage(page: NotePage): NotePage;
  deletePage(notebookId: string, sectionId: string, pageId: string): void;
  loadPageContent(
    pageId: string,
    driveFileId: string | null,
    title?: string,
  ): Promise<PageContent>;
  savePageContent(
    pageId: string,
    driveFileId: string | null,
    content: PageContent,
  ): Promise<void>;
  syncNow(): Promise<TreeSnapshot>;
  notifyPageUpdated(event: PageUpdatedEvent): void;
  notifyNavigateToPage(event: NavigateToPageEvent): void;
}

export interface McpToolDefinition {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export interface McpToolResult {
  content: Array<{ type: 'text'; text: string }>;
  isError?: boolean;
}

export interface McpToolCallOutput extends McpToolResult {
  summary: string;
}

export interface McpResource {
  uri: string;
  name: string;
  description?: string;
  mimeType: string;
}

export interface McpResourceTemplate {
  uriTemplate: string;
  name: string;
  description?: string;
  mimeType: string;
}

export interface McpResourceContent {
  uri: string;
  mimeType: string;
  text: string;
}

const BLOCK_TYPES = [
  'paragraph',
  'heading',
  'bulleted_list',
  'numbered_list',
  'todo_list',
  'quote',
  'divider',
  'code',
  'math_equation',
  'table',
  'spreadsheet',
  'html',
] as const;

const BLOCK_FIELDS_SCHEMA: Record<string, unknown> = {
  type: {
    type: 'string',
    enum: [...BLOCK_TYPES],
    description: 'Native Mario block type.',
  },
  text: { type: 'string', description: 'Text content (paragraph, heading, list item, todo, quote).' },
  level: { type: 'integer', minimum: 1, maximum: 6, description: 'Heading level (1-6).' },
  checked: { type: 'boolean', description: 'Checked state for todo_list blocks.' },
  code: { type: 'string', description: 'Code source for code blocks.' },
  language: { type: 'string', description: 'Language identifier for code blocks.' },
  formula: { type: 'string', description: 'LaTeX formula for math_equation blocks.' },
  rows: {
    type: 'array',
    items: { type: 'array', items: { type: 'string' } },
    description: '2D cell array for table or spreadsheet blocks.',
  },
  html: { type: 'string', description: 'Raw HTML content for html blocks.' },
};

export const MCP_TOOLS: McpToolDefinition[] = [
  {
    name: 'get_workspace_tree',
    description: 'Return the full hierarchy of notebooks, sections, pages, and the active selection.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'list_notebooks',
    description: 'List all notebooks with section and page counts.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'list_sections',
    description: 'List sections inside a notebook by notebookId or notebookName.',
    inputSchema: {
      type: 'object',
      properties: {
        notebookId: { type: 'string' },
        notebookName: { type: 'string' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'list_pages',
    description: 'List pages filtered by optional notebookId/notebookName and sectionId/sectionName.',
    inputSchema: {
      type: 'object',
      properties: {
        notebookId: { type: 'string' },
        notebookName: { type: 'string' },
        sectionId: { type: 'string' },
        sectionName: { type: 'string' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'search_notes',
    description: 'Full-text case-insensitive search across page titles and contents.',
    inputSchema: {
      type: 'object',
      required: ['query'],
      properties: {
        query: { type: 'string' },
        notebookId: { type: 'string' },
        limit: { type: 'integer', minimum: 1, maximum: 100 },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'read_page',
    description: 'Read a page as Markdown and optional block listing by pageId or title.',
    inputSchema: {
      type: 'object',
      properties: {
        pageId: { type: 'string' },
        title: { type: 'string' },
        notebook: { type: 'string' },
        section: { type: 'string' },
        includeBlocks: { type: 'boolean' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'get_active_page',
    description: 'Read the page currently open in Mario.',
    inputSchema: {
      type: 'object',
      properties: {
        includeBlocks: { type: 'boolean' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'write_page',
    description: 'Write Markdown content to a page (replace, append, or prepend) and update the live editor.',
    inputSchema: {
      type: 'object',
      required: ['pageId', 'markdown'],
      properties: {
        pageId: { type: 'string' },
        markdown: { type: 'string' },
        mode: { type: 'string', enum: ['replace', 'append', 'prepend'] },
        title: { type: 'string' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'insert_block',
    description: 'Insert a single native Mario block at the start, end, or after a specific blockId.',
    inputSchema: {
      type: 'object',
      required: ['pageId', 'type'],
      properties: {
        pageId: { type: 'string' },
        position: { type: 'string', enum: ['start', 'end'] },
        afterBlockId: { type: 'string' },
        ...BLOCK_FIELDS_SCHEMA,
      },
      additionalProperties: false,
    },
  },
  {
    name: 'replace_block',
    description: 'Replace an existing block by blockId using Markdown or a structured block definition.',
    inputSchema: {
      type: 'object',
      required: ['pageId', 'blockId'],
      properties: {
        pageId: { type: 'string' },
        blockId: { type: 'string' },
        markdown: { type: 'string' },
        ...BLOCK_FIELDS_SCHEMA,
      },
      additionalProperties: false,
    },
  },
  {
    name: 'delete_block',
    description: 'Delete a block by blockId from a page.',
    inputSchema: {
      type: 'object',
      required: ['pageId', 'blockId'],
      properties: {
        pageId: { type: 'string' },
        blockId: { type: 'string' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'move_block',
    description: 'Move a block to after afterBlockId, or to the top of the page when afterBlockId is omitted.',
    inputSchema: {
      type: 'object',
      required: ['pageId', 'blockId'],
      properties: {
        pageId: { type: 'string' },
        blockId: { type: 'string' },
        afterBlockId: { type: 'string' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'create_notebook',
    description: 'Create a new notebook.',
    inputSchema: {
      type: 'object',
      required: ['name'],
      properties: {
        name: { type: 'string' },
        colorIndex: { type: 'integer', minimum: 0, maximum: 20 },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'rename_notebook',
    description: 'Rename an existing notebook.',
    inputSchema: {
      type: 'object',
      required: ['notebookId', 'name'],
      properties: {
        notebookId: { type: 'string' },
        name: { type: 'string' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'delete_notebook',
    description: 'Delete a notebook and all of its sections and pages.',
    inputSchema: {
      type: 'object',
      required: ['notebookId'],
      properties: {
        notebookId: { type: 'string' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'create_section',
    description: 'Create a new section inside a notebook.',
    inputSchema: {
      type: 'object',
      required: ['notebookId', 'name'],
      properties: {
        notebookId: { type: 'string' },
        name: { type: 'string' },
        colorIndex: { type: 'integer', minimum: 0, maximum: 20 },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'rename_section',
    description: 'Rename an existing section.',
    inputSchema: {
      type: 'object',
      required: ['notebookId', 'sectionId', 'name'],
      properties: {
        notebookId: { type: 'string' },
        sectionId: { type: 'string' },
        name: { type: 'string' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'delete_section',
    description: 'Delete a section and all of its pages.',
    inputSchema: {
      type: 'object',
      required: ['notebookId', 'sectionId'],
      properties: {
        notebookId: { type: 'string' },
        sectionId: { type: 'string' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'create_page',
    description: 'Create a new page inside a section, optionally seeded with Markdown and opened in Mario.',
    inputSchema: {
      type: 'object',
      required: ['notebookId', 'sectionId', 'title'],
      properties: {
        notebookId: { type: 'string' },
        sectionId: { type: 'string' },
        title: { type: 'string' },
        markdown: { type: 'string' },
        open: { type: 'boolean' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'rename_page',
    description: 'Rename a page and update the live editor if it is open.',
    inputSchema: {
      type: 'object',
      required: ['pageId', 'title'],
      properties: {
        pageId: { type: 'string' },
        title: { type: 'string' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'delete_page',
    description: 'Delete a page by pageId.',
    inputSchema: {
      type: 'object',
      required: ['pageId'],
      properties: {
        pageId: { type: 'string' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'open_page',
    description: 'Navigate the Mario desktop window to open a page.',
    inputSchema: {
      type: 'object',
      required: ['pageId'],
      properties: {
        pageId: { type: 'string' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'sync_now',
    description: 'Flush pending local changes and sync with cloud storage.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
];

// ── Lookup & formatting helpers ─────────────────────────────────────────────

function asString(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function asOptionalString(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function asOptionalInt(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined;
  return Math.trunc(value);
}

function jsonResult(payload: unknown, summary: string): McpToolCallOutput {
  return {
    content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }],
    summary,
  };
}

function errorResult(message: string, summary?: string): McpToolCallOutput {
  return {
    content: [{ type: 'text', text: message }],
    isError: true,
    summary: summary ?? message,
  };
}

interface PageLocation {
  notebook: Notebook;
  section: Section;
  page: NotePage;
}

function allPageLocations(snap: TreeSnapshot): PageLocation[] {
  const out: PageLocation[] = [];
  for (const notebook of snap.notebooks) {
    const sections = snap.sectionsByNotebook[notebook.id] ?? [];
    for (const section of sections) {
      const pages = snap.pagesBySection[`${notebook.id}/${section.id}`] ?? [];
      for (const page of pages) {
        out.push({ notebook, section, page });
      }
    }
  }
  return out;
}

function findNotebook(
  snap: TreeSnapshot,
  notebookId?: string,
  notebookName?: string,
): Notebook | null {
  if (notebookId) {
    const hit = snap.notebooks.find((n) => n.id === notebookId);
    if (hit) return hit;
  }
  if (notebookName) {
    const needle = notebookName.toLowerCase();
    return (
      snap.notebooks.find((n) => n.name.toLowerCase() === needle) ??
      snap.notebooks.find((n) => n.name.toLowerCase().includes(needle)) ??
      null
    );
  }
  return null;
}

function findSection(
  snap: TreeSnapshot,
  notebookId: string,
  sectionId?: string,
  sectionName?: string,
): Section | null {
  const sections = snap.sectionsByNotebook[notebookId] ?? [];
  if (sectionId) {
    const hit = sections.find((s) => s.id === sectionId);
    if (hit) return hit;
  }
  if (sectionName) {
    const needle = sectionName.toLowerCase();
    return (
      sections.find((s) => s.name.toLowerCase() === needle) ??
      sections.find((s) => s.name.toLowerCase().includes(needle)) ??
      null
    );
  }
  return null;
}

function findPageById(snap: TreeSnapshot, pageId: string): PageLocation | null {
  return allPageLocations(snap).find((loc) => loc.page.id === pageId) ?? null;
}

function findPage(
  snap: TreeSnapshot,
  args: { pageId?: string; title?: string; notebook?: string; section?: string },
): PageLocation | null {
  if (args.pageId) {
    return findPageById(snap, args.pageId);
  }
  if (!args.title) return null;
  const titleNeedle = args.title.toLowerCase();
  const nbNeedle = args.notebook?.toLowerCase();
  const secNeedle = args.section?.toLowerCase();

  const candidates = allPageLocations(snap).filter((loc) => {
    if (nbNeedle) {
      const nbMatch =
        loc.notebook.id === args.notebook ||
        loc.notebook.name.toLowerCase().includes(nbNeedle);
      if (!nbMatch) return false;
    }
    if (secNeedle) {
      const secMatch =
        loc.section.id === args.section ||
        loc.section.name.toLowerCase().includes(secNeedle);
      if (!secMatch) return false;
    }
    return true;
  });

  return (
    candidates.find((c) => c.page.title.toLowerCase() === titleNeedle) ??
    candidates.find((c) => c.page.title.toLowerCase().includes(titleNeedle)) ??
    null
  );
}

function normalizeRows(raw: unknown): string[][] {
  if (!Array.isArray(raw)) return [['']];
  const rows = raw
    .filter((r): r is unknown[] => Array.isArray(r))
    .map((r) => r.map((c) => (c == null ? '' : String(c))));
  return rows.length > 0 ? rows : [['']];
}

function rowsToWorkbook(rows: string[][], name = 'Sheet1'): WorkbookData {
  const numRows = Math.max(1, rows.length);
  const numCols = Math.max(1, rows.reduce((m, r) => Math.max(m, r.length), 1));
  const cells: Record<string, string> = {};
  const colLabel = (idx: number): string => {
    let n = idx + 1;
    let label = '';
    while (n > 0) {
      const rem = (n - 1) % 26;
      label = String.fromCharCode(65 + rem) + label;
      n = Math.floor((n - 1) / 26);
    }
    return label;
  };
  for (let r = 0; r < rows.length; r++) {
    for (let c = 0; c < rows[r].length; c++) {
      const val = rows[r][c];
      if (val !== '') {
        cells[`${colLabel(c)}${r + 1}`] = val;
      }
    }
  }
  return normalizeWorkbook({
    workbook: {
      activeIndex: 0,
      sheets: [{ name, rows: numRows, cols: numCols, cells }],
    },
  });
}

function buildBlockNode(args: Record<string, unknown>): AppFlowyNode {
  const type = asString(args.type).trim();
  const text = asString(args.text);
  switch (type) {
    case 'paragraph':
      return makeParagraphNode(text);
    case 'heading':
      return makeHeadingNode(asOptionalInt(args.level) ?? 2, text);
    case 'bulleted_list':
      return makeListNode('bulleted_list', text);
    case 'numbered_list':
      return makeListNode('numbered_list', text);
    case 'todo_list':
      return makeListNode('todo_list', text, Boolean(args.checked));
    case 'quote':
      return makeQuoteNode(text);
    case 'divider':
      return makeDividerNode();
    case 'code': {
      const code = typeof args.code === 'string' ? args.code : text;
      const language = asOptionalString(args.language) ?? 'plaintext';
      return makeCodeNode(code, language);
    }
    case 'math_equation': {
      const formula = typeof args.formula === 'string' ? args.formula : text;
      return makeMathNode(formula);
    }
    case 'table':
      return makeTableNode(normalizeRows(args.rows));
    case 'spreadsheet':
      return makeSpreadsheetNode(rowsToWorkbook(normalizeRows(args.rows)));
    case 'html': {
      const html = typeof args.html === 'string' ? args.html : text;
      return makeHtmlNode(html);
    }
    default:
      throw new Error(
        `Unsupported block type "${type}". Expected one of: ${BLOCK_TYPES.join(', ')}`,
      );
  }
}

async function buildReadPagePayload(
  backend: McpBackend,
  loc: PageLocation,
  includeBlocks: boolean,
): Promise<Record<string, unknown>> {
  const rawContent = await backend.loadPageContent(
    loc.page.id,
    loc.page.driveFileId,
    loc.page.title,
  );
  const doc = ensureNodeIds(rawContent.document);
  const markdown = documentToMarkdown(doc);
  const payload: Record<string, unknown> = {
    pageId: loc.page.id,
    title: loc.page.title,
    notebookId: loc.notebook.id,
    notebookName: loc.notebook.name,
    sectionId: loc.section.id,
    sectionName: loc.section.name,
    createdAt: loc.page.createdAt,
    updatedAt: loc.page.updatedAt,
    markdown,
  };
  if (includeBlocks) {
    payload.blocks = doc.children.map((node) => ({
      id: node.id,
      type: node.type,
      markdown: documentToMarkdown({ type: 'page', children: [node] }),
    }));
    payload.blockListing = renderBlocksForPrompt(doc);
  }
  return payload;
}

async function persistPageContent(
  backend: McpBackend,
  loc: PageLocation,
  nextContent: PageContent,
  titleOverride?: string,
): Promise<{ page: NotePage; content: PageContent }> {
  const normalizedDoc = ensureNodeIds(nextContent.document);
  const now = new Date().toISOString();
  const nextTitle = titleOverride !== undefined ? titleOverride : loc.page.title;
  const stampedContent: PageContent = {
    ...nextContent,
    document: normalizedDoc,
    title: nextTitle,
    updatedAt: now,
  };
  await backend.savePageContent(loc.page.id, loc.page.driveFileId, stampedContent);
  const updatedPage = backend.updatePage({
    ...loc.page,
    title: nextTitle,
    updatedAt: now,
  });
  backend.notifyPageUpdated({
    pageId: updatedPage.id,
    notebookId: updatedPage.notebookId,
    sectionId: updatedPage.sectionId,
    content: stampedContent,
  });
  return { page: updatedPage, content: stampedContent };
}

function makeSnippet(text: string, queryLower: string): string {
  const idx = text.toLowerCase().indexOf(queryLower);
  if (idx < 0) return text.slice(0, 140).trim();
  const start = Math.max(0, idx - 50);
  const end = Math.min(text.length, idx + queryLower.length + 90);
  const prefix = start > 0 ? '…' : '';
  const suffix = end < text.length ? '…' : '';
  return `${prefix}${text.slice(start, end).replace(/\s+/g, ' ').trim()}${suffix}`;
}

// ── Tool Execution ──────────────────────────────────────────────────────────

export async function callMcpTool(
  backend: McpBackend,
  name: string,
  rawArgs: unknown,
): Promise<McpToolCallOutput> {
  const args =
    rawArgs && typeof rawArgs === 'object' && !Array.isArray(rawArgs)
      ? (rawArgs as Record<string, unknown>)
      : {};

  try {
    const snap = backend.getTreeSnapshot();

    switch (name) {
      case 'get_workspace_tree': {
        const notebooks = snap.notebooks.map((nb) => {
          const sections = (snap.sectionsByNotebook[nb.id] ?? []).map((sec) => {
            const pages = (snap.pagesBySection[`${nb.id}/${sec.id}`] ?? []).map((pg) => ({
              id: pg.id,
              title: pg.title,
              order: pg.order,
              updatedAt: pg.updatedAt,
            }));
            return {
              id: sec.id,
              name: sec.name,
              colorIndex: sec.colorIndex,
              order: sec.order,
              pages,
            };
          });
          return {
            id: nb.id,
            name: nb.name,
            colorIndex: nb.colorIndex,
            updatedAt: nb.updatedAt,
            sections,
          };
        });
        const totalPages = notebooks.reduce(
          (acc, nb) => acc + nb.sections.reduce((sAcc, s) => sAcc + s.pages.length, 0),
          0,
        );
        return jsonResult(
          {
            activeSelection: backend.getActiveSelection(),
            syncStatus: snap.syncStatus,
            notebooks,
          },
          `${notebooks.length} notebooks, ${totalPages} pages`,
        );
      }

      case 'list_notebooks': {
        const notebooks = snap.notebooks.map((nb) => {
          const sections = snap.sectionsByNotebook[nb.id] ?? [];
          const pageCount = sections.reduce(
            (sum, s) => sum + (snap.pagesBySection[`${nb.id}/${s.id}`] ?? []).length,
            0,
          );
          return {
            id: nb.id,
            name: nb.name,
            colorIndex: nb.colorIndex,
            sectionCount: sections.length,
            pageCount,
            updatedAt: nb.updatedAt,
          };
        });
        return jsonResult({ notebooks }, `Listed ${notebooks.length} notebooks`);
      }

      case 'list_sections': {
        const nb = findNotebook(
          snap,
          asOptionalString(args.notebookId),
          asOptionalString(args.notebookName),
        );
        if (!nb) return errorResult('Notebook not found. Provide a valid notebookId or notebookName.');
        const sections = (snap.sectionsByNotebook[nb.id] ?? []).map((s) => ({
          id: s.id,
          notebookId: s.notebookId,
          name: s.name,
          colorIndex: s.colorIndex,
          order: s.order,
          pageCount: (snap.pagesBySection[`${nb.id}/${s.id}`] ?? []).length,
        }));
        return jsonResult(
          { notebookId: nb.id, notebookName: nb.name, sections },
          `Listed ${sections.length} sections in "${nb.name}"`,
        );
      }

      case 'list_pages': {
        const nbId = asOptionalString(args.notebookId);
        const nbName = asOptionalString(args.notebookName);
        const secId = asOptionalString(args.sectionId);
        const secName = asOptionalString(args.sectionName);

        let targetNb: Notebook | null = null;
        if (nbId || nbName) {
          targetNb = findNotebook(snap, nbId, nbName);
          if (!targetNb) return errorResult('Notebook not found.');
        }

        const locations = allPageLocations(snap).filter((loc) => {
          if (targetNb && loc.notebook.id !== targetNb.id) return false;
          if (secId && loc.section.id !== secId) return false;
          if (secName) {
            const needle = secName.toLowerCase();
            if (!loc.section.name.toLowerCase().includes(needle)) return false;
          }
          return true;
        });

        const pages = locations.map((loc) => ({
          id: loc.page.id,
          title: loc.page.title,
          notebookId: loc.notebook.id,
          notebookName: loc.notebook.name,
          sectionId: loc.section.id,
          sectionName: loc.section.name,
          order: loc.page.order,
          updatedAt: loc.page.updatedAt,
        }));
        return jsonResult({ pages }, `Listed ${pages.length} pages`);
      }

      case 'search_notes': {
        const query = asOptionalString(args.query);
        if (!query) return errorResult('query is required.');
        const queryLower = query.toLowerCase();
        const nbFilter = asOptionalString(args.notebookId);
        const limit = Math.min(100, Math.max(1, asOptionalInt(args.limit) ?? 20));

        const matches: Array<{
          pageId: string;
          title: string;
          notebookId: string;
          notebookName: string;
          sectionId: string;
          sectionName: string;
          matchedIn: 'title' | 'content' | 'both';
          snippet: string;
          updatedAt: string;
        }> = [];

        for (const loc of allPageLocations(snap)) {
          if (nbFilter && loc.notebook.id !== nbFilter) continue;
          const titleHit = loc.page.title.toLowerCase().includes(queryLower);
          const content = await backend.loadPageContent(
            loc.page.id,
            loc.page.driveFileId,
            loc.page.title,
          );
          const md = documentToMarkdown(content.document);
          const contentHit = md.toLowerCase().includes(queryLower);
          if (!titleHit && !contentHit) continue;
          matches.push({
            pageId: loc.page.id,
            title: loc.page.title,
            notebookId: loc.notebook.id,
            notebookName: loc.notebook.name,
            sectionId: loc.section.id,
            sectionName: loc.section.name,
            matchedIn: titleHit && contentHit ? 'both' : titleHit ? 'title' : 'content',
            snippet: contentHit ? makeSnippet(md, queryLower) : loc.page.title,
            updatedAt: loc.page.updatedAt,
          });
          if (matches.length >= limit) break;
        }
        return jsonResult(
          { query, count: matches.length, matches },
          `${matches.length} matches for "${query}"`,
        );
      }

      case 'read_page': {
        const includeBlocks = args.includeBlocks !== false;
        const loc = findPage(snap, {
          pageId: asOptionalString(args.pageId),
          title: asOptionalString(args.title),
          notebook: asOptionalString(args.notebook),
          section: asOptionalString(args.section),
        });
        if (!loc) return errorResult('Page not found. Provide a valid pageId or title.');
        const payload = await buildReadPagePayload(backend, loc, includeBlocks);
        return jsonResult(payload, `Read "${loc.page.title}"`);
      }

      case 'get_active_page': {
        const active = backend.getActiveSelection();
        if (!active.pageId) {
          return jsonResult(
            { activeSelection: active, page: null, message: 'No page is currently open in Mario.' },
            'No active page',
          );
        }
        const loc = findPageById(snap, active.pageId);
        if (!loc) {
          return jsonResult(
            { activeSelection: active, page: null, message: 'The previously active page was not found.' },
            'Active page missing',
          );
        }
        const includeBlocks = args.includeBlocks !== false;
        const payload = await buildReadPagePayload(backend, loc, includeBlocks);
        return jsonResult(payload, `Read active page "${loc.page.title}"`);
      }

      case 'write_page': {
        const pageId = asOptionalString(args.pageId);
        if (!pageId) return errorResult('pageId is required.');
        if (typeof args.markdown !== 'string') return errorResult('markdown string is required.');
        const loc = findPageById(snap, pageId);
        if (!loc) return errorResult(`Page not found: ${pageId}`);

        const mode = asOptionalString(args.mode) ?? 'replace';
        if (!['replace', 'append', 'prepend'].includes(mode)) {
          return errorResult('mode must be "replace", "append", or "prepend".');
        }

        const current = await backend.loadPageContent(
          loc.page.id,
          loc.page.driveFileId,
          loc.page.title,
        );
        const newNodes = markdownToNodes(args.markdown);
        let children: AppFlowyNode[];
        if (mode === 'append') {
          children = [...(current.document.children ?? []), ...newNodes];
        } else if (mode === 'prepend') {
          children = [...newNodes, ...(current.document.children ?? [])];
        } else {
          children = newNodes.length > 0 ? newNodes : [makeParagraphNode('')];
        }

        const nextTitle = asOptionalString(args.title);
        const { page, content } = await persistPageContent(
          backend,
          loc,
          { ...current, document: { type: 'page', children } },
          nextTitle,
        );
        return jsonResult(
          {
            pageId: page.id,
            title: page.title,
            mode,
            blockCount: content.document.children.length,
            updatedAt: page.updatedAt,
          },
          `${mode === 'replace' ? 'Replaced' : mode === 'append' ? 'Appended to' : 'Prepended to'} "${page.title}"`,
        );
      }

      case 'insert_block': {
        const pageId = asOptionalString(args.pageId);
        if (!pageId) return errorResult('pageId is required.');
        const loc = findPageById(snap, pageId);
        if (!loc) return errorResult(`Page not found: ${pageId}`);

        const block = buildBlockNode(args);
        const current = await backend.loadPageContent(
          loc.page.id,
          loc.page.driveFileId,
          loc.page.title,
        );
        const children = [...ensureNodeIds(current.document).children];
        const afterBlockId = asOptionalString(args.afterBlockId);
        const position = asOptionalString(args.position) ?? 'end';

        let insertIndex = children.length;
        if (afterBlockId) {
          const idx = children.findIndex((n) => n.id === afterBlockId);
          if (idx < 0) return errorResult(`Block not found: ${afterBlockId}`);
          insertIndex = idx + 1;
        } else if (position === 'start') {
          insertIndex = 0;
        }

        children.splice(insertIndex, 0, block);
        const { content } = await persistPageContent(backend, loc, {
          ...current,
          document: { type: 'page', children },
        });
        const insertedId = content.document.children[insertIndex]?.id;
        return jsonResult(
          {
            pageId: loc.page.id,
            blockId: insertedId,
            type: block.type,
            index: insertIndex,
            blockCount: content.document.children.length,
          },
          `Inserted ${block.type} in "${loc.page.title}"`,
        );
      }

      case 'replace_block': {
        const pageId = asOptionalString(args.pageId);
        const blockId = asOptionalString(args.blockId);
        if (!pageId || !blockId) return errorResult('pageId and blockId are required.');
        const loc = findPageById(snap, pageId);
        if (!loc) return errorResult(`Page not found: ${pageId}`);

        const current = await backend.loadPageContent(
          loc.page.id,
          loc.page.driveFileId,
          loc.page.title,
        );
        const children = [...ensureNodeIds(current.document).children];
        const idx = children.findIndex((n) => n.id === blockId);
        if (idx < 0) return errorResult(`Block not found: ${blockId}`);

        let replacements: AppFlowyNode[];
        if (typeof args.markdown === 'string') {
          replacements = markdownToNodes(args.markdown);
          if (replacements.length === 0) replacements = [makeParagraphNode('')];
        } else if (asOptionalString(args.type)) {
          replacements = [buildBlockNode(args)];
        } else {
          return errorResult('Provide either markdown or a block type definition.');
        }

        if (replacements.length === 1) {
          replacements[0] = { ...replacements[0], id: blockId };
        }
        children.splice(idx, 1, ...replacements);

        const { content } = await persistPageContent(backend, loc, {
          ...current,
          document: { type: 'page', children },
        });
        return jsonResult(
          {
            pageId: loc.page.id,
            replacedBlockId: blockId,
            insertedCount: replacements.length,
            blockCount: content.document.children.length,
          },
          `Replaced block ${blockId} in "${loc.page.title}"`,
        );
      }

      case 'delete_block': {
        const pageId = asOptionalString(args.pageId);
        const blockId = asOptionalString(args.blockId);
        if (!pageId || !blockId) return errorResult('pageId and blockId are required.');
        const loc = findPageById(snap, pageId);
        if (!loc) return errorResult(`Page not found: ${pageId}`);

        const current = await backend.loadPageContent(
          loc.page.id,
          loc.page.driveFileId,
          loc.page.title,
        );
        const existing = ensureNodeIds(current.document).children;
        const idx = existing.findIndex((n) => n.id === blockId);
        if (idx < 0) return errorResult(`Block not found: ${blockId}`);

        const children = existing.filter((n) => n.id !== blockId);
        if (children.length === 0) {
          children.push(makeParagraphNode(''));
        }
        const { content } = await persistPageContent(backend, loc, {
          ...current,
          document: { type: 'page', children },
        });
        return jsonResult(
          {
            pageId: loc.page.id,
            deletedBlockId: blockId,
            blockCount: content.document.children.length,
          },
          `Deleted block ${blockId} from "${loc.page.title}"`,
        );
      }

      case 'move_block': {
        const pageId = asOptionalString(args.pageId);
        const blockId = asOptionalString(args.blockId);
        if (!pageId || !blockId) return errorResult('pageId and blockId are required.');
        const loc = findPageById(snap, pageId);
        if (!loc) return errorResult(`Page not found: ${pageId}`);

        const current = await backend.loadPageContent(
          loc.page.id,
          loc.page.driveFileId,
          loc.page.title,
        );
        const children = [...ensureNodeIds(current.document).children];
        const fromIdx = children.findIndex((n) => n.id === blockId);
        if (fromIdx < 0) return errorResult(`Block not found: ${blockId}`);

        const afterBlockId = asOptionalString(args.afterBlockId);
        const [moved] = children.splice(fromIdx, 1);

        let targetIdx = 0;
        if (afterBlockId) {
          const afterIdx = children.findIndex((n) => n.id === afterBlockId);
          if (afterIdx < 0) return errorResult(`Target block not found: ${afterBlockId}`);
          targetIdx = afterIdx + 1;
        }
        children.splice(targetIdx, 0, moved);

        await persistPageContent(backend, loc, {
          ...current,
          document: { type: 'page', children },
        });
        return jsonResult(
          { pageId: loc.page.id, blockId, index: targetIdx },
          `Moved block ${blockId} in "${loc.page.title}"`,
        );
      }

      case 'create_notebook': {
        const nbName = asOptionalString(args.name);
        if (!nbName) return errorResult('name is required.');
        const nb = backend.createNotebook(nbName, asOptionalInt(args.colorIndex));
        return jsonResult(nb, `Created notebook "${nb.name}"`);
      }

      case 'rename_notebook': {
        const notebookId = asOptionalString(args.notebookId);
        const nbName = asOptionalString(args.name);
        if (!notebookId || !nbName) return errorResult('notebookId and name are required.');
        const existing = findNotebook(snap, notebookId);
        if (!existing) return errorResult(`Notebook not found: ${notebookId}`);
        const updated = backend.updateNotebook({ ...existing, name: nbName });
        return jsonResult(updated, `Renamed notebook to "${updated.name}"`);
      }

      case 'delete_notebook': {
        const notebookId = asOptionalString(args.notebookId);
        if (!notebookId) return errorResult('notebookId is required.');
        const existing = findNotebook(snap, notebookId);
        if (!existing) return errorResult(`Notebook not found: ${notebookId}`);
        backend.deleteNotebook(existing.id);
        return jsonResult(
          { deleted: true, notebookId: existing.id, name: existing.name },
          `Deleted notebook "${existing.name}"`,
        );
      }

      case 'create_section': {
        const notebookId = asOptionalString(args.notebookId);
        const secName = asOptionalString(args.name);
        if (!notebookId || !secName) return errorResult('notebookId and name are required.');
        const nb = findNotebook(snap, notebookId);
        if (!nb) return errorResult(`Notebook not found: ${notebookId}`);
        const sec = backend.createSection(nb.id, secName, asOptionalInt(args.colorIndex));
        return jsonResult(sec, `Created section "${sec.name}"`);
      }

      case 'rename_section': {
        const notebookId = asOptionalString(args.notebookId);
        const sectionId = asOptionalString(args.sectionId);
        const secName = asOptionalString(args.name);
        if (!notebookId || !sectionId || !secName) {
          return errorResult('notebookId, sectionId, and name are required.');
        }
        const sec = findSection(snap, notebookId, sectionId);
        if (!sec) return errorResult(`Section not found: ${sectionId}`);
        const updated = backend.updateSection({ ...sec, name: secName });
        return jsonResult(updated, `Renamed section to "${updated.name}"`);
      }

      case 'delete_section': {
        const notebookId = asOptionalString(args.notebookId);
        const sectionId = asOptionalString(args.sectionId);
        if (!notebookId || !sectionId) {
          return errorResult('notebookId and sectionId are required.');
        }
        const sec = findSection(snap, notebookId, sectionId);
        if (!sec) return errorResult(`Section not found: ${sectionId}`);
        backend.deleteSection(notebookId, sectionId);
        return jsonResult(
          { deleted: true, notebookId, sectionId, name: sec.name },
          `Deleted section "${sec.name}"`,
        );
      }

      case 'create_page': {
        const notebookId = asOptionalString(args.notebookId);
        const sectionId = asOptionalString(args.sectionId);
        const title = asOptionalString(args.title);
        if (!notebookId || !sectionId || !title) {
          return errorResult('notebookId, sectionId, and title are required.');
        }
        const sec = findSection(snap, notebookId, sectionId);
        if (!sec) return errorResult(`Section not found: ${sectionId} in notebook ${notebookId}`);

        let initialContent: PageContent | undefined;
        if (typeof args.markdown === 'string') {
          initialContent = {
            document: ensureNodeIds(markdownToDocument(args.markdown)),
            title,
            createdAt: new Date().toISOString(),
          };
        }

        const page = backend.createPage(notebookId, sectionId, title, initialContent);
        if (args.open === true) {
          backend.notifyNavigateToPage({
            notebookId: page.notebookId,
            sectionId: page.sectionId,
            pageId: page.id,
          });
        }
        return jsonResult(
          { ...page, opened: args.open === true },
          `Created page "${page.title}"`,
        );
      }

      case 'rename_page': {
        const pageId = asOptionalString(args.pageId);
        const title = asOptionalString(args.title);
        if (!pageId || !title) return errorResult('pageId and title are required.');
        const loc = findPageById(snap, pageId);
        if (!loc) return errorResult(`Page not found: ${pageId}`);

        const current = await backend.loadPageContent(
          loc.page.id,
          loc.page.driveFileId,
          loc.page.title,
        );
        const { page } = await persistPageContent(backend, loc, current, title);
        return jsonResult(page, `Renamed page to "${page.title}"`);
      }

      case 'delete_page': {
        const pageId = asOptionalString(args.pageId);
        if (!pageId) return errorResult('pageId is required.');
        const loc = findPageById(snap, pageId);
        if (!loc) return errorResult(`Page not found: ${pageId}`);
        backend.deletePage(loc.notebook.id, loc.section.id, loc.page.id);
        return jsonResult(
          { deleted: true, pageId: loc.page.id, title: loc.page.title },
          `Deleted page "${loc.page.title}"`,
        );
      }

      case 'open_page': {
        const pageId = asOptionalString(args.pageId);
        if (!pageId) return errorResult('pageId is required.');
        const loc = findPageById(snap, pageId);
        if (!loc) return errorResult(`Page not found: ${pageId}`);
        backend.notifyNavigateToPage({
          notebookId: loc.notebook.id,
          sectionId: loc.section.id,
          pageId: loc.page.id,
        });
        return jsonResult(
          {
            opened: true,
            notebookId: loc.notebook.id,
            sectionId: loc.section.id,
            pageId: loc.page.id,
            title: loc.page.title,
          },
          `Opened "${loc.page.title}"`,
        );
      }

      case 'sync_now': {
        const updated = await backend.syncNow();
        return jsonResult({ syncStatus: updated.syncStatus }, 'Synced workspace');
      }

      default:
        return errorResult(`Unknown tool: ${name}`, `Unknown tool "${name}"`);
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return errorResult(message, `Error in ${name}: ${message}`);
  }
}

// ── Resources ───────────────────────────────────────────────────────────────

export function listMcpResources(backend: McpBackend): McpResource[] {
  const snap = backend.getTreeSnapshot();
  const resources: McpResource[] = [
    {
      uri: 'mario://workspace/tree',
      name: 'Workspace Tree',
      description: 'JSON hierarchy of notebooks, sections, and pages in Mario.',
      mimeType: 'application/json',
    },
  ];
  for (const loc of allPageLocations(snap)) {
    resources.push({
      uri: `mario://pages/${loc.page.id}`,
      name: `${loc.notebook.name} / ${loc.section.name} / ${loc.page.title}`,
      description: `Mario note page updated ${loc.page.updatedAt}`,
      mimeType: 'text/markdown',
    });
  }
  return resources;
}

export function listMcpResourceTemplates(): McpResourceTemplate[] {
  return [
    {
      uriTemplate: 'mario://pages/{pageId}',
      name: 'Mario Note Page',
      description: 'Read a Mario note page as Markdown by its pageId.',
      mimeType: 'text/markdown',
    },
  ];
}

export async function readMcpResource(
  backend: McpBackend,
  uri: string,
): Promise<McpResourceContent> {
  if (uri === 'mario://workspace/tree') {
    const snap = backend.getTreeSnapshot();
    const payload = {
      activeSelection: backend.getActiveSelection(),
      syncStatus: snap.syncStatus,
      notebooks: snap.notebooks.map((nb) => ({
        ...nb,
        sections: (snap.sectionsByNotebook[nb.id] ?? []).map((sec) => ({
          ...sec,
          pages: snap.pagesBySection[`${nb.id}/${sec.id}`] ?? [],
        })),
      })),
    };
    return {
      uri,
      mimeType: 'application/json',
      text: JSON.stringify(payload, null, 2),
    };
  }

  const pagePrefix = 'mario://pages/';
  if (uri.startsWith(pagePrefix)) {
    const pageId = decodeURIComponent(uri.slice(pagePrefix.length));
    const snap = backend.getTreeSnapshot();
    const loc = findPageById(snap, pageId);
    if (!loc) {
      throw new Error(`Page resource not found: ${uri}`);
    }
    const content = await backend.loadPageContent(
      loc.page.id,
      loc.page.driveFileId,
      loc.page.title,
    );
    const md = documentToMarkdown(content.document);
    return {
      uri,
      mimeType: 'text/markdown',
      text: `# ${loc.page.title}\n\n${md}`.trimEnd() + '\n',
    };
  }

  throw new Error(`Unsupported resource URI: ${uri}`);
}
