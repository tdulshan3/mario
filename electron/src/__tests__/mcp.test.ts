import http from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import {
  callMcpTool,
  MCP_TOOLS,
  type ActiveSelection,
  type McpBackend,
} from '../../electron/mcp-tools';
import { McpHttpServer } from '../../electron/mcp-server';
import type {
  NavigateToPageEvent,
  Notebook,
  NotePage,
  PageContent,
  PageUpdatedEvent,
  Section,
  TreeSnapshot,
} from '../shared/types';
import { emptyPageContent } from '../shared/document-codec';
import { newClientId } from '../shared/ids';

function createMemoryBackend() {
  const notebooks = new Map<string, Notebook>();
  const sections = new Map<string, Section>();
  const pages = new Map<string, NotePage>();
  const contents = new Map<string, PageContent>();
  let activeSelection: ActiveSelection = {
    notebookId: null,
    sectionId: null,
    pageId: null,
  };
  let syncCalls = 0;
  const pageUpdates: PageUpdatedEvent[] = [];
  const navigations: NavigateToPageEvent[] = [];

  const getTreeSnapshot = (): TreeSnapshot => {
    const nbList = Array.from(notebooks.values());
    const sectionsByNotebook: Record<string, Section[]> = {};
    const pagesBySection: Record<string, NotePage[]> = {};
    for (const nb of nbList) {
      const secs = Array.from(sections.values())
        .filter((s) => s.notebookId === nb.id)
        .sort((a, b) => a.order - b.order);
      sectionsByNotebook[nb.id] = secs;
      for (const sec of secs) {
        pagesBySection[`${nb.id}/${sec.id}`] = Array.from(pages.values())
          .filter((p) => p.notebookId === nb.id && p.sectionId === sec.id)
          .sort((a, b) => a.order - b.order);
      }
    }
    return {
      notebooks: nbList,
      sectionsByNotebook,
      pagesBySection,
      syncStatus: {
        pendingChanges: 0,
        syncing: false,
        offlineMode: false,
      },
    };
  };

  const backend: McpBackend = {
    getTreeSnapshot,
    getActiveSelection: () => ({ ...activeSelection }),
    createNotebook: (name, colorIndex = 0) => {
      const now = new Date().toISOString();
      const nb: Notebook = {
        id: newClientId('nb'),
        name,
        ownerId: 'u1',
        collaboratorUids: [],
        colorIndex,
        createdAt: now,
        updatedAt: now,
      };
      notebooks.set(nb.id, nb);
      return nb;
    },
    updateNotebook: (nb) => {
      const updated = { ...nb, updatedAt: new Date().toISOString() };
      notebooks.set(nb.id, updated);
      return updated;
    },
    deleteNotebook: (notebookId) => {
      notebooks.delete(notebookId);
      for (const [id, s] of sections) {
        if (s.notebookId === notebookId) sections.delete(id);
      }
      for (const [id, p] of pages) {
        if (p.notebookId === notebookId) {
          pages.delete(id);
          contents.delete(id);
        }
      }
    },
    createSection: (notebookId, name, colorIndex = 0) => {
      const order = Array.from(sections.values()).filter(
        (s) => s.notebookId === notebookId,
      ).length;
      const sec: Section = {
        id: newClientId('sec'),
        notebookId,
        name,
        colorIndex,
        order,
      };
      sections.set(sec.id, sec);
      return sec;
    },
    updateSection: (sec) => {
      sections.set(sec.id, sec);
      return sec;
    },
    deleteSection: (_notebookId, sectionId) => {
      sections.delete(sectionId);
      for (const [id, p] of pages) {
        if (p.sectionId === sectionId) {
          pages.delete(id);
          contents.delete(id);
        }
      }
    },
    createPage: (notebookId, sectionId, title = 'Untitled page', initialContent) => {
      const order = Array.from(pages.values()).filter(
        (p) => p.notebookId === notebookId && p.sectionId === sectionId,
      ).length;
      const now = new Date().toISOString();
      const page: NotePage = {
        id: newClientId('pg'),
        notebookId,
        sectionId,
        title,
        driveFileId: null,
        order,
        indentLevel: 0,
        createdAt: now,
        updatedAt: now,
      };
      pages.set(page.id, page);
      contents.set(page.id, initialContent ?? emptyPageContent(title));
      return page;
    },
    updatePage: (page) => {
      const updated = { ...page, updatedAt: new Date().toISOString() };
      pages.set(page.id, updated);
      return updated;
    },
    deletePage: (_notebookId, _sectionId, pageId) => {
      pages.delete(pageId);
      contents.delete(pageId);
    },
    loadPageContent: async (pageId, _driveFileId, title = 'Untitled page') => {
      return contents.get(pageId) ?? emptyPageContent(title);
    },
    savePageContent: async (pageId, _driveFileId, content) => {
      contents.set(pageId, content);
    },
    syncNow: async () => {
      syncCalls += 1;
      return getTreeSnapshot();
    },
    notifyPageUpdated: (ev) => {
      pageUpdates.push(ev);
    },
    notifyNavigateToPage: (ev) => {
      activeSelection = {
        notebookId: ev.notebookId,
        sectionId: ev.sectionId,
        pageId: ev.pageId,
      };
      navigations.push(ev);
    },
  };

  return {
    backend,
    pageUpdates,
    navigations,
    getSyncCalls: () => syncCalls,
  };
}

