import { setTimeout as delay } from 'node:timers/promises';
import { object } from './config.ts';
import type { SafeCode } from './security.ts';
import {personalName,MAX_FILE_BYTES} from './files.ts';

export type Fetcher = (url: string, init: RequestInit) => Promise<Response>;
export type Waiter = (ms: number, signal?: AbortSignal) => Promise<void>;
export interface Button { text: string; callback_data: string }
export interface Messenger {
  send(chat: string, text: string, signal?: AbortSignal): Promise<number>;
  edit?(chat: string, messageId: number, text: string, signal?: AbortSignal): Promise<void>;
  menu?(chat: string, text: string, buttons: Button[][], signal?: AbortSignal): Promise<number>;
  answerCallback?(id: string, signal?: AbortSignal): Promise<void>;
  document?(chat:string,bytes:Buffer,name:string,mime:string,signal?:AbortSignal):Promise<number>;
  photo?(chat:string,bytes:Buffer,name:string,mime:string,signal?:AbortSignal):Promise<number>;
  deliveryInfo?(messageId:number):{requestedProtected:boolean;protected?:boolean}|undefined;
  download?(fileId:string,maxBytes:number,signal?:AbortSignal):Promise<Buffer>;
}
export class TelegramError extends Error {
  code: SafeCode;
  fatal: boolean;
  delivery: 'not-sent'|'uncertain';
  constructor(code: SafeCode, fatal = false, delivery:'not-sent'|'uncertain'='uncertain') { super(code); this.code = code; this.fatal = fatal; this.delivery=delivery; }
}

