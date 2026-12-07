import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

interface Identity { hash: string; name: string; note: string | null }
interface Choice { kind: 'adhoc' | 'certificate'; sign: string; name: string | null; source: string; missing: string | null }
interface Lib {
  defaultSigningIdentity: string;
  parseCodesigningIdentities(output: string | undefined): Identity[];
  chooseSigningIdentity(options?: { requested?: string; identities?: Identity[] }): Choice;
  describeSignature(choice: Choice): string;
  requirementKind(text: string | null): string;
  parseDesignatedRequirement(output: string | null): string | null;
  permissionNotice(input: { previousRequirement: string | null; requirement: string | null }): string;
}
// The helper is plain ESM used by the packaging scripts; load it from the repository, not dist.
const signingHelperUrl = pathToFileURL(path.resolve(__dirname, '../../scripts/lib/signing-identity.mjs')).href;
const load = () => import(signingHelperUrl) as Promise<Lib>;

const listing = `Policy: Code Signing
  Matching identities
  1) 060E390C2593999BBB0D1985A0E7F80CA7522861 "Jarvis Pet Local Signing"
  2) ABCDEF0123456789ABCDEF0123456789ABCDEF01 "Other Developer" (CSSMERR_TP_NOT_TRUSTED)
     2 identities found
`;

test('parses security find-identity output and keeps trust notes', async () => {
  const { parseCodesigningIdentities } = await load();
  assert.deepEqual(parseCodesigningIdentities(listing), [
    { hash: '060E390C2593999BBB0D1985A0E7F80CA7522861', name: 'Jarvis Pet Local Signing', note: null },
    { hash: 'ABCDEF0123456789ABCDEF0123456789ABCDEF01', name: 'Other Developer', note: 'CSSMERR_TP_NOT_TRUSTED' },
  ]);
  assert.deepEqual(parseCodesigningIdentities('     0 valid identities found\n'), []);
  assert.deepEqual(parseCodesigningIdentities(undefined), []);
});

test('chooses the local certificate by default, ad-hoc as a fallback, and names a missing request', async () => {
  const { chooseSigningIdentity, parseCodesigningIdentities, defaultSigningIdentity } = await load();
  const identities = parseCodesigningIdentities(listing);
  assert.equal(defaultSigningIdentity, 'Jarvis Pet Local Signing');
  const chosen = chooseSigningIdentity({ identities });
  assert.equal(chosen.kind, 'certificate'); assert.equal(chosen.sign, 'Jarvis Pet Local Signing'); assert.equal(chosen.source, 'default');
  const fallback = chooseSigningIdentity({ identities: [] });
  assert.deepEqual([fallback.kind, fallback.sign, fallback.source, fallback.missing], ['adhoc', '-', 'fallback', 'Jarvis Pet Local Signing']);
  const explicit = chooseSigningIdentity({ requested: 'adhoc', identities });
  assert.deepEqual([explicit.kind, explicit.sign, explicit.source], ['adhoc', '-', 'requested']);
  assert.throws(() => chooseSigningIdentity({ requested: 'Missing Name', identities }), /SIGNING_IDENTITY_NOT_FOUND/);
  // An identity the keychain lists with a trust problem is not usable.
  assert.throws(() => chooseSigningIdentity({ requested: 'Other Developer', identities }), /SIGNING_IDENTITY_NOT_FOUND/);
});

test('reads the designated requirement from both the implicit (ad-hoc) and explicit codesign forms', async () => {
  const { parseDesignatedRequirement } = await load();
  assert.equal(parseDesignatedRequirement('Executable=/x/Jarvis Pet\n# designated => cdhash H"54971f51a21e92afb6c0b3ae04647d72c143f4cc"\n'),
    'cdhash H"54971f51a21e92afb6c0b3ae04647d72c143f4cc"');
  assert.equal(parseDesignatedRequirement('designated => identifier "a.b" and certificate leaf = H"0a"  \n'), 'identifier "a.b" and certificate leaf = H"0a"');
  assert.equal(parseDesignatedRequirement('nothing here'), null);
  assert.equal(parseDesignatedRequirement(null), null);
});

test('signature and permission notices say whether Full Disk Access should survive a reinstall', async () => {
  const { describeSignature, chooseSigningIdentity, permissionNotice, requirementKind } = await load();
  const certificate = 'identifier "local.jarvispet.companion.0123456789abcdef01234567" and certificate leaf = H"060e390c2593999bbb0d1985a0e7f80ca7522861"';
  const adhoc = 'cdhash H"54971f51a21e92afb6c0b3ae04647d72c143f4cc"';
  assert.equal(requirementKind(certificate), 'certificate'); assert.equal(requirementKind(adhoc), 'cdhash'); assert.equal(requirementKind(null), 'none');
  assert.match(describeSignature(chooseSigningIdentity({ identities: [{ hash: 'A'.repeat(40), name: 'Jarvis Pet Local Signing', note: null }] })), /^SIGNATURE:certificate "Jarvis Pet Local Signing"/);
  assert.match(describeSignature(chooseSigningIdentity({ identities: [] })), /^SIGNATURE:ad-hoc verified; .*다시 켜야/);
  assert.match(describeSignature(chooseSigningIdentity({ requested: 'adhoc' })), /^SIGNATURE:ad-hoc verified \(requested\)/);
  assert.match(permissionNotice({ previousRequirement: null, requirement: certificate }), /^PERMISSION:첫 설치/);
  assert.match(permissionNotice({ previousRequirement: certificate, requirement: certificate }), /^PERMISSION:서명 요구사항이 이전 설치와 같습니다/);
  assert.match(permissionNotice({ previousRequirement: adhoc, requirement: certificate }), /^PERMISSION:서명 요구사항이 바뀌었습니다\(cdhash → certificate\)/);
  assert.match(permissionNotice({ previousRequirement: adhoc, requirement: 'cdhash H"ff"' }), /바뀌었습니다\(cdhash → cdhash\)/);
});
