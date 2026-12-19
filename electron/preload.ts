import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';
import type { Bootstrap, CommandResult, ConnectionsState, DetentBridge, LogLine, PingAllProgress, PingState, RendererCommand, TunnelSnapshot } from '../shared/types';

function subscribe<T>(channel: string, cb: (payload: T) => void): () => void {
  const handler = (_e: IpcRendererEvent, payload: T) => cb(payload);
  ipcRenderer.on(channel, handler);
  return () => ipcRenderer.removeListener(channel, handler);
}

const bridge: DetentBridge = {
  isElectron: true,
  bootstrap: () => ipcRenderer.invoke('detent:bootstrap') as Promise<Bootstrap>,
  command: (cmd: RendererCommand) => ipcRenderer.invoke('detent:command', cmd) as Promise<CommandResult>,
  onSnapshot: (cb: (s: TunnelSnapshot) => void) => subscribe('detent:snapshot', cb),
  onPing: (cb: (p: PingState) => void) => subscribe('detent:ping', cb),
  onTraffic: (cb) => subscribe('detent:traffic', cb),
  onData: (cb) => subscribe('detent:data', cb),
  onConnections: (cb: (c: ConnectionsState) => void) => subscribe('detent:connections', cb),
  onPingProgress: (cb: (p: PingAllProgress) => void) => subscribe('detent:progress', cb),
  onLogs: (cb: (lines: LogLine[]) => void) => subscribe('detent:logs', cb),
};

contextBridge.exposeInMainWorld('detent', bridge);
