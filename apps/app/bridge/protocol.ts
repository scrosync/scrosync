import type { RailSnapshot, RunResult, SvodItem, SyncMode } from '@scrosync/adapters';

/** What the host asks one adapter run to do. Everything here is JSON and crosses into the provider page. */
export interface RunRequest {
  provider: string;
  mode: SyncMode;
  checkpointJson: string | null;
  prevSnapshot: RailSnapshot | null;
}

/** Page -> host, tagged with the per-invocation id/nonce so stray page messages are ignored. */
export type BridgeMessage = { invocationId: string } & (
  | { type: 'chunk'; items: unknown[] }
  | { type: 'done'; result: RunResult }
  | { type: 'error'; message: string; security: boolean }
);

export type TransportErrorKind = 'unavailable' | 'not_granted' | 'signed_out' | 'timeout' | 'backgrounded' | 'security' | 'page';

export class TransportError extends Error {
  override readonly name = 'TransportError';
  constructor(
    message: string,
    readonly kind: TransportErrorKind,
  ) {
    super(message);
  }
}

export interface TransportStatus {
  available: boolean;
  /** Providers this transport may run right now (web: host permission granted to the extension). */
  granted: string[];
  detail?: string;
}

/** Mobile: hidden WebView FIFO. Web: the companion MV3 extension. Same IIFE bundle on both. */
export interface Transport {
  kind: 'native' | 'extension';
  status(): Promise<TransportStatus>;
  run(req: RunRequest, onChunk: (items: SvodItem[]) => void): Promise<RunResult>;
  /** Interactive: native opens the login modal; web asks the extension to request host access. */
  connect(provider: string): Promise<void>;
  disconnect(provider: string): Promise<void>;
}

/** 45 s per run, end to end (spec: WebView watchdog). */
export const WATCHDOG_MS = 45_000;

/** A value as JavaScript source. JSON alone leaves characters that can end a script or a line. */
const literal = (value: unknown) => JSON.stringify(value).replace(/[<>\u2028\u2029]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);

/** JS injected into the provider page: the IIFE plus a call that streams chunks back through post(). */
export function pageScript(bundle: string, id: string, req: RunRequest, post: string): string {
  const opts = literal({ mode: req.mode, checkpointJson: req.checkpointJson, prevSnapshot: req.prevSnapshot });
  return `(function(){var id=${literal(id)};var post=function(m){m.invocationId=id;${post}};try{
${bundle}
var o=${opts};o.emit=function(items){post({type:'chunk',items:items});};
ScroSyncAdapters.run(${literal(req.provider)},o).then(function(r){post({type:'done',result:r});},function(e){post({type:'error',message:String(e&&e.message||e),security:!!e&&e.name==='SecurityViolationError'});});
}catch(e){post({type:'error',message:String(e&&e.message||e),security:false});}})();true;`;
}