function parseJsonResult(res: { content: Array<{ type: 'text'; text: string }>; isError?: boolean }) {
  expect(res.isError).toBeUndefined();
  return JSON.parse(res.content[0].text) as Record<string, any>;
}

describe('MCP Tools (in-memory backend)', () => {
  it('exposes all 23 tools with object input schemas', () => {
    expect(MCP_TOOLS).toHaveLength(23);
    for (const tool of MCP_TOOLS) {
      expect(tool.name.length).toBeGreaterThan(0);
      expect(tool.description.length).toBeGreaterThan(0);
      expect(tool.inputSchema.type).toBe('object');
    }
  });

  it('covers notebook, section, page CRUD, reading, writing, search, open, and sync', async () => {
    const { backend, pageUpdates, navigations, getSyncCalls } = createMemoryBackend();

    const emptyActive = parseJsonResult(await callMcpTool(backend, 'get_active_page', {}));
    expect(emptyActive.page).toBeNull();

    const nb = parseJsonResult(
      await callMcpTool(backend, 'create_notebook', { name: 'Physics', colorIndex: 2 }),
    );
    const nbList = parseJsonResult(await callMcpTool(backend, 'list_notebooks', {}));
    expect(nbList.notebooks).toHaveLength(1);
    expect(nbList.notebooks[0].name).toBe('Physics');

    const renamedNb = parseJsonResult(
      await callMcpTool(backend, 'rename_notebook', {
        notebookId: nb.id,
        name: 'Applied Physics',
      }),
    );
    expect(renamedNb.name).toBe('Applied Physics');

    const sec = parseJsonResult(
      await callMcpTool(backend, 'create_section', {
        notebookId: nb.id,
        name: 'Mechanics',
      }),
    );
    const secList = parseJsonResult(
      await callMcpTool(backend, 'list_sections', { notebookName: 'Applied Physics' }),
    );
    expect(secList.sections).toHaveLength(1);

    await callMcpTool(backend, 'rename_section', {
      notebookId: nb.id,
      sectionId: sec.id,
      name: 'Classical Mechanics',
    });

    const page = parseJsonResult(
      await callMcpTool(backend, 'create_page', {
        notebookId: nb.id,
        sectionId: sec.id,
        title: 'Newton Laws',
        markdown: '# Laws\n\nForce equals mass times acceleration.',
        open: true,
      }),
    );
    expect(navigations).toHaveLength(1);
    expect(navigations[0].pageId).toBe(page.id);

    const tree = parseJsonResult(await callMcpTool(backend, 'get_workspace_tree', {}));
    expect(tree.activeSelection.pageId).toBe(page.id);
    expect(tree.notebooks[0].sections[0].pages[0].title).toBe('Newton Laws');

    const active = parseJsonResult(await callMcpTool(backend, 'get_active_page', {}));
    expect(active.pageId).toBe(page.id);
    expect(active.markdown).toContain('Force equals mass times acceleration.');
    expect(active.blocks.length).toBeGreaterThanOrEqual(2);

    const listedPages = parseJsonResult(
      await callMcpTool(backend, 'list_pages', {
        notebookId: nb.id,
        sectionName: 'Classical',
      }),
    );
    expect(listedPages.pages).toHaveLength(1);

    // write_page replace / append / prepend
    await callMcpTool(backend, 'write_page', {
      pageId: page.id,
      mode: 'replace',
      markdown: 'Body line',
    });
    await callMcpTool(backend, 'write_page', {
      pageId: page.id,
      mode: 'prepend',
      markdown: '# Intro Heading',
    });
    await callMcpTool(backend, 'write_page', {
      pageId: page.id,
      mode: 'append',
      markdown: 'Closing summary with momentum.',
    });
    expect(pageUpdates.length).toBe(3);

    const readAfterWrite = parseJsonResult(
      await callMcpTool(backend, 'read_page', { pageId: page.id }),
    );
    expect(readAfterWrite.markdown).toContain('# Intro Heading');
    expect(readAfterWrite.markdown).toContain('Body line');
    expect(readAfterWrite.markdown).toContain('Closing summary with momentum.');

    // search_notes matching title and body
    const titleSearch = parseJsonResult(
      await callMcpTool(backend, 'search_notes', { query: 'newton' }),
    );
    expect(titleSearch.count).toBe(1);
    expect(titleSearch.matches[0].matchedIn).toBe('title');

    const bodySearch = parseJsonResult(
      await callMcpTool(backend, 'search_notes', { query: 'momentum' }),
    );
    expect(bodySearch.count).toBe(1);
    expect(bodySearch.matches[0].matchedIn).toBe('content');

    // rename_page, open_page, sync_now
    const renamedPg = parseJsonResult(
      await callMcpTool(backend, 'rename_page', {
        pageId: page.id,
        title: "Newton's Laws of Motion",
      }),
    );
    expect(renamedPg.title).toBe("Newton's Laws of Motion");

    await callMcpTool(backend, 'open_page', { pageId: page.id });
    expect(navigations).toHaveLength(2);

    await callMcpTool(backend, 'sync_now', {});
    expect(getSyncCalls()).toBe(1);

    // delete page, section, notebook
    await callMcpTool(backend, 'delete_page', { pageId: page.id });
    expect(parseJsonResult(await callMcpTool(backend, 'list_pages', {})).pages).toHaveLength(0);

    await callMcpTool(backend, 'delete_section', { notebookId: nb.id, sectionId: sec.id });
    expect(
      parseJsonResult(await callMcpTool(backend, 'list_sections', { notebookId: nb.id })).sections,
    ).toHaveLength(0);

    await callMcpTool(backend, 'delete_notebook', { notebookId: nb.id });
    expect(parseJsonResult(await callMcpTool(backend, 'list_notebooks', {})).notebooks).toHaveLength(
      0,
    );
  });

  it('inserts, replaces, moves, and deletes native blocks', async () => {
    const { backend, pageUpdates } = createMemoryBackend();
    const nb = backend.createNotebook('Notes');
    const sec = backend.createSection(nb.id, 'General');
    const pg = backend.createPage(nb.id, sec.id, 'Blocks');

    const codeRes = parseJsonResult(
      await callMcpTool(backend, 'insert_block', {
        pageId: pg.id,
        type: 'code',
        language: 'ts',
        code: 'const x = 1;',
      }),
    );
    const mathRes = parseJsonResult(
      await callMcpTool(backend, 'insert_block', {
        pageId: pg.id,
        type: 'math_equation',
        formula: 'E = mc^2',
        afterBlockId: codeRes.blockId,
      }),
    );
    const tableRes = parseJsonResult(
      await callMcpTool(backend, 'insert_block', {
        pageId: pg.id,
        type: 'table',
        rows: [
          ['A', 'B'],
          ['1', '2'],
        ],
      }),
    );
    const todoRes = parseJsonResult(
      await callMcpTool(backend, 'insert_block', {
        pageId: pg.id,
        type: 'todo_list',
        text: 'Verify blocks',
        checked: true,
        position: 'start',
      }),
    );

    expect(todoRes.index).toBe(0);
    await callMcpTool(backend, 'replace_block', {
      pageId: pg.id,
      blockId: codeRes.blockId,
      markdown: '```python\nprint(42)\n```',
    });
    await callMcpTool(backend, 'move_block', {
      pageId: pg.id,
      blockId: mathRes.blockId,
    });
    await callMcpTool(backend, 'delete_block', {
      pageId: pg.id,
      blockId: tableRes.blockId,
    });

    const finalRead = parseJsonResult(await callMcpTool(backend, 'read_page', { pageId: pg.id }));
    expect(finalRead.blocks[0].id).toBe(mathRes.blockId);
    expect(finalRead.markdown).toContain('E = mc^2');
    expect(finalRead.markdown).toContain('print(42)');
    expect(finalRead.markdown).toContain('- [x] Verify blocks');
    expect(finalRead.markdown).not.toContain('| A | B |');
    expect(pageUpdates.length).toBe(7);
  });
});

