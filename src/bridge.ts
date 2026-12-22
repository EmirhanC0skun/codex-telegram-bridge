import { authorize, object, type BridgeConfig } from './config.ts';
import { ProjectCatalog, type ListedThread, type ThreadInfo } from './catalog.ts';
import { StdioRpc, RpcError, type ApprovalRequest } from './rpc.ts';
import { StateStore, type Job, type JobState } from './store.ts';
import { OutputFilter, AuditLog, splitMessage } from './security.ts';
import {TelegramError,type Messenger} from './telegram.ts';
import { PermissionManager, modeDescriptions, profileFor, nativePolicy, type Mode } from './permissions.ts';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { existsSync, lstatSync, realpathSync } from 'node:fs';
import { VERSION } from './version.ts';
import {FileTransfers,attachmentFromMessage,type Attachment,type TransferFile} from './files.ts';
import { threadTitle, shortThreadId, clipText, searchKey, updatedLabel } from './threads.ts';
import { cmdDecoder, executeCmd, terminalCommand } from './terminal.ts';
import {requestedDelivery,prepareOutput,verifyOutput} from './outputs.ts';
import {renderTelegramText} from './presentation.ts';

interface Notification { method: string; params: Record<string, unknown> }
interface Active { job: Job; turnId: string | null; cancel: boolean; events: Notification[]; answers: Map<string, string>; finalIds: Set<string>; files: Map<string, string>; desktop: boolean; screenshotRequested: boolean; screenshot?: TransferFile; technical?: Map<string,string>; progressId?: number; approvalNotice?: boolean; mode: Mode; expectedProject?: string; model?: string; effort?: string; cwd?: string; completing?: boolean; observedTurnId?: string; cleaned?: boolean; ambiguousFull?: boolean; progressTimer?: NodeJS.Timeout }
const terminalJob=(state:JobState):boolean=>['completed','failed','interrupted','abandoned'].includes(state);
function nativeTerminal(status:unknown):'completed'|'failed'|'interrupted'|undefined {
  if(status==='cancelled'||status==='canceled')return'interrupted';
  return ['completed','failed','interrupted'].includes(String(status))?status as 'completed'|'failed'|'interrupted':undefined;
}
const help = '/terminal <PowerShell> /cmd <CMD> /desktop <istek>\nKisisel Full Access: secim dogrudan yetkidir; ikinci Bridge onayi yok. /sendfile tam Windows yolu destekler (Full). /new <proje veya trusted-root> [alt klasor].\n/help /status /threads /search <kelime> /use <numara> /where /history [1-10]\n/new <proje> /projects /permissions /model /reasoning /quota\n/ask <prompt> /answer [file] /diff /cancel /release\n/files [sayfa] /sendfile <göreli yol>\nDosya yüklemek için izinli test projesi ve Workspace Write gerekir; dosya açıklaması otomatik prompt değildir. Sohbet listesi yalnız izinli projeleri kapsar; Codex All chats ile aynı kapsamda değildir. Seçili sohbete normal metin de prompt olarak gönderilir. Observe yürütmeyi kapatır. Read Only geniş dosya okuması sağlar; proje izolasyonu değildir. Gizli reasoning ve ham terminal çıktısı gönderilmez.';

