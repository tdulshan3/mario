import React, { useEffect, useMemo, useState } from 'react';
import {
  Button,
  Column,
  Content,
  Form,
  FormRow,
  FormSection,
  FormValue,
  PopUpButton,
  Row,
  SegmentedControl,
  Sheet,
  Sidebar,
  SidebarItem,
  SidebarSection,
  Slider,
  Switch,
  TextField,
  Titlebar,
  Window,
  WindowMain,
} from '../macos/macos';
import type {
  AuthUser,
  CanvasWidth,
  MarioThemeMode,
  McpServerConfig,
  McpServerStatus,
  SettingsState,
} from '../shared/types';

export type SettingsPane =
  | 'appearance'
  | 'editor'
  | 'voice'
  | 'mcp'
  | 'sync'
  | 'account'
  | 'about';

export interface SettingsWindowProps {
  open: boolean;
  initialPane?: SettingsPane;
  onClose: () => void;
  settings: SettingsState;
  onSettingsChange: (next: SettingsState) => void;
  user: AuthUser | null;
  pendingCount: number;
  isSyncing: boolean;
  onSyncNow: () => Promise<void>;
  onSignOut: () => Promise<void>;
}

export function SettingsWindow({
  open,
  initialPane = 'appearance',
  onClose,
  settings,
  onSettingsChange,
  user,
  pendingCount,
  isSyncing,
  onSyncNow,
  onSignOut,
}: SettingsWindowProps) {
  const [pane, setPane] = useState<SettingsPane>(initialPane);
  const [mcpConfig, setMcpConfig] = useState<McpServerConfig | null>(null);
  const [mcpStatus, setMcpStatus] = useState<McpServerStatus | null>(null);
  const [portDraft, setPortDraft] = useState('48120');
  const [portError, setPortError] = useState<string | null>(null);
  const [showToken, setShowToken] = useState(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [mcpBusy, setMcpBusy] = useState(false);

  useEffect(() => {
    setPane(initialPane);
  }, [initialPane, open]);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    void Promise.all([
      window.mario.mcp.getConfig(),
      window.mario.mcp.getStatus(),
    ]).then(([cfg, st]) => {
      if (cancelled) return;
      setMcpConfig(cfg);
      setMcpStatus(st);
      setPortDraft(String(cfg.port));
      setPortError(null);
    });
    const offStatus = window.mario.mcp.onStatusChanged((next) => {
      setMcpStatus(next);
    });
    return () => {
      cancelled = true;
      offStatus();
    };
  }, [open]);

  const updateSetting = <K extends keyof SettingsState>(
    key: K,
    val: SettingsState[K],
  ) => {
    onSettingsChange({ ...settings, [key]: val });
  };

  const applyMcpConfig = async (next: McpServerConfig) => {
    setMcpBusy(true);
    try {
      setMcpConfig(next);
      const status = await window.mario.mcp.updateConfig(next);
      setMcpStatus(status);
      setPortDraft(String(status.port));
    } finally {
      setMcpBusy(false);
    }
  };

  const handleApplyPort = async () => {
    if (!mcpConfig) return;
    const parsed = Number(portDraft.trim());
    if (!Number.isInteger(parsed) || parsed < 1024 || parsed > 65535) {
      setPortError('Port must be an integer between 1024 and 65535.');
      return;
    }
    setPortError(null);
    await applyMcpConfig({ ...mcpConfig, port: parsed });
  };

  const handleRegenerateToken = async () => {
    setMcpBusy(true);
    try {
      const status = await window.mario.mcp.regenerateToken();
      setMcpStatus(status);
      setMcpConfig((prev) =>
        prev ? { ...prev, authToken: status.authToken } : prev,
      );
    } finally {
      setMcpBusy(false);
    }
  };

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

  const clientJsonSnippet = useMemo(() => {
    if (!mcpStatus) return '';
    const entry: Record<string, unknown> = {
      url: mcpStatus.endpointUrl,
    };
    if (mcpStatus.requireAuth) {
      entry.headers = {
        Authorization: `Bearer ${mcpStatus.authToken}`,
      };
    }
    return JSON.stringify({ mcpServers: { mario: entry } }, null, 2);
  }, [mcpStatus]);

  if (!open) return null;

  const paneTitle: Record<SettingsPane, string> = {
    appearance: 'Appearance',
    editor: 'Editor',
    voice: 'Voice',
    mcp: 'MCP Server',
    sync: 'Sync & Offline',
    account: 'Account',
    about: 'About Mario',
  };

  return (
    <Sheet
      open={open}
      onClose={() => onClose()}
      top={44}
      buttons={[{ label: 'Done', role: 'default', onClick: onClose }]}
    >
      <div style={{ width: 720, height: 500, margin: '-8px -4px' }}>
        <Window style={{ width: '100%', height: '100%' }}>
          <Sidebar size="medium" width={195} label="Settings Categories">
            <SidebarSection>
              <SidebarItem
                icon="sun"
                label="Appearance"
                selected={pane === 'appearance'}
                onClick={() => setPane('appearance')}
              />
              <SidebarItem
                icon="doc-text"
                label="Editor"
                selected={pane === 'editor'}
                onClick={() => setPane('editor')}
              />
              <SidebarItem
                icon="mic"
                label="Voice"
                selected={pane === 'voice'}
                onClick={() => setPane('voice')}
              />
              <SidebarItem
                icon="cpu"
                label="MCP Server"
                selected={pane === 'mcp'}
                onClick={() => setPane('mcp')}
              />
              <SidebarItem
                icon="icloud"
                label="Sync"
                selected={pane === 'sync'}
                onClick={() => setPane('sync')}
              />
              <SidebarItem
                icon="person-circle"
                label="Account"
                selected={pane === 'account'}
                onClick={() => setPane('account')}
              />
              <SidebarItem
                icon="info-circle"
                label="About"
                selected={pane === 'about'}
                onClick={() => setPane('about')}
              />
            </SidebarSection>
          </Sidebar>

          <WindowMain>
            <Titlebar title={paneTitle[pane]} toolbarStyle="compact" />
            <Content>
              {pane === 'appearance' && (
                <Form>
                  <FormSection title="Theme & Canvas">
                    <FormRow label="Appearance">
                      <SegmentedControl
                        size="small"
                        label="Theme Mode"
                        value={
                          settings.themeMode === 'night' ||
                          settings.themeMode === 'black'
                            ? 'night'
                            : settings.themeMode === 'light' ||
                                settings.themeMode === 'white'
                              ? 'light'
                              : 'system'
                        }
                        onChange={(v) =>
                          updateSetting('themeMode', v as MarioThemeMode)
                        }
                        options={[
                          { value: 'system', label: 'Auto' },
                          { value: 'light', label: 'Light' },
                          { value: 'night', label: 'Dark' },
                        ]}
                      />
                    </FormRow>
                    <FormRow label="Page Canvas Width">
                      <SegmentedControl
                        size="small"
                        label="Canvas Width"
                        value={settings.canvasWidth}
                        onChange={(v) =>
                          updateSetting('canvasWidth', v as CanvasWidth)
                        }
                        options={[
                          { value: 'narrow', label: 'Narrow' },
                          { value: 'medium', label: 'Medium' },
                          { value: 'full', label: 'Full' },
                        ]}
                      />
                    </FormRow>
                  </FormSection>
                </Form>
              )}

              {pane === 'editor' && (
                <Form>
                  <FormSection title="Typography & Editing">
                    <FormRow
                      label={`Font Scale (${Math.round(
                        settings.fontScale * 100,
                      )}%)`}
                    >
                      <Slider
                        min={75}
                        max={150}
                        value={Math.round(settings.fontScale * 100)}
                        onChange={(v) => updateSetting('fontScale', v / 100)}
                      />
                    </FormRow>
                    <FormRow label="Spell Check">
                      <Switch
                        checked={settings.spellCheck}
                        onChange={(v) => updateSetting('spellCheck', v)}
                      />
                    </FormRow>
                    <FormRow label="Auto-Correct Math Macros">
                      <Switch
                        checked={settings.autoCorrectMath}
                        onChange={(v) => updateSetting('autoCorrectMath', v)}
                      />
                    </FormRow>
                  </FormSection>
                </Form>
              )}

              {pane === 'voice' && (
                <Form>
                  <FormSection
                    title="Speech & Transcription"
                    footer="Used for voice notes and dictation."
                  >
                    <FormRow label="Language">
                      <PopUpButton
                        size="small"
                        value={settings.voiceLocale}
                        onChange={(v) => updateSetting('voiceLocale', v)}
                        options={[
                          { value: 'en_US', label: 'English (US)' },
                          { value: 'en_GB', label: 'English (UK)' },
                          { value: 'de_DE', label: 'German' },
                          { value: 'fr_FR', label: 'French' },
                          { value: 'ja_JP', label: 'Japanese' },
                        ]}
                      />
                    </FormRow>
                    <FormRow label="Hold Spacebar to Record">
                      <Switch
                        checked={settings.holdToRecord}
                        onChange={(v) => updateSetting('holdToRecord', v)}
                      />
                    </FormRow>
                  </FormSection>
                </Form>
              )}

              {pane === 'mcp' && (
                <Column style={{ gap: 14 }}>
                  <Form>
                    <FormSection
                      title="Server"
                      footer="Mario hosts a local Streamable HTTP MCP server bound exclusively to 127.0.0.1 so external AI agents can read and edit your notes live."
                    >
                      <FormRow label="Enable MCP Server">
                        <Switch
                          checked={Boolean(mcpConfig?.enabled)}
                          disabled={!mcpConfig || mcpBusy}
                          onChange={(enabled) => {
                            if (mcpConfig) {
                              void applyMcpConfig({ ...mcpConfig, enabled });
                            }
                          }}
                        />
                      </FormRow>
                      {mcpStatus?.error && (
                        <FormRow label="Status">
                          <FormValue>{`Failed: ${mcpStatus.error}`}</FormValue>
                        </FormRow>
                      )}
                      <FormRow
                        label="Port"
                        subtitle={portError ?? '1024–65535 on 127.0.0.1'}
                      >
                        <Row style={{ gap: 6 }}>
                          <TextField
                            size="small"
                            style={{ width: 96 }}
                            value={portDraft}
                            onChange={(v) => {
                              setPortDraft(v);
                              setPortError(null);
                            }}
                            placeholder="48120"
                          />
                          <Button
                            size="small"
                            variant="bordered"
                            disabled={!mcpConfig || mcpBusy}
                            onClick={() => void handleApplyPort()}
                          >
                            Apply
                          </Button>
                        </Row>
                      </FormRow>
                      <FormRow label="Endpoint URL">
                        <Row style={{ gap: 6, alignItems: 'center' }}>
                          <code className="mario-mcp-inline-code">
                            {mcpStatus?.endpointUrl ?? '—'}
                          </code>
                          <Button
                            size="small"
                            variant="bordered"
                            disabled={!mcpStatus}
                            onClick={() =>
                              mcpStatus &&
                              void copyText('endpoint', mcpStatus.endpointUrl)
                            }
                          >
                            {copiedKey === 'endpoint' ? 'Copied' : 'Copy'}
                          </Button>
                        </Row>
                      </FormRow>
                    </FormSection>

                    <FormSection
                      title="Authentication"
                      footer="Enable Bearer token auth if you want clients to present a shared secret header on every request."
                    >
                      <FormRow label="Require Bearer Token">
                        <Switch
                          checked={Boolean(mcpConfig?.requireAuth)}
                          disabled={!mcpConfig || mcpBusy}
                          onChange={(requireAuth) => {
                            if (mcpConfig) {
                              void applyMcpConfig({ ...mcpConfig, requireAuth });
                            }
                          }}
                        />
                      </FormRow>
                      <FormRow label="Access Token">
                        <Row style={{ gap: 6, alignItems: 'center' }}>
                          <TextField
                            size="small"
                            type={showToken ? 'text' : 'password'}
                            style={{ width: 170 }}
                            readOnly
                            value={mcpStatus?.authToken ?? ''}
                          />
                          <Button
                            size="small"
                            variant="bordered"
                            onClick={() => setShowToken((v) => !v)}
                          >
                            {showToken ? 'Hide' : 'Show'}
                          </Button>
                          <Button
                            size="small"
                            variant="bordered"
                            disabled={!mcpStatus?.authToken}
                            onClick={() =>
                              mcpStatus &&
                              void copyText('token', mcpStatus.authToken)
                            }
                          >
                            {copiedKey === 'token' ? 'Copied' : 'Copy'}
                          </Button>
                          <Button
                            size="small"
                            variant="bordered"
                            disabled={!mcpConfig || mcpBusy}
                            onClick={() => void handleRegenerateToken()}
                          >
                            Regenerate
                          </Button>
                        </Row>
                      </FormRow>
                    </FormSection>

                    <FormSection title="Client Config Preview">
                      <FormRow stacked label="mcpServers JSON">
                        <Column style={{ gap: 6, width: '100%' }}>
                          <pre className="mario-mcp-code">
                            <code>{clientJsonSnippet}</code>
                          </pre>
                          <Row style={{ justifyContent: 'flex-end' }}>
                            <Button
                              size="small"
                              variant="bordered"
                              disabled={!clientJsonSnippet}
                              onClick={() =>
                                void copyText('json', clientJsonSnippet)
                              }
                            >
                              {copiedKey === 'json' ? 'Copied' : 'Copy JSON'}
                            </Button>
                          </Row>
                        </Column>
                      </FormRow>
                    </FormSection>
                  </Form>
                </Column>
              )}

              {pane === 'sync' && (
                <Form>
                  <FormSection
                    title="Cloud Sync & Offline Outbox"
                    footer="Mario writes every note locally first (~/.local/share/com.marionote.app.mario) and syncs to Firestore and Google Drive appDataFolder in the background."
                  >
                    <FormRow label="Offline Mode">
                      <Switch
                        checked={settings.offlineMode}
                        onChange={(v) => updateSetting('offlineMode', v)}
                      />
                    </FormRow>
                    <FormRow label="Pending Outbox Operations">
                      <FormValue>{pendingCount} queued</FormValue>
                    </FormRow>
                    <FormRow label="Sync Status">
                      <FormValue>
                        {isSyncing ? 'Syncing with cloud…' : 'Up to date'}
                      </FormValue>
                    </FormRow>
                    <FormRow label="Manual Sync">
                      <Button
                        size="small"
                        variant="prominent"
                        icon="arrow-clockwise"
                        onClick={onSyncNow}
                      >
                        Sync Now
                      </Button>
                    </FormRow>
                  </FormSection>
                </Form>
              )}

              {pane === 'account' && (
                <Form>
                  <FormSection title="Signed-In Google Account">
                    <FormRow label="Name">
                      <FormValue>{user?.displayName || '—'}</FormValue>
                    </FormRow>
                    <FormRow label="Email">
                      <FormValue>{user?.email || '—'}</FormValue>
                    </FormRow>
                    <FormRow label="User ID">
                      <FormValue>{user?.uid || '—'}</FormValue>
                    </FormRow>
                    <FormRow label="Session">
                      <Button
                        size="small"
                        variant="destructive"
                        onClick={onSignOut}
                      >
                        Sign Out
                      </Button>
                    </FormRow>
                  </FormSection>
                </Form>
              )}

              {pane === 'about' && (
                <Form>
                  <FormSection title="Mario Note App (Electron)">
                    <FormRow label="Version">
                      <FormValue>2.1.0 (Electron + macOS 27 UI)</FormValue>
                    </FormRow>
                    <FormRow label="License">
                      <FormValue>MIT</FormValue>
                    </FormRow>
                    <FormRow label="Data Directory">
                      <FormValue>
                        ~/.local/share/com.marionote.app.mario
                      </FormValue>
                    </FormRow>
                  </FormSection>
                </Form>
              )}
            </Content>
          </WindowMain>
        </Window>
      </div>
    </Sheet>
  );
}
