import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Button,
  Disclosure,
  Inspector,
  Row,
  SegmentedControl,
  Spacer,
  Switch,
} from '../macos/macos';
import type { McpActivityEntry, McpServerStatus } from '../shared/types';

export interface McpInspectorPanelProps {
  onOpenMcpSettings: () => void;
}

type SnippetTab = 'json' | 'cli' | 'url';

const MIN_WIDTH = 320;
const MAX_WIDTH = 520;
const DEFAULT_WIDTH = 340;

function formatShortTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleTimeString(undefined, {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

function buildJsonSnippet(status: McpServerStatus): string {
  const serverEntry: Record<string, unknown> = {
    url: status.endpointUrl,
  };
  if (status.requireAuth) {
    serverEntry.headers = {
      Authorization: `Bearer ${status.authToken}`,
    };
  }
  return JSON.stringify({ mcpServers: { mario: serverEntry } }, null, 2);
}

function buildCliSnippet(status: McpServerStatus): string {
  if (status.requireAuth) {
    return `claude mcp add --transport http mario ${status.endpointUrl} --header "Authorization: Bearer ${status.authToken}"`;
  }
  return `claude mcp add --transport http mario ${status.endpointUrl}`;
}

export function McpInspectorPanel({ onOpenMcpSettings }: McpInspectorPanelProps) {
  const [width, setWidth] = useState(DEFAULT_WIDTH);
  const [status, setStatus] = useState<McpServerStatus | null>(null);
  const [activity, setActivity] = useState<McpActivityEntry[]>([]);
  const [snippetTab, setSnippetTab] = useState<SnippetTab>('json');
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [toggling, setToggling] = useState(false);
  const dragStartRef = useRef<{ x: number; width: number } | null>(null);

  useEffect(() => {
    let cancelled = false;
    void Promise.all([
      window.mario.mcp.getStatus(),
      window.mario.mcp.getActivity(),
    ]).then(([st, act]) => {
      if (cancelled) return;
      setStatus(st);
      setActivity(act);
    });
    const offStatus = window.mario.mcp.onStatusChanged((next) => {
      setStatus(next);
    });
    const offActivity = window.mario.mcp.onActivity((entry) => {
      setActivity((prev) => [entry, ...prev].slice(0, 50));
    });
    return () => {
      cancelled = true;
      offStatus();
      offActivity();
    };
  }, []);

  useEffect(() => {
    const onMouseMove = (e: MouseEvent) => {
      const drag = dragStartRef.current;
      if (!drag) return;
      const next = Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, drag.width + (drag.x - e.clientX)));
      setWidth(next);
    };
    const onMouseUp = () => {
      dragStartRef.current = null;
      document.body.style.cursor = '';
    };
    window.addEventListener('mousemove', onMouseMove);
    window.addEventListener('mouseup', onMouseUp);
    return () => {
      window.removeEventListener('mousemove', onMouseMove);
      window.removeEventListener('mouseup', onMouseUp);
    };
  }, []);

  const snippet = useMemo(() => {
    if (!status) return '';
    if (snippetTab === 'cli') return buildCliSnippet(status);
    if (snippetTab === 'url') {
      return status.requireAuth
        ? `${status.endpointUrl}\nAuthorization: Bearer ${status.authToken}`
        : status.endpointUrl;
    }
    return buildJsonSnippet(status);
  }, [status, snippetTab]);

  const copyText = async (key: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      setTimeout(() => {
        setCopiedKey((cur) => (cur === key ? null : cur));
      }, 1600);
    } catch {
      // clipboard unavailable
    }
  };

  const handleToggleEnabled = async (enabled: boolean) => {
    setToggling(true);
    try {
      const cfg = await window.mario.mcp.getConfig();
      const next = await window.mario.mcp.updateConfig({ ...cfg, enabled });
      setStatus(next);
    } finally {
      setToggling(false);
    }
  };

  return (
    <div className="mario-inspector-wrap">
      <div
        className="mario-inspector-resizer"
        role="separator"
        aria-orientation="vertical"
        aria-label="Resize MCP Inspector"
        onMouseDown={(e) => {
          e.preventDefault();
          dragStartRef.current = { x: e.clientX, width };
          document.body.style.cursor = 'col-resize';
        }}
      />
      <Inspector width={width} label="MCP Server">
        <div className="mario-mcp-pane">
          <div className="mario-mcp-header">
            <Row style={{ gap: 8, alignItems: 'center' }}>
              <span className="mario-mcp-title">MCP Server</span>
              {status?.error && (
                <span className="mario-mcp-pill mario-mcp-pill--error">
                  <span className="mario-mcp-dot" aria-hidden="true" />
                  Failed
                </span>
              )}
              <Spacer />
              <Switch
                checked={Boolean(status?.enabled)}
                disabled={!status || toggling}
                onChange={(v) => void handleToggleEnabled(v)}
                aria-label="Enable MCP Server"
              />
              <Button
                size="small"
                variant="borderless"
                icon="gear"
                label="MCP Server Settings"
                onClick={onOpenMcpSettings}
              />
            </Row>
            {status?.error && (
              <div className="mario-mcp-error" role="alert">
                {status.error}
              </div>
            )}
          </div>

          <div className="mario-mcp-scroll mac-scroll">
            {status && (
              <>
                <section className="mario-mcp-section">
                  <div className="mario-mcp-section__head">
                    <span className="mario-mcp-section__title">Endpoint</span>
                    <Button
                      size="small"
                      variant="borderless"
                      onClick={() => void copyText('endpoint', status.endpointUrl)}
                    >
                      {copiedKey === 'endpoint' ? 'Copied' : 'Copy'}
                    </Button>
                  </div>
                  <code className="mario-mcp-endpoint">{status.endpointUrl}</code>
                  <div className="mario-mcp-meta">
                    <span>
                      {status.activeSessions}{' '}
                      {status.activeSessions === 1 ? 'session' : 'sessions'}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span>
                      {status.requireAuth ? 'Bearer token required' : 'Localhost only'}
                    </span>
                  </div>
                </section>

                <section className="mario-mcp-section">
                  <div className="mario-mcp-section__head">
                    <span className="mario-mcp-section__title">Client Config</span>
                    <Button
                      size="small"
                      variant="borderless"
                      onClick={() => void copyText('snippet', snippet)}
                    >
                      {copiedKey === 'snippet' ? 'Copied' : 'Copy'}
                    </Button>
                  </div>
                  <SegmentedControl
                    size="small"
                    equal
                    label="Client config format"
                    value={snippetTab}
                    onChange={(v) => setSnippetTab(v as SnippetTab)}
                    options={[
                      { value: 'json', label: 'JSON' },
                      { value: 'cli', label: 'CLI' },
                      { value: 'url', label: 'URL' },
                    ]}
                  />
                  <pre className="mario-mcp-code">
                    <code>{snippet}</code>
                  </pre>
                </section>

                <section className="mario-mcp-section">
                  <Disclosure title={`Tools (${status.tools.length})`} defaultOpen={false}>
                    <ul className="mario-mcp-tools">
                      {status.tools.map((tool) => (
                        <li key={tool.name} className="mario-mcp-tool">
                          <code className="mario-mcp-tool__name">{tool.name}</code>
                          <span className="mario-mcp-tool__desc">{tool.description}</span>
                        </li>
                      ))}
                    </ul>
                  </Disclosure>
                </section>

                <section className="mario-mcp-section">
                  <div className="mario-mcp-section__head">
                    <span className="mario-mcp-section__title">Live Activity</span>
                    <Button
                      size="small"
                      variant="borderless"
                      disabled={activity.length === 0}
                      onClick={async () => {
                        await window.mario.mcp.clearActivity();
                        setActivity([]);
                      }}
                    >
                      Clear
                    </Button>
                  </div>
                  {activity.length === 0 ? (
                    <p className="mario-mcp-empty">
                      No MCP requests yet. Connect an external client to the endpoint above.
                    </p>
                  ) : (
                    <ul className="mario-mcp-activity">
                      {activity.map((item) => (
                        <li key={item.id} className="mario-mcp-activity__item">
                          <div className="mario-mcp-activity__row">
                            <span
                              className={`mario-mcp-badge ${
                                item.ok ? 'mario-mcp-badge--ok' : 'mario-mcp-badge--err'
                              }`}
                            >
                              {item.ok ? 'OK' : 'ERR'}
                            </span>
                            <code className="mario-mcp-activity__name">
                              {item.toolName || item.method}
                            </code>
                            <Spacer />
                            <span className="mario-mcp-activity__time">
                              {item.durationMs}ms · {formatShortTime(item.timestamp)}
                            </span>
                          </div>
                          {item.summary && (
                            <div className="mario-mcp-activity__summary">{item.summary}</div>
                          )}
                        </li>
                      ))}
                    </ul>
                  )}
                </section>
              </>
            )}
          </div>
        </div>
      </Inspector>
    </div>
  );
}