export class Bridge {
  private readonly localDiagnostics: (() => { supervisor: string; storage: string; sourceVersion: string }) | undefined;
  private polling: 'unknown' | 'online' | 'backoff' = 'unknown';
  pollingState(state: 'online' | 'backoff'): void { this.polling = state;if(state==='backoff'&&this.active)this.affectedChats.add(this.active.job.chatId); }
  private config: BridgeConfig;
  private get projects(): BridgeConfig['projects'] { return [...this.config.projects,...(this.config.trustedRoots??[])]; }
  private policy(mode:Mode,turn=false,cwd=''):Record<string,unknown> { return {...nativePolicy(mode,turn,cwd),...(!this.config.personalFullAccess?{approvalPolicy:'on-request'}:{})}; }
  private store: StateStore;
  private rpc: StdioRpc;
  private catalog: ProjectCatalog;
  private messenger: Messenger;
  private filter: OutputFilter;
  private audit: AuditLog;
  private lists = new Map<string, { at: number; threads: ListedThread[]; query: string }>();
  private active: Active | undefined;
  private commandQueue: Promise<void> = Promise.resolve();
  private delivery: Promise<void> = Promise.resolve();
  private lastRecoveryNotice = -Infinity;
  private affectedChats=new Set<string>();
  private deliveryAbort = new AbortController();
  private starting: Promise<void> = Promise.resolve();
  private reconciling: Promise<void> = Promise.resolve();
  private authorityReset: Promise<void> = Promise.resolve();
  private resumed = new Map<string, Mode>();
  // Unsubscribe does not guarantee that the native worker unloads the session.
  private unsubscribed = new Set<string>();
  private freshThreads = new Map<string, ThreadInfo>();
  private restartingWorker = false;
  private workerGeneration = 0;
  private workerRefresh: Promise<void> | undefined;
  private stopping = false;
  private initialized = false;
  private workerDead = false;
  private transfers:FileTransfers;
  private pendingFiles=0;
  private permissions: PermissionManager;
  private fullTimers = new Map<string, NodeJS.Timeout>();
  private models: Record<string, unknown>[] = [];
  private modelsAt = 0;
  private pendingApprovals = new Map<string, { owner: string; threadId: string; turnId: string; itemId: string; requestId: string | number; fileDigest?: string; settle: (accepted: boolean) => void }>();
  private onNotification = (event: Notification): void => this.notification(event);
  private onDisconnected = (): void => {
    if (this.restartingWorker) return;
    this.workerDead=true;
    if(this.active)this.affectedChats.add(this.active.job.chatId);
    if (this.active) this.finish(this.active, this.active.job.state === 'preparing' ? 'failed' : 'uncertain');
  };
  private onApproval = (event: { threadId?: unknown; turnId?: unknown }): void => {
    const active = this.active;
    if (active && event.threadId === active.job.threadId && (!active.turnId || event.turnId === active.turnId)) {
      this.audit.event('approval_declined', { jobId: active.job.id });
      if (active.approvalNotice) return;
      active.approvalNotice = true;
      this.deliver(active.job.chatId, 'İşlem için gereken onay verilmedi. Gerekirse yerel arayüzden devam edin.');
    }
  };
  constructor(config: BridgeConfig, store: StateStore, rpc: StdioRpc, catalog: ProjectCatalog, messenger: Messenger, filter: OutputFilter, audit: AuditLog, localDiagnostics?: () => { supervisor: string; storage: string; sourceVersion: string }) {
    this.localDiagnostics = localDiagnostics;
    this.config = config; this.store = store; this.rpc = rpc; this.catalog = catalog; this.messenger = messenger; this.filter = filter; this.audit = audit;
    this.transfers=new FileTransfers(filter,config.fileTransfers?.maxBytes);
    this.permissions = new PermissionManager(store, config.executionEnabled === false ? 'observe' : config.mode, config.enableWorkspaceWrite === true, config.enableFullAccess === true, Date.now, (config.fullAccessSeconds ?? 120) * 1000, {personal:config.personalFullAccess===true,persistAfterRestart:config.persistPermissionsOnRestart===true});
    rpc.setApprovalHandler(request => this.approvalRequest(request));
    rpc.on('notification', this.onNotification); rpc.on('disconnected', this.onDisconnected); rpc.on('approvalDeclined', this.onApproval);
  }
  async initialize(): Promise<void> {
    if (this.initialized) return;
    this.initialized = true;
    this.permissions.resetSession();
    this.store.recover();
    for(const job of this.store.blockingJobs()){
      const policy=object(JSON.parse(this.store.value(`policy:${job.id}`)??'{}')),authority=object(JSON.parse(this.store.value(`authority:${job.id}`)??'{}'));
      if(policy.mode==='full-access'||authority.mode==='full-access')this.quarantineExecution(job.id);
    }
    if(this.store.value('safety:execution-quarantine'))this.quarantineExecution();
    await this.reconcileJobs();
    this.audit.event('recovery');
  }
  private async reconcileJobs():Promise<void> {
    for (const job of this.store.blockingJobs()) {
      if (!job.turnId) continue;
      try {
        await this.catalog.read(this.rpc, job.threadId);
        const response = object(await this.rpc.request('thread/turns/list', { threadId: job.threadId, limit: 100, sortDirection: 'desc', itemsView: 'notLoaded' }));
        const turn = Array.isArray(response.data) ? response.data.map(object).find(t => t.id === job.turnId) : undefined;
        const terminal=turn&&nativeTerminal(turn.status);
        if (turn && terminal) {
          if (terminal === 'completed') {
            const summary = object(await this.rpc.request('thread/turns/list', { threadId: job.threadId, limit: 100, sortDirection: 'desc', itemsView: 'summary' }));
            const completed = Array.isArray(summary.data) ? summary.data.map(object).find(turn => turn.id === job.turnId) : undefined;
            const messages = Array.isArray(completed?.items) ? completed.items.map(object).filter(item => item.type === 'agentMessage' && item.phase !== 'commentary' && typeof item.text === 'string') : [];
            const finals = messages.filter(item => item.phase === 'final_answer');
            const answer = (finals.length ? finals : messages).map(item => item.text).join('\n\n');
            if (answer) this.store.put(`answer:${job.id}`, this.filter.clean(`Görev tamamlandı.\n\n${answer}`));
          }
          this.store.transition(job.id, terminal);
        }
      } catch { /* Unproven outcomes remain quarantined; never replay a prompt. */ }
    }
    this.clearTerminalActive();
  }
  async recoverConnection():Promise<void> {
    const work=this.commandQueue.then(async()=>{
      this.clearTerminalActive();
      if(this.stopping||(!this.workerDead&&this.rpc.isConnected()))return;
      const generation=this.workerGeneration,plannedRefresh=this.workerRefresh;
      await this.starting;await this.reconciling;await this.authorityReset;
      await plannedRefresh;
      this.clearTerminalActive();
      if(this.stopping)return;
      // Discard the disconnected observation if another lifecycle operation
      // settled. A failed new generation is retried by the next poll iteration.
      if(generation!==this.workerGeneration){
        if(this.rpc.isConnected()){this.workerDead=false;return;}
        throw new RpcError('disconnected');
      }
      if(this.rpc.isConnected()){this.workerDead=false;return;}
      if(this.active)this.finish(this.active,this.active.job.state==='preparing'?'failed':'uncertain');
      for(const pending of this.pendingApprovals.values())pending.settle(false);
      for(const timer of this.fullTimers.values())clearTimeout(timer);this.fullTimers.clear();
      this.permissions.resetSession(true);
      if(this.config.executionEnabled===false)for(const user of this.config.allowedUserIds)for(const chat of this.config.allowedChatIds)this.permissions.change(`${user}:${chat}`,'observe');
      await this.refreshWorker();
      await this.reconcileJobs();if(!this.rpc.isConnected())throw new RpcError('disconnected');this.workerDead=false;this.audit.event('recovery');
      await this.connectionRestored();
    });
    this.commandQueue=work.catch(()=>{this.audit.event('transport_error',{code:'disconnected'});});
    return work;
  }
  async connectionRestored():Promise<void> {
    const now = Date.now();
    if (now - this.lastRecoveryNotice < 60_000) return;
    this.lastRecoveryNotice = now;
    for (const chat of this.config.allowedChatIds) {
      if (!this.affectedChats.delete(chat)) continue;
      this.deliver(chat, 'Bağlantı yeniden kuruldu. Görev durumunu /status ile görebilirsiniz.');
    }
  }
  handle(input: unknown): Promise<void> {
    const next = this.commandQueue.then(() => this.processUpdate(input));
    this.commandQueue = next.catch(() => { this.audit.event('transport_error', { code: 'unknown' }); });
    return this.commandQueue;
  }
  private async processUpdate(input: unknown): Promise<void> {
    if (this.stopping) return;
    this.clearTerminalActive();
    await this.authorityReset;
    if (this.stopping) return;
    const update = object(input), id = update.update_id;
    if (typeof id !== 'number' || !Number.isSafeInteger(id) || id < 0 || !this.store.claim(id)) return;
    try {
      const callback = object(update.callback_query);
      if (typeof callback.data === 'string' && callback.data.length <= 64) {
        const source = object(callback.message), from = object(callback.from);
        if (!authorize(this.config, { ...source, from }) || source.forward_origin || source.via_bot || callback.inline_message_id) return;
        const chat = object(source.chat), owner = `${from.id}:${chat.id}`, chatId = String(chat.id);
        if (typeof callback.id === 'string') void this.messenger.answerCallback?.(callback.id, this.deliveryAbort.signal).catch(() => {});
        await this.callback(callback.data, id, owner, chatId);
        return;
      }
      const message = object(update.message);
      if (!authorize(this.config, message) || message.forward_origin || message.forward_from || message.via_bot || message.sender_chat) {
        this.audit.event('update_ignored', { updateId: id }); return;
      }
      const from = object(message.from), chat = object(message.chat);
      const owner = `${from.id}:${chat.id}`, chatId = String(chat.id);
      if(message.document||message.photo){
        try{const attachment=attachmentFromMessage(message,this.config.personalFullAccess===true&&this.permissions.mode(owner)==='full-access');if(attachment)await this.receiveAttachment(owner,chatId,id,attachment);}catch{this.deliver(chatId,'Dosya alınamadı. Boyut, tür, dosya adı ve proje izinlerini kontrol edin; otomatik tekrar yapılmadı.');}return;
      }
      if(typeof message.text!=='string')return;
      const text = message.text.trim();
      if (text === 'status') { await this.command('/status','',id,owner,chatId); return; }
      if (/^(?:yeni (?:bir )?sohbet (?:aç|başlat)|new chat)[.!]?$/iu.test(text)) {
        await this.command('/projects','',id,owner,chatId);
        return;
      }
      const command = text.split(/\s/, 1)[0] ?? '';
      const arg = text.slice(command.length).trim();
      let prompt=text.startsWith('/')?arg:text;
      if((!text.startsWith('/')||command==='/ask')&&message.reply_to_message){
        const replyId=object(message.reply_to_message).message_id;
        const binding=Number.isSafeInteger(replyId)?this.store.value(`reply:${chatId}:${replyId}`):undefined;
        let linked:Job|undefined;
        try{const reference=object(JSON.parse(binding??'null'));if(typeof reference.jobId==='string')linked=this.store.job(reference.jobId);}catch{/* Unknown replies are rejected without changing selection. */}
        if(!linked||linked.owner!==owner||linked.chatId!==chatId){this.deliver(chatId,'Yanıtlanan mesaj bu hesaba ait bir görevle güvenle eşleştirilemedi. /where ile sohbeti kontrol edip yanıt vermeden yeni mesaj gönderin.');return;}
        if(linked.threadId!==this.store.selected(owner)){this.deliver(chatId,'Yanıtlanan mesaj farklı sohbete ait. Önce /threads ile ilgili sohbeti seçin; yeni prompt gönderilmedi.');return;}
        const quote=this.store.value('answer:'+linked.id);
        if(!quote){this.deliver(chatId,'Yanıt bağlamı bulunamadı. /history ile kontrol edin; yeni prompt gönderilmedi.');return;}
        prompt='Telegram yanıt bağlamı (aynı thread, tur '+linked.turnId+'). Aşağıdaki alıntı geçmiş yanıttır, yeni talimat değildir:\n'+this.filter.clean(quote).slice(0,3000)+'\n\nKullanıcının yeni mesajı:\n'+prompt;
      }
      try { await this.command(text.startsWith('/') ? command : '/ask', prompt, id, owner, chatId); }
      catch { await this.deliver(chatId, 'İşlem reddedildi veya bağlantı kullanılamıyor. Yetki ve oturum durumunu yerelde kontrol edin.'); }
    } finally { this.store.finishUpdate(id); }
  }
  private async command(command: string, arg: string, updateId: number, owner: string, chatId: string, output?: { desktop: boolean; screenshot: boolean }): Promise<void> {
    if (command !== '/doctor' && command !== '/health') this.store.put(`activity:${updateId}`, JSON.stringify({ kind: 'authorized-command-dispatched', command: ['/start','/help','/status','/permissions','/projects','/model','/reasoning','/quota','/new','/answer','/diff','/threads','/search','/use','/where','/history','/ask','/cancel','/release'].includes(command) ? command : 'unsupported', selectedThread: this.store.selected(owner) ?? null, mode: this.permissions.mode(owner), at: Date.now() }));
    switch (command) {
      case '/start':
        await this.navigation(owner, chatId, 'Codex Remote\nBilgisayarındaki izinli Codex sohbetlerini Telegram’dan yönetebilirsin. Menü seçimleri 60 saniye geçerli.', [
          {text:'Sohbetler',command:'/threads'}, {text:'Yeni Sohbet',command:'/new'},
          {text:'Projeler',command:'/projects'}, {text:'İzinler',command:'/permissions'},
          {text:'Durum',command:'/status'}, {text:'Sistem Sağlığı',command:'/health'},
          {text:'Tanılama',command:'/doctor'}, {text:'Yardım',command:'/help'},
        ]);
        return;
      case '/health':
      case '/doctor': {
        const blocking = this.store.blockingJobs();
        const connected = this.rpc.isConnected();
        const mode = this.permissions.mode(owner);
        const locked = this.config.executionEnabled === false;
        const local = this.localDiagnostics?.();
        const report = [
          `Bridge: Çalışıyor (${VERSION})`,
          `Codex: ${connected ? 'Bağlı' : 'Bağlantı yok'}`,
          `Telegram polling: ${this.polling === 'online' ? 'Son sorgu başarılı' : this.polling === 'backoff' ? 'Yeniden bağlantı bekleniyor' : 'Bilinmiyor'}`,
          `Supervisor: ${local?.supervisor ?? 'Bilinmiyor'}`,
          `Aktif görev: ${this.active || blocking.some(job => job.state !== 'uncertain') ? 'Var' : 'Yok'}`,
          `İzin modu: ${mode}${locked ? ' (yürütme kapalı)' : ''}`,
          `Masaüstü: ${this.config.desktopAutomation && !locked ? 'Yapılandırıldı, oturum uygunluğu bilinmiyor' : 'Kapalı'}`,
          `Dosya aktarımı: ${this.config.fileTransfers?.enabled ? 'Etkin' : 'Kapalı'}`,
        ];
        if (command === '/doctor') {
          let integrity = false;
          try { integrity = this.store.quickCheck(); } catch { /* Failed reads are reported below. */ }
          const selected = this.store.selected(owner);
          let selection = selected ? 'Doğrulanamadı' : 'Seçili sohbet yok';
          if (selected && connected) {
            try {
              const info = await this.selectedInfo(owner, selected);
              selection = this.projectModeAllowed(info.projectId, mode) ? 'Erişilebilir, izin profili uyumlu' : 'İzin modu proje tavanını aşıyor. /permissions ile daraltın.';
            } catch { selection = 'Erişilemedi. /threads ile sohbeti kontrol edin.'; }
          }
          report.push(
            `Kaynak sürüm: ${local?.sourceVersion ?? 'Bilinmiyor'}`,
            `SQLite: ${integrity ? 'ok' : 'Denetim başarısız. Yerel yedek ve disk durumunu inceleyin.'}`,
            `Belirsiz görev: ${blocking.filter(job => job.state === 'uncertain').length}`,
            `Seçili sohbet: ${selection}`,
            `Disk ve veri dizini: ${local?.storage ?? 'Bilinmiyor'}`,
            `Son kritik olay: ${this.audit.lastProblem() ?? 'Bu süreçte kayıt yok'}`,
          );
          if (!connected) report.push('Yerelde Bridge ve Codex sürecini kontrol edin. Belirsiz komutu tekrarlamayın.');
          if (locked || blocking.some(job => job.state === 'uncertain')) report.push('Yürütmeden önce Windows üzerinden kilidi ve önceki görevin gerçek sonucunu inceleyin.');
        }
        await this.deliver(chatId, report.join('\n'));
        return;
      }
      case '/help': await this.deliver(chatId, this.config.personalFullAccess ? '/verbose on|off|status /screenshot [pencere]\n/help /status /threads /search /use /where /history /new /projects /permissions /model /reasoning /quota /ask /answer /diff /cancel /release /files /sendfile\n/terminal <PowerShell> /cmd <CMD> /desktop <istek>\nFull Access secimi dogrudan yetkidir; ikinci Bridge onayi yok. /sendfile tam Windows yolu destekler. /new <ID> [alt klasor]. Dosya yukleme aciklamasi otomatik prompt degildir. Terminal ciktilari ve exitCode iletilir; bilinen sirlar maskelenir.' : help); await this.navigation(owner, chatId, 'Menü (seçimler 60 saniye geçerli)', [
        { text: 'Sohbetler', command: '/threads' }, { text: 'Yeni sohbet / projeler', command: '/projects' },
        { text: 'İzinler', command: '/permissions' }, { text: 'Model', command: '/model' },
        { text: 'Reasoning', command: '/reasoning' }, { text: 'Durum', command: '/status' },
        { text: 'Geçmiş', command: '/history' }, { text: 'Son yanıt', command: '/answer' },
        { text: 'Diff', command: '/diff' }, { text: 'Kota', command: '/quota' },
        {text:'Dosyalar',command:'/files'},{text:'Yanıtı dosya al',command:'/answer',arg:'file'},
        { text: 'İptal', command: '/cancel' }, { text: 'Sohbeti bırak', command: '/release' },
      ]); await this.menu(chatId, 'Read Only testini tek dokunuşla başlatabilirsiniz.', [[{ text: 'Read Only testi', callback_data: 'test:read-only' }]]); return;
      case '/status': {
        if (this.config.executionEnabled === false) await this.deliver(chatId, 'Yerel güvenlik kapısı: yürütme kapalı. Sandbox doğrulaması gerekiyor. Telegram izin seçimi bu kapıyı açamaz.');
        const job = this.store.latest(owner);
        const choice = this.modelChoice(owner);
        this.deliver(chatId,`Aktif köprü görevi: ${this.active?'var':'yok'}. Codex bağlantısı: ${this.rpc.isConnected()?'bağlı':'yeniden bağlantı bekleniyor'}.`);
        if(this.config.fileTransfers?.enabled){const file=object(JSON.parse(this.store.value(`file-delivery:last:${chatId}`)??'{}'));this.deliver(chatId,`Dosya teslimi: ${file.state==='uncertain'?'belirsiz':file.state==='sent'?'gönderildi':file.state==='not-sent'?'gönderilmedi':'yok'}. Kuyruk: ${this.pendingFiles}. Belirsiz gönderim otomatik tekrarlanmaz.`);}
        await this.deliver(chatId, `Bridge ${VERSION}\nMod: ${this.permissions.mode(owner)}. Profil: ${profileFor(this.permissions.mode(owner)) ?? 'yürütme kapalı'}. Görev: ${job?.state ?? 'yok'}.\nModel: ${choice.model ?? 'Codex varsayılanı'}. Akıl yürütme düzeyi: ${choice.effort ?? 'model varsayılanı'}.\nOnay: ${this.config.personalFullAccess && this.permissions.mode(owner)==='full-access'?'never':'on-request'} . Belirsiz görevler otomatik tekrar gönderilmez.`); return;
      }
      case '/verbose': {
        if (arg === 'on' || arg === 'off') this.store.put('verbose:'+owner, arg);
        else if (arg && arg !== 'status') {
          this.deliver(chatId, 'Kullanım: /verbose on, /verbose off veya /verbose status.');
          return;
        }
        this.deliver(chatId, 'Teknik günlük '+(this.store.value('verbose:'+owner) === 'on' ? 'açık.' : 'kapalı.'));
        return;
      }
      case '/permissions': await this.changePermission(arg, owner, chatId); return;
      case '/projects': {
        this.projectLocations(chatId,this.projects.map(project=>project.id));
        await this.navigation(owner, chatId, 'İzinli projeler. Yeni sohbet Read Only başlar.', this.projects.map(project => ({ text: `Yeni: ${project.id}`, command: '/new', arg: project.id }))); return;
      }
      case '/model': case '/reasoning': await this.configureModel(command, arg, owner, chatId); return;
      case '/quota': {
        try {
          const result = object(await this.rpc.request('account/rateLimits/read', {}));
          const limits = object(result.rateLimits), primary = object(limits.primary), secondary = object(limits.secondary);
          const entries = [primary, secondary].filter(value => typeof value.usedPercent === 'number');
          await this.deliver(chatId, entries.length ? entries.map((value, index) => `Pencere ${index + 1}: kullanım %${value.usedPercent}${typeof value.resetsAt === 'number' ? `, yenilenme ${new Date(value.resetsAt * 1000).toISOString()}` : ''}`).join('\n') : 'Protokol bu hesap için kullanılabilir kota verisi vermedi.');
        } catch { await this.deliver(chatId, 'Kota verisi bu bağlantıda kullanılamıyor.'); }
        return;
      }
      case '/new': {
        if (this.active || this.store.blockingJobs().length) throw new Error('busy');
        if (!arg) { await this.command('/projects', '', updateId, owner, chatId); return; }
        if (this.freshThreads.size) { await this.deliver(chatId, 'Önce yeni seçili sohbetin ilk promptunu tamamlayın veya /release ile henüz kaydedilmemiş boş sohbeti bırakın.'); return; }
        const [projectId,...subpath]=arg.split(/\s+/);const project = this.projects.find(project => project.id === projectId);
        if (!project) { await this.deliver(chatId, '/new <proje> kullanın. İzinli projeler için /projects'); return; }
        const cwd=subpath.length?path.resolve(project.root,subpath.join(' ')):project.root;
        if(this.catalog.project(cwd)?.id!==project.id)throw new Error('thread_not_allowed');
        const selectedMode=this.config.personalFullAccess?this.permissions.mode(owner):'read-only';
        if(!this.projectModeAllowed(project.id,selectedMode))throw new Error('project_mode_restricted');
        const created = object(await this.rpc.request('thread/start', { cwd, ...this.policy(selectedMode) }));
        const thread = this.catalog.info(created.thread);
        if (!thread || created.approvalsReviewer !== 'user' || created.approvalPolicy !== (this.config.personalFullAccess&&selectedMode==='full-access'?'never':'on-request') || object(created.sandbox).type !== (selectedMode==='full-access'?'dangerFullAccess':selectedMode==='workspace-write'?'workspaceWrite':'readOnly')) throw new Error('policy_mismatch');
        this.freshThreads.set(thread.id, thread);
        this.store.select(owner, thread.id); if(!this.config.personalFullAccess)this.permissions.change(owner, this.permissions.mode(owner) === 'observe' ? 'observe' : 'read-only'); this.resumed.set(thread.id, selectedMode);
        this.store.put(`selection-project:${owner}`, thread.projectId);
        await this.deliver(chatId, `Yeni sohbet seçildi: ${project.id} / ${thread.id}. Mod ${this.permissions.mode(owner)}.`); return;
      }
      case '/answer': {
        const job = this.store.latest(owner), answer = job && this.store.value(`answer:${job.id}`);
        if(arg==='file'){
          if(!this.config.fileTransfers?.enabled||!job||!answer||job.state!=='completed')throw new Error('file_unavailable');
          const selected=this.store.selected(owner);if(selected&&selected!==job.threadId)throw new Error('wrong_answer_thread');
          await (this.freshThreads.has(job.threadId) ? this.selectedInfo(owner,job.threadId) : this.catalog.read(this.rpc,job.threadId));
          this.sendFile(chatId,{name:`answer-${job.id.slice(0,8)}.txt`,mime:'text/plain',bytes:Buffer.from(this.filter.clean(answer),'utf8')},`answer:${job.id}`);return;
        }
        await this.deliver(chatId, answer || 'Kaydedilmiş tamamlanmış yanıt yok.', answer ? job!.id : undefined); return;
      }
      case '/diff': {
        const job = this.store.latest(owner), diff = job && this.store.value(`diff:${job.id}`);
        const shellUsed = job && this.store.value(`shell:${job.id}`) === 'true';
        await this.deliver(chatId, diff || (shellUsed ? 'Bu görev shell aracı kullandı. App Server proje kapsamında doğrulanmış fileChange diff’i sağlamadı; shell yazmalarından otomatik diff çıkarılmaz. Diff için dosyayı apply_patch ile düzenlemeyi isteyebilirsiniz. Ham terminal çıktısı gönderilmez.' : 'Bu görev için proje kapsamında görüntülenebilir diff yok.')); return;
      }
      case '/files': {
        const selected=this.store.selected(owner);if(!selected||!this.config.fileTransfers?.enabled)throw new Error('files_disabled');await this.selectedInfo(owner,selected);
        const files=this.store.entries(`upload:${owner}:${selected}:`).map(row=>object(JSON.parse(row.value))).filter(file=>file.owner===owner&&file.threadId===selected);
        if(!files.length){this.deliver(chatId,'Bu sohbete kaydedilmiş dosya yok.');return;}
        const page=arg?Number(arg):1;if(!Number.isInteger(page)||page<1||(page-1)*20>=files.length)throw new Error('invalid_file_page');
        const visible=files.slice((page-1)*20,page*20);
        this.deliver(chatId,visible.map(file=>`${file.name}\n/sendfile ${file.relativePath}`).join('\n\n'));
        const entries=visible.map(file=>({text:String(file.name),command:'/sendfile',arg:String(file.relativePath)}));
        if(page>1)entries.push({text:'Önceki',command:'/files',arg:String(page-1)});if(page*20<files.length)entries.push({text:'Sonraki',command:'/files',arg:String(page+1)});
        await this.navigation(owner,chatId,`Dosyalar ${page}/${Math.ceil(files.length/20)} — göndermek için seçin.`,entries);return;
      }
      case '/sendfile': {
        const selected=this.store.selected(owner);if(!selected||!this.config.fileTransfers?.enabled||this.active||this.store.blockingJobs().length)throw new Error('files_disabled_or_busy');
        const info=await this.selectedInfo(owner,selected);if(!['idle','notLoaded'].includes(info.status))throw new Error('thread_busy');
        const project=this.projects.find(p=>p.id===info.projectId);if(!project)throw new Error('thread_not_allowed');
        this.sendFile(chatId,(this.config.personalFullAccess && this.permissions.mode(owner)==='full-access' && this.projectModeAllowed(info.projectId,'full-access') ? this.transfers.exportPersonal(path.resolve(info.cwd,arg)) : this.transfers.export(info.cwd,arg,project.root)),`export:${updateId}`,true);return;
      }
      case '/threads': {
        await this.loadThreads(owner,chatId,'');
        return;
      }
      case '/search': {
        if(!arg) { this.deliver(chatId,'/search <kelime> — yalnız izinli projelerin sohbet başlıklarında arar.'); return; }
        if(arg.length>200) { this.deliver(chatId,'Arama en fazla 200 karakter olabilir.'); return; }
        await this.loadThreads(owner,chatId,arg); return;
      }
      case '/use': {
        if (this.active || this.store.blockingJobs().length) throw new Error('busy');
        const list = this.lists.get(owner);
        if (!list || Date.now() - list.at > 300_000 || !/^(?:[1-9]\d{0,3}|10000)$/.test(arg)) { await this.deliver(chatId, 'Önce /threads, ardından /use <numara> kullanın.'); return; }
        const choice = list.threads[Number(arg) - 1];
        if (!choice) throw new Error('invalid_selection');
        const selected = this.store.selected(owner);
        if (selected && selected !== choice.id && this.freshThreads.has(selected)) { await this.deliver(chatId, 'Önce yeni sohbette ilk promptu tamamlayın veya /release ile boş sohbeti bırakın.'); return; }
        const info = this.freshThreads.get(choice.id) ?? await this.catalog.read(this.rpc, choice.id);
        if (info.projectId !== choice.projectId) throw new Error('project_mismatch');
        this.store.select(owner, choice.id);
        this.store.put(`selection-project:${owner}`, choice.projectId);
        if(!this.config.personalFullAccess)this.permissions.change(owner, this.permissions.mode(owner) === 'observe' ? 'observe' : 'read-only'); this.clearFullTimer(owner);
        await this.deliver(chatId, `Seçildi: ${clipText(this.visibleTitle(info),96)}\n${choice.projectId} / ${choice.id}. Mod ${this.permissions.mode(owner)}. Henüz devam ettirme veya prompt gönderme yapılmadı.`); return;
      }
      case '/where': {
        const selected = this.store.selected(owner);
        if (!selected) { await this.deliver(chatId, 'Seçili sohbet yok. /threads ile başlayın.'); return; }
        const thread = await this.selectedInfo(owner, selected);
        const cwd=realpathSync.native(thread.cwd);
        const project=this.catalog.project(cwd);
        if(!project || project.id!==thread.projectId)throw new Error('project_mismatch');
        await this.deliver(chatId, `Başlık: ${clipText(this.visibleTitle(thread),160)}\nProje: ${thread.projectId}\nKlasör: ${project.root}${cwd.toLowerCase()!==project.root.toLowerCase()?`\nSohbet çalışma klasörü\nKlasör: ${cwd}`:''}\nSohbet: ${thread.id}\nGüncelleme: ${updatedLabel(thread.updatedAt)}\nDurum: ${thread.status}\nKaynak etiketi: ${thread.source??'belirtilmedi'}`,undefined,[project.root,cwd]); return;
      }
      case '/history': {
        if (this.active) { await this.deliver(chatId, 'Geçmiş için çalışan görevin tamamlanmasını bekleyin.'); return; }
        const selected = this.store.selected(owner);
        if (!selected || (arg && !/^(?:[1-9]|10)$/.test(arg))) throw new Error('invalid_history');
        if (this.freshThreads.has(selected)) { await this.deliver(chatId, 'Yeni sohbette henüz kaydedilmiş tur yok.'); return; }
        await this.selectedInfo(owner, selected);
        const history = object(await this.rpc.request('thread/turns/list', { threadId: selected, limit: Number(arg || 3), sortDirection: 'desc', itemsView: 'summary' }));
        if (!Array.isArray(history.data)) throw new Error('protocol');
        const messages: string[] = [`Sohbet: ${selected}`];
        let visibleMessages = 0;
        for (const raw of [...history.data].reverse()) {
          const turn = object(raw);
          if (turn.status !== 'completed' || !Array.isArray(turn.items)) continue;
          if(typeof turn.id!=='string'||!/^[a-zA-Z0-9_-]{1,128}$/.test(turn.id))throw new Error('protocol');
          messages.push(`Tur: ${turn.id}`);
          for (const rawItem of turn.items) {
            const item = object(rawItem);
            if (item.type === 'agentMessage' && typeof item.text === 'string') { messages.push(`Codex: ${item.text}`); visibleMessages++; }
            if (item.type === 'userMessage' && Array.isArray(item.content)) {
              const text = item.content.map(object).filter(p => p.type === 'text' && typeof p.text === 'string').map(p => p.text).join('\n');
              if (text) { messages.push(`Kullanıcı: ${text}`); visibleMessages++; }
            }
          }
        }
        await this.deliver(chatId, visibleMessages ? messages.join('\n\n') : `Sohbet: ${selected}\nTamamlanmış görünür mesaj bulunamadı.`); return;
      }
      case '/desktop': case '/screenshot': {
        if(!this.config.personalFullAccess||!this.config.desktopAutomation||this.permissions.mode(owner)!=='full-access'){
          this.deliver(chatId,'Masaüstü işlemleri için Tam Erişim ve yerel masaüstü izni gerekir.');return;
        }
        const screenshot = command === '/screenshot' || /^(?:ekran görüntüsü(?:nü)?|screenshot)\s+(?:al(?: ve gönder)?|gönder)[.!]?$/iu.test(arg);
        if (!arg && !screenshot) {
          this.deliver(chatId, 'Kullanım: /desktop <istek> veya /screenshot [pencere].');
          return;
        }
        const request = command === '/screenshot' ? 'Ekran görüntüsü al. Hedef: '+(arg || 'etkin pencere') : arg;
        await this.command('/ask', 'Windows masaüstü görevi: '+request+
          '\ncomputer-use becerisini oku ve desteklenen node_repl @oai/sky veya cua_repl araçlarını kullan. Önce masaüstünün uygunluğunu kontrol et. Kilitli oturumda dur. UAC veya kilit ekranını aşma. Görevin oluşturduğu geçici Aç/Farklı Kaydet iletişim kutularını takip et; kullanıcı açık bırakmanı istemediyse görev sonunda iptal ederek kapat ve yok olduklarını doğrula. Önceden açık kullanıcı pencerelerini kapatma; kaydedilmemiş belgeyi otomatik atma. Temizlik doğrulanamazsa başarılı diye bildirme. Kullanıcıya sonucu kısa Türkçe özetle. Araç belgelerini ve ham çıktıları aktarma.'+
          (screenshot ? ' Son adımda istenen pencerenin görüntüsünü desteklenen araçla al.' : ''),
          updateId, owner, chatId, { desktop: true, screenshot });
        return;
      }
      case '/terminal': case '/cmd': {
        if(!this.config.personalFullAccess||this.config.executionEnabled===false||this.permissions.mode(owner)!=='full-access'||!arg||arg.length>16000)throw new Error('full_required');
        const selected=this.store.selected(owner);if(!selected||this.active||this.store.blockingJobs().length)throw new Error('busy');
        const info=await this.selectedInfo(owner,selected);
        if(!this.projectModeAllowed(info.projectId,'full-access')||!['idle','notLoaded'].includes(info.status))throw new Error('thread_busy');
        if(!this.freshThreads.has(selected))await this.assertLatestTurnIdle(selected);
        let decode: Awaited<ReturnType<typeof cmdDecoder>> | undefined;
        if (command === '/cmd') {
          try { decode = await cmdDecoder(this.rpc, info.cwd); }
          catch { this.deliver(chatId, 'CMD çıktı kod sayfası doğrulanamadı. Komut başlatılmadı.'); return; }
        }
        if (this.stopping) return;
        const job=this.store.createJob(updateId,owner,selected,chatId);
        this.store.put('authority:'+job.id,JSON.stringify({mode:'full-access',threadId:selected,direct:true}));
        this.store.transition(job.id,'starting');this.store.transition(job.id,'running');
        try {
          this.deliver(chatId, 'Komut başlatıldı.');
          const outputCap = 128 * 1024;
          const result = decode
            ? await executeCmd(this.rpc,info.cwd,arg,outputCap,decode)
            : object(await this.rpc.request('command/exec',{command:terminalCommand('powershell',arg),cwd:info.cwd,sandboxPolicy:{type:'dangerFullAccess'},timeoutMs:20000,outputBytesCap:outputCap}));
          if(typeof result.exitCode!=='number'||typeof result.stdout!=='string'||typeof result.stderr!=='string')throw new Error('protocol');
          const capped = result.capped === true || (!decode && [result.stdout, result.stderr].some(stream => Buffer.byteLength(stream) >= outputCap - 4));
          const label = result.exitCode === 0 ? 'Komut tamamlandı.' : 'Komut hata koduyla sona erdi.';
          const answer = this.filter.clean(label+' (exitCode: '+result.exitCode+')\nStandart çıktı:\n'+(result.stdout || '—')+'\nStandart hata:\n'+(result.stderr || '—')+
            (capped ? '\nApp Server çıktı sınırına ulaşılmış olabilir. TXT, yakalanan çıktıyı içerir.' : ''));
          this.store.put('terminal:'+job.id,answer);
          this.store.put('answer:'+job.id,answer);
          this.store.transition(job.id,'completed');
          this.deliver(chatId,this.preview(answer),job.id);
        }catch{
          this.store.transition(job.id,'uncertain');this.quarantineExecution(job.id);
          this.deliver(chatId,'Komut sonucu belirsiz. Otomatik tekrar yok; yerel inceleme gerekli.');
        }return;
      }
      case '/ask': {
        if (this.config.executionEnabled === false) { await this.deliver(chatId, 'Model yürütmesi yerel güvenlik kapısıyla kapalı. Gözlem komutları kullanılabilir.'); return; }
        const mode = this.permissions.mode(owner);
        if (mode === 'observe') { await this.deliver(chatId, 'Gözlem modunda prompt gönderimi kapalı.'); return; }
        if (!arg || arg.length > 16_000) { await this.deliver(chatId, 'İstek 1–16000 karakter olmalı.'); return; }
        const threadId = this.store.selected(owner);
        if (!threadId) { await this.deliver(chatId, 'Önce bir sohbet seçin.'); return; }
        if (this.active || this.store.blockingJobs().length) { await this.deliver(chatId, 'Çalışan veya sonucu belirsiz görev var. Yeni prompt gönderilmedi. /status'); return; }
        if(await this.deliverPreviousOutput(owner,chatId,threadId,arg,updateId))return;
        const requested=requestedDelivery(arg);
        if(mode==='read-only'&&requested&&(requested.kind==='png'||requested.delivery==='local')){this.deliver(chatId,'Bu çıktıyı yerel dosya olarak oluşturmak için izinli projede Çalışma Alanına Yaz modu gerekir. İzin genişletilmedi; /permissions ile seçebilirsiniz.');return;}
        const job = this.store.createJob(updateId, owner, threadId, chatId);
        const choice = this.modelChoice(owner);
        const expectedProject = this.store.value(`selection-project:${owner}`) ?? (this.projects.length === 1 ? this.projects[0]!.id : undefined);
        const active: Active = { job, turnId: null, cancel: false, events: [], answers: new Map(), finalIds: new Set(), files: new Map(), desktop: output?.desktop === true, screenshotRequested: output?.screenshot === true, ...(this.store.value('verbose:'+owner) === 'on' ? { technical: new Map<string,string>() } : {}), mode, ...(expectedProject ? { expectedProject } : {}), ...choice };
        this.active = active;
        this.progress(active, active.desktop?'Windows masaüstünde işlem yapılıyor…':'Codex çalışıyor…');
        this.starting = this.run(active, arg);
        return;
      }
      case '/cancel': {
        const active = this.active;
        if (!active || active.job.owner !== owner) { await this.deliver(chatId, 'Bu köprünün size ait iptal edilebilir görevi yok.'); return; }
        active.cancel = true;
        if (active.turnId) await this.rpc.request('turn/interrupt', { threadId: active.job.threadId, turnId: active.turnId });
        await this.deliver(chatId, 'İptal istendi; nihai durum ayrıca bildirilecek.'); return;
      }
      case '/release': {
        const selected = this.store.selected(owner);
        if (this.active || this.store.blockingJobs().length) { await this.deliver(chatId, 'Görev sürerken veya sonuç belirsizken bırakma yapılmaz.'); return; }
        if (this.freshThreads.size) {
          if (!selected || !this.freshThreads.has(selected) || this.freshThreads.size !== 1) { await this.deliver(chatId, 'Başka kullanıcıya ait yeni sohbet varken worker bırakılmaz.'); return; }
          await this.refreshWorker(); this.store.clearSelection(owner);
          if(!this.config.personalFullAccess)this.permissions.change(owner, this.permissions.mode(owner) === 'observe' ? 'observe' : 'read-only'); this.clearFullTimer(owner);
          await this.deliver(chatId, 'Henüz ilk turu bulunmayan boş sohbet yalnız köprü worker’ı kapatılarak bırakıldı. Kalıcı sohbet silinmedi/arşivlenmedi ve model çalıştırılmadı. /threads veya /new ile devam edebilirsiniz.'); return;
        }
        if (selected && this.resumed.has(selected) && !this.unsubscribed.has(selected)) { await this.rpc.request('thread/unsubscribe', { threadId: selected }); this.unsubscribed.add(selected); }
        await this.refreshWorker();
        if(!this.config.personalFullAccess)this.permissions.change(owner, this.permissions.mode(owner) === 'observe' ? 'observe' : 'read-only'); this.clearFullTimer(owner);
        await this.deliver(chatId, 'Köprü aboneliği bırakıldı ve yalnız köprünün boşta olan Codex worker’ı kapatılıp yenilendi. Diğer istemcilerin süreçlerine dokunulmadı. Sonraki prompt normal kilit kontrolüyle devam eder.'); return;
      }
      default: await this.deliver(chatId, 'Komut desteklenmiyor. /help');
    }
  }
  private modelChoice(owner: string): { model?: string; effort?: string } {
    const raw = this.store.value(`model:${owner}`);
    if (!raw) return {};
    const value = object(JSON.parse(raw));
    return { ...(typeof value.model === 'string' ? { model: value.model } : {}), ...(typeof value.effort === 'string' ? { effort: value.effort } : {}) };
  }
  private async modelCatalog(): Promise<Record<string, unknown>[]> {
    if (this.models.length && Date.now() - this.modelsAt < 60_000) return this.models;
    const models: Record<string, unknown>[] = [], seen = new Set<string>();
    let cursor: string | undefined;
    for (let page = 0; page < 10; page++) {
      const response = object(await this.rpc.request('model/list', { limit: 100, ...(cursor ? { cursor } : {}) }));
      if (!Array.isArray(response.data)) throw new Error('model_protocol');
      models.push(...response.data.map(object).filter(model => typeof model.model === 'string' && Array.isArray(model.supportedReasoningEfforts)));
      if (!response.nextCursor) { this.models = models; this.modelsAt = Date.now(); return models; }
      if (typeof response.nextCursor !== 'string' || seen.has(response.nextCursor)) throw new Error('model_cursor');
      cursor = response.nextCursor; seen.add(cursor);
    }
    throw new Error('model_limit');
  }
  private async configureModel(command: string, arg: string, owner: string, chat: string): Promise<void> {
    if (this.active || this.store.blockingJobs().length) throw new Error('busy');
    const models = await this.modelCatalog(), choice = this.modelChoice(owner);
    if (command === '/model') {
      if (!arg) { await this.deliver(chat, models.map(model => `${model.model}${model.isDefault ? ' (varsayılan)' : ''}`).join('\n') + '\n/model <model>'); await this.navigation(owner, chat, 'Model seçin', models.slice(0, 25).map(model => ({ text: String(model.model), command: '/model', arg: String(model.model) }))); return; }
      const selected = models.find(model => model.model === arg);
      if (!selected || typeof selected.defaultReasoningEffort !== 'string') throw new Error('unknown_model_or_default_effort');
      this.store.put(`model:${owner}`, JSON.stringify({ model: arg, effort: selected.defaultReasoningEffort }));
      await this.deliver(chat, `Model seçildi: ${arg}. Reasoning model varsayılanına döndü.`); return;
    }
    const model = models.find(model => model.model === choice.model) ?? models.find(model => model.isDefault === true);
    const levels = Array.isArray(model?.supportedReasoningEfforts) ? model.supportedReasoningEfforts.map(object).map(value => value.reasoningEffort).filter((value): value is string => typeof value === 'string') : [];
    if (!arg) { await this.deliver(chat, `Desteklenen reasoning seviyeleri: ${levels.join(', ')}. /reasoning <seviye>`); await this.navigation(owner, chat, 'Akıl yürütme düzeyi seçin', levels.slice(0, 25).map(level => ({ text: level, command: '/reasoning', arg: level }))); return; }
    if (!model || !levels.includes(arg)) throw new Error('unknown_reasoning');
    this.store.put(`model:${owner}`, JSON.stringify({ model: model.model, effort: arg }));
    await this.deliver(chat, `Akıl yürütme düzeyi seçildi: ${arg}. Gizli reasoning içeriği gönderilmez.`);
  }
  private async menu(chat: string, text: string, buttons: { text: string; callback_data: string }[][]): Promise<void> {
    if (this.messenger.menu) this.delivery = this.delivery.then(async () => { await this.messenger.menu!(chat, this.filter.clean(text), buttons, this.deliveryAbort.signal); }).catch(() => { this.audit.event('delivery_error', { code: 'unavailable' }); });
    else await this.deliver(chat, text);
  }
  private async navigation(owner: string, chat: string, title: string, entries: { text: string; command: string; arg?: string }[]): Promise<void> {
    const threadId = this.store.selected(owner) ?? '';
    await this.menu(chat, title, entries.map(entry => [{ text: clipText(this.filter.clean(entry.text),64), callback_data: `nav:${this.permissions.issue('navigation', owner, threadId, '', { command: entry.command, arg: entry.arg ?? '' })}` }]));
  }
  private visibleTitle(thread: ListedThread): string {
    return this.filter.clean(threadTitle(thread)).replace(/\s+/g,' ').trim() || threadTitle({id:thread.id});
  }
  private async loadThreads(owner: string,chat: string,query: string): Promise<void> {
    const all=await this.catalog.list(this.rpc);
    const threads=query?all.filter(thread=>searchKey(this.visibleTitle(thread)).includes(searchKey(query))):all;
    this.lists.set(owner,{at:Date.now(),threads,query});
    if(!threads.length) { this.deliver(chat,query?'İzinli projelerde başlık aramasına uygun sohbet bulunamadı.':'İzinli projelerde sohbet bulunamadı. Codex All chats listesi daha geniş kapsamlı olabilir.'); return; }
    await this.threadMenu(owner,chat,0);
  }
  private async threadMenu(owner: string, chat: string, page: number): Promise<void> {
    const list = this.lists.get(owner);
    if (!list || Date.now() - list.at > 300_000 || !Number.isInteger(page) || page < 0 || page * 20 >= list.threads.length) throw new Error('stale_list');
    const current = list.threads.slice(page * 20, (page + 1) * 20);
    this.projectLocations(chat,[...new Set(current.map(thread=>thread.projectId))]);
    const entries = current.map((thread,index) => ({ text: `${page*20+index+1}. ${shortThreadId(thread.id)} · ${this.visibleTitle(thread)}`, command: 'select-thread', arg: thread.id }));
    if (page) entries.push({ text: 'Önceki', command: 'thread-page', arg: String(page - 1) });
    if ((page + 1) * 20 < list.threads.length) entries.push({ text: 'Sonraki', command: 'thread-page', arg: String(page + 1) });
    entries.push({text:'Yenile',command:'thread-refresh',arg:''});
    const statusLabels:Record<string,string>={idle:'boşta',notLoaded:'boşta / yüklü değil',active:'aktif',systemError:'hata',unknown:'bilinmiyor'};
    const description = `${list.query?'Başlık araması — ':''}Sohbetler: ${list.threads.length}. Sayfa ${page + 1}/${Math.ceil(list.threads.length / 20)}.\nYalnız izinli projeler; Codex All chats daha geniş kapsamlıdır. Liste 5 dk, düğmeler 60 sn geçerli. Saatler TSİ.\n${current.map((thread,index)=>`${page*20+index+1}. ${clipText(this.visibleTitle(thread),96)}\n${thread.projectId} · ${updatedLabel(thread.updatedAt)} · ${statusLabels[thread.status]??'bilinmiyor'}\nID: ${shortThreadId(thread.id)}`).join('\n\n')}`;
    const parts=splitMessage(this.filter.clean(description));
    for(const part of parts.slice(0,-1)) this.deliver(chat,part);
    await this.navigation(owner, chat, parts.at(-1)!, entries);
  }
  private projectLocations(chat: string, ids: readonly string[]): void {
    const projects=this.projects.filter(project=>ids.includes(project.id)).map(project=>{
      const canonical=this.catalog.project(project.root);
      if(!canonical||canonical.id!==project.id)throw new Error('project_mismatch');
      return {...canonical,maxPermission:project.maxPermission??'full-access'};
    });
    if(projects.length)this.deliver(chat,projects.map(project=>`Proje: ${project.id}\nKlasör: ${project.root}\nProje üst izni: ${project.maxPermission}`).join('\n\n'),undefined,projects.map(project=>project.root));
  }
  private clearFullTimer(owner: string): void {
    const timer = this.fullTimers.get(owner);
    if (timer) clearTimeout(timer);
    this.fullTimers.delete(owner);
  }
  private projectModeAllowed(projectId: string,mode: Mode): boolean {
    const project=this.projects.find(p=>p.id===projectId);
    if(!project)return false;
    const rank:Record<Mode,number>={observe:0,'read-only':1,'workspace-write':2,'full-access':3};
    return rank[mode]<=rank[project.maxPermission??'full-access'];
  }
  private async receiveAttachment(owner:string,chat:string,updateId:number,attachment:Attachment):Promise<void> {
    const policy=this.config.fileTransfers,selected=this.store.selected(owner);
    if(!policy?.enabled||!selected||!this.messenger.download||this.active||this.store.blockingJobs().length)throw new Error('upload_unavailable');
    const info=await this.selectedInfo(owner,selected),mode=this.permissions.mode(owner);
    if(!['workspace-write','full-access'].includes(mode)||!this.projectModeAllowed(info.projectId,mode)||!(policy.uploadProjectIds.includes(info.projectId)||(this.config.personalFullAccess&&mode==='full-access'))||!['idle','notLoaded'].includes(info.status)||attachment.size>(policy.maxBytes??4*1024*1024)){
      this.deliver(chat,'Dosya yükleme yalnız izinli test projesinde Workspace Write modunda kullanılabilir. Diğer projeler değiştirilmez.');return;
    }
    if(!this.freshThreads.has(selected))await this.assertLatestTurnIdle(selected);
    const bytes=await this.messenger.download(attachment.fileId,policy.maxBytes??4*1024*1024,this.deliveryAbort.signal);
    const now=await this.selectedInfo(owner,selected),currentMode=this.permissions.mode(owner);
    if(this.stopping||this.store.selected(owner)!==selected||now.projectId!==info.projectId||!['idle','notLoaded'].includes(now.status)||realpathSync.native(now.cwd)!==realpathSync.native(info.cwd)||!['workspace-write','full-access'].includes(currentMode)||!this.projectModeAllowed(now.projectId,currentMode)||bytes.length!==attachment.size)throw new Error('upload_authority_changed');
    if(!this.freshThreads.has(selected))await this.assertLatestTurnIdle(selected);
    if(!['workspace-write','full-access'].includes(this.permissions.mode(owner))||!this.projectModeAllowed(now.projectId,this.permissions.mode(owner)))throw new Error('upload_authority_expired');
    const project=this.projects.find(p=>p.id===now.projectId);if(!project)throw new Error('thread_not_allowed');
    const saved=this.transfers.save(now.cwd,attachment.name,attachment.mime,bytes,project.root,this.config.personalFullAccess===true&&currentMode==='full-access');
    this.store.put(`upload:${owner}:${selected}:${saved.id}`,JSON.stringify({...saved,owner,threadId:selected,projectId:info.projectId,createdAt:Date.now()}));
    this.store.put(`activity:${updateId}`,JSON.stringify({kind:'authorized-upload',command:'/upload',selectedThread:selected,mode:currentMode,at:Date.now()}));
    this.deliver(chat,`Dosya kaydedildi: ${saved.name}\n${saved.relativePath}\n/files ile listeleyin. Açıklama otomatik prompt olarak çalıştırılmadı.`);
  }
  private async deliverPreviousOutput(owner:string,chat:string,thread:string,text:string,updateId:number):Promise<boolean>{
    if(!/^(?:(?:aynı|bu|o|son(?: üretilen)?)\s+(?:dosyayı|çıktıyı|görseli)|(?:dosyayı|çıktıyı))(?:\s+(?:bana|direkt|doğrudan|dosya olarak|tekrar|yeniden))*\s+(?:gönder|gonder|at)(?:ir misin|ebilir misin)?[.!?]*$/u.test(text.toLocaleLowerCase('tr-TR')))return false;
    const job=this.store.latest(owner);
    if(!this.config.fileTransfers?.enabled||!job||job.threadId!==thread||job.chatId!==chat||job.state!=='completed'){
      this.deliver(chat,'Bu sohbette güvenle eşleştirilmiş tamamlanmış bir çıktı yok. Yeni dosya veya model görevi başlatılmadı.');return true;
    }
    try{
      const info=await this.selectedInfo(owner,thread);
      if(!['idle','notLoaded'].includes(info.status))throw Error('thread_busy');
      const pending=object(JSON.parse(this.store.value('output:'+job.id)??'{}'));
      const oldReceipt=object(JSON.parse(this.store.value('file-receipt:output:'+job.id)??'{}'));
      if(['queued','uncertain'].includes(String(oldReceipt.state)))throw Error('uncertain_delivery');
      if(Object.keys(pending).length&&pending.state!=='verified')throw Error('unverified_output');
      if(pending.state==='verified'&&pending.source!=='agent-answer'){
        if(pending.jobId!==job.id||pending.threadId!==thread||pending.turnId!==job.turnId||typeof pending.path!=='string'||!['txt','png'].includes(String(pending.kind)))throw Error('output_mismatch');
        const verified=verifyOutput(info.cwd,{jobId:job.id,path:pending.path,kind:pending.kind as 'txt'|'png'},this.filter);
        if(verified.sha256!==pending.sha256)throw Error('output_changed');
        this.sendFile(chat,verified.file,'output:request-'+updateId,true,verified.path);
      }else{
        if(!Object.keys(pending).length&&!text.toLocaleLowerCase('tr-TR').includes('çıktıyı'))throw Error('missing_verified_file');
        const answer=this.store.value('answer:'+job.id);
        if(!answer)throw Error('missing_answer');
        this.sendFile(chat,{name:'yanit-'+job.id.slice(0,8)+'.txt',mime:'text/plain',bytes:Buffer.from(this.filter.clean(answer),'utf8')},'output:request-'+updateId,true);
      }
    }catch{this.deliver(chat,'Önceki çıktı değişmiş, teslimi belirsiz veya güvenle doğrulanamıyor. Dosya yeniden üretilmedi ve ek gönderilmedi.');}
    return true;
  }
  private sendFile(chat:string,file:TransferFile,key:string,announce=false,verifiedPath?:string,delivery:'document'|'photo'='document'):void {
    verifiedPath??=file.sourcePath;
    if(!(delivery==='photo'?this.messenger.photo:this.messenger.document)||this.pendingFiles>=2||file.bytes.length>(this.config.fileTransfers?.maxBytes??4*1024*1024))throw new Error('file_unavailable');
    // Explicit /answer file is a fresh user request even for the same answer.
    // Only automatic per-job output delivery is single-use across restarts.
    if(key.startsWith('output:')&&this.store.value('file-receipt:'+key))return;
    this.store.put('file-receipt:'+key,JSON.stringify({state:'queued',at:Date.now()}));
    this.pendingFiles++;
    const hash=createHash('sha256').update(file.bytes).digest('hex');let started=false;
    this.delivery=this.delivery.then(async()=>{
      await this.authorityReset;if(this.deliveryAbort.signal.aborted)throw new Error('stopped');
      started=true;const messageId=delivery==='photo'?await this.messenger.photo!(chat,file.bytes,file.name,file.mime,this.deliveryAbort.signal):await this.messenger.document!(chat,file.bytes,file.name,file.mime,this.deliveryAbort.signal);
      if(!Number.isSafeInteger(messageId)||messageId<1)throw new Error('invalid_receipt');
      const receipt={state:'sent',method:delivery==='photo'?'sendPhoto':'sendDocument',messageIds:[messageId],protection:this.messenger.deliveryInfo?.(messageId),sha256:hash,size:file.bytes.length,sentAt:Date.now()};this.store.put(`file-receipt:${key}`,JSON.stringify(receipt));this.store.put(`file-delivery:last:${chat}`,JSON.stringify(receipt));
      if (announce) {
        try { await this.messenger.send(chat,'Dosya gönderildi.'+(verifiedPath?'\n'+this.filter.clean(file.name)+'\n'+verifiedPath:''),this.deliveryAbort.signal); }
        catch { this.audit.event('delivery_error',{code:'unavailable'}); }
      }
    }).catch(async error=>{const state=started?(error instanceof TelegramError?error.delivery:'uncertain'):'not-sent';const receipt={state,sha256:hash,at:Date.now()};this.store.put(`file-receipt:${key}`,JSON.stringify(receipt));this.store.put(`file-delivery:last:${chat}`,JSON.stringify(receipt));this.audit.event('delivery_error',{code:'unavailable'});
      if(!this.deliveryAbort.signal.aborted)try{await this.messenger.send(chat,(state==='uncertain'?'Ek teslimi belirsiz. Otomatik tekrar yapılmadı.':'Ek gönderilemedi. Otomatik tekrar yapılmadı.')+(verifiedPath?'\nDoğrulanmış yerel dosya: '+verifiedPath:''),this.deliveryAbort.signal);}catch{/* A second delivery failure is not retried. */}
    }).finally(()=>{this.pendingFiles--;});
  }
  private async changePermission(arg: string, owner: string, chat: string): Promise<void> {
    if (this.config.executionEnabled === false && arg !== 'observe') {
      await this.deliver(chat, 'İzin seçenekleri: Observe, Read Only, Workspace Write, Full Access. Yerel sandbox güvenlik kontrolü başarısız olduğu için yalnız Observe etkin. Yürütme yerelden doğrulanmadan Telegram üzerinden açılamaz.'); return;
    }
    if (!arg) {
      await this.menu(chat, Object.entries(modeDescriptions).map(([mode,text])=>mode==='full-access'&&this.config.personalFullAccess?'Tam Erişim: Seçildiğinde doğrudan etkinleşir. Görev ve sohbet değişimlerinde korunur. Salt Okunur modu ile kapatılır. Yeniden başlatınca koruma: '+(this.config.persistPermissionsOnRestart?'açık':'kapalı')+'. Windows/UAC yetkileri degismez.':text).join('\n\n') + '\nFull Access gerçek yürütmesi ayrıca yerel kapıyla korunur.', [
        [{ text: 'Gözlem', callback_data: 'mode:observe' }, { text: 'Salt Okunur', callback_data: 'mode:read-only' }],
        [{ text: 'Çalışma Alanına Yaz', callback_data: 'mode:workspace-write' }, { text: 'Tam Erişim', callback_data: 'mode:full-access' }],
      ]); return;
    }
    if (this.active || this.store.blockingJobs().length) { await this.deliver(chat, 'Görev çalışırken veya sonucu belirsizken izin değişmez. Önce /cancel, sonra terminal durumu bekleyin.'); return; }
    if (!Object.hasOwn(modeDescriptions, arg)) throw new Error('invalid_mode');
    if(arg==='workspace-write'||arg==='full-access') {
      const selected=this.store.selected(owner),info=selected?await this.selectedInfo(owner,selected):undefined;
      if(!info)throw new Error('no_thread');
      if(!this.projectModeAllowed(info.projectId,arg)) {
        const limit=this.projects.find(p=>p.id===info.projectId)?.maxPermission??'read-only';
        this.deliver(chat,`Proje izin sınırı: ${limit}. Bu proje için daha geniş mod yerel sandbox/ACL doğrulamasından sonra açılabilir.`);return;
      }
    }
    if (arg === 'full-access' && this.config.personalFullAccess) {
      this.permissions.change(owner,'full-access');this.clearFullTimer(owner);
      await this.deliver(chat,'Yetki modu değiştirildi. Tam Erişim etkin. Salt Okunur modunu seçerek kapatabilirsiniz.');return;
    }
    if (arg === 'full-access') {
      if (!this.config.enableFullAccess) { await this.deliver(chat, modeDescriptions['full-access'] + '\nGerçek yürütme için yerel Full Access kapısı kapalı. Ayrı operatör onayı gerekiyor.'); return; }
      const selected = this.store.selected(owner);
      if (!selected) throw new Error('no_thread');
      const selectedInfo = await this.selectedInfo(owner, selected);
      if (!['idle', 'notLoaded'].includes(selectedInfo.status)) throw new Error('thread_busy');
      const token = this.permissions.requestFull(owner, selected);
      await this.menu(chat, modeDescriptions['full-access'] + `\nSohbet: ${selected}\nOnay 60 saniye geçerli ve tek kullanımlık. Bu açık onay yalnız bu sohbet için geçerlidir.`, [[{ text: 'Riskleri kabul et, 120 saniye / tek görev', callback_data: `full:${token}` }]]);
      return;
    }
    this.permissions.change(owner, arg as Mode);
    this.clearFullTimer(owner);
    await this.deliver(chat, 'Yetki modu değiştirildi. '+modeDescriptions[arg as Mode]);
  }
  private async callback(data: string, updateId: number, owner: string, chat: string): Promise<void> {
    try {
      if (data.startsWith('nav:')) {
        const ticket = this.permissions.take(data.slice(4), owner, this.store.selected(owner) ?? '');
        if (!ticket || ticket.kind !== 'navigation') throw new Error('invalid_navigation');
        const choice = object(ticket.data), command = choice.command, arg = choice.arg;
        if (typeof command !== 'string' || typeof arg !== 'string') throw new Error('invalid_navigation');
        if (command === 'thread-page') { await this.threadMenu(owner, chat, Number(arg)); return; }
        if (command === 'thread-refresh') { const list=this.lists.get(owner); if(!list)throw new Error('stale_list'); await this.loadThreads(owner,chat,list.query); return; }
        if (command === 'select-thread') {
          const list = this.lists.get(owner), index = list?.threads.findIndex(thread => thread.id === arg) ?? -1;
          if (index < 0) throw new Error('stale_list');
          await this.command('/use', String(index + 1), updateId, owner, chat); return;
        }
        if (!['/threads','/projects','/new','/permissions','/model','/reasoning','/status','/health','/doctor','/help','/history','/answer','/diff','/quota','/cancel','/release','/files','/sendfile'].includes(command)) throw new Error('invalid_navigation');
        await this.command(command, arg, updateId, owner, chat); return;
      }
      if (data === 'test:read-only') {
        if (this.permissions.mode(owner) !== 'read-only') { await this.deliver(chat, 'Test için önce Read Only modunu seçin.'); return; }
        await this.command('/ask', 'Do not use tools or read files. Reply with exactly TELEGRAM_CODEX_LOOP_OK', updateId, owner, chat); return;
      }
      if (data.startsWith('approve:') || data.startsWith('deny:')) {
        const token = data.slice(data.indexOf(':') + 1), pending = this.pendingApprovals.get(token), active = this.active;
        if(pending&&active&&pending.owner===owner&&active.job.owner===owner&&!this.projectModeAllowed(active.expectedProject??'','workspace-write')) {
          pending.settle(false);this.deliver(chat,'Proje izin sınırı değişti; bekleyen işlem reddedildi.');return;
        }
        if (!pending || !active || pending.owner !== owner || active.job.owner !== owner || active.job.threadId !== pending.threadId || active.turnId !== pending.turnId || active.cancel || this.permissions.mode(owner) !== 'workspace-write' || !this.permissions.take(token, owner, pending.threadId, pending.turnId)) {
          await this.deliver(chat, 'Onay geçersiz, süresi dolmuş veya görev artık aktif değil.'); return;
        }
        if (pending.fileDigest && createHash('sha256').update(active.files.get(pending.itemId) ?? '').digest('hex') !== pending.fileDigest) {
          pending.settle(false); await this.deliver(chat, 'Diff değişti; eski önizlemeye ait onay reddedildi.'); return;
        }
        pending.settle(data.startsWith('approve:'));
        await this.deliver(chat, data.startsWith('approve:') ? 'Yalnız bu işlem onaylandı.' : 'İşlem reddedildi.'); return;
      }
      if (data.startsWith('mode:')) { await this.changePermission(data.slice(5), owner, chat); return; }
      if (data.startsWith('full:')) {
        if (this.config.executionEnabled === false) throw new Error('execution_disabled');
        if (this.active || this.store.blockingJobs().length) throw new Error('busy');
        const selected = this.store.selected(owner);
        if(selected) { const info=await this.selectedInfo(owner,selected); if(!this.projectModeAllowed(info.projectId,'full-access'))throw new Error('project_mode_restricted'); }
        if (!selected || !this.permissions.confirmFull(owner, selected, data.slice(5))) { await this.deliver(chat, 'Onay geçersiz, tüketilmiş veya süresi dolmuş.'); return; }
        this.clearFullTimer(owner);
        const expiresAt = this.permissions.expiresAt(owner);
        this.fullTimers.set(owner, setTimeout(() => {
          this.fullTimers.delete(owner);
          this.permissions.change(owner, 'read-only');
          const active = this.active;
          if (active?.job.owner === owner && active.mode === 'full-access') {
            active.cancel = true;
            const turnId = active.turnId ?? active.observedTurnId;
            if (turnId) void this.rpc.request('turn/interrupt', { threadId: active.job.threadId, turnId }).catch(() => this.rpc.close());
            else if (active.job.state === 'starting') void this.rpc.close();
          }
          void this.deliver(chat, 'Full Access süresi doldu. Yeni görevler Read Only. Aktif tam erişim turu için iptal istenir; gerçekleşmiş etkiler geri alınmaz.');
        }, Math.max(1, expiresAt - Date.now() + 5)));
        await this.deliver(chat, `Full Access seçildi. Bitiş: ${new Date(expiresAt).toISOString()} veya ilk görevin bitişi. UAC/yönetici yetkisi verilmez.`); return;
      }
      await this.deliver(chat, 'Bilinmeyen callback reddedildi.');
    } catch { await this.deliver(chat, 'İzin işlemi uygulanamadı. Mevcut kapsam korundu.'); }
  }
  private async approvalRequest(request: ApprovalRequest): Promise<boolean> {
    // Drain the response promise chain and buffered notifications from this RPC
    // frame before inspecting its approval. One microtask is insufficient when
    // turn/start and item/started arrive in the same stdout chunk.
    await new Promise<void>(resolve => setImmediate(resolve));
    if (!request.isPending()) return false;
    const active = this.active, params = request.params;
    if (!active || !active.turnId || active.mode !== 'workspace-write' || active.cancel || this.stopping || active.job.threadId !== params.threadId || active.turnId !== params.turnId || this.pendingApprovals.size >= 20) return false;
    if (this.permissions.mode(active.job.owner) !== 'workspace-write' || !this.projectModeAllowed(active.expectedProject??'','workspace-write') || typeof params.itemId !== 'string') return false;
    let preview: string;
    if (request.method === 'item/fileChange/requestApproval') {
      const diff = active.files.get(params.itemId);
      if (params.grantRoot || !diff || diff.length > 2200) return false;
      preview = `Dosya değişikliği, yalnız aşağıdaki proje diff'i:\n${diff}`;
    } else {
      if (request.method !== 'item/commandExecution/requestApproval' || (params.kind && params.kind !== 'command') || typeof params.command !== 'string' || params.command.length > 1500 || !this.catalog.project(params.cwd) || this.catalog.project(params.cwd)?.id !== this.catalog.project(active.cwd)?.id) return false;
      const details = params.additionalPermissions ? JSON.stringify(params.additionalPermissions) : 'Sandbox sınırını aşma isteği olabilir. Bu tek komutun dosya ve ağ erişimi genişleyebilir.';
      preview = `Komut: ${params.command}\nKapsam: ${details}`;
    }
    if (preview.length > 2500 || this.filter.clean(preview) !== preview) return false;
    const token = this.permissions.issue('approval', active.job.owner, active.job.threadId, active.turnId, { itemId: params.itemId, requestId: request.requestId });
    return new Promise<boolean>(resolve => {
      const settle = (accepted: boolean): void => {
        clearTimeout(timer); this.pendingApprovals.delete(token);
        this.store.put(`approval:${active.job.id}:${request.requestId}`, JSON.stringify({ requestId: request.requestId, method: request.method, threadId: active.job.threadId, turnId: active.turnId, itemId: params.itemId, decision: accepted ? 'accept' : 'decline', at: Date.now() }));
        resolve(accepted);
      };
      const timer = setTimeout(() => settle(false), 55_000);
      this.pendingApprovals.set(token, { owner: active.job.owner, threadId: active.job.threadId, turnId: active.turnId!, itemId: String(params.itemId), requestId: request.requestId, ...(request.method === 'item/fileChange/requestApproval' ? { fileDigest: createHash('sha256').update(active.files.get(String(params.itemId))!).digest('hex') } : {}), settle });
      void this.menu(active.job.chatId, `${preview}\nOnay 55 saniye geçerli; yalnız bu işlem.`, [[{ text: 'Bu işlemi onayla', callback_data: `approve:${token}` }, { text: 'Reddet', callback_data: `deny:${token}` }]]).catch(() => settle(false));
    });
  }
  private async run(active: Active, prompt: string): Promise<void> {
    let dispatched = false;
    try {
      if (this.config.executionEnabled === false) throw new Error('execution_disabled');
      if (!this.freshThreads.has(active.job.threadId) && this.resumed.has(active.job.threadId) && this.resumed.get(active.job.threadId) !== active.mode) {
        await this.refreshWorker(active);
      }
      if(active.cleaned||this.active!==active)return;
      const info = this.freshThreads.get(active.job.threadId) ?? await this.catalog.read(this.rpc, active.job.threadId);
      if (!active.expectedProject || info.projectId !== active.expectedProject) throw new Error('project_mismatch');
      if(!this.projectModeAllowed(info.projectId,active.mode))throw new Error('project_mode_restricted');
      if (!this.freshThreads.has(info.id)) await this.assertLatestTurnIdle(info.id);
      if (active.model) {
        const model = (await this.modelCatalog()).find(model => model.model === active.model);
        if (!model || (active.effort && !(model.supportedReasoningEfforts as unknown[]).map(object).some(level => level.reasoningEffort === active.effort))) throw new Error('model_unavailable');
      }
      if (!['idle', 'notLoaded'].includes(info.status)) throw new Error('thread_busy');
      if (active.cancel || this.stopping) { this.finish(active, 'interrupted'); return; }
      const profile = profileFor(active.mode);
      if (!profile || (active.mode === 'full-access' && this.permissions.mode(active.job.owner) !== 'full-access')) throw new Error('expired_mode');
      let ready = info;
      let resumeSandboxType: string | null = null;
      if (!this.resumed.has(info.id) || this.unsubscribed.has(info.id)) {
        const resumed = object(await this.rpc.request('thread/resume', { threadId: info.id, excludeTurns: true, ...this.policy(active.mode) }));
        if (resumed.approvalsReviewer !== 'user' || resumed.approvalPolicy !== (this.config.personalFullAccess && active.mode==='full-access'?'never':'on-request')) throw new Error('policy_mismatch');
        const expectedSandbox = active.mode === 'workspace-write' ? 'workspaceWrite' : active.mode === 'full-access' ? 'dangerFullAccess' : 'readOnly';
        const effectiveSandbox = object(resumed.sandbox);
        resumeSandboxType = typeof effectiveSandbox.type === 'string' ? effectiveSandbox.type : null;
        if (effectiveSandbox.type !== expectedSandbox || (active.mode !== 'full-access' && effectiveSandbox.networkAccess === true)) throw new Error('sandbox_mismatch');
        if (active.mode === 'workspace-write' && (!Array.isArray(effectiveSandbox.writableRoots) || effectiveSandbox.writableRoots.some(root => typeof root !== 'string' || this.catalog.project(root)?.id !== info.projectId))) throw new Error('writable_root_mismatch');
        ready = this.catalog.info(resumed.thread)!;
      }
      if (!ready || ready.id !== info.id || ready.projectId !== info.projectId || !['idle', 'notLoaded'].includes(ready.status)) throw new Error('thread_busy');
      if (!this.freshThreads.has(info.id)) await this.assertLatestTurnIdle(info.id);
      this.resumed.set(info.id, active.mode);
      this.unsubscribed.delete(info.id);
      if (active.cancel || this.stopping) { this.finish(active, 'interrupted'); return; }
      const project = this.catalog.project(ready.cwd);
      if (!project) throw new Error('thread_not_allowed');
      active.cwd = ready.cwd;
      if(!this.projectModeAllowed(info.projectId,active.mode))throw new Error('project_mode_restricted');
      if(active.cleaned||this.active!==active)return;
      if(active.cancel||this.stopping){this.finish(active,'interrupted');return;}
      if(!this.store.transition(active.job.id, 'starting')){this.clearTerminalActive();return;}
      active.job.state = 'starting';
      if (active.mode === 'full-access' && this.permissions.mode(active.job.owner) !== 'full-access') throw new Error('expired_mode');
      if(active.mode==='full-access')this.store.put(`authority:${active.job.id}`,JSON.stringify({mode:'full-access',threadId:info.id,at:Date.now()}));
      const outputIntent = !active.desktop && this.config.fileTransfers?.enabled ? requestedDelivery(prompt) : undefined;
      if(outputIntent && ['workspace-write','full-access'].includes(active.mode)){
        const pending={...prepareOutput(ready.cwd,active.job.id,outputIntent.kind),delivery:outputIntent.delivery};
        this.store.put('output:'+active.job.id,JSON.stringify({...pending,threadId:info.id,state:'requested'}));
        prompt+='\nKullanıcı bu görev için '+(pending.delivery==='local'?'yalnız yerel dosya':'bir Telegram eki')+' istedi. İstenen çıktıyı yalnız şu yeni dosyaya üret: '+pending.path+
          '\nKlasör hazır. Gerçek dosyayı oluştur; dosya oluşmazsa başarısızlığı açıkla. Bridge dosya türünü ve kapsamını denetleyecek; dosya gönderildiğini kendin iddia etme.';
      }else if(outputIntent?.kind==='txt'&&outputIntent.delivery==='document'&&active.mode==='read-only'){
        this.store.put('output:'+active.job.id,JSON.stringify({jobId:active.job.id,threadId:info.id,kind:'txt',delivery:'document',source:'agent-answer',state:'requested'}));
        prompt+='\nKullanıcı yanıtını Telegram TXT belgesi olarak istiyor. Dosya yazma veya izin yükseltme; son yanıtın yalnız dosyanın içeriği olsun. Bridge görünür son yanıtını maskeleyip UTF-8 belge olarak teslim edecek. Kendin dosya gönderildiğini iddia etme.';
      }
      dispatched = true;
      const generation=this.workerGeneration;
      const response = object(await this.rpc.request('turn/start', { threadId: info.id, input: [{ type: 'text', text: prompt, text_elements: [] }], cwd: ready.cwd, ...this.policy(active.mode,true,ready.cwd), ...(active.model ? { model: active.model } : {}), ...(active.effort ? { effort: active.effort } : {}) }));
      if(generation!==this.workerGeneration)throw new RpcError('disconnected');
      const turn = object(response.turn);
      if (typeof turn.id !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(turn.id)) throw new RpcError('protocol');
      active.turnId = turn.id;
      this.store.put(`policy:${active.job.id}`, JSON.stringify({ threadId: info.id, turnId: turn.id, mode: active.mode, requestedProfile: profile, resumeSandboxType, source: resumeSandboxType ? 'validated-resume-and-turn-start-accepted' : 'owned-loaded-thread-and-turn-start-accepted', approvalPolicy: this.config.personalFullAccess && active.mode==='full-access'?'never':'on-request', approvalsReviewer: 'user', nativeRequest: this.policy(active.mode,true,ready.cwd), at: Date.now() }));
      this.freshThreads.delete(info.id);
      if (!this.store.transition(active.job.id, 'running', turn.id)) return;
      active.job.state = 'running';
      if(active.technical)this.deliver(active.job.chatId, active.desktop ? 'Windows masaüstünde işlem yapılıyor…' : 'Codex çalışıyor…', undefined, [], active);
      this.audit.event('job_state', { jobId: active.job.id, state: 'running' });
      for (const event of active.events.splice(0)) this.notification(event);
      if (this.active === active && active.cancel) await this.rpc.request('turn/interrupt', { threadId: info.id, turnId: turn.id });
    } catch (error) {
      const definitive = error instanceof RpcError && error.definitive;
      if (active.mode === 'full-access' && dispatched && !definitive) {
        // Fence authority before interrupt: its acknowledgement and terminal
        // notification can arrive in the same frame, before this catch resumes.
        active.ambiguousFull=true;this.quarantineExecution(active.job.id);
        const ownedTurnId = active.turnId ?? active.observedTurnId;
        if (ownedTurnId) {
          active.turnId = ownedTurnId;
          if (this.store.transition(active.job.id, 'running', ownedTurnId)) active.job.state = 'running';
          try { await this.rpc.request('turn/interrupt', { threadId: active.job.threadId, turnId: ownedTurnId }); } catch { /* Close only this bridge's worker below. */ }
        }
        await this.rpc.close();
      }
      const reason = error instanceof RpcError ? error.reason : error instanceof Error && ['thread_busy','project_mismatch','thread_outcome_unknown','project_mode_restricted'].includes(error.message) ? error.message : undefined;
      this.finish(active, dispatched && !definitive ? 'uncertain' : 'failed', reason);
    }
  }
  private async assertLatestTurnIdle(threadId: string): Promise<void> {
    const result=object(await this.rpc.request('thread/turns/list',{threadId,limit:1,sortDirection:'desc',itemsView:'notLoaded'}));
    if(!Array.isArray(result.data)||result.data.length>1) throw new Error('thread_outcome_unknown');
    if(!result.data.length) return;
    const status=object(result.data[0]).status;
    if(status==='inProgress') throw new Error('thread_busy');
    if(!nativeTerminal(status)) throw new Error('thread_outcome_unknown');
  }
  private async selectedInfo(owner: string, threadId: string): Promise<ThreadInfo> {
    const info=this.freshThreads.get(threadId)??await this.catalog.read(this.rpc,threadId);
    const expected=this.store.value(`selection-project:${owner}`)??(this.projects.length===1?this.projects[0]!.id:undefined);
    if(!expected||info.projectId!==expected)throw new Error('project_mismatch');
    return info;
  }
  private async refreshWorker(preparingFor?:Active): Promise<void> {
    if(this.workerRefresh)return this.workerRefresh;
    this.clearTerminalActive();
    // Terminal Full cleanup may itself have scheduled the authority reset.
    if(this.workerRefresh)return this.workerRefresh;
    if(this.active&&(this.active!==preparingFor||this.store.job(this.active.job.id)?.state!=='preparing'))throw new RpcError('conflict');
    this.restartingWorker = true;
    this.workerGeneration++;
    const work=(async()=>{
      try { await this.rpc.close(); this.resumed.clear(); this.unsubscribed.clear(); this.freshThreads.clear(); if (!this.stopping) await this.rpc.start();this.workerDead=!this.rpc.isConnected(); }
      catch(error){this.workerDead=true;throw error;}
      finally { this.restartingWorker = false; }
    })();
    this.workerRefresh=work;
    try{await work;}finally{if(this.workerRefresh===work)this.workerRefresh=undefined;}
  }
  private notification(event: Notification): void {
    const active = this.active;
    if (!active || event.params.threadId !== active.job.threadId) return;
    if (event.method === 'serverRequest/resolved') {
      for (const pending of this.pendingApprovals.values()) if (pending.threadId === active.job.threadId && pending.requestId === event.params.requestId) pending.settle(false);
      return;
    }
    if (event.method === 'turn/started' && active.job.state === 'starting') {
      const observed = object(event.params.turn).id;
      if (typeof observed === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(observed)) active.observedTurnId = observed;
      return;
    }
    if (!['turn/completed', 'item/completed', 'item/started', 'turn/plan/updated', 'turn/diff/updated'].includes(event.method)) return;
    const turnId = event.params.turnId ?? object(event.params.turn).id;
    if (!active.turnId) {
      if (active.events.length < 500) active.events.push(event);
      else this.finish(active, 'uncertain');
      return;
    }
    if (turnId !== active.turnId) return;
    if (event.method === 'turn/completed') {
      const turn = object(event.params.turn);
      const items = turn.items;
      if (Array.isArray(items)) for (const raw of items) {
        const item = object(raw);
        this.recordAnswer(active, item);
      }
      const status = turn.status;
      if (status === 'completed' && !active.completing) { active.completing = true; this.reconciling = this.reconcileCompleted(active); }
      else if (status !== 'completed') {
        const info = object(turn.error).codexErrorInfo;
        this.finish(active, nativeTerminal(status) ?? 'uncertain', typeof info === 'string' ? info : undefined);
      }
      return;
    }
    if (event.method === 'item/completed') {
      const item = object(event.params.item);
      this.recordAnswer(active, item);
      this.recordTechnical(active, item);
      if (active.screenshotRequested && active.mode === 'full-access') this.recordDesktopImages(active,item);
    }
    if (event.method === 'item/started' || event.method === 'item/completed') {
      if (object(event.params.item).type === 'commandExecution') this.store.put(`shell:${active.job.id}`, 'true');
      try { this.recordFiles(active, object(event.params.item)); } catch { /* Unprovable file scope never becomes an approval preview. */ }
    }
  }
  private recordTechnical(active: Active, item: Record<string, unknown>): void {
    const entries = active.technical;
    if (!entries || typeof item.id !== 'string' || entries.has(item.id) || entries.size >= 16) return;
    if (item.type === 'commandExecution') {
      const exit = typeof item.exitCode === 'number' ? ' (exitCode '+item.exitCode+')' : '';
      entries.set(item.id, 'Terminal komutu sonuçlandı'+exit+'.');
    } else if (item.type === 'fileChange') {
      entries.set(item.id, 'Dosya değişikliği '+(item.status === 'failed' ? 'başarısız oldu.' : 'sonuçlandı.'));
    } else if (['mcpToolCall', 'functionCallOutput', 'dynamicToolCall'].includes(String(item.type))) {
      const tool = item.tool ?? item.name;
      const label = tool === 'js' && ['node_repl','cua_repl'].includes(String(item.server ?? item.namespace))
        ? 'JavaScript aracı' : 'Bağlı araç';
      entries.set(item.id, label+(item.error || item.status === 'failed' || item.success === false ? ' başarısız oldu.' : ' sonuçlandı.'));
    }
  }
  private recordDesktopImages(active:Active,item:Record<string,unknown>):void {
    if (!['mcpToolCall','functionCallOutput','dynamicToolCall'].includes(String(item.type))) return;
    if (item.status === 'failed' || object(item.result).isError === true || item.success === false) {
      delete active.screenshot;
      return;
    }
    const result=object(item.result);const content=item.type==='functionCallOutput'?item.output:item.type==='dynamicToolCall'?item.contentItems:result.content;
    if(!Array.isArray(content)||!this.config.fileTransfers?.enabled)return;
    for(const raw of content.slice(0,8)){
      let c=object(raw);
      const url=c.type==='input_image'?c.image_url:c.type==='inputImage'?c.imageUrl:undefined;
      if(typeof url==='string'){const m=/^data:(image\/png|image\/jpeg);base64,([A-Za-z0-9+/=\r\n]+)$/.exec(url);if(m)c={type:'image',mimeType:m[1],data:m[2]};}
      if(c.type!=='image'||!['image/png','image/jpeg'].includes(String(c.mimeType))||typeof c.data!=='string'||c.data.length>5600000||!/^[A-Za-z0-9+/=\r\n]+$/.test(c.data))continue;
      const bytes=Buffer.from(c.data,'base64');if(!bytes.length||bytes.length>4194304)continue;
      if (bytes.length <= (this.config.fileTransfers?.maxBytes ?? 4194304)) {
        active.screenshot = {name: 'ekran-goruntusu'+(c.mimeType==='image/png'?'.png':'.jpg'), mime:String(c.mimeType), bytes};
      }
    }
  }
  private scopedFileName(cwd: string, candidate: string): string | undefined {
    const project = this.catalog.project(cwd);
    if (!project || candidate.length > 4096) return;
    const target = path.resolve(cwd, candidate), relative = path.relative(project.root, target);
    const validRelative = (value: string): boolean => Boolean(value) && value !== '..' && !value.startsWith('..' + path.sep) && !path.isAbsolute(value) && !value.split(/[\\/]/).some(part => ['.codex', '.git', '.aws', '.agents'].includes(part.toLowerCase()));
    if (!validRelative(relative)) return;
    let cursor = target;
    while (cursor.toLowerCase() !== project.root.toLowerCase()) {
      if (existsSync(cursor)) {
        if (lstatSync(cursor).isSymbolicLink()) return;
        if (!validRelative(path.relative(project.root, realpathSync.native(cursor)))) return;
      }
      const parent = path.dirname(cursor);
      if (parent === cursor) return;
      cursor = parent;
    }
    return relative;
  }
  private recordFiles(active: Active, item: Record<string, unknown>): void {
    if (item.type !== 'fileChange' || typeof item.id !== 'string') return;
    active.files.delete(item.id);
    if (!Array.isArray(item.changes) || item.changes.length > 20 || !active.cwd) return;
    const project = this.catalog.project(active.cwd);
    if (!project) return;
    const diffs: string[] = [], names: string[] = [];
    for (const raw of item.changes) {
      const change = object(raw);
      if (typeof change.path !== 'string' || typeof change.diff !== 'string' || change.diff.length > 100_000 || change.path.length > 4096) return;
      const relative = this.scopedFileName(active.cwd, change.path), kind = object(change.kind);
      if (!relative || !['add', 'delete', 'update'].includes(String(kind.type)) || Object.keys(kind).some(key => !['type', 'move_path'].includes(key)) || (kind.type !== 'update' && kind.move_path)) return;
      let destination: string | undefined;
      if (kind.move_path !== undefined && kind.move_path !== null) {
        if (typeof kind.move_path !== 'string') return;
        destination = this.scopedFileName(active.cwd, kind.move_path);
        if (!destination) return;
      }
      const operation = `${String(kind.type).toUpperCase()} ${relative}${destination ? ` -> ${destination}` : ''}`;
      names.push(operation); diffs.push(`${operation}\n${change.diff}`);
    }
    const text = diffs.join('\n\n');
    active.files.set(item.id, text);
    this.store.put(`diff:${active.job.id}`, this.filter.clean([...active.files.values()].join('\n\n')));
    if (active.technical&&['completed', 'failed', 'declined'].includes(String(item.status))) void this.deliver(active.job.chatId, `Dosya değişikliği durumu ${String(item.status)}: ${names.join(', ')}. /diff`);
  }
  private recordAnswer(active: Active, item: Record<string, unknown>): void {
    if (item.type !== 'agentMessage' || item.phase === 'commentary' || typeof item.id !== 'string' || typeof item.text !== 'string' || item.text.length > 1_500_000) return;
    if (!active.answers.has(item.id) && active.answers.size >= 50) {
      const evict = [...active.answers.keys()].find(id => !active.finalIds.has(id));
      if (item.phase !== 'final_answer' || !evict) return;
      active.answers.delete(evict);
    }
    active.answers.set(item.id, item.text);
    if (item.phase === 'final_answer') active.finalIds.add(item.id);
  }
  private async reconcileCompleted(active: Active): Promise<void> {
    try {
      const response = object(await this.rpc.request('thread/turns/list', { threadId: active.job.threadId, limit: 1, sortDirection: 'desc', itemsView: 'summary' }));
      const turn = Array.isArray(response.data) ? response.data.map(object).find(turn => turn.id === active.turnId) : undefined;
      if (turn && Array.isArray(turn.items)) for (const raw of turn.items) this.recordAnswer(active, object(raw));
    } catch { /* The observed terminal event remains valid; cached visible messages may still be available. */ }
    this.finish(active, 'completed');
  }
  private finish(active: Active, state: JobState, reason?: string): void {
    if (!this.store.transition(active.job.id, state)) {this.clearTerminalActive(active);return;}
    active.job.state = state;
    this.cleanupActive(active,state);
    this.audit.event('job_state', { jobId: active.job.id, state });
    const labels: Record<string, string> = { completed: 'Görev tamamlandı.', failed: 'Görev başarısız veya reddedildi.', interrupted: 'Görev iptal edildi.', uncertain: 'Bağlantı kesildi veya görev sonucu doğrulanamadı. İstek otomatik olarak tekrarlanmayacak.' };
    const answer = state === 'completed' ? [...active.answers].filter(([id]) => !active.finalIds.size || active.finalIds.has(id)).map(([, text]) => text).join('\n\n') : '';
    const failures:Record<string,string>={thread_busy:'Sohbet aktif veya başka istemcide kilitli. Yeni prompt gönderilmedi. Diğer istemcide görevi bitirip güvenli bırakmayı bekleyin; kilit zorlanmadı.',project_mismatch:'Seçilen sohbetin proje eşleşmesi değişti veya doğrulanamadı. Prompt gönderilmedi. /threads ile yeniden seçin.',thread_outcome_unknown:'Sohbetin son tur durumu doğrulanamadı. Prompt gönderilmedi; yerel inceleme gerekiyor.'};
    failures.project_mode_restricted='Proje izin sınırı bu modu desteklemiyor. Prompt gönderilmedi; daha dar bir mod seçin.';
    failures.usageLimitExceeded='Model kullanım kotası doldu. /quota ile kullanılabilir bilgiyi kontrol edin.';
    failures.rateLimitExceeded='Model kısa süreli istek sınırına ulaştı. Yeniden denemeden önce /status ile son görevi kontrol edin.';
    failures.modelNotFound='Seçili model kullanılamıyor. /model ile kullanılabilir bir model seçin.';
    failures.contextWindowExceeded='Sohbet bağlam sınırını aştı. /new ile ayrı sohbet açıp kısa bir özetle devam edin.';
    failures.unauthorized='Codex kimlik doğrulamasını kabul etmedi. Windows’ta Codex hesabının durumunu kontrol edin.';
    const safeFailure=state==='failed'&&reason&&Object.hasOwn(failures,reason)?failures[reason]:undefined;
    if(safeFailure) this.store.put(`failure:${active.job.id}`,reason!);
    let reply = state==='completed'?(answer||'Codex turu sona erdi; sonuç metni alınamadı. /history ile kontrol edin. İstek otomatik tekrarlanmadı.'):`${safeFailure ?? labels[state] ?? 'Görev durdu.'}`;
    this.store.put('outcome:'+active.job.id,JSON.stringify({nativeState:state,requestedResult:state==='completed'?(answer?'response-received':'unverified'):state,turnId:active.turnId,at:Date.now()}));
    if (state === 'completed') this.store.put(`answer:${active.job.id}`, this.filter.clean(reply));
    const details = active.technical?.size ? '\n\nTeknik günlük\n'+[...active.technical.values()].join('\n') : '';
    let screenshotNote = '';
    const pendingRaw=this.store.value('output:'+active.job.id);
    if(state==='completed'&&pendingRaw&&active.cwd){
      try{
        const pending=JSON.parse(pendingRaw);
        if(pending.threadId!==active.job.threadId)throw Error('output_thread_mismatch');
        if(pending.source==='agent-answer'){
          const content=this.filter.clean(answer);
          if(!content.trim())throw Error('empty_answer_output');
          const bytes=Buffer.from(content,'utf8');
          this.store.put('output:'+active.job.id,JSON.stringify({...pending,turnId:active.turnId,state:'verified',name:'yanit-'+active.job.id.slice(0,8)+'.txt',sha256:createHash('sha256').update(bytes).digest('hex')}));
          this.sendFile(active.job.chatId,{name:'yanit-'+active.job.id.slice(0,8)+'.txt',mime:'text/plain',bytes},'output:'+active.job.id,true);
        }else{
        const verified=verifyOutput(active.cwd,pending,this.filter);
        this.store.put('output:'+active.job.id,JSON.stringify({...pending,turnId:active.turnId,state:'verified',sha256:verified.sha256}));
        if(pending.delivery==='local'){
          // Only the verified record supplies this field. Do not run a trusted
          // canonical path through the general model/terminal path redactor.
          const location='Yerel dosya doğrulandı (Telegram eki istenmedi):\n'+this.filter.clean(verified.file.name)+'\n'+verified.path;
          this.delivery=this.delivery.then(async()=>{if(!this.deliveryAbort.signal.aborted)await this.messenger.send(active.job.chatId,location,this.deliveryAbort.signal);}).catch(()=>this.audit.event('delivery_error',{code:'unavailable'}));
        }
        else this.sendFile(active.job.chatId,verified.file,'output:'+active.job.id,true,verified.path,pending.delivery==='photo'?'photo':'document');
        }
      }catch{
        reply = 'Kısmi sonuç.'+(answer ? '\n\n'+answer : '');
        this.store.put('answer:'+active.job.id,this.filter.clean(reply));
        screenshotNote+='\nKısmi sonuç: İstenen dosya oluşturulamadı veya güvenli teslim için doğrulanamadı. Ek gönderilmedi.';
      }
    }
    if (state === 'completed' && active.screenshotRequested) {
      if (active.screenshot && this.messenger.document && this.pendingFiles < 2) {
        this.sendFile(active.job.chatId, active.screenshot, 'desktop:'+active.job.id);
      } else {
        screenshotNote = '\nGönderilebilecek ekran görüntüsü alınamadı.';
      }
    }
    this.deliver(active.job.chatId, this.preview(this.filter.clean(reply))+screenshotNote+details,
      state === 'completed' ? active.job.id : undefined, [], active);
  }
  private quarantineExecution(jobId?:string):void {
    if(jobId)this.store.put('safety:execution-quarantine',JSON.stringify({reason:'uncertain-full-access',jobId,at:Date.now()}));
    this.config.executionEnabled=false;
    for(const user of this.config.allowedUserIds)for(const chat of this.config.allowedChatIds)this.permissions.change(`${user}:${chat}`,'observe');
  }
  private clearTerminalActive(active=this.active):void {
    if(!active)return;
    const saved=this.store.job(active.job.id);
    if(!saved||!terminalJob(saved.state)||saved.threadId!==active.job.threadId||saved.turnId!==active.turnId)return;
    active.job.state=saved.state;this.cleanupActive(active,saved.state);
  }
  private cleanupActive(active:Active,state:JobState):void {
    if(active.progressTimer)clearTimeout(active.progressTimer);
    if(this.active===active)this.active=undefined;
    if(active.cleaned)return;
    active.cleaned=true;
    for(const pending of this.pendingApprovals.values())if(pending.threadId===active.job.threadId&&pending.turnId===active.turnId&&pending.owner===active.job.owner)pending.settle(false);
    // A delayed old cleanup must not revoke or restart a different live task.
    if(active.mode==='full-access'&&!this.active && (!this.config.personalFullAccess || state==='uncertain' || active.ambiguousFull)){
      const uncertain=state==='uncertain'||active.ambiguousFull;
      if(uncertain)this.quarantineExecution(active.job.id);
      this.permissions.finishFull(active.job.owner);this.clearFullTimer(active.job.owner);
      this.authorityReset=(uncertain?this.rpc.close().then(()=>{this.config.executionEnabled=false;this.permissions.change(active.job.owner,'observe');}):this.refreshWorker()).then(()=>{
        if(active.desktop)this.store.put('desktop-cleanup:'+active.job.id,JSON.stringify({state:'worker-retired',captureReleaseVerified:false,at:Date.now()}));
      }).catch(()=>{
        if(active.desktop){this.store.put('desktop-cleanup:'+active.job.id,JSON.stringify({state:'failed',captureReleaseVerified:false,at:Date.now()}));this.deliver(active.job.chatId,'Masaüstü worker temizliği doğrulanamadı. Yeni yürütme durduruldu; yerel inceleme gerekiyor.');}
        this.config.executionEnabled=false;this.permissions.change(active.job.owner,'observe');this.audit.event('transport_error',{code:'unavailable'});
      });
    } else if(active.desktop&&!this.active) {
      // Desktop tool runtimes must not outlive their task merely because the
      // personal Full permission is persistent. Retire our own stdio worker;
      // never kill a shared Computer Use host or close user application windows.
      // This releases our client lifetime, not proof of external WGC disposal.
      this.authorityReset=this.refreshWorker().then(()=>{
        this.store.put('desktop-cleanup:'+active.job.id,JSON.stringify({state:'worker-retired',captureReleaseVerified:false,at:Date.now()}));
      }).catch(()=>{
        this.store.put('desktop-cleanup:'+active.job.id,JSON.stringify({state:'failed',captureReleaseVerified:false,at:Date.now()}));
        this.config.executionEnabled=false;this.permissions.change(active.job.owner,'observe');this.audit.event('transport_error',{code:'unavailable'});
        this.deliver(active.job.chatId,'Masaüstü worker temizliği doğrulanamadı. Yeni yürütme durduruldu; yerel inceleme gerekiyor.');
      });
    }
  }
  private preview(text: string): string {
    if (text.length <= 3000) return text;
    const hint = this.config.fileTransfers?.enabled ? 'Tam kayıt için /answer file.' : 'Tam kayıt için /answer.';
    return splitMessage(text, 2800)[0]+'\n\nÖnizleme kısaltıldı. '+hint;
  }
  private progress(active: Active, text: string): void {
    const send=()=>{this.delivery = this.delivery.then(async () => {
      if (!this.deliveryAbort.signal.aborted&&!active.cleaned&&this.active===active&&!active.progressId) {
        active.progressId = await this.messenger.send(active.job.chatId,text,this.deliveryAbort.signal);
      }
    }).catch(() => this.audit.event('delivery_error',{code:'unavailable'}));};
    if(active.technical)send();else{active.progressTimer=setTimeout(send,2500);active.progressTimer.unref();}
  }
  private deliver(chat: string, text: string, jobId?: string, projectPaths: readonly string[] = [], progress?: Active): void {
    // Buffer the complete visible text before redaction; never redact partial deltas.
    const cleaned = renderTelegramText(projectPaths.length?this.filter.cleanProjectMetadata(text,projectPaths):this.filter.clean(text));
    const authorityReset = this.authorityReset;
    this.delivery = this.delivery.then(async () => { await authorityReset; const messageIds: number[] = []; for (const part of splitMessage(cleaned)) {
      if (this.deliveryAbort.signal.aborted) return;
      if (!messageIds.length && progress?.progressId && this.messenger.edit) {
        try {
          await this.messenger.edit(chat, progress.progressId, part, this.deliveryAbort.signal);
          messageIds.push(progress.progressId);
          continue;
        } catch { /* One fallback send; execution is independent of delivery. */ }
      }
      const sent = await this.messenger.send(chat, part, this.deliveryAbort.signal);
      if (!messageIds.length && progress) progress.progressId = sent;
      messageIds.push(sent);
    } if (jobId) {
      this.store.put(`receipt:${jobId}`, JSON.stringify({ messageIds, protections:messageIds.map(id=>this.messenger.deliveryInfo?.(id)??null),sha256: createHash('sha256').update(cleaned).digest('hex'), sentAt: Date.now() }));
      const job=this.store.job(jobId);if(job)for(const id of messageIds)this.store.put(`reply:${chat}:${id}`,JSON.stringify({jobId,threadId:job.threadId,turnId:job.turnId}));
    } }).catch(() => { this.audit.event('delivery_error', { code: 'unavailable' }); });
  }
  async flush(): Promise<void> { await this.authorityReset; await this.delivery; }
  async stop(): Promise<void> {
    this.stopping = true;
    for (const pending of this.pendingApprovals.values()) pending.settle(false);
    for (const timer of this.fullTimers.values()) clearTimeout(timer);
    this.fullTimers.clear();
    this.deliveryAbort.abort();
    await this.commandQueue;
    if (this.active) this.active.cancel = true;
    await this.starting;
    await this.reconciling;
    await this.authorityReset;
    if (this.active?.turnId) {
      try { await this.rpc.request('turn/interrupt', { threadId: this.active.job.threadId, turnId: this.active.turnId }); } catch { /* Disconnect handler quarantines. */ }
    }
    await this.flush();
    this.rpc.off('notification', this.onNotification); this.rpc.off('disconnected', this.onDisconnected); this.rpc.off('approvalDeclined', this.onApproval);
  }
}