export class TelegramClient implements Messenger {
  private protections = new Map<number, {requestedProtected:boolean;protected?:boolean}>();
  deliveryInfo(messageId:number):{requestedProtected:boolean;protected?:boolean}|undefined { return this.protections.get(messageId); }
  private track(result:Record<string,unknown>, requestedProtected=this.protectText):void {
    if (Number.isSafeInteger(result.message_id)) {
      if(this.protections.size>=256)this.protections.delete(this.protections.keys().next().value!);
      this.protections.set(Number(result.message_id),{requestedProtected,...(typeof result.has_protected_content==='boolean'?{protected:result.has_protected_content}:{})});
    }
  }
  private token: string;
  private fetcher: Fetcher;
  private wait: Waiter;
  private protectText:boolean;
  constructor(token: string, fetcher: Fetcher = (url, init) => fetch(url, init), wait: Waiter = async (ms, signal) => { await delay(ms, undefined, { signal }); }, options:{protectText?:boolean}={}) {
    this.protectText=options.protectText??true;
    if (!/^\d{5,16}:[A-Za-z0-9_-]{24,}$/.test(token)) throw new TelegramError('invalid', true);
    this.token = token; this.fetcher = fetcher; this.wait = wait;
  }
  private async call(method: string, body: unknown, signal?: AbortSignal): Promise<unknown> {
    for (let attempt = 0; attempt < 3; attempt++) {
      let response: Response, payload: Record<string, unknown>;
      try {
        const combined = signal ? AbortSignal.any([signal, AbortSignal.timeout(40_000)]) : AbortSignal.timeout(40_000);
        response = await this.fetcher(`https://api.telegram.org/bot${this.token}/${method}`, { method: 'POST', redirect: 'error', ...(body instanceof FormData?{body}:{headers:{'content-type':'application/json'},body:JSON.stringify(body)}), signal: combined });
        const reader = response.body?.getReader();
        if (!reader) throw new TelegramError('protocol');
        const chunks: Uint8Array[] = []; let size = 0;
        for (;;) {
          const part = await reader.read(); if (part.done) break;
          size += part.value.byteLength;
          if (size > 1_000_000) { await reader.cancel(); throw new TelegramError('protocol'); }
          chunks.push(part.value);
        }
        payload = object(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch (error) {
        if (error instanceof TelegramError) throw error;
        throw new TelegramError('disconnected');
      }
      if (response.status === 429 || payload.error_code === 429) {
        const seconds = object(payload.parameters).retry_after;
        if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds <= 0 || seconds > 86400 || attempt === 2) throw new TelegramError('rate_limit',false,'not-sent');
        await this.wait(Math.ceil(seconds * 1000), signal);
        continue;
      }
      if ([401, 403].includes(response.status) || [401, 403].includes(Number(payload.error_code))) throw new TelegramError('unauthorized', true,'not-sent');
      if (response.status === 409 || payload.error_code === 409) throw new TelegramError('conflict', true,'not-sent');
      if (!response.ok || payload.ok !== true || !('result' in payload)) throw new TelegramError('protocol',false,payload.ok===false&&Number.isSafeInteger(payload.error_code)&&Number(payload.error_code)>=400&&Number(payload.error_code)<500?'not-sent':'uncertain');
      return payload.result;
    }
    throw new TelegramError('rate_limit');
  }
  async preflight(signal?: AbortSignal): Promise<void> {
    const webhook = object(await this.call('getWebhookInfo', {}, signal));
    if (typeof webhook.url !== 'string') throw new TelegramError('protocol', true);
    if (webhook.url) throw new TelegramError('conflict', true);
    const me = object(await this.call('getMe', {}, signal));
    if (me.is_bot !== true || typeof me.id !== 'number') throw new TelegramError('protocol', true);
  }
  async updates(offset: number, signal?: AbortSignal): Promise<unknown[]> {
    if (!Number.isSafeInteger(offset) || offset < 0) throw new TelegramError('invalid');
    const result = await this.call('getUpdates', { offset, timeout: 25, limit: 100, allowed_updates: ['message', 'callback_query'] }, signal);
    if (!Array.isArray(result) || result.length > 100) throw new TelegramError('protocol');
    if (!result.every(v => Number.isSafeInteger(object(v).update_id) && Number(object(v).update_id) >= 0)) throw new TelegramError('protocol');
    return result;
  }
  async send(chat: string, text: string, signal?: AbortSignal): Promise<number> {
    if (!/^[1-9]\d{0,15}$/.test(chat) || !text || text.length > 4096) throw new TelegramError('invalid');
    const result = object(await this.call('sendMessage', { chat_id: chat, text, protect_content: this.protectText, link_preview_options: { is_disabled: true } }, signal));
    this.track(result);
    if (typeof result.message_id !== 'number' || !Number.isSafeInteger(result.message_id)) throw new TelegramError('protocol');
    return result.message_id;
  }
  async edit(chat: string, messageId: number, text: string, signal?: AbortSignal): Promise<void> {
    if (!/^[1-9]\d{0,15}$/.test(chat) || !Number.isSafeInteger(messageId) || messageId < 1 || !text || text.length > 4096) throw new TelegramError('invalid');
    await this.call('editMessageText', { chat_id: chat, message_id: messageId, text, link_preview_options: { is_disabled: true } }, signal);
  }
  async menu(chat: string, text: string, buttons: Button[][], signal?: AbortSignal): Promise<number> {
    if (!/^[1-9]\d{0,15}$/.test(chat) || !text || text.length > 4096 || buttons.flat().length > 30 || !buttons.flat().every(button => button.text.length <= 64 && Buffer.byteLength(button.callback_data) <= 64)) throw new TelegramError('invalid');
    const result = object(await this.call('sendMessage', { chat_id: chat, text, protect_content: this.protectText, link_preview_options: { is_disabled: true }, reply_markup: { inline_keyboard: buttons } }, signal));
    this.track(result);
    if (!Number.isSafeInteger(result.message_id)) throw new TelegramError('protocol');
    return result.message_id as number;
  }
  async answerCallback(id: string, signal?: AbortSignal): Promise<void> {
    if (!id || id.length > 256) throw new TelegramError('invalid');
    await this.call('answerCallbackQuery', { callback_query_id: id }, signal);
  }
  async document(chat:string,bytes:Buffer,name:string,mime:string,signal?:AbortSignal):Promise<number> {
    if(!/^[1-9]\d{0,15}$/.test(chat)||!bytes.length||bytes.length>MAX_FILE_BYTES||!['text/plain','image/png','image/jpeg','application/octet-stream'].includes(mime))throw new TelegramError('invalid');
    try{name=personalName(name);}catch{throw new TelegramError('invalid');}
    // Explicit file exports must remain downloadable by their authorized owner.
    const form=new FormData();form.set('chat_id',chat);form.set('protect_content','false');form.set('document',new Blob([new Uint8Array(bytes)],{type:mime}),name);
    const result=object(await this.call('sendDocument',form,signal));if(!Number.isSafeInteger(result.message_id)||Number(result.message_id)<1)throw new TelegramError('protocol');this.track(result,false);return Number(result.message_id);
  }
  async photo(chat:string,bytes:Buffer,name:string,mime:string,signal?:AbortSignal):Promise<number> {
    if(!/^[1-9]\d{0,15}$/.test(chat)||!bytes.length||bytes.length>MAX_FILE_BYTES||!['image/png','image/jpeg'].includes(mime))throw new TelegramError('invalid',false,'not-sent');
    try{name=personalName(name);}catch{throw new TelegramError('invalid',false,'not-sent');}
    const form=new FormData();form.set('chat_id',chat);form.set('protect_content','false');form.set('photo',new Blob([new Uint8Array(bytes)],{type:mime}),name);
    const result=object(await this.call('sendPhoto',form,signal));if(!Number.isSafeInteger(result.message_id)||Number(result.message_id)<1)throw new TelegramError('protocol');this.track(result,false);return Number(result.message_id);
  }
  async download(fileId:string,maxBytes:number,signal?:AbortSignal):Promise<Buffer> {
    if(!/^[A-Za-z0-9_-]{1,512}$/.test(fileId)||!Number.isSafeInteger(maxBytes)||maxBytes<1||maxBytes>MAX_FILE_BYTES)throw new TelegramError('invalid');
    const result=object(await this.call('getFile',{file_id:fileId},signal)),filePath=result.file_path;
    if(typeof filePath!=='string'||filePath.length>250||! /^[A-Za-z0-9_-]+\/[A-Za-z0-9_.-]+$/.test(filePath)||filePath.split('/').some(p=>p==='.'||p==='..'))throw new TelegramError('protocol');
    if(typeof result.file_size==='number'&&result.file_size>maxBytes)throw new TelegramError('invalid');
    try{
      const combined=signal?AbortSignal.any([signal,AbortSignal.timeout(40_000)]):AbortSignal.timeout(40_000);
      const response=await this.fetcher(`https://api.telegram.org/file/bot${this.token}/${filePath}`,{method:'GET',redirect:'error',signal:combined});
      if(!response.ok||!response.body)throw new TelegramError('disconnected');
      const length=response.headers.get('content-length');if(length&&Number(length)>maxBytes)throw new TelegramError('invalid');
      const reader=response.body.getReader(),chunks:Uint8Array[]=[];let size=0;
      for(;;){const part=await reader.read();if(part.done)break;size+=part.value.byteLength;if(size>maxBytes){await reader.cancel();throw new TelegramError('invalid');}chunks.push(part.value);}
      if(!size)throw new TelegramError('invalid');return Buffer.concat(chunks);
    }catch(e){if(e instanceof TelegramError)throw e;throw new TelegramError('disconnected');}
  }
}
