import crypto from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import type {
  McpActivityEntry,
  McpServerConfig,
  McpServerStatus,
} from '../src/shared/types';
import {
  callMcpTool,
  listMcpResources,
  listMcpResourceTemplates,
  MCP_TOOLS,
  readMcpResource,
  type McpBackend,
} from './mcp-tools';

const SERVER_NAME = 'mario';
const SERVER_VERSION = '2.0.1';
const BIND_HOST = '127.0.0.1';
const DEFAULT_PROTOCOL_VERSION = '2025-03-26';
const SUPPORTED_PROTOCOL_VERSIONS = new Set([
  '2025-06-18',
  '2025-03-26',
  '2024-11-05',
]);
const MAX_BODY_BYTES = 10 * 1024 * 1024;
const MAX_ACTIVITY = 50;
const SSE_HEARTBEAT_MS = 25000;

interface JsonRpcRequest {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
}

interface JsonRpcResponse {
  jsonrpc: '2.0';
  id: string | number | null;
  result?: unknown;
  error?: { code: number; message: string; data?: unknown };
}

interface McpSession {
  id: string;
  createdAt: string;
  protocolVersion: string;
  sseStreams: Set<http.ServerResponse>;
}

export interface McpHttpServerOptions {
  config: McpServerConfig;
  backend: McpBackend;
  onStatusChanged?: (status: McpServerStatus) => void;
  onActivity?: (entry: McpActivityEntry) => void;
}

function isLocalHostname(hostname: string): boolean {
  const h = hostname.toLowerCase();
  return h === '127.0.0.1' || h === 'localhost' || h === '[::1]' || h === '::1';
}

function parseHostHeader(rawHost: string | undefined): string | null {
  if (!rawHost) return null;
  const trimmed = rawHost.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith('[')) {
    const close = trimmed.indexOf(']');
    if (close < 0) return null;
    return trimmed.slice(0, close + 1);
  }
  const colon = trimmed.indexOf(':');
  return colon >= 0 ? trimmed.slice(0, colon) : trimmed;
}

function isAllowedOrigin(origin: string): boolean {
  if (origin === 'null') return false;
  if (origin.startsWith('file://') || origin.startsWith('app://')) return true;
  try {
    const parsed = new URL(origin);
    return isLocalHostname(parsed.hostname);
  } catch {
    return false;
  }
}

