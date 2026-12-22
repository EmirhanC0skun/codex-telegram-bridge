import { setTimeout as delay } from 'node:timers/promises';
import { object } from './config.ts';
import { TelegramError, type Waiter } from './telegram.ts';
import { AuditLog } from './security.ts';
import type { StateStore } from './store.ts';

const waitDefault: Waiter = async(ms,signal)=>{await delay(ms,undefined,{signal});};
export function reconnectDelay(failures:number):number {return Math.min(30_000,1000*2**Math.min(Math.max(0,failures),5))+Math.floor(Math.random()*250);}
export async function startSession(client: { preflight(signal: AbortSignal): Promise<void> }, start: () => Promise<void>, signal: AbortSignal,wait:Waiter=waitDefault): Promise<void> {
  let failures=0;
  for(;;){
    signal.throwIfAborted();
    try{await client.preflight(signal);break;}catch(error){
      if(signal.aborted)throw error;
      if(error instanceof TelegramError&&error.fatal)throw error;
      await wait(reconnectDelay(failures++),signal);
    }
  }
  signal.throwIfAborted();
  await start();
  signal.throwIfAborted();
}

export async function poll(client: { updates(offset: number, signal?: AbortSignal): Promise<unknown[]> }, bridge: { handle(update: unknown): Promise<void>;recoverConnection?():Promise<void>;connectionRestored?():Promise<void>;pollingState?(state:'online'|'backoff'):void }, store: StateStore, signal: AbortSignal, audit: AuditLog, wait: Waiter = waitDefault): Promise<void> {
  let failures = 0;
  while (!signal.aborted) {
    let updates: unknown[];
    try {
      await bridge.recoverConnection?.();
      updates = await client.updates(store.offset(), signal);
      bridge.pollingState?.('online');
      if(failures)await bridge.connectionRestored?.();
      failures = 0;
    }
    catch (error) {
      if (signal.aborted) return;
      bridge.pollingState?.('backoff');
      if (error instanceof TelegramError && error.fatal) throw error;
      audit.event('transport_error', { code: error instanceof TelegramError ? error.code : 'disconnected' });
      const backoff = reconnectDelay(failures++);
      try { await wait(backoff, signal); } catch { if (signal.aborted) return; throw new Error('unavailable'); }
      continue;
    }
    for (const update of [...updates].sort((a, b) => Number(object(a).update_id) - Number(object(b).update_id))) {
      if (signal.aborted) return;
      await bridge.handle(update);
    }
  }
}
