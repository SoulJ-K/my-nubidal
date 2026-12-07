import { chooseSnackFiles } from './snack-picker-window';
import { dialog, shell, type BrowserWindow } from 'electron';
import type { BabyLifeRepository } from '../storage/baby-life-repository';
import { createTrashSnackService, type SelectedTrashSnackService } from './trash-snack';
import type { PanelReply } from '../shared/assistant-panel';
import type { TrashSnackProblem } from '../shared/trash-snack';
import type { SnackRefusal } from '../pet/baby-life';
const services = new WeakMap<BabyLifeRepository, SelectedTrashSnackService>();
const active = new WeakSet<BabyLifeRepository>();
const messages: Record<TrashSnackProblem,string> = {
  unsupported:'이 기기에서는 휴지통 간식을 지원하지 않아요.',busy:'앞서 요청한 간식을 처리 중이에요.',
  'cannot-eat':'지금은 간식을 먹을 수 없어요. 잠시 뒤 다시 부탁해 주세요.',
  'untrusted-order':'파일을 직접 선택해 주세요.','unsafe-target':'내 휴지통 바로 안에 있는 일반 파일만 선택해 주세요. 폴더와 연결 파일은 먹지 않아요.',
  empty:'파일을 선택하지 않았어요.','read-failed':'선택한 파일을 확인하지 못했어요. 아무것도 삭제하지 않았습니다.',
  'invalid-confirmation':'새로 파일을 골라 다시 확인해 주세요.',expired:'확인 시간이 지났어요. 새로 선택해 주세요.',
  changed:'선택한 파일이 바뀌었어요. 다시 선택해 주세요.','invalid-selection':'내 휴지통에 있는 파일을 1개 또는 2개 선택해 주세요.',
};
/** The same reason reaches the prompt and the Dock drop; the baby shows the deferral gesture too. */
export function snackRefusalMessage(refusal: SnackRefusal | null): string {
  if (refusal?.reason === 'eating') return '지금 먹는 중이에요. 다 먹은 뒤 다시 부탁해 주세요.';
  if (refusal?.reason === 'schedule') return '곧 울릴 일정이나 \'아직이에요\'로 미룬 일을 먼저 챙기는 중이에요. 그 일을 확인하거나 끝내면 간식을 먹을 수 있어요.';
  if (refusal?.reason === 'sleeping') {
    const minutes = Math.ceil(refusal.wakeInMs / 60_000);
    return minutes <= 1 ? '자는 중이에요. 곧 깨면 다시 부탁해 주세요.' : `자는 중이에요. 약 ${minutes}분 뒤에 깨면 다시 부탁해 주세요.`;
  }
  return messages['cannot-eat'];
}
// A schedule or sleep may begin while the picker is open; report that reason, not a generic refusal.
function problemMessage(baby: BabyLifeRepository, reason: TrashSnackProblem): string {
  return reason === 'cannot-eat' ? snackRefusalMessage(baby.snackRefusal()) : messages[reason];
}
/** macOS settings pane for Full Disk Access; opening it changes nothing by itself. */
const fullDiskAccessSettings = 'x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles';
const deniedMessage = '휴지통을 읽을 권한이 없어요. 시스템 설정 → 개인정보 보호 및 보안 → 전체 디스크 접근 권한에서 누비달을 켠 뒤, 펫을 정상 종료하고 다시 열어 주세요. 파일은 삭제하지 않았습니다.';
export interface SnackRequestOptions {
  /** Where the request came from; recorded in the diagnostics log, never with file names. */
  source?: 'input' | 'dock';
  record?: (event: string) => void;
}
/** `handled` means the flow already showed its own dialog, so callers need not repeat the message. */
export type SnackReply = PanelReply & { handled?: boolean };
/** File selection and final consent remain in the main process. Renderer supplies no paths. */
export async function requestSnack(baby: BabyLifeRepository, owner: BrowserWindow | undefined, enabled: boolean, options: SnackRequestOptions = {}): Promise<SnackReply> {
  const record = (event: string) => { try { options.record?.(event); } catch { /* diagnostics never block the snack */ } };
  record(`snack_requested:${options.source ?? 'unknown'}`);
  if (!enabled || !owner || owner.isDestroyed()) { record('snack_blocked:test-mode'); return {ok:false,message:'시험 모드에서는 실제 휴지통에 접근하지 않습니다.'}; }
  if (active.has(baby)) { record('snack_blocked:busy'); return {ok:false,message:messages.busy}; }
  const refusal=baby.snackRefusal();
  if (refusal) { record(`snack_blocked:${refusal.reason}`); return {ok:false,message:snackRefusalMessage(refusal)}; }
  let service=services.get(baby);
  if (!service) {
    // The durable baby meal records completion itself. This hook only releases
    // the backend operation after that completion, without a second meal event.
    service=createTrashSnackService({canEatSnack:()=>baby.canEatSnack(),finishSnack:()=>{}});
    services.set(baby,service);
  }
  active.add(baby);
  try {
    let choices;
    try { choices=await service.listChoices(); }
    catch (error) {
      if (error instanceof Error && error.message==='TRASH_READ_DENIED') {
        record('snack_trash_read_denied');
        // Permission is bound to the app's signature (D-082): a reinstall may need the switch again.
        const answer=await dialog.showMessageBox(owner,{type:'warning',title:'휴지통 접근 권한이 필요해요',
          message:'휴지통 안을 읽을 수 없어 간식을 고를 수 없어요. 파일은 삭제하지 않았습니다.',
          detail:'시스템 설정 → 개인정보 보호 및 보안 → 전체 디스크 접근 권한에서 누비달을 켜 주세요. 이미 켜져 있다면 앱을 다시 설치한 뒤라 끄고 다시 켜야 할 수 있어요. 권한을 바꾼 뒤에는 메뉴의 「누비달 종료」로 정상 종료하고 다시 열어야 적용됩니다.',
          buttons:['설정 열기','닫기'],defaultId:0,cancelId:1,noLink:true});
        if (answer.response===0) { record('snack_settings_opened'); void shell.openExternal(fullDiskAccessSettings); }
        return {ok:false,message:deniedMessage,handled:true};
      }
      record('snack_trash_read_failed');
      return {ok:false,message:'휴지통 목록을 읽지 못했어요. 접근 권한을 확인해 주세요. 파일은 삭제하지 않았습니다.'};
    }
    const selection=await chooseSnackFiles(owner,choices);
    if (selection===null) { record('snack_selection_cancelled'); return {ok:false,message:'간식 선택을 취소했어요. 파일은 그대로입니다.'}; }
    const proposal=await service.prepareChoice(selection);
    if (proposal.status==='blocked') { record(`snack_blocked:${proposal.reason}`); return {ok:false,message:problemMessage(baby,proposal.reason)}; }
    const confirmation=await dialog.showMessageBox(owner,{type:'warning',title:'이 파일을 간식으로 줄까요?',
      message:'선택한 파일을 영구삭제합니다. 되돌릴 수 없습니다.',
      detail:proposal.candidates.map(item=>item.name).join('\n'),buttons:['취소','영구삭제하고 간식 주기'],defaultId:0,cancelId:0,noLink:true});
    if (confirmation.response!==1) {service.cancel(proposal.operationId);record('snack_confirm_cancelled');return {ok:false,message:'취소했어요. 파일은 그대로입니다.'};}
    const result=await service.confirm({operationId:proposal.operationId,permanentlyDelete:true});
    if (result.status==='blocked') { record(`snack_blocked:${result.reason}`); return {ok:false,message:problemMessage(baby,result.reason)}; }
    record(`snack_result:${result.status}`);
    if (!result.mealReady) {
      const detail=result.items.map(item=>`${item.name}: ${item.status==='deleted' ? '삭제됨' : '삭제 완료를 확인하지 못함'}`).join('\n');
      const recovery=service.recoveryNotices().map(item=>`휴지통 / ${item.folderName} / ${item.fileName}`).join('\n');
      await dialog.showMessageBox(owner,{type:'warning',title:'간식 처리를 마치지 못했습니다',
        message:'아래 결과를 확인해 주세요. 이미 삭제된 파일은 되돌릴 수 없습니다.',detail:[detail,recovery].filter(Boolean).join('\n\n'),buttons:['확인']});
      return {ok:false,message:'일부 파일을 처리하지 못했어요. 표시된 결과와 보존 위치를 확인해 주세요.'};
    }
    try {baby.beginSnackMeal(result.operationId);}
    catch {record('snack_meal_record_failed');return {ok:false,message:'파일은 삭제됐지만 먹기 기록을 저장하지 못했어요. 같은 삭제를 다시 실행하지 마세요.'};}
    // Normal baby ticks finish the persisted meal; this wait does not drive its clock.
    while (baby.read()?.meal) await new Promise(resolve=>setTimeout(resolve,250));
    service.completeMeal(result.operationId);
    record('snack_meal_finished');
    return {ok:true,message:'간식을 다 먹었어요.'};
  } catch {record('snack_failed');return {ok:false,message:'간식 처리를 마치지 못했어요. 휴지통과 아기 상태를 확인해 주세요.'};}
  finally {active.delete(baby);}
}
