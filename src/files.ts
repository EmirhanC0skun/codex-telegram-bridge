import path from 'node:path';
import {randomUUID,createHash} from 'node:crypto';
import {lstatSync,statSync,realpathSync,mkdirSync,readdirSync,openSync,closeSync,readSync,writeFileSync,fstatSync,constants} from 'node:fs';
import {object} from './config.ts';
import type {OutputFilter} from './security.ts';

export const MAX_FILE_BYTES=4*1024*1024;
const textExtensions=new Set(['.txt','.md','.json','.csv','.ts','.tsx','.js','.jsx','.mjs','.cjs','.py','.ps1','.sh','.html','.css','.scss','.xml','.yaml','.yml','.sql','.c','.h','.cpp','.cs','.java','.rs','.go','.v','.sv','.log']);
const blocked=(name:string)=>/^(?:\.env(?:\..*)?|auth\.json|config\.local\.json|telegram\.dpapi|id_(?:rsa|ed25519).*|credentials.*)$/i.test(name)||/\.(?:sqlite\w*|dpapi|pem|key|pfx)$/i.test(name);
const unsafeComponent=(name:string)=>!name||name==='.'||name==='..'||name!==name.trim()||/[. ]$/.test(name)||/[<>:"/\\|?*\x00-\x1f\x7f\u200b-\u200f\u202a-\u202e\u2060-\u206f]/u.test(name)||/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name)||blocked(name)||['.git','.codex','.ssh','.aws'].includes(name.toLowerCase());
export function safeFileName(value:unknown):string {
  if(typeof value!=='string'||!value||Buffer.byteLength(value)>120||/[<>:"/\\|?*\x00-\x1f\x7f\u200b-\u200f\u202a-\u202e\u2060-\u206f]/u.test(value)||/[. ]$/.test(value)||value!==value.trim()||/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(value)||blocked(value))throw new Error('file_rejected');
  const name=value.normalize('NFC'),ext=path.extname(name).toLowerCase();
  if(!textExtensions.has(ext)&&!['.png','.jpg','.jpeg'].includes(ext))throw new Error('file_rejected');
  return name;
}
export interface Attachment {fileId:string;name:string;mime:string;size:number}
export function attachmentFromMessage(message:Record<string,unknown>,personal=false):Attachment|undefined {
  const doc=object(message.document);
  if(message.document){
    if(typeof doc.file_id!=='string'||!/^[A-Za-z0-9_-]{1,512}$/.test(doc.file_id)||typeof doc.mime_type!=='string'||typeof doc.file_size!=='number'||!Number.isSafeInteger(doc.file_size)||doc.file_size<1||doc.file_size>MAX_FILE_BYTES)throw new Error('file_rejected');
    return{fileId:doc.file_id,name:personal?personalName(doc.file_name):safeFileName(doc.file_name),mime:doc.mime_type,size:doc.file_size};
  }
  if(Array.isArray(message.photo)){
    const candidates=message.photo.map(object).filter(p=>typeof p.file_id==='string'&&/^[A-Za-z0-9_-]{1,512}$/.test(p.file_id)&&typeof p.file_size==='number'&&Number.isSafeInteger(p.file_size)&&p.file_size>0&&p.file_size<=MAX_FILE_BYTES);
    const p=candidates.sort((a,b)=>Number(b.file_size)-Number(a.file_size))[0];if(!p)throw new Error('file_rejected');
    return{fileId:String(p.file_id),name:'photo.jpg',mime:'image/jpeg',size:Number(p.file_size)};
  }
  return;
}
function assertNoLinks(file:string):void {
  let current=path.resolve(file);
  for(;;){if(lstatSync(current).isSymbolicLink())throw new Error('unsafe_file_path');const parent=path.dirname(current);if(parent===current)break;current=parent;}
}
function secureRoot(root:string):string {assertNoLinks(root);if(!statSync(root).isDirectory())throw new Error('unsafe_file_path');return realpathSync.native(root);}
function transferRoot(root:string,projectRoot:string):string {
  const project=secureRoot(projectRoot),cwd=secureRoot(root),relative=path.relative(project,cwd);
  if(path.isAbsolute(relative)||relative==='..'||relative.startsWith('..'+path.sep)||relative&&relative.split(path.sep).some(unsafeComponent))throw new Error('unsafe_file_path');
  return cwd;
}
function dimensions(width:number,height:number):boolean{return width>0&&height>0&&width<=8192&&height<=8192&&width*height<=16_000_000;}
function jpegValid(b:Buffer):boolean {
  if(b.length<12||b[0]!==255||b[1]!==216||b.at(-2)!==255||b.at(-1)!==217)return false;
  let i=2;while(i+4<b.length){if(b[i++]!==255)return false;while(b[i]===255)i++;const marker=b[i++];if(marker===undefined)return false;if(marker===1||(marker>=208&&marker<=215))continue;const length=b.readUInt16BE(i);if(length<2||i+length>b.length)return false;if([192,193,194,195,197,198,199,201,202,203,205,206,207].includes(marker))return length>=8&&dimensions(b.readUInt16BE(i+5),b.readUInt16BE(i+3));if(marker===218)return false;i+=length;}return false;
}
function validate(name:string,mime:string,b:Buffer):'text/plain'|'image/png'|'image/jpeg' {
  const ext=path.extname(name).toLowerCase();
  if(ext==='.png'){
    if(!['image/png','application/octet-stream'].includes(mime)||b.length<33||!b.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]))||b.toString('ascii',12,16)!=='IHDR'||b.toString('ascii',b.length-8,b.length-4)!=='IEND'||!dimensions(b.readUInt32BE(16),b.readUInt32BE(20)))throw new Error('file_rejected');return'image/png';
  }
  if(ext==='.jpg'||ext==='.jpeg'){if(!['image/jpeg','application/octet-stream'].includes(mime)||!jpegValid(b))throw new Error('file_rejected');return'image/jpeg';}
  // Windows registers .ts as a transport-stream MIME. This exact extension/MIME
  // pair is only a text candidate, never permission to accept video/binary data.
  // Fatal UTF-8, control-byte and secret checks still apply before any write.
  const windowsTypeScript=ext==='.ts'&&mime==='video/vnd.dlna.mpeg-tts';
  if(!textExtensions.has(ext)||!(windowsTypeScript||mime.startsWith('text/')||['application/json','application/javascript','application/xml','application/octet-stream'].includes(mime)))throw new Error('file_rejected');
  let text:string;try{text=new TextDecoder('utf-8',{fatal:true}).decode(b);}catch{throw new Error('file_rejected');}
  if(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(text))throw new Error('file_rejected');return'text/plain';
}
export interface TransferFile {name:string;mime:string;bytes:Buffer;sourcePath?:string}
export class FileTransfers {
  private filter:OutputFilter;private max:number;
  constructor(filter:OutputFilter,max=MAX_FILE_BYTES){if(!Number.isInteger(max)||max<1||max>MAX_FILE_BYTES)throw new Error('file_rejected');this.filter=filter;this.max=max;}
  save(root:string,name:string,mime:string,bytes:Buffer,projectRoot=root,personal=false):{id:string;relativePath:string;name:string;mime:string;size:number;sha256:string} {
    name=personal?personalName(name):safeFileName(name);if(this.filter.clean(name)!==name||!bytes.length||bytes.length>this.max)throw new Error('file_rejected');const kind=personal?'application/octet-stream':validate(name,mime,bytes);
    if(kind==='text/plain'){const text=bytes.toString('utf8').replace(/^\uFEFF/,'');if(this.filter.clean(text)!==text)throw new Error('file_rejected');}
    root=transferRoot(root,projectRoot);let dir=root;for(const part of ['.telegram-bridge','inbox']){dir=path.join(dir,part);try{mkdirSync(dir);}catch(e){if((e as NodeJS.ErrnoException).code!=='EEXIST')throw e;}assertNoLinks(dir);if(!statSync(dir).isDirectory())throw new Error('unsafe_file_path');}
    const entries=readdirSync(dir,{withFileTypes:true});let total=0;for(const entry of entries){if(entry.isSymbolicLink())throw new Error('unsafe_file_path');if(entry.isFile())total+=statSync(path.join(dir,entry.name)).size;}
    if(entries.length>=100||total+bytes.length>20*1024*1024)throw new Error('file_quota');
    const id=randomUUID(),file=path.join(dir,`${id}-${name}`);assertNoLinks(dir);
    const fd=openSync(file,constants.O_WRONLY|constants.O_CREAT|constants.O_EXCL|(constants.O_NOFOLLOW??0),0o600);try{writeFileSync(fd,bytes);}finally{closeSync(fd);}assertNoLinks(file);
    const relative=path.relative(root,realpathSync.native(file));if(relative.startsWith('..')||path.isAbsolute(relative))throw new Error('unsafe_file_path');
    return{id,relativePath:relative.split(path.sep).join('/'),name,mime:kind,size:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex')};
  }
  exportPersonal(file:string):TransferFile {
    if(!path.isAbsolute(file)||file.startsWith('\\\\')||file.length>4096||/[\x00-\x1f]/.test(file))throw new Error('unsafe_file_path');
    assertNoLinks(file);const name=personalName(path.basename(file));
    const fd=openSync(file,constants.O_RDONLY|(constants.O_NOFOLLOW??0));
    try {
      const s=fstatSync(fd);if(!s.isFile()||s.nlink!==1||s.size<1||s.size>this.max)throw new Error('file_rejected');
      const buffer=Buffer.alloc(this.max+1);let size=0,n=0;
      while(size<buffer.length&&(n=readSync(fd,buffer,size,buffer.length-size,null))>0)size+=n;
      if(size>this.max)throw new Error('file_rejected');
      // Full Access explicitly requests the original file: never decode/rewrite it.
      return {name,mime:'application/octet-stream',bytes:buffer.subarray(0,size),sourcePath:realpathSync.native(file)};
    }finally{closeSync(fd);}
  }
  export(root:string,relative:string,projectRoot=root):TransferFile {
    root=transferRoot(root,projectRoot);if(!relative||relative.length>400||path.isAbsolute(relative)||path.win32.isAbsolute(relative)||/[\x00-\x1f:]/.test(relative))throw new Error('unsafe_file_path');
    const parts=relative.split(/[\\/]/);if(parts.some(unsafeComponent))throw new Error('unsafe_file_path');
    const name=safeFileName(parts.at(-1)),file=path.join(root,...parts);assertNoLinks(file);const actual=realpathSync.native(file),rel=path.relative(root,actual);if(rel.startsWith('..')||path.isAbsolute(rel))throw new Error('unsafe_file_path');
    if(rel.split(path.sep).some(unsafeComponent))throw new Error('unsafe_file_path');
    const initial=statSync(file),fd=openSync(file,constants.O_RDONLY|(constants.O_NOFOLLOW??0));let bytes:Buffer;try{const s=fstatSync(fd);if(s.nlink!==1||s.dev!==initial.dev||s.ino!==initial.ino)throw new Error('unsafe_file_path');if(!s.isFile()||s.size<1||s.size>this.max)throw new Error('file_rejected');const buffer=Buffer.alloc(this.max+1);let size=0,n=0;while(size<buffer.length&&(n=readSync(fd,buffer,size,buffer.length-size,null))>0)size+=n;if(size>this.max)throw new Error('file_rejected');bytes=buffer.subarray(0,size);}finally{closeSync(fd);}assertNoLinks(file);
    const mime=validate(name,'application/octet-stream',bytes);if(this.filter.clean(name)!==name)throw new Error('file_rejected');if(mime==='text/plain')bytes=Buffer.from(this.filter.clean(bytes.toString('utf8')),'utf8');if(bytes.length>this.max)throw new Error('file_rejected');return{name,mime,bytes,sourcePath:actual};
  }
}

export function personalName(value:unknown):string {
 if(typeof value!=='string'||!value||Buffer.byteLength(value)>120||/[<>:"/\\|?*\x00-\x1f\x7f]/u.test(value)||/[. ]$/.test(value)||value!==value.trim()||value==='.'||value==='..'||/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(value))throw new Error('file_rejected');
 return value;
}
