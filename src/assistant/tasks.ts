import { randomUUID } from 'node:crypto';
import { TaskRepository } from '../storage/task-repository';
import { TASK_CHECKLIST_LIMIT, taskDate, validTaskCheckText, validTaskDate, type TaskChangeReply, type TaskRecord, type TaskReply } from '../shared/task';
import { parseTaskRequest } from './task-request';
import { normalizePageUrl } from '../shared/page-link';
export class TaskService {
  private repository?: TaskRepository;
  private cached?: TaskRecord[];
  private draft?: { token: string; record: TaskRecord; previous?: TaskRecord };
  constructor(private directory: string, private now: () => number, private enabled: () => boolean = () => true,
    private report: (code: string) => void = () => {}, private child: () => boolean = () => false) {}
  checklistsEnabled(): boolean { return this.enabled() && this.child(); }
  hasRemainingChecks(now: number): boolean {
    if (!this.checklistsEnabled()) return false;
    const today = taskDate(now);
    return this.records().some(row => row.status === 'pending' && row.date <= today && row.checklist?.some(check => !check.done));
  }
  private open(create = false) { return this.repository ?? (this.repository = TaskRepository.open(this.directory,{create}) ?? undefined); }
  records(): TaskRecord[] { return [...(this.cached ??= this.open()?.all() ?? [])]; }
  record(id: string): TaskRecord | undefined { return this.open()?.find(id); }
  updatePreparation(previous: TaskRecord, next: TaskRecord): boolean {
    if (!this.enabled() || !this.open()?.update(next, previous)) return false;
    this.cached = undefined;
    return true;
  }
  pageItem(id: string) {
    if (!this.enabled()) return null;
    const repository = this.open();
    const row = repository?.find(id);
    if (!repository || !row || row.status === 'cancelled') return null;
    const update = (next: TaskRecord) => {
      this.cached = undefined;
      return repository.update(next, row);
    };
    return { title: row.text, repeated: false, linkScope: null, url: normalizePageUrl(row.pageUrl), appLink: row.appPath ?? null, bundle: row.linkBundle ?? null,
      save: (url: string | null) => {
        if (row.linkBundle || (url !== null && row.appPath)) return false;
        const { pageUrl: _previous, ...rest } = row;
        return update(url === null ? rest : { ...rest, pageUrl: url });
      },
      saveApp: (appLink: string | null) => {
        if (row.linkBundle || (appLink !== null && row.pageUrl)) return false;
        const { appPath: _previous, ...rest } = row;
        return update(appLink === null ? rest : { ...rest, appPath: appLink });
      },
      saveBundle: (bundle: string | null) => {
        const { pageUrl, appPath, linkBundle, ...rest } = row;
        return update(bundle === null ? rest : { ...rest, linkBundle: bundle });
      } };
  }
  ask(input: unknown, practiceId?: string): TaskReply | null {
    this.discard(); if (!this.enabled()) return null;
    const request = parseTaskRequest(input,this.now()); if (!request) return null;
    if ('error' in request) return {kind:'message',message:request.error,error:true};
    const now = Math.trunc(this.now());
    if (practiceId && request.date !== taskDate(now))
      return {kind:'message',message:'목록에서 바로 확인할 수 있게 오늘 할 일을 부탁해 주세요.',error:true};
    return this.preview({id:practiceId ?? randomUUID(),...request,status:'pending',createdAt:now,updatedAt:now,completedAt:null});
  }
  prepare(id: unknown, action: unknown, date?: unknown): TaskReply {
    this.discard();
    if (!this.enabled()) return this.failed();
    try {
      const row = this.records().find(r => r.id === id && r.status === 'pending');
      if (!row) return {kind:'message',message:'이미 처리했거나 없는 할 일이에요.',error:true};
      if (action !== 'cancel' && action !== 'move') return this.failed();
      if (action === 'move' && (!validTaskDate(date) || date < taskDate(this.now())))
        return {kind:'message',message:'옮길 날짜는 오늘 이후의 실제 날짜로 골라 주세요.',error:true};
      return this.preview({...row,date:action === 'move' ? date as string : row.date,
        status:action === 'cancel' ? 'cancelled' : 'pending',updatedAt:Math.max(row.updatedAt,Math.trunc(this.now()))},row);
    } catch { this.report('task_read_failed'); return this.failed(); }
  }
  private preview(record: TaskRecord, previous?: TaskRecord): TaskReply {
    this.draft={token:randomUUID(),record,previous};
    return {kind:'confirm',token:this.draft.token,text:record.text,date:record.date,
      message:!previous ? '이 날짜의 할 일로 등록할까요? 알림은 울리지 않아요. 아직 저장하지 않았어요.' :
        record.status === 'cancelled' ? '이 할 일을 취소할까요? 확인하면 남은 목록에서 빠져요.' : `${previous.date}에서 ${record.date}로 옮길까요? 아직 날짜를 바꾸지 않았어요.`};
  }
  confirm(token: unknown): {ok:boolean;message:string;created?:TaskRecord} {
    const draft=this.draft;
    if (!this.enabled() || !draft || draft.token !== token) return {ok:false,message:'먼저 할 일 내용을 확인해 주세요.'};
    if (draft.record.status === 'pending' && draft.record.date < taskDate(this.now())) {
      this.discard(); return {ok:false,message:'날짜가 지났어요. 새 날짜로 다시 요청해 주세요.'};
    }
    try {
      const repository=this.open(true)!;
      if (draft.previous) { if (!repository.update(draft.record,draft.previous)) { this.discard(); return {ok:false,message:'항목이 바뀌었어요. 목록에서 다시 확인해 주세요.'}; } }
      else repository.insert(draft.record);
      this.cached=undefined; this.discard(); return {ok:true,...(draft.previous ? {} : {created:draft.record}),message:draft.record.status === 'cancelled' ? '할 일을 취소했어요.' : draft.previous ? '할 일 날짜를 옮겼어요.' : '할 일을 등록했어요. 「오늘 할 일」로 확인할 수 있어요.'};
    } catch { this.report('task_write_failed'); return {ok:false,message:'저장하지 못했어요. 잠시 뒤 다시 확인해 주세요.'}; }
  }
  complete(id: unknown): {ok:boolean;message:string} {
    if (!this.enabled()) return {ok:false,message:'지금은 처리할 수 없어요.'};
    try {
      const repository=this.open(), row=repository?.all().find(r=>r.id===id && r.status==='pending');
      if (!row) return {ok:false,message:'이미 처리했거나 없는 할 일이에요.'};
      const at=Math.max(row.updatedAt,Math.trunc(this.now()));
      if (!repository!.update({...row,status:'done',updatedAt:at,completedAt:at},row)) return {ok:false,message:'항목이 바뀌었어요. 다시 확인해 주세요.'};
      this.cached=undefined; this.discard(); return {ok:true,message:'할 일을 완료했어요.'};
    } catch { this.report('task_write_failed'); return {ok:false,message:'완료 상태를 저장하지 못했어요. 다시 시도해 주세요.'}; }
  }
  addCheck(id: string, input: string): TaskChangeReply {
    return this.changeCheck(id, { type: 'add', text: typeof input === 'string' ? input.trim() : '' });
  }
  completeCheck(id: string, checkId: string): TaskChangeReply {
    return this.changeCheck(id, { type: 'complete', checkId });
  }
  private changeCheck(id: string, action: { type: 'add'; text: string } | { type: 'complete'; checkId: string }): TaskChangeReply {
    if (!this.checklistsEnabled()) return { ok: false, message: '어린이부터 하위 항목을 관리할 수 있어요.' };
    try {
      const repository = this.open();
      const row = repository?.find(id);
      const changed = { ok: false, message: '할 일이 바뀌었어요. 목록에서 다시 확인해 주세요.' };
      if (!repository || !row || row.status !== 'pending') return changed;
      const checklist = row.checklist ?? [];
      let next: NonNullable<TaskRecord['checklist']>;
      if (action.type === 'add') {
        if (!validTaskCheckText(action.text)) return { ok: false, message: '하위 항목을 1~120자로 적어 주세요.' };
        if (checklist.length >= TASK_CHECKLIST_LIMIT) return { ok: false, message: '하위 항목은 한 할 일에 30개까지 추가할 수 있어요.' };
        next = [...checklist, { id: randomUUID(), text: action.text, done: false }];
      } else {
        if (!checklist.some(check => check.id === action.checkId && !check.done)) return changed;
        next = checklist.map(check => check.id === action.checkId ? { ...check, done: true } : check);
      }
      const updatedAt = Math.max(row.updatedAt, Math.trunc(this.now()));
      if (!repository.update({ ...row, checklist: next, updatedAt }, row)) return changed;
      this.cached = undefined;
      return { ok: true, message: action.type === 'add' ? '하위 항목을 추가했어요.' : '하위 항목을 완료했어요.' };
    } catch {
      this.report('task_write_failed');
      return { ok: false, message: '하위 항목을 저장하지 못했어요. 다시 시도해 주세요.' };
    }
  }
  private failed(): TaskReply {return {kind:'message',message:'할 일을 읽거나 처리하지 못했어요. 저장 자료는 그대로 두었어요.',error:true};}
  discard() { this.draft=undefined; }
  dispose() { this.discard(); this.repository?.close(); this.repository=undefined; this.cached=undefined; }
}
