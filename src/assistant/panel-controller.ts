import { taskDate } from '../shared/task';
import type { TaskService } from './tasks';
import { createHash, randomUUID } from 'node:crypto';
import { TimerService } from './timer';
import { ReminderService, repeatTimeStale } from './reminders';
import { FollowupService } from './followup';
import { quietProposalMuted, type FollowupKey, type FollowupRecord } from '../shared/followup';
import { buildTodaySummary, localDay, parseDayQuestion } from './today-summary';
import type { DayRange, TodaySnapshot, TodaySummary } from '../shared/today-summary';
import type { AssistantPanelState, PanelAction, PanelReply, TimerMenu, PanelItem, EditPreview, EditCandidate } from '../shared/assistant-panel';
import { parseEditRequest, editClockChoices, findEditCandidates, movedInstant, type EditRequest } from './edit-request';
import { countMoveProposalsToday, localInstant, MOVE_PROPOSAL, proposalLabel, proposalOpen, tomorrowAt, type ProposalSettings } from './move-proposal';
import { parseSchedule } from './time-parser';
import { normalizePageUrl, type PageDetails, type PageReply, type PageTarget } from '../shared/page-link';
import { readAppLink, type AppLinkReply } from '../shared/app-link';
import { BUNDLE_LINK_LIMIT, bundleLinkLabel, linksFromSnapshot, type BundleDetails, type BundleLink, type BundleReply } from '../shared/bundle-links';

const pageUnavailable = { ok: false as const, message: '목록에서 이 항목을 다시 확인해 주세요.' };

