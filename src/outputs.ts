import path from 'node:path';
import {existsSync,lstatSync,mkdirSync,realpathSync,readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {FileTransfers,type TransferFile} from './files.ts';
import {OutputFilter} from './security.ts';

export type OutputKind='png'|'txt';
export type OutputDelivery='document'|'photo'|'local';
export interface PendingOutput {jobId:string;kind:OutputKind;path:string;delivery?:OutputDelivery}
export function requestedDelivery(text:string):{kind:OutputKind;delivery:OutputDelivery}|undefined {
 const request=text.toLocaleLowerCase('tr-TR');
 if(/(?:nasıl|nasil|how)\b/u.test(request)&&/(?:gönder|gonder|send)/u.test(request))return;
 const kind:OutputKind|undefined=/\bpng\b/u.test(request)?'png':/\btxt\b|dosya|belge|\bdocument\b|\bfile\b/u.test(request)?'txt':undefined;
 if(!kind)return;
 if(/(?:yalnız|sadece) (?:yerel|bilgisayarda)|gönderme\b|gonderme\b|do not (?:send|attach)/u.test(request))return /(?:oluştur|üret|kaydet|create|save)/u.test(request)?{kind,delivery:'local'}:undefined;
 if(!/(?:gönder|gonder)(?=$|[^\p{L}\p{N}_])|(?:gönder|gonder)(?:ir|ebilir) misin|(?:^|\s)at(?=$|[^\p{L}\p{N}_])|\b(?:send|attach)\b/u.test(request))return;
 return {kind,delivery:kind==='png'&&/(?:önizleme|ön izleme|preview)/u.test(request)?'photo':'document'};
}
export function requestedOutput(text:string):OutputKind|undefined {
 return requestedDelivery(text)?.kind;
}
function noLinks(target:string):void {
 for(let cursor=path.resolve(target);;){
  if(existsSync(cursor)&&lstatSync(cursor).isSymbolicLink())throw Error('output_unsafe_path');
  const parent=path.dirname(cursor);if(parent===cursor)return;cursor=parent;
 }
}
function outputPath(root:string,jobId:string,kind:OutputKind):string {
 if(!/^[a-zA-Z0-9-]{1,64}$/.test(jobId)||!['png','txt'].includes(kind))throw Error('invalid_output');
 return path.join(root,'.telegram-bridge','outbox',jobId,'output.'+kind);
}
export function prepareOutput(root:string,jobId:string,kind:OutputKind):PendingOutput {
 const target=outputPath(root,jobId,kind);
 noLinks(target);if(existsSync(target))throw Error('output_exists');
 mkdirSync(path.dirname(target),{recursive:true});noLinks(target);
 return {jobId,kind,path:target};
}
export function verifyOutput(root:string,pending:PendingOutput,filter:OutputFilter):{path:string;file:TransferFile;sha256:string} {
 const target=outputPath(root,pending.jobId,pending.kind);
 if(path.resolve(pending.path)!==target)throw Error('output_mismatch');
 noLinks(target);
 const file=new FileTransfers(filter).export(root,path.relative(root,target),root);
 // FileTransfers validates signature/MIME, size, ancestry and hardlink count.
 // Reject sensitive text instead of rewriting it and claiming original bytes.
 if(pending.kind==='txt'&&filter.clean(file.bytes.toString('utf8'))!==file.bytes.toString('utf8'))throw Error('output_sensitive');
 if(!file.bytes.equals(readFileSync(target)))throw Error('output_changed_or_sensitive');
 const canonical=realpathSync.native(target);
 return {path:canonical,file,sha256:createHash('sha256').update(file.bytes).digest('hex')};
}