describe('McpHttpServer (Streamable HTTP integration)', () => {
  const servers: McpHttpServer[] = [];

  afterEach(async () => {
    while (servers.length > 0) {
      await servers.pop()!.stop();
    }
  });

  async function startServer(requireAuth = false, authToken = 'secret-token') {
    const mem = createMemoryBackend();
    const server = new McpHttpServer({
      config: { enabled: true, port: 0, requireAuth, authToken },
      backend: mem.backend,
    });
    const status = await server.start();
    servers.push(server);
    return { server, status, mem };
  }

  async function rpcPost(
    url: string,
    body: unknown,
    headers: Record<string, string> = {},
  ) {
    return await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...headers,
      },
      body: JSON.stringify(body),
    });
  }

  it('handles full MCP session lifecycle, tools, resources, and SSE notifications', async () => {
    const { server, status, mem } = await startServer();
    expect(status.running).toBe(true);
    const baseUrl = `http://127.0.0.1:${status.port}`;

    // Health
    const healthRes = await fetch(`${baseUrl}/health`);
    expect(healthRes.status).toBe(200);
    const health = (await healthRes.json()) as { ok: boolean; endpoint: string };
    expect(health.ok).toBe(true);
    expect(health.endpoint).toBe(status.endpointUrl);

    // Initialize
    const initRes = await rpcPost(status.endpointUrl, {
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: '2025-03-26',
        clientInfo: { name: 'vitest-client', version: '1.0.0' },
        capabilities: {},
      },
    });
    expect(initRes.status).toBe(200);
    const sessionId = initRes.headers.get('mcp-session-id');
    expect(sessionId).toBeTruthy();
    const initBody = (await initRes.json()) as any;
    expect(initBody.result.protocolVersion).toBe('2025-03-26');
    expect(initBody.result.serverInfo.name).toBe('mario');
    expect(initBody.result.capabilities.tools).toBeDefined();
    expect(initBody.result.capabilities.resources).toBeDefined();

    const sessionHeaders = { 'Mcp-Session-Id': sessionId! };

    // Notification -> 202
    const notifRes = await rpcPost(
      status.endpointUrl,
      { jsonrpc: '2.0', method: 'notifications/initialized' },
      sessionHeaders,
    );
    expect(notifRes.status).toBe(202);

    // tools/list
    const listRes = await rpcPost(
      status.endpointUrl,
      { jsonrpc: '2.0', id: 2, method: 'tools/list' },
      sessionHeaders,
    );
    const listJson = (await listRes.json()) as any;
    expect(listJson.result.tools).toHaveLength(23);

    // tools/call create_page & write_page
    const nb = mem.backend.createNotebook('Work');
    const sec = mem.backend.createSection(nb.id, 'Specs');
    const createRes = await rpcPost(
      status.endpointUrl,
      {
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: {
          name: 'create_page',
          arguments: { notebookId: nb.id, sectionId: sec.id, title: 'MCP Spec' },
        },
      },
      sessionHeaders,
    );
    const createdPage = JSON.parse(((await createRes.json()) as any).result.content[0].text);

    await rpcPost(
      status.endpointUrl,
      {
        jsonrpc: '2.0',
        id: 4,
        method: 'tools/call',
        params: {
          name: 'write_page',
          arguments: { pageId: createdPage.id, markdown: 'Hello from HTTP MCP!' },
        },
      },
      sessionHeaders,
    );
    expect(server.getActivity().some((a) => a.toolName === 'write_page' && a.ok)).toBe(true);

    // resources/list & resources/read
    const resList = (await (
      await rpcPost(
        status.endpointUrl,
        { jsonrpc: '2.0', id: 5, method: 'resources/list' },
        sessionHeaders,
      )
    ).json()) as any;
    expect(resList.result.resources.some((r: any) => r.uri === 'mario://workspace/tree')).toBe(true);
    expect(
      resList.result.resources.some((r: any) => r.uri === `mario://pages/${createdPage.id}`),
    ).toBe(true);

    const treeResource = (await (
      await rpcPost(
        status.endpointUrl,
        {
          jsonrpc: '2.0',
          id: 6,
          method: 'resources/read',
          params: { uri: 'mario://workspace/tree' },
        },
        sessionHeaders,
      )
    ).json()) as any;
    expect(treeResource.result.contents[0].mimeType).toBe('application/json');

    const pageResource = (await (
      await rpcPost(
        status.endpointUrl,
        {
          jsonrpc: '2.0',
          id: 7,
          method: 'resources/read',
          params: { uri: `mario://pages/${createdPage.id}` },
        },
        sessionHeaders,
      )
    ).json()) as any;
    expect(pageResource.result.contents[0].text).toContain('Hello from HTTP MCP!');

    // SSE notification
    const sseData = await new Promise<string>((resolve, reject) => {
      const req = http.request(
        {
          hostname: '127.0.0.1',
          port: status.port,
          path: '/mcp',
          method: 'GET',
          headers: {
            Accept: 'text/event-stream',
            'Mcp-Session-Id': sessionId!,
          },
        },
        (res) => {
          let buf = '';
          res.on('data', (chunk) => {
            buf += chunk.toString('utf8');
            if (buf.includes('notifications/resources/list_changed')) {
              req.destroy();
              resolve(buf);
            }
          });
          setTimeout(() => server.notifyResourcesChanged(), 30);
        },
      );
      req.on('error', (err) => {
        if (err.message.includes('socket hang up')) return;
        reject(err);
      });
      req.end();
    });
    expect(sseData).toContain('notifications/resources/list_changed');

    // DELETE terminates session
    const delRes = await fetch(status.endpointUrl, {
      method: 'DELETE',
      headers: sessionHeaders,
    });
    expect(delRes.status).toBe(204);

    const afterDelRes = await rpcPost(
      status.endpointUrl,
      { jsonrpc: '2.0', id: 8, method: 'ping' },
      sessionHeaders,
    );
    expect(afterDelRes.status).toBe(404);
  });

  it('rejects cross-origin requests and enforces optional bearer auth', async () => {
    const { status } = await startServer(true, 'top-secret-token');

    const badOrigin = await rpcPost(
      status.endpointUrl,
      { jsonrpc: '2.0', id: 1, method: 'ping' },
      {
        Origin: 'https://evil.example',
        Authorization: 'Bearer top-secret-token',
      },
    );
    expect(badOrigin.status).toBe(403);

    const missingAuth = await rpcPost(status.endpointUrl, {
      jsonrpc: '2.0',
      id: 2,
      method: 'ping',
    });
    expect(missingAuth.status).toBe(401);

    const wrongAuth = await rpcPost(
      status.endpointUrl,
      { jsonrpc: '2.0', id: 3, method: 'ping' },
      { Authorization: 'Bearer wrong-token' },
    );
    expect(wrongAuth.status).toBe(401);

    const validAuth = await rpcPost(
      status.endpointUrl,
      { jsonrpc: '2.0', id: 4, method: 'ping' },
      { Authorization: 'Bearer top-secret-token' },
    );
    expect(validAuth.status).toBe(200);
    const body = (await validAuth.json()) as any;
    expect(body.result).toEqual({});
  });
});