/** Narrow, testable join between schedules, acknowledgement and the baby's task result. */
export class PanelController {
  private cardAllowed: (record: FollowupRecord) => boolean = () => true;
  allowCards(include: (record: FollowupRecord) => boolean): void { this.cardAllowed = include; }
  private tasks?: TaskService;
  useTasks(tasks: TaskService): void { this.tasks=tasks; }
  private linkItem(target: PageTarget) {
    if (this.stage() !== 'baby') return null;
    if (target.kind === 'task') return this.tasks?.pageItem(target.id);
    if (this.followups.records().some(row => row.kind === target.kind && row.id === target.id && row.status === 'cancelled')) return null;
    return this.schedules?.pageItem(target);
  }
  readPage(target: PageTarget): PageDetails {
    const item = this.linkItem(target);
    if (!item || item.bundle !== null) return pageUnavailable;
    const { title, repeated, url } = item;
    return { ok: true, title, repeated, url, ...('autoOpen' in item && repeated ? { autoOpen: item.autoOpen } : {}) };
  }
  savePage(target: PageTarget, input: unknown, autoOpen?: boolean): PageReply {
    const url = normalizePageUrl(input);
    if (input !== null && url === null)
      return { ok: false, invalidUrl: true, message: 'http:// 또는 https://로 시작하는 웹주소를 입력해 주세요.' };
    const item = this.linkItem(target);
    if (!item || item.bundle !== null) return pageUnavailable;
    if (url && item.appLink) return { ok: false, message: '앱 연결을 해제한 뒤 웹페이지를 연결해 주세요.' };
    if (autoOpen !== undefined && (!item.repeated || typeof autoOpen !== 'boolean')) return pageUnavailable;
    if (!item.save(url, autoOpen)) return pageUnavailable;
    return { ok: true, message: url ? '페이지를 연결했어요.' : '페이지 연결을 해제했어요.' };
  }
  readApp(target: PageTarget) {
    const item = this.linkItem(target);
    return item && item.bundle === null ? { ok: true as const, stored: item.appLink, app: readAppLink(item.appLink), repeated: item.repeated, hasPage: item.url !== null } : pageUnavailable;
  }
  saveApp(target: PageTarget, appLink: string | null, expected: string | null): AppLinkReply {
    const item = this.linkItem(target);
    if (!item || item.bundle !== null || item.appLink !== expected) return pageUnavailable;
    if (appLink !== null && !readAppLink(appLink)?.identity) return { ok: false, message: '설치된 앱을 골라 주세요.' };
    if (appLink && item.url) return { ok: false, message: '페이지 연결을 해제한 뒤 앱을 연결해 주세요.' };
    if (!item.saveApp(appLink)) return pageUnavailable;
    return { ok: true, message: appLink ? '앱을 연결했어요.' : '앱 연결을 해제했어요.' };
  }
  private canBundleLinks(): boolean {
    return this.stage() === 'baby' && (this.schedules?.isChild() === true || this.tasks?.checklistsEnabled() === true);
  }
  readBundle(target: PageTarget) {
    if (!this.canBundleLinks() || target.id.startsWith('guide-')) return null;
    const item = this.linkItem(target);
    if (!item) return null;
    const { bundle, url, appLink, title, repeated, linkScope } = item;
    const snapshot = { bundle, url, appLink };
    const links = linksFromSnapshot(snapshot);
    const revision = createHash('sha256').update(JSON.stringify({ ...snapshot, linkScope })).digest('hex');
    const details: BundleDetails = { ok: true, title, repeated, revision, limit: BUNDLE_LINK_LIMIT,
      ...('autoOpen' in item && repeated ? { autoOpen: item.autoOpen } : {}),
      links: links.map(link => ({ kind: link.kind, label: bundleLinkLabel(link) })) };
    return { links, details, save: item.saveBundle, setAutoOpen: 'setAutoOpen' in item ? item.setAutoOpen : undefined };
  }
  changeBundle(target: PageTarget, revision: unknown, change: { web: unknown } | { app: string; replace?: number } | { remove: unknown } | { autoOpen: unknown }): BundleReply {
    const current = this.readBundle(target);
    if (!current || current.details.revision !== revision) return { ok: false, message: '연결 목록이 바뀌었어요. 다시 확인해 주세요.' };
    const links = current.links;
    let message: string;
    if ('autoOpen' in change) {
      if (typeof change.autoOpen !== 'boolean' || !current.setAutoOpen?.(change.autoOpen)) return pageUnavailable;
      message = change.autoOpen ? '웹페이지 자동 열기를 켰어요.' : '웹페이지 자동 열기를 껐어요.';
    } else if ('remove' in change) {
      if (typeof change.remove !== 'number' || !Number.isInteger(change.remove) || !links[change.remove]) return pageUnavailable;
      links.splice(change.remove, 1);
      message = '연결을 해제했어요.';
    } else {
      const replaceIndex = 'app' in change ? change.replace : undefined;
      if (replaceIndex !== undefined && (!Number.isInteger(replaceIndex) || links[replaceIndex]?.kind !== 'app')) return pageUnavailable;
      if (replaceIndex === undefined && links.length >= BUNDLE_LINK_LIMIT)
        return { ok: false, message: `최대 ${BUNDLE_LINK_LIMIT}개까지 연결할 수 있어요.` };
      let link: BundleLink;
      if ('web' in change) {
        const url = normalizePageUrl(change.web);
        if (!url) return { ok: false, invalidUrl: true, message: 'http:// 또는 https://로 시작하는 웹주소를 입력해 주세요.' };
        if (links.some(link => link.kind === 'web' && link.url === url))
          return { ok: false, message: '이미 연결된 웹페이지예요.' };
        link = { kind: 'web', url };
      } else {
        const app = readAppLink(change.app);
        if (!app?.identity) return { ok: false, message: '설치된 Mac 앱 하나를 골라 주세요.' };
        if (links.some((link, index) => index !== replaceIndex && link.kind === 'app' && readAppLink(link.stored)?.path === app.path))
          return { ok: false, message: '이미 연결된 앱이에요.' };
        link = { kind: 'app', stored: change.app };
      }
      if (replaceIndex === undefined) links.push(link);
      else links[replaceIndex] = link;
      message = '연결을 저장했어요.';
    }
    if (!('autoOpen' in change) && !current.save(links.length ? JSON.stringify({ version: randomUUID(), links }) : null)) return pageUnavailable;
    const updated = this.readBundle(target);
    return updated ? { ok: true, message, details: updated.details } : pageUnavailable;
  }
  private syncing = false;
  private scheduleReadFailed = false;
  private lastSchedules: ReturnType<ReminderService['records']> = [];
  private scheduleRows() {
    try { this.lastSchedules=this.schedules?.records() ?? []; this.scheduleReadFailed=false; }
    catch { this.scheduleReadFailed=true; }
    return this.lastSchedules;
  }
  private pendingPins = new Map<string, string>();
  private repeatTime?: { token: string; plan: Extract<ReturnType<ReminderService['previewRepeatTime' | 'previewRepeatWeekly']>, { ok: true }>['plan'] };
  discardRepeatTime(): void { this.repeatTime = undefined; }
  constructor(private timers: TimerService, private schedules: ReminderService | undefined,
    readonly followups: FollowupService, private stage: () => 'egg' | 'baby',
    private changed: () => void, private snackRequest: () => Promise<PanelReply>,
    private now: () => number = Date.now) {}
  private syncedRevision?: string;
  private proposals: () => ProposalSettings | null = () => null;
  private morningShown: (now: number) => boolean = () => false;
  private canShowProposal: (record: FollowupRecord) => boolean = () => true;
  /** Child stage and the 「먼저 제안하기」 switch (D-089); null before the child stage. */
  allowProposals(source: () => ProposalSettings | null, morningShown = (_now: number) => false,
    canShowProposal = (_record: FollowupRecord) => true): void {
    this.proposals = source;
    this.morningShown = morningShown;
    this.canShowProposal = canShowProposal;
  }
  /** Cheap, read-only eligibility check. No timer, old schedule, completed or cancelled task starts guidance. */
  morningEligible(now: number): boolean {
    const followups = this.followups.records();
    if (countMoveProposalsToday(followups, now) >= MOVE_PROPOSAL.perDay) return false;
    const today = taskDate(now);
    if (this.tasks?.records().some(task => task.status === 'pending' && task.date <= today)) return true;
    const { start, end } = localDay(now);
    const schedules = this.scheduleRows();
    if (this.scheduleReadFailed) return false;
    const byItem = new Map(followups.map(item => [`${item.kind}:${item.id}`, item.status]));
    return schedules.some(row => {
      if (row.status === 'cancelled' || row.dueAt < start || row.dueAt >= end) return false;
      const status = byItem.get(`${row.kind}:${row.id}`);
      if (status) return status === 'active';
      return row.status === 'due' || (row.status === 'pending' && row.dueAt > now);
    });
  }
  /** Changes whenever any of the three stores may have changed; undefined when the schedule store cannot tell. No row reads. */
  revision(): string | undefined {
    let schedules = '-';
    try { if (this.schedules) schedules = this.schedules.revision(); } catch { return undefined; }
    return `${this.timers.revision()}|${schedules}|${this.followups.revision()}`;
  }
  sync() {
    if (this.syncing) return;
    // Registration depends only on stored rows, so an unchanged revision means the last full pass still holds.
    const revision = this.revision();
    if (revision !== undefined && revision === this.syncedRevision) return;
    this.syncing = true;
    try {
      const rows = [...this.timers.records().map(row => ({...row,kind:'timer' as const,title:row.title})),
        ...this.scheduleRows().map(row => ({...row,title:row.content}))];
      for (const row of rows) {
        const key = {kind:row.kind,id:row.id};
        if (row.status === 'due' || row.status === 'acknowledged') {
          this.followups.register({...key,title:row.title,dueAt:row.dueAt}, {legacyAcknowledged:row.status === 'acknowledged'});
        } else if (row.status === 'cancelled') this.followups.cancel(key);
      }
      // Include this pass's own registrations; a failed schedule read is retried next time.
      this.syncedRevision = this.scheduleReadFailed ? undefined : this.revision();
    } finally { this.syncing = false; }
  }
  /**
   * Earliest future time at which state(), attention() or the card change without a store write:
   * a result card's time, an undo window's end, a schedule entering the 3-minute window of attention().
   * Counting timers change every tick and are left to the caller (TimerService.counting).
   */
  nextChangeAt(): number {
    const now = this.now();
    let next = Infinity;
    const consider = (at: number | null | undefined) => { if (at != null && at > now && at < next) next = at; };
    for (const row of this.followups.records()) {
      if (row.status === 'active') { consider(row.cardAt); consider(row.nextReminderAt); }
      else if (row.status === 'done') consider(row.undo?.expiresAt);
    }
    for (const row of this.scheduleRows()) if (row.status === 'pending') { consider(row.dueAt - 180000); consider(row.dueAt); }
    return next;
  }
  attention(child = false) {
    return this.followups.attention([...this.timers.views().map(row=>({...row,kind:'timer' as const})), ...this.scheduleRows()], child);
  }
  state(): AssistantPanelState {
    this.sync();
    const isChild = this.stage() === 'baby' && this.schedules?.isChild();
    const followups = this.followups.records();
    const items: PanelItem[] = [];
    const previewRows: ReturnType<ReminderService['records']> = [];
    const timerViews = this.timers.views();
    const candidates = [...this.timers.records().map(row => ({ ...row,kind:'timer' as const,title:row.title,
      remainingMs:timerViews.find(view=>view.id===row.id)?.remainingMs ?? 0 })),
      ...this.scheduleRows().map(row=>({...row,title:row.content,remainingMs:Math.max(0,row.dueAt-this.now())}))];
    for (const row of candidates) {
      const task=followups.find(record=>record.kind===row.kind && record.id===row.id);
      if (row.status==='cancelled' || task?.status==='done' || task?.status==='cancelled' || task?.status==='legacy') continue;
      if (row.status==='acknowledged' && (this.stage()==='egg' || task?.status!=='active')) continue;
      const latest=task?.rounds[task.round];
      const dueAt = task?.nextReminderAt ?? row.dueAt;
      const canEditRepeat = isChild && !this.scheduleReadFailed && 'recurrence' in row && row.recurrence && row.status === 'pending' && row.remainingMs > 0 && !task;
      if (canEditRepeat) previewRows.push(row);
      // A repeat edit can keep the row ID, and re-reminders reuse the original row across rounds.
      const occurrenceKey = isChild && row.kind !== 'timer'
        ? JSON.stringify([row.kind, row.id, dueAt, task?.round ?? 0, task?.nextReminderAt != null])
        : undefined;
      items.push({id:row.id,kind:row.kind,title:row.title,reason:task && task.round>0 ? null : row.reason,dueAt,
        status:task?.nextReminderAt != null ? 'pending' : row.status==='acknowledged' ? 'due' : row.status,
        remainingMs:task?.nextReminderAt != null ? Math.max(0,task.nextReminderAt-this.now()) : row.remainingMs,
        delivery:latest && task!.round>0 ? latest.delivery : row.systemDelivery,
        acknowledged:task && task.round>0 ? latest?.acknowledgedAt != null : latest?.acknowledgedAt != null || row.status==='acknowledged',
        ...('menu' in row ? {menu:row.menu,timerState:row.status} : {}),
        ...('recurrence' in row && row.recurrence ? {recurrence:row.recurrence} : {}),
        ...(canEditRepeat ? { canChangeRepeatTime: true as const } : {}),
        ...('hasPage' in row && row.hasPage ? { hasPage: true as const } : {}),
        ...('appName' in row && row.appName ? { appName: row.appName } : {}),
        ...('bundleLinkCount' in row && row.bundleLinkCount ? { bundleLinkCount: row.bundleLinkCount } : {}),
        ...(occurrenceKey ? { occurrenceKey } : {}),
        ...(task?.nextReminderAt != null ? {reminderPending:true} : {})});
    }
    if (previewRows.length && this.schedules) {
      try {
        const previews = this.schedules.repeatPreviews(previewRows, this.lastSchedules);
        for (const item of items) {
          const preview = item.canChangeRepeatTime && previews.get(item.id);
          if (preview) item.repeatPreview = preview;
        }
      } catch { /* Keep the saved occurrence and controls even if preview rules cannot be read. */ }
    }
    const active = this.stage()==='baby' ? this.followups.card(undefined, this.cardAllowed) : null;
    const undo = this.stage()==='baby' ? followups.filter(row=>this.cardAllowed(row) && row.status==='done' && row.undo && row.undo.expiresAt>this.now())
      .sort((a,b)=>(b.completedAt ?? 0)-(a.completedAt ?? 0))[0] : undefined;
    const item = undo ?? active?.item;
    let repeatPageCount: number | undefined;
    let proposal: { tomorrowAt: number; tomorrowLabel: string } | null = null;
    if (!undo && active) {
      const now=this.now(), row=this.lastSchedules.find(r=>r.kind===active.item.kind && r.id===active.item.id);
      if (!this.scheduleReadFailed && row?.status !== 'cancelled') repeatPageCount = row?.repeatPageCount;
      if (row && this.canShowProposal(active.item) && proposalOpen(active.item,followups,now,this.proposals(),row.recurrence===null,this.morningShown(now))) {
        if (!active.item.proposal) this.followups.showProposal(active.item);
        const at=tomorrowAt(row.dueAt,now);
        proposal={tomorrowAt:at,tomorrowLabel:proposalLabel(at,now)};
      }
    }
    return {stage:this.stage(), ...(this.canBundleLinks() ? { canBundleLinks: true } : {}),
      ...(this.schedules?.isChild() ? { canTeachPhrases: true } : {}), items,warning:this.scheduleReadFailed ? '알람·리마인더 목록을 갱신하지 못했어요. 마지막 확인 내용을 표시합니다.' : undefined,card:item ? {id:item.id,kind:item.kind,title:item.title,round:item.round,
      ...(repeatPageCount ? { repeatPageCount } : {}),
      count:active ? active.remainingCount+1 : 1,completed:item.status==='done',undoUntil:item.undo?.expiresAt ?? null,proposal} : null};
  }
  acknowledge(key: FollowupKey, expectedRound?: number): boolean {
    this.sync();
    const row=this.followups.records().find(record=>record.kind===key.kind && record.id===key.id);
    if (!row || expectedRound!==undefined && row.round!==expectedRound || row.status!=='active') return false;
    const ok=this.followups.acknowledge(key,row.round,this.stage()==='baby');
    if (ok) {
      if (key.kind==='timer') this.timers.acknowledge(key.id); else this.schedules?.acknowledge(key.id);
      this.changed();
    }
    return ok;
  }
  async action(action: PanelAction): Promise<PanelReply> {
    if (action.type === 'reopen-pages') {
      const card = this.state().card;
      if (!card?.repeatPageCount || card.completed || card.kind === 'timer' || card.kind !== action.kind ||
          card.id !== action.id || card.round !== action.round)
        return { ok: false, message: '알림이 바뀌었어요. 다시 확인해 주세요.' };
      const opened = await this.schedules?.openRepeatPages({ kind: card.kind, id: card.id }, 'manual');
      return opened ? { ok: true, message: '' } : { ok: false, message: '웹페이지를 열지 못했어요.' };
    }
    if (action.type === 'repeat-time-preview' || action.type === 'repeat-weekly-preview' || action.type === 'repeat-time-confirm' || action.type === 'repeat-time-discard')
      return this.changeRepeatTime(action);
    this.sync();
    const key={kind:action.kind,id:action.id};
    let ok=false;
    if (action.type==='ack') ok=this.acknowledge(key);
    else if (action.type==='move' || action.type==='move-check' || action.type==='decline-proposal') return this.proposalAction(action);
    else if (action.type==='done' || action.type==='later' || action.type==='undo') {
      if (this.stage()!=='baby') return {ok:false,message:'아기가 된 뒤에 결과를 알려줄 수 있어요.'};
      if (action.type==='done') ok=this.followups.done(key,action.round!);
      else if (action.type==='undo') ok=this.followups.undo(key);
      else if (action.type==='later') ok=this.followups.notYet(key,action.round!,action.delayMs,this.canShowProposal);
    } else if (action.type==='cancel') {
      const reply=action.kind==='timer' ? this.timers.cancel(action.id) : this.schedules?.cancel(action.id);
      ok=reply?.ok ?? false;
      if (ok) this.followups.cancel(key);
      // A skipped repeat occurrence explains itself; one-time items keep the generic wording below.
      if (ok && action.kind!=='timer' && reply?.message.includes('건너')) { this.changed(); return {ok,message:reply.message}; }
    } else if (action.type==='stop-repeat') {
      if (action.kind==='timer' || !this.schedules) return {ok:false,message:'반복 알림이 아니에요.'};
      // An occurrence already answered '했어요' is history (D-075 E): neither its schedule row nor its result record changes.
      const completed=this.followups.records().filter(row=>row.kind===action.kind && row.status==='done').map(row=>row.id);
      const reply=this.schedules.stopRecurrence(action.recurrenceId,completed);
      // Every cancelled occurrence drops its result card and reminders too (D-075 A).
      if (reply.ok) for (const id of reply.cancelledIds) this.followups.cancel({kind:action.kind,id});
      return this.finish({ok:reply.ok,message:reply.message});
    } else if (action.kind==='timer') {
      if (action.type==='pause') return this.finish(this.timers.pause(action.id));
      if (action.type==='resume') return this.finish(this.timers.resumeTimer(action.id));
      if (action.type==='restart') {
        const reply=this.timers.restart(action.id,randomUUID());
        if (reply.ok) this.followups.cancel(key);
        return this.finish(reply);
      }
      if (action.type==='menu') {
        const token=`menu:${action.id}`;
        const reply=this.timers.setMenu(action.id,action.mode,action.replace ? this.pendingPins.get(token) : undefined);
        if (reply.pinConflictId) {this.pendingPins.set(token,reply.pinConflictId);return {...reply,needsPinConfirmation:true};}
        this.pendingPins.delete(token);return this.finish(reply);
      }
    }
    this.changed();
    return {ok,message:ok ? action.type==='later' ? '다시 알려드릴게요.' : action.type==='done' ? '완료로 기록했어요.' : action.type==='undo' ? '완료를 되돌렸어요.' : action.type==='cancel' ? '일정을 취소했어요.' : '알림을 확인했어요.' : '상태가 바뀌었어요. 현재 목록을 다시 확인해 주세요.'};
  }
  private changeRepeatTime(action: Extract<PanelAction, { type: 'repeat-time-preview' | 'repeat-weekly-preview' | 'repeat-time-confirm' | 'repeat-time-discard' }>): PanelReply {
    if (!this.schedules || this.stage() !== 'baby' || action.kind === 'timer') return repeatTimeStale;
    if (action.type === 'repeat-time-preview' || action.type === 'repeat-weekly-preview') {
      this.discardRepeatTime();
      const target = { ...action, kind: action.kind };
      const preview = 'days' in target ? this.schedules.previewRepeatWeekly(target) : this.schedules.previewRepeatTime(target);
      if (!preview.ok) return preview;
      const token = randomUUID();
      this.repeatTime = { token, plan: preview.plan };
      return { ok: true, message: preview.message, repeatTimeToken: token };
    }
    const pending = this.repeatTime;
    if (!pending || pending.token !== action.token || pending.plan.request.id !== action.id ||
        pending.plan.request.kind !== action.kind) return repeatTimeStale;
    this.discardRepeatTime();
    if (action.type === 'repeat-time-discard') return { ok: true, message: '변경을 취소했어요.' };
    return 'updated' in pending.plan ? this.schedules.changeRepeatWeekly(pending.plan) : this.schedules.changeRepeatTime(pending.plan);
  }
  /** Answers to the child's suggestion on a card (D-089). Nothing moves before the user presses 옮기기. */
  private proposalAction(action: Extract<PanelAction, {type:'move'|'move-check'|'decline-proposal'}>): PanelReply {
    const key={kind:action.kind,id:action.id}, now=this.now();
    const record=this.followups.records().find(r=>r.kind===key.kind && r.id===key.id);
    const row=this.scheduleRows().find(r=>r.kind===key.kind && r.id===key.id);
    if (this.stage()!=='baby' || record?.status!=='active' || record.proposal?.answer!==null ||
        quietProposalMuted(record) || !this.canShowProposal(record) || !row || !this.schedules)
      return {ok:false,message:'제안이 바뀌었어요. 카드를 다시 확인해 주세요.'};
    if (action.type==='decline-proposal')
      return this.finish({ok:this.followups.declineProposal(key),message:'알겠어요. 이 일은 지금 시각 그대로 둘게요.'});
    if (action.type==='move-check') {
      // The typed time goes through the same reader as new reminders. Only the typed words are read: a weekday in the
      // item's own content (화요일 회의) must not decide or block the new time (2026-10-29).
      const preview=parseSchedule('move-check',`${action.input.trim()} 알람`,now);
      // The reader's own 오전/오후 question offers buttons the card does not have; ask for the word instead.
      if (!preview.ok) return {ok:false,message:'clarification' in preview && preview.clarification ? '오전·오후를 붙여 적어 주세요. 예: 내일 오전 9시, 오늘 오후 3시 반' : preview.message};
      if (preview.draft.recurrence) return {ok:false,message:'반복으로는 옮길 수 없어요. 한 번 울릴 때를 알려 주세요. 예: 내일 오전 9시'};
      return {ok:true,message:`${proposalLabel(preview.draft.dueAt,now)}으로 옮길까요? 아직 바꾸지 않았어요.`,moveAt:preview.draft.dueAt};
    }
    const reply=this.schedules.moveAfterRinging(row.id,randomUUID(),localInstant(action.at));
    if (reply.ok) this.followups.movedOut(key);
    return this.finish({ok:reply.ok,message:reply.message});
  }
  submitTimer(id: string,input: string,mode: TimerMenu,replace=false): PanelReply {
    const token=`new:${id}`;
    const reply=this.timers.submit(id,input,{menu:mode,replacePinnedId:replace ? this.pendingPins.get(token) : undefined});
    if (reply.pinConflictId) {this.pendingPins.set(token,reply.pinConflictId);return {...reply,needsPinConfirmation:true};}
    this.pendingPins.delete(token);return this.finish(reply);
  }
  snack() {return this.snackRequest();}
  private pendingEdit?: { token: string; request: EditRequest; candidates: EditCandidate[]; allowAll: boolean;
    moves: Map<string, { dueAt: number; localDateTime: string; utcOffsetMinutes: number }> };
  /**
   * Spoken cancel / move of existing alarms and reminders (2026-10-26 A2). Reads only: the user still picks the item on a
   * button and nothing changes before applyEdit(). null = not such a sentence, so the caller keeps its normal route.
   */
  editPreview(token: string, input: unknown): EditPreview {
    this.pendingEdit = undefined;
    const parsed = parseEditRequest(input);
    if (!parsed) return null;
    if (!parsed.ok) return { kind: 'message', message: parsed.message };
    if (!this.schedules) return { kind: 'message', message: '알람·리마인더 목록을 읽지 못해 지금은 바꿀 수 없어요.' };
    const { request } = parsed;
    const now = this.now();
    // Only what the 「진행 중」 list shows (2026-10-28 field finding): rows the list hides — answered, legacy or
    // cancelled follow-ups — must not come back as cancel/move candidates.
    const items = this.state().items;
    const visible = new Set(items.filter(item => item.kind !== 'timer').map(item => `${item.kind}:${item.id}`));
    const editableRepeats = new Set(items.filter(item => item.canChangeRepeatTime).map(item => `${item.kind}:${item.id}`));
    const rows = this.lastSchedules;
    const found = findEditCandidates(request, rows.filter(row => visible.has(`${row.kind}:${row.id}`)), this.schedules.recurrences(), now, editableRepeats);
    if (found === null) return { kind: 'message', message: request.action === 'cancel' ? '어느 알림을 취소할지 내용이나 시각을 알려 주세요. 예: 회의 알람 취소해, 오후 3시 알람 삭제' : '어느 알림을 옮길지 내용이나 시각을 알려 주세요. 예: 회의 알람 4시 반으로 바꿔줘' };
    const named = request.words.length ? `「${request.words.join('·')}」` : request.clock ? `${String(request.clock.hour).padStart(2,'0')}:${String(request.clock.minute).padStart(2,'0')}` : request.day?.word ?? '해당';
    if (!found.length) return { kind: 'message', message: `${named} 알림을 진행 중 목록에서 찾지 못했어요. 입력창 아래 목록의 이름을 확인해 주세요.` };
    const includesRepeat = found.some(candidate => candidate.repeatTime);
    const clarifyTime = (): EditPreview => {
      if (typeof input !== 'string' || !request.to) return { kind: 'message', message: '오전·오후 중 어느 때인지 적어 주세요.' };
      return { kind: 'message', message: '오전·오후 중 어느 때로 옮길까요? 시간을 골라 주세요.',
        clarification: { choices: editClockChoices(input, request.to) } };
    };
    if (includesRepeat && request.to?.spoken) return clarifyTime();
    const moves = new Map<string, { dueAt: number; localDateTime: string; utcOffsetMinutes: number }>();
    let candidates = found;
    let checkList: true | undefined;
    let targetLabel: string | undefined;
    if (request.action === 'reschedule') {
      const valid: EditCandidate[] = [];
      let invalidTime: string | undefined;
      for (const candidate of found) {
        const row = rows.find(r => `${r.kind}:${r.id}` === candidate.key);
        if (!row) continue;
        const moved = movedInstant(request, row, now);
        if ('message' in moved) {
          if (moved.message === 'AMBIGUOUS') return clarifyTime();
          invalidTime ??= moved.message;
          continue;
        }
        if (!candidate.repeatTime) {
          moves.set(candidate.key, moved);
          candidate.detail += ` → ${moved.localDateTime.slice(5)}`;
        }
        valid.push(candidate);
      }
      if (!valid.length) return { kind: 'message', message: invalidTime ?? '옮길 시각을 다시 확인해 주세요.' };
      // Numbered copies still do not tell a user which item will move. Keep only identifiable buttons.
      const identity = (candidate: EditCandidate) => `${candidate.label}\n${candidate.detail}`.replace(/\s+/g, ' ').trim();
      const counts = new Map<string, number>();
      for (const candidate of valid) {
        const label = identity(candidate);
        counts.set(label, (counts.get(label) ?? 0) + 1);
      }
      candidates = valid.filter(candidate => counts.get(identity(candidate)) === 1);
      if (candidates.length < valid.length) checkList = true;
      if (!candidates.length) return { kind: 'message', checkList, message: '이름과 시각이 같은 알림을 구분하기 어려워요. 「진행 중」 목록에서 확인해 주세요.' };
      targetLabel = request.deltaMs !== undefined ? `${request.deltaMs < 0 ? '' : '+'}${Math.round(request.deltaMs / 60000)}분` : request.to ? `${String(request.to.hour).padStart(2, '0')}:${String(request.to.minute).padStart(2, '0')}` : undefined;
    }
    const allowAll = !includesRepeat && !checkList && (candidates.length > 1 || request.all);
    this.pendingEdit = { token, request, candidates, moves, allowAll };
    const verb = request.action === 'cancel' ? '취소' : '시각 변경';
    const message = includesRepeat ? '바꿀 알림을 골라 주세요. 반복 알림은 적용 범위와 변경 내용을 확인한 뒤 저장해요.'
      : candidates.length === 1 ? `이 알림을 ${verb}할까요? 버튼을 눌러 확인해 주세요. 아직 바꾸지 않았습니다.`
      : `${candidates.length}개가 해당해요. ${verb}할 것을 골라 주세요. 아직 바꾸지 않았습니다.`;
    const listHint = checkList ? ' 구분하기 어려운 알림은 「진행 중」 목록에서 확인해 주세요.' : '';
    return { kind: 'proposal', proposal: { token, action: request.action, message: message + listHint, candidates,
      allowAll, checkList, targetLabel } };
  }
  /** Apply the pending proposal to the chosen candidates; the proposal is consumed whatever the result. */
  async applyEdit(token: string, keys: string[]): Promise<PanelReply> {
    const pending = this.pendingEdit; this.pendingEdit = undefined;
    if (!pending || pending.token !== token) return { ok: false, message: '확인할 내용이 바뀌었어요. 다시 말해 주세요.' };
    const chosen = pending.candidates.filter(c => keys.includes(c.key));
    if (chosen.some(candidate => candidate.repeatTime) || (chosen.length > 1 && !pending.allowAll))
      return { ok: false, message: '바꿀 알림을 하나씩 골라 변경 내용을 확인해 주세요.' };
    if (!chosen.length || !this.schedules) return { ok: false, message: '선택한 알림을 찾지 못했어요. 목록을 확인해 주세요.' };
    const done: string[] = [], failed: string[] = [];
    for (const candidate of chosen) {
      const [kind, id] = [candidate.key.slice(0, candidate.key.indexOf(':')), candidate.key.slice(candidate.key.indexOf(':') + 1)];
      let reply: PanelReply;
      if (kind === 'rule') reply = await this.action({ kind: 'alarm', id, type: 'stop-repeat', recurrenceId: id });
      else if (pending.request.action === 'cancel') reply = await this.action({ kind: kind as 'alarm' | 'reminder', id, type: 'cancel' });
      else {
        const to = pending.moves.get(candidate.key);
        reply = to ? this.schedules.move(id, randomUUID(), to) : { ok: false, message: '옮길 시각을 다시 확인해 주세요.' };
        if (reply.ok) this.followups.cancel({ kind: kind as 'alarm' | 'reminder', id });
      }
      (reply.ok ? done : failed).push(candidate.label);
    }
    this.changed();
    if (!done.length) return { ok: false, message: `바꾸지 못했어요: ${failed.join(', ')}. 목록을 확인해 주세요.` };
    const verb = pending.request.action === 'cancel' ? '취소했어요' : '옮겼어요';
    return { ok: true, message: `${done.join(', ')} ${verb}.${failed.length ? ` 못 바꾼 것: ${failed.join(', ')}.` : ''}` };
  }
  /** Read-only "today" card from the same items as state() plus today's done results (D-076). */
  today(range?: DayRange): TodaySummary {return this.todaySnapshot(range).today;}
  /** The day range a whole-sentence question asks about, resolved with this controller's clock (tests use a fake one); null when it is not such a question. */
  dayRange(question: unknown): DayRange | null {return parseDayQuestion(question,this.now());}
  /** Snapshot for a question: null when it is not a day question, so the caller can fall back to a hint. */
  todayFor(question: unknown, remainingTasks = false): TodaySnapshot | null {
    const range = this.dayRange(question);
    return range ? this.todaySnapshot(range, remainingTasks) : null;
  }
  /** List state and today card from a single state() read, so an open card does not double the store scans. */
  todaySnapshot(range?: DayRange, remainingTasks = false): TodaySnapshot {
    const childWeek = range?.scope === 'week' && range.word === '이번 주' && this.stage() === 'baby' && this.schedules?.isChild();
    let state: AssistantPanelState | undefined;
    let followups: FollowupRecord[] = [];
    let weeklyReadError: string | undefined;
    try {
      state = this.state();
      followups = this.followups.records();
      if (childWeek && state.warning)
        weeklyReadError = '알람·리마인더 목록을 갱신하지 못했어요. 일정 합계를 확인할 수 없어요.';
    } catch (error) {
      if (!childWeek) throw error;
      weeklyReadError = '일정 목록을 읽지 못했어요. 잠시 뒤 다시 확인할게요.';
      state ??= { stage: 'baby', items: [], card: null, warning: weeklyReadError };
    }
    let rows: import('../shared/task').TaskRecord[] = [], taskError: string | undefined;
    try { rows=this.tasks?.records() ?? []; } catch { taskError='할 일을 읽지 못했어요. 할 일 목록은 확인할 수 없어요.'; }
    const today=buildTodaySummary(state.items,followups,this.now(),range,rows,this.lastSchedules,
      this.tasks?.checklistsEnabled(), childWeek && !taskError && !weeklyReadError, remainingTasks);
    if (taskError) { today.taskError=taskError; today.empty=false; }
    if (weeklyReadError) { today.weeklyReadError=weeklyReadError; today.empty=false; }
    return {state,today};
  }
  private finish<T extends PanelReply>(reply:T):T {this.changed();return reply;}
}
