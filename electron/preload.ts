import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';
import type { Bootstrap, CommandResult, ConnectionsState, DizoBridge, LogLine, PingAllProgress, PingState, RendererCommand, TunnelSnapshot } from '../shared/types';

function subscribe<T>(channel: string, cb: (payload: T) => void): () => void {
  const handler = (_e: IpcRendererEvent, payload: T) => cb(payload);
  ipcRenderer.on(channel, handler);
  return () => ipcRenderer.removeListener(channel, handler);
}

const bridge: DizoBridge = {
  isElectron: true,
  bootstrap: () => ipcRenderer.invoke('dizo:bootstrap') as Promise<Bootstrap>,
  readClipboard: () => ipcRenderer.invoke('dizo:clipboard-read') as Promise<string>,
  command: (cmd: RendererCommand) => ipcRenderer.invoke('dizo:command', cmd) as Promise<CommandResult>,
  onSnapshot: (cb: (s: TunnelSnapshot) => void) => subscribe('dizo:snapshot', cb),
  onPing: (cb: (p: PingState) => void) => subscribe('dizo:ping', cb),
  onTraffic: (cb) => subscribe('dizo:traffic', cb),
  onData: (cb) => subscribe('dizo:data', cb),
  onConnections: (cb: (c: ConnectionsState) => void) => subscribe('dizo:connections', cb),
  onPingProgress: (cb: (p: PingAllProgress) => void) => subscribe('dizo:progress', cb),
  onLogs: (cb: (lines: LogLine[]) => void) => subscribe('dizo:logs', cb),
};

contextBridge.exposeInMainWorld('dizo', bridge);
