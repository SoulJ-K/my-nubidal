import { randomUUID } from 'node:crypto';
import { parseQuietCommand } from '../pet/quiet-mode';
import { parseBabyInput } from '../pet/baby-social';
import { calendarDirective } from '../shared/apple-calendar';
import {
  isQueryTarget, normalizeQueryPhrase, QUERY_PHRASE_LIMIT, QUERY_TARGETS, queryPhraseKey,
  type QueryPhrase, type QueryPhraseReply, type QueryTarget,
} from '../shared/query-phrase';
import type { GrowthRepository } from '../storage/growth-repository';
import { parseEditRequest } from './edit-request';
import { containsSensitiveText, parseMemoRequest } from './memo-request';
import { parseProposalToggle } from './move-proposal';
import { routeRequest } from './request-route';
import { parseTaskRequest } from './task-request';
import { joinEndTime } from './time-parser';
import { isScheduleQuestionBody, parseDayQuestion } from './today-summary';

const teachFrame = /^(내가\s+)?(.+?)\s*(?:이라고|라고)\s*하면\s+(.+)$/u;
const teachVerb = /\s*(?:을|를)?\s*(?:보여|알려)\s*(?:줘요?|주세요|줄래요?)$/u;
const teachHelp = '「내가 오늘 브리핑이라고 하면 오늘 일정 보여줘」처럼 표현과 조회를 부탁해 주세요.';

function parseTeachingRequest(input: unknown): { phrase: string; target?: QueryTarget } | null {
  if (typeof input !== 'string' || input.length > 500) return null;
  const match = teachFrame.exec(input.normalize('NFKC').trim().replace(/[?!.~。]+$/u, '').trimEnd());
  if (!match || (!match[1] && !teachVerb.test(match[3]))) return null;
  const phrase = match[2].trim().replace(/^(?:"(.*)"|「(.*)」|“(.*)”|'(.*)'|‘(.*)’)$/u, '$1$2$3$4$5');
  const asked = match[3].replace(teachVerb, '').replace(/\s+/gu, '');
  const target = teachVerb.test(match[3]) ? QUERY_TARGETS.find(value => value.replace(/ /g, '') === asked) : undefined;
  return { phrase, target };
}

// Ignore spaces between Korean syllables for lookup, while keeping stored spellings intact.
function lookupKey(phrase: string): string {
  return queryPhraseKey(phrase).replace(/(?<=[가-힣]) (?=[가-힣])/gu, '');
}

function reservedPhrase(phrase: string, now: number): boolean {
  const compact = phrase.replace(/ /g, '');
  // Let the taught briefing phrases use date words without treating every calendar routing cue as a command.
  const briefing = /^(?:오늘|이번주)브리핑$/.test(compact);
  return isQueryTarget(phrase) || isScheduleQuestionBody(phrase) || !!parseDayQuestion(phrase, now) ||
    !!parseTeachingRequest(phrase) || !!parseTaskRequest(phrase, now) ||
    !!parseEditRequest(phrase.replace(/\s+(?:줘요|줄래요?|주실래요)$/, ' 줘')) ||
    !!parseMemoRequest(phrase) || !!parseMemoRequest(phrase + '?') ||
    !!parseBabyInput(phrase) || parseProposalToggle(phrase) !== null ||
    calendarDirective(phrase).excluded || !!joinEndTime('끝나면 알려 줘', phrase) ||
    (!briefing && routeRequest(phrase, true) !== 'timer') ||
    parseQuietCommand(phrase) !== null ||
    /이번(?:회차만|(?:회차)?부터계속)/.test(compact) ||
    /타이머|조용히|방해금지|정오|자정|^ai(?:쓰지마|다시써)/i.test(compact) ||
    /(?:열어|열기|띄워|실행|설치|전송|보내줘|보내주세요|다운로드|업로드|터미널|명령어|연결|삭제)/.test(compact) ||
    /(?:켜|꺼)(?:요|(?:줘요?|주세요|줄래요?))?$/.test(compact) ||
    /(?:^| )(?:open|launch|run|exec|sudo|bash|zsh|curl|wget|delete|install|send)(?: |$)/i.test(phrase);
}

export function queryPhraseView(target: QueryTarget): { question: string; remainingTasks: boolean } {
  return target === '남은 할 일' ? { question: '오늘 할 일', remainingTasks: true }
    : { question: target, remainingTasks: false };
}

const error = (message: string): QueryPhraseReply => ({ kind: 'error', message });
const unavailable = () => error('지금은 내 말을 가르칠 수 없어요.');
const storageError = () => error('가르친 말을 확인하거나 저장하지 못했어요. 다시 시도해 주세요.');