function safeTokenEqual(provided: string, expected: string): boolean {
  const a = Buffer.from(provided, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export class McpHttpServer {
  private config: McpServerConfig;
  private readonly backend: McpBackend;
  private readonly onStatusChanged?: (status: McpServerStatus) => void;
  private readonly onActivity?: (entry: McpActivityEntry) => void;

  private server: http.Server | null = null;
  private boundPort: number;
  private running = false;
  private lastError: string | null = null;
  private lastRequestAt: string | null = null;
  private sessions = new Map<string, McpSession>();
  private globalSseStreams = new Set<http.ServerResponse>();
  private activity: McpActivityEntry[] = [];
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;

  constructor(opts: McpHttpServerOptions) {
    this.config = { ...opts.config };
    this.boundPort = opts.config.port;
    this.backend = opts.backend;
    this.onStatusChanged = opts.onStatusChanged;
    this.onActivity = opts.onActivity;
  }

  getStatus(): McpServerStatus {
    const port = this.running ? this.boundPort : this.config.port;
    return {
      enabled: this.config.enabled,
      running: this.running,
      host: BIND_HOST,
      port,
      endpointUrl: `http://${BIND_HOST}:${port}/mcp`,
      requireAuth: this.config.requireAuth,
      authToken: this.config.authToken,
      activeSessions: this.sessions.size,
      lastRequestAt: this.lastRequestAt,
      error: this.lastError,
      tools: MCP_TOOLS.map((t) => ({ name: t.name, description: t.description })),
    };
  }

  getActivity(): McpActivityEntry[] {
    return [...this.activity];
  }

  clearActivity(): void {
    this.activity = [];
  }

  private emitStatus(): void {
    this.onStatusChanged?.(this.getStatus());
  }

  private recordActivity(entry: Omit<McpActivityEntry, 'id' | 'timestamp'>): void {
    const full: McpActivityEntry = {
      id: crypto.randomUUID(),
      timestamp: new Date().toISOString(),
      ...entry,
    };
    this.activity = [full, ...this.activity].slice(0, MAX_ACTIVITY);
    this.onActivity?.(full);
  }

  async start(): Promise<McpServerStatus> {
    if (this.server) return this.getStatus();
    if (!this.config.enabled) {
      this.running = false;
      this.lastError = null;
      this.emitStatus();
      return this.getStatus();
    }

    const server = http.createServer((req, res) => {
      void this.handleRequest(req, res);
    });

    this.lastError = null;
    await new Promise<void>((resolve) => {
      const onError = (err: Error) => {
        this.running = false;
        this.server = null;
        this.lastError = err.message || 'Failed to start MCP server';
        resolve();
      };
      server.once('error', onError);
      server.listen(this.config.port, BIND_HOST, () => {
        server.removeListener('error', onError);
        const addr = server.address() as AddressInfo | null;
        this.boundPort = addr?.port ?? this.config.port;
        this.server = server;
        this.running = true;
        this.lastError = null;
        this.startHeartbeat();
        resolve();
      });
    });

    this.emitStatus();
    return this.getStatus();
  }

  async stop(): Promise<McpServerStatus> {
    this.stopHeartbeat();
    for (const res of this.globalSseStreams) {
      try {
        res.end();
      } catch {
        // ignore
      }
    }
    this.globalSseStreams.clear();
    for (const session of this.sessions.values()) {
      for (const res of session.sseStreams) {
        try {
          res.end();
        } catch {
          // ignore
        }
      }
      session.sseStreams.clear();
    }
    this.sessions.clear();

    const server = this.server;
    this.server = null;
    this.running = false;

    if (server) {
      await new Promise<void>((resolve) => {
        const closeAll = (server as unknown as { closeAllConnections?: () => void })
          .closeAllConnections;
        server.close(() => resolve());
        closeAll?.call(server);
      });
    }

    this.emitStatus();
    return this.getStatus();
  }

  async reconfigure(nextConfig: McpServerConfig): Promise<McpServerStatus> {
    await this.stop();
    this.config = { ...nextConfig };
    this.boundPort = nextConfig.port;
    this.lastError = null;
    if (this.config.enabled) {
      return this.start();
    }
    this.emitStatus();
    return this.getStatus();
  }

  notifyResourcesChanged(): void {
    const payload =
      'event: message\ndata: {"jsonrpc":"2.0","method":"notifications/resources/list_changed"}\n\n';
    for (const res of this.globalSseStreams) {
      try {
        if (!res.writableEnded) res.write(payload);
      } catch {
        this.globalSseStreams.delete(res);
      }
    }
  }

  private startHeartbeat(): void {
    this.stopHeartbeat();
    this.heartbeatTimer = setInterval(() => {
      for (const res of this.globalSseStreams) {
        try {
          if (!res.writableEnded) res.write(': ping\n\n');
        } catch {
          this.globalSseStreams.delete(res);
        }
      }
    }, SSE_HEARTBEAT_MS);
    this.heartbeatTimer.unref?.();
  }

  private stopHeartbeat(): void {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
  }

  private applyCors(origin: string | undefined, res: http.ServerResponse): void {
    if (!origin || !isAllowedOrigin(origin)) return;
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
    res.setHeader(
      'Access-Control-Allow-Headers',
      'Content-Type, Accept, Authorization, Mcp-Session-Id, MCP-Protocol-Version',
    );
    res.setHeader('Access-Control-Expose-Headers', 'Mcp-Session-Id');
  }

  private sendJson(res: http.ServerResponse, status: number, body: unknown): void {
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(body));
  }

  private async readBody(req: http.IncomingMessage): Promise<string> {
    return new Promise((resolve, reject) => {
      const chunks: Buffer[] = [];
      let total = 0;
      req.on('data', (chunk: Buffer) => {
        total += chunk.length;
        if (total > MAX_BODY_BYTES) {
          reject(new Error('Request body exceeds 10 MiB limit'));
          req.destroy();
          return;
        }
        chunks.push(chunk);
      });
      req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
      req.on('error', reject);
    });
  }

  private async handleRequest(
    req: http.IncomingMessage,
    res: http.ServerResponse,
  ): Promise<void> {
    const host = parseHostHeader(req.headers.host);
    if (!host || !isLocalHostname(host)) {
      this.sendJson(res, 403, { error: 'Forbidden host' });
      return;
    }

    const originHeader =
      typeof req.headers.origin === 'string' ? req.headers.origin : undefined;
    if (originHeader && !isAllowedOrigin(originHeader)) {
      this.sendJson(res, 403, { error: 'Forbidden origin' });
      return;
    }
    this.applyCors(originHeader, res);

    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }

    const rawUrl = req.url ?? '/';
    const pathname = rawUrl.split('?')[0];

    if (pathname === '/health' && req.method === 'GET') {
      this.sendJson(res, 200, {
        ok: true,
        server: SERVER_NAME,
        version: SERVER_VERSION,
        endpoint: `http://${BIND_HOST}:${this.boundPort}/mcp`,
      });
      return;
    }

    if (pathname !== '/mcp') {
      this.sendJson(res, 404, { error: 'Not found' });
      return;
    }

    if (this.config.requireAuth) {
      const authHeader =
        typeof req.headers.authorization === 'string'
          ? req.headers.authorization
          : '';
      const prefix = 'Bearer ';
      const provided = authHeader.startsWith(prefix)
        ? authHeader.slice(prefix.length).trim()
        : '';
      if (!provided || !safeTokenEqual(provided, this.config.authToken)) {
        res.setHeader('WWW-Authenticate', 'Bearer');
        this.sendJson(res, 401, { error: 'Unauthorized' });
        return;
      }
    }

    if (req.method === 'GET') {
      this.handleSse(req, res);
      return;
    }

    if (req.method === 'DELETE') {
      this.handleDelete(req, res);
      return;
    }

    if (req.method === 'POST') {
      await this.handlePost(req, res);
      return;
    }

    res.setHeader('Allow', 'GET, POST, DELETE, OPTIONS');
    this.sendJson(res, 405, { error: 'Method not allowed' });
  }

  private handleSse(req: http.IncomingMessage, res: http.ServerResponse): void {
    const accept = typeof req.headers.accept === 'string' ? req.headers.accept : '';
    if (!accept.includes('text/event-stream')) {
      res.setHeader('Allow', 'POST, DELETE, OPTIONS');
      this.sendJson(res, 405, { error: 'Method not allowed; Accept text/event-stream required for GET.' });
      return;
    }

    const sessionIdHeader =
      typeof req.headers['mcp-session-id'] === 'string'
        ? req.headers['mcp-session-id'].trim()
        : '';
    let session: McpSession | undefined;
    if (sessionIdHeader) {
      session = this.sessions.get(sessionIdHeader);
      if (!session) {
        this.sendJson(res, 404, {
          jsonrpc: '2.0',
          error: { code: -32001, message: 'Session not found' },
          id: null,
        });
        return;
      }
    }

    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
    });
    res.write(': connected\n\n');

    this.globalSseStreams.add(res);
    session?.sseStreams.add(res);

    const cleanup = () => {
      this.globalSseStreams.delete(res);
      session?.sseStreams.delete(res);
    };
    req.on('close', cleanup);
    res.on('close', cleanup);
  }

  private handleDelete(req: http.IncomingMessage, res: http.ServerResponse): void {
    const sessionIdHeader =
      typeof req.headers['mcp-session-id'] === 'string'
        ? req.headers['mcp-session-id'].trim()
        : '';
    if (!sessionIdHeader || !this.sessions.has(sessionIdHeader)) {
      this.sendJson(res, 404, {
        jsonrpc: '2.0',
        error: { code: -32001, message: 'Session not found' },
        id: null,
      });
      return;
    }
    const session = this.sessions.get(sessionIdHeader)!;
    for (const stream of session.sseStreams) {
      this.globalSseStreams.delete(stream);
      try {
        stream.end();
      } catch {
        // ignore
      }
    }
    session.sseStreams.clear();
    this.sessions.delete(sessionIdHeader);
    this.emitStatus();
    res.writeHead(204);
    res.end();
  }

  private async handlePost(
    req: http.IncomingMessage,
    res: http.ServerResponse,
  ): Promise<void> {
    let rawBody: string;
    try {
      rawBody = await this.readBody(req);
    } catch (err) {
      this.sendJson(res, 413, {
        jsonrpc: '2.0',
        error: {
          code: -32700,
          message: err instanceof Error ? err.message : 'Request body too large',
        },
        id: null,
      });
      return;
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(rawBody);
    } catch {
      this.sendJson(res, 400, {
        jsonrpc: '2.0',
        error: { code: -32700, message: 'Parse error' },
        id: null,
      });
      return;
    }

    const isBatch = Array.isArray(parsed);
    const messages = (isBatch ? parsed : [parsed]) as JsonRpcRequest[];
    if (messages.length === 0) {
      this.sendJson(res, 400, {
        jsonrpc: '2.0',
        error: { code: -32600, message: 'Invalid Request' },
        id: null,
      });
      return;
    }

    const sessionIdHeader =
      typeof req.headers['mcp-session-id'] === 'string'
        ? req.headers['mcp-session-id'].trim()
        : '';
    const hasInitialize = messages.some((m) => m && m.method === 'initialize');

    if (!hasInitialize && sessionIdHeader && !this.sessions.has(sessionIdHeader)) {
      this.sendJson(res, 404, {
        jsonrpc: '2.0',
        error: { code: -32001, message: 'Session not found' },
        id: null,
      });
      return;
    }

    this.lastRequestAt = new Date().toISOString();
    let newSessionId: string | null = null;
    const responses: JsonRpcResponse[] = [];

    for (const msg of messages) {
      if (!msg || typeof msg !== 'object' || typeof msg.method !== 'string') {
        responses.push({
          jsonrpc: '2.0',
          id: msg && 'id' in msg ? (msg.id ?? null) : null,
          error: { code: -32600, message: 'Invalid Request' },
        });
        continue;
      }

      const isNotification = msg.id === undefined;
      const result = await this.dispatchMessage(msg, (sid) => {
        newSessionId = sid;
      });
      if (!isNotification && result) {
        responses.push(result);
      }
    }

    if (newSessionId) {
      res.setHeader('Mcp-Session-Id', newSessionId);
      this.emitStatus();
    }

    if (responses.length === 0) {
      res.writeHead(202);
      res.end();
      return;
    }

    this.sendJson(res, 200, isBatch ? responses : responses[0]);
  }

  private async dispatchMessage(
    msg: JsonRpcRequest,
    onNewSession: (sessionId: string) => void,
  ): Promise<JsonRpcResponse | null> {
    const id = msg.id ?? null;
    const method = msg.method!;
    const params =
      msg.params && typeof msg.params === 'object' ? msg.params : {};
    const started = Date.now();

    try {
      switch (method) {
        case 'initialize': {
          const requestedVersion =
            typeof params.protocolVersion === 'string'
              ? params.protocolVersion
              : DEFAULT_PROTOCOL_VERSION;
          const protocolVersion = SUPPORTED_PROTOCOL_VERSIONS.has(requestedVersion)
            ? requestedVersion
            : DEFAULT_PROTOCOL_VERSION;
          const sessionId = crypto.randomUUID();
          this.sessions.set(sessionId, {
            id: sessionId,
            createdAt: new Date().toISOString(),
            protocolVersion,
            sseStreams: new Set(),
          });
          onNewSession(sessionId);

          const clientInfo = params.clientInfo as { name?: string } | undefined;
          this.recordActivity({
            method,
            ok: true,
            durationMs: Date.now() - started,
            summary: clientInfo?.name
              ? `Connected: ${clientInfo.name}`
              : 'Session initialized',
          });

          return {
            jsonrpc: '2.0',
            id,
            result: {
              protocolVersion,
              capabilities: {
                tools: { listChanged: false },
                resources: { subscribe: false, listChanged: true },
                prompts: { listChanged: false },
              },
              serverInfo: {
                name: SERVER_NAME,
                version: SERVER_VERSION,
              },
              instructions:
                'Mario desktop notes MCP server. Use get_workspace_tree or get_active_page first to discover notebooks, sections, and pages. Edits update the live Mario editor immediately.',
            },
          };
        }

        case 'notifications/initialized':
        case 'notifications/cancelled':
          return null;

        case 'ping':
          return { jsonrpc: '2.0', id, result: {} };

        case 'tools/list':
          return {
            jsonrpc: '2.0',
            id,
            result: { tools: MCP_TOOLS },
          };

        case 'tools/call': {
          const toolName = typeof params.name === 'string' ? params.name : '';
          if (!toolName) {
            return {
              jsonrpc: '2.0',
              id,
              error: { code: -32602, message: 'Missing tool name' },
            };
          }
          const output = await callMcpTool(this.backend, toolName, params.arguments);
          this.recordActivity({
            method,
            toolName,
            ok: !output.isError,
            durationMs: Date.now() - started,
            summary: output.summary,
          });
          return {
            jsonrpc: '2.0',
            id,
            result: {
              content: output.content,
              ...(output.isError ? { isError: true } : {}),
            },
          };
        }

        case 'resources/list':
          return {
            jsonrpc: '2.0',
            id,
            result: { resources: listMcpResources(this.backend) },
          };

        case 'resources/templates/list':
          return {
            jsonrpc: '2.0',
            id,
            result: { resourceTemplates: listMcpResourceTemplates() },
          };

        case 'resources/read': {
          const uri = typeof params.uri === 'string' ? params.uri : '';
          if (!uri) {
            return {
              jsonrpc: '2.0',
              id,
              error: { code: -32602, message: 'Missing resource uri' },
            };
          }
          try {
            const content = await readMcpResource(this.backend, uri);
            this.recordActivity({
              method,
              ok: true,
              durationMs: Date.now() - started,
              summary: uri,
            });
            return {
              jsonrpc: '2.0',
              id,
              result: { contents: [content] },
            };
          } catch (err) {
            const message = err instanceof Error ? err.message : String(err);
            this.recordActivity({
              method,
              ok: false,
              durationMs: Date.now() - started,
              summary: message,
            });
            return {
              jsonrpc: '2.0',
              id,
              error: { code: -32002, message },
            };
          }
        }

        case 'prompts/list':
          return { jsonrpc: '2.0', id, result: { prompts: [] } };

        default:
          return {
            jsonrpc: '2.0',
            id,
            error: { code: -32601, message: `Method not found: ${method}` },
          };
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.recordActivity({
        method,
        ok: false,
        durationMs: Date.now() - started,
        summary: message,
      });
      return {
        jsonrpc: '2.0',
        id,
        error: { code: -32603, message },
      };
    }
  }
}
