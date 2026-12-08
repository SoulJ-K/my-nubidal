const path = require('node:path');
const readline = require('node:readline/promises');
const { planUpdate, applyUpdate } = require('./lib/mac-update.cjs');

const messages = {
  APP_NOT_FOUND: '설치된 누비달을 찾지 못했습니다. 처음 설치하는 경우 install-mac.command와 INSTALL.md를 확인하세요.',
  MULTIPLE_APPS: '홈 Applications와 공용 응용 프로그램에 앱이 각각 있습니다. 사용할 앱을 확인한 뒤 --app으로 하나를 지정해 주세요.',
  PRIVATE_OR_UNKNOWN_APP: '개인용 또는 지원하지 않는 앱입니다. 개인용 캡처 메뉴·자료 위치를 유지하기 위해 교체하지 않습니다.',
  LAUNCHER_UNSUPPORTED: '저장 위치가 다른 앱입니다. 기존 앱과 펫 자료는 그대로 두었습니다.',
  APP_RUNNING: '누비달 메뉴의 「누비달 종료」로 완전히 종료한 뒤 다시 업데이트해 주세요. 실행 잠금이 남아 있으면 자동으로 지우지 않습니다.',
  STORE_BUSY: '저장 중이거나 정리되지 않은 자료가 있습니다. 앱을 정상 종료한 상태인지 확인해 주세요. 파일은 지우지 않습니다.',
  DOWNGRADE_REFUSED: '설치된 앱보다 오래된 버전입니다. 최신 배포 파일을 받아 주세요.',
  UPDATE_LOCKED: '다른 업데이트가 진행 중이거나 중단된 기록이 있습니다. 기존 앱과 업데이트 백업을 확인해 주세요. 잠금은 자동 삭제하지 않습니다.',
  UPDATE_ROLLED_BACK: '교체를 마치지 못해 이전 앱으로 되돌렸습니다. 펫 자료는 수정하지 않았습니다.',
  ROLLBACK_FAILED: '앱 교체를 복구하지 못했습니다. 앱을 실행하지 말고 표시된 백업 폴더의 recovery.txt를 확인해 주세요.',
  STORE_FORMAT_UNSUPPORTED: '이 도구가 지원하지 않는 저장 형식입니다. 기존 자료를 그대로 두고 중단했습니다.',
  SIGNATURE_INVALID: '앱 파일 검증에 실패했습니다. 공식 Release에서 다시 받아 확인해 주세요.',
};
async function main() {
  const args = process.argv.slice(2);
  let mode = 'interactive', selected, yes = false;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--app' && !selected && args[i + 1] && !args[i + 1].startsWith('--')) selected = args[++i];
    else if (args[i] === '--check' && mode === 'interactive') mode = 'check';
    else if (args[i] === '--apply' && mode === 'interactive') mode = 'apply';
    else if (args[i] === '--yes' && !yes) yes = true;
    else throw new Error('USAGE');
  }
  if (yes && mode !== 'apply') throw new Error('USAGE');
  const options = { source: path.resolve(__dirname, '..', '..', '..', '..'), app: selected };
  const plan = planUpdate(options);
  console.log(`누비달 업데이트: ${plan.current.version} → ${plan.next.version}`);
  if (plan.upToDate) { console.log('이미 이 버전이 설치되어 있습니다. 앱과 자료를 변경하지 않았습니다.'); return; }
  console.log(`설치 위치: ${plan.current.app}`);
  console.log('펫·일정·설정과 이전 앱을 이 Mac에 백업한 뒤 앱만 교체합니다. 백업은 외부로 보내지 않습니다.');
  if (mode === 'check') { console.log('업데이트 전 검사 통과. 아직 백업하거나 교체하지 않았습니다.'); return; }
  if (!yes) {
    if (!process.stdin.isTTY) throw new Error('CONFIRM_REQUIRED');
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    try {
      const answer = (await rl.question('업데이트하려면 y를 입력하고 Return을 누르세요. 취소는 Return: ')).trim().toLowerCase();
      if (answer !== 'y') { console.log('취소했습니다. 앱과 자료는 그대로입니다.'); return; }
    } finally { rl.close(); }
  }
  const result = applyUpdate(options, message => console.log(message));
  console.log(result.updated ? `v${result.version} 업데이트 완료. 펫 자료와 설정을 유지했습니다.` : '이미 이 버전이 설치되어 있습니다.');
  if (result.backup) console.log(`이전 앱·자료 백업: ${result.backup}`);
  console.log('설치된 누비달을 열어 기존 펫과 이름·성장 단계를 확인해 주세요. 앱은 자동 실행하지 않습니다.');
}
main().catch(error => {
  const code = /^[A-Z_]+$/.test(error.message) ? error.message : 'UPDATE_FAILED';
  console.error(messages[code] || (code === 'USAGE' ? '사용법: 업데이트.command [--check | --apply --yes] [--app /절대경로/누비달.app]' : '업데이트를 중단했습니다. 기존 자료는 지우거나 초기화하지 않았습니다. INSTALL.md의 업데이트 안내를 확인해 주세요.'));
  if (error.backup) console.error(`확인할 백업 폴더: ${error.backup}`);
  process.exitCode = 1;
});