export class QueryPhraseService {
  private draft?: { token: string; item: QueryPhrase };

  constructor(private readonly store: Pick<GrowthRepository, 'read' | 'changeQueryPhrases'>,
    private readonly child: () => boolean, private readonly now: () => number = Date.now) {}

  private rows(): readonly QueryPhrase[] {
    const growth = this.store.read();
    if (!growth || growth.stage === 'baby') throw new Error('GROWTH_NOT_CHILD');
    return growth.queryPhrases ?? [];
  }

  list(): QueryPhraseReply {
    if (!this.child()) return unavailable();
    try { return { kind: 'list', items: this.rows() }; }
    catch { return storageError(); }
  }

  teach(input: unknown): QueryPhraseReply | null {
    if (!this.child()) return null;
    const request = parseTeachingRequest(input);
    if (!request) return null;
    this.discard();
    if (!request.target) return error(teachHelp);
    return this.preview(request.phrase, request.target);
  }

  preview(input: unknown, target: unknown): QueryPhraseReply {
    this.discard();
    if (!this.child()) return unavailable();
    const phrase = normalizeQueryPhrase(input);
    if (!phrase || !isQueryTarget(target)) return error('짧은 표현과 연결할 조회를 골라 주세요.');
    if (containsSensitiveText(phrase) || /\d{6}/.test(phrase.replace(/ /g, '')))
      return error('비밀번호나 번호처럼 민감한 표현은 저장할 수 없어요.');
    if (reservedPhrase(phrase, this.now())) return error('이미 쓰는 부탁이나 실행을 요청하는 말이에요. 다른 표현을 적어 주세요.');
    try {
      const problem = this.conflict(this.rows(), phrase);
      if (problem) return problem;
      this.draft = { item: { phrase, target }, token: randomUUID() };
      return { kind: 'confirm', ...this.draft };
    } catch { return storageError(); }
  }

  private conflict(rows: readonly QueryPhrase[], phrase: string): QueryPhraseReply | undefined {
    if (rows.some(row => lookupKey(row.phrase) === lookupKey(phrase)))
      return error('이미 가르친 말이에요. 바꾸려면 목록에서 기존 표현을 지워 주세요.');
    if (rows.length >= QUERY_PHRASE_LIMIT) return error(`표현은 ${QUERY_PHRASE_LIMIT}개까지 저장할 수 있어요.`);
  }

  confirm(token: unknown): QueryPhraseReply {
    if (!this.child()) { this.discard(); return unavailable(); }
    const draft = this.draft;
    if (!draft || token !== draft.token) return error('표현과 조회를 다시 확인해 주세요.');
    let problem: QueryPhraseReply | undefined;
    try {
      const items = this.store.changeQueryPhrases(rows => {
        problem = this.conflict(rows, draft.item.phrase);
        return problem ? rows : [...rows, draft.item];
      });
      this.discard();
      return problem ?? { kind: 'list', items, message: '가르친 말을 저장했어요. 다음 부탁부터 사용할 수 있어요.' };
    } catch { return storageError(); }
  }

  remove(phrase: unknown, target: unknown): QueryPhraseReply {
    this.discard();
    if (!this.child()) return unavailable();
    if (typeof phrase !== 'string' || !isQueryTarget(target)) return error('목록에서 지울 표현을 골라 주세요.');
    let removed = false;
    try {
      const items = this.store.changeQueryPhrases(rows => {
        const remaining = rows.filter(row => row.phrase !== phrase || row.target !== target);
        removed = remaining.length !== rows.length;
        return removed ? remaining : rows;
      });
      return { kind: 'list', items, message: removed ? '가르친 말을 지웠어요.' : '가르친 말 목록이 바뀌었어요.' };
    } catch { return storageError(); }
  }

  resolve(input: unknown): QueryTarget | null {
    if (!this.child()) return null;
    const phrase = normalizeQueryPhrase(input);
    if (!phrase || reservedPhrase(phrase, this.now())) return null;
    try {
      const rows = this.rows();
      const exact = rows.find(row => queryPhraseKey(row.phrase) === queryPhraseKey(phrase));
      if (exact) return exact.target;
      const key = lookupKey(phrase);
      const matches = rows.filter(row => lookupKey(row.phrase) === key);
      const target = matches[0]?.target;
      return target && matches.every(row => row.target === target) ? target : null;
    }
    catch { return null; }
  }

  discard(): void { this.draft = undefined; }
}
