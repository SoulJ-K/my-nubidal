import { execFileSync, spawnSync } from 'node:child_process';

/**
 * Local code-signing identity for the user's own Mac (D-082, 2026-10-21).
 *
 * macOS keeps one Full Disk Access row per bundle id and binds it to the app's
 * designated requirement. An ad-hoc signature's requirement is the build's own
 * cdhash, so every rebuild loses the permission. A trusted certificate makes the
 * requirement "identifier + certificate leaf", which survives rebuilds. The
 * certificate is created once in Keychain Access by the user; scripts never
 * create, import or trust certificates. None of this is release signing.
 */
export const defaultSigningIdentity = 'Jarvis Pet Local Signing';
const settingsPath = '시스템 설정 → 개인정보 보호 및 보안 → 전체 디스크 접근 권한';

/** Parse `security find-identity -v -p codesigning` output. Lines look like `  1) <40 hex> "Name"`. */
export function parseCodesigningIdentities(output) {
  const identities = [];
  for (const line of String(output ?? '').split('\n')) {
    const match = /^\s*\d+\)\s+([0-9A-F]{40})\s+"([^"]+)"\s*(?:\(([^)]*)\))?\s*$/.exec(line);
    if (match) identities.push({ hash: match[1], name: match[2], note: match[3] ?? null });
  }
  return identities;
}

/** Valid (trusted) code-signing identities in the user's keychains; [] when none or on error. */
export function listCodesigningIdentities() {
  try {
    return parseCodesigningIdentities(execFileSync('/usr/bin/security', ['find-identity', '-v', '-p', 'codesigning'],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 20_000 }));
  } catch { return []; }
}

/**
 * requested: undefined → the default certificate when present, otherwise ad-hoc with `source: 'fallback'`;
 * 'adhoc' → ad-hoc on purpose; any other string → that identity, which must exist.
 */
export function chooseSigningIdentity({ requested, identities = [] } = {}) {
  if (requested === 'adhoc') return { kind: 'adhoc', sign: '-', name: null, hash: null, source: 'requested', missing: null };
  const wanted = requested ?? defaultSigningIdentity;
  const found = identities.find(identity => identity.name === wanted && !identity.note);
  if (found) return { kind: 'certificate', sign: found.name, name: found.name, hash: found.hash, source: requested ? 'requested' : 'default', missing: null };
  if (requested) throw new Error(`SIGNING_IDENTITY_NOT_FOUND: 키체인에서 신뢰된 코드 서명 인증서 "${requested}"를 찾지 못했습니다.`);
  return { kind: 'adhoc', sign: '-', name: null, hash: null, source: 'fallback', missing: wanted };
}

export function describeSignature(choice) {
  if (choice.kind === 'certificate') {
    return `SIGNATURE:certificate "${choice.name}" verified; 요구사항은 식별값+인증서라 재빌드 뒤에도 전체 디스크 접근 권한이 유지됩니다. NOT Developer ID signed or notarized`;
  }
  if (choice.source === 'fallback') {
    return `SIGNATURE:ad-hoc verified; 키체인에 "${choice.missing}" 인증서가 없어 임시 서명했습니다. 재빌드마다 요구사항이 바뀌어 전체 디스크 접근 권한을 다시 켜야 합니다. NOT Developer ID signed or notarized`;
  }
  return 'SIGNATURE:ad-hoc verified (requested); NOT Developer ID signed or notarized';
}

/** `codesign -d -r -` prints an implicit (ad-hoc) requirement as `# designated => …` and an explicit one without `#`. */
export function parseDesignatedRequirement(output) {
  for (const line of String(output ?? '').split('\n')) {
    const match = /^#?\s*designated => (.+?)\s*$/.exec(line);
    if (match) return match[1];
  }
  return null;
}

/** The bundle's designated requirement text, or null when it cannot be read. */
export function designatedRequirement(bundle) {
  const result = spawnSync('/usr/bin/codesign', ['-d', '-r', '-', bundle], { encoding: 'utf8', timeout: 20_000 });
  if (result.error || result.status !== 0) return null;
  return parseDesignatedRequirement(`${result.stdout}\n${result.stderr}`);
}

export function requirementKind(text) {
  if (!text) return 'none';
  if (/certificate leaf/.test(text)) return 'certificate';
  if (/^cdhash /.test(text)) return 'cdhash';
  return 'other';
}

/** One line for the installer output: whether an enabled Full Disk Access switch should still apply. */
export function permissionNotice({ previousRequirement, requirement }) {
  if (!previousRequirement) {
    return `PERMISSION:첫 설치입니다. 휴지통 간식을 쓰려면 ${settingsPath}에서 Jarvis Pet을 한 번 켠 뒤 펫을 다시 열어 주세요.`;
  }
  if (requirement && previousRequirement === requirement) {
    return 'PERMISSION:서명 요구사항이 이전 설치와 같습니다. 켜 둔 전체 디스크 접근 권한이 그대로 적용될 것으로 기대합니다.';
  }
  return `PERMISSION:서명 요구사항이 바뀌었습니다(${requirementKind(previousRequirement)} → ${requirementKind(requirement)}). `
    + `${settingsPath}에서 Jarvis Pet을 끄고 다시 켜거나(− 뒤 + 추가) 펫을 정상 종료한 뒤 다시 열어야 휴지통 간식이 됩니다.`;
}
