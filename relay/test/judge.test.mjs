import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compileRules, judge } from '../judge.js';
import { RULES, check, view } from './rules.fixture.mjs';

const rules = compileRules(RULES);
const judged = (overrides, marks = []) => {
  const subject = view(overrides);
  return { subject, result: judge(subject, rules, marks) };
};
const grades = (subject) => subject.checks.flatMap((item) => item.lines.map((line) => line.grade ?? null));

test('a finding no rule knows is a lead, and leads alone decide nothing', () => {
  const { subject, result } = judged({ checks: [check('Other', 'Something odd -> C:\\x\\y.exe', { level: 'WARN', text: 'Also odd' })] });
  assert.deepEqual(grades(subject), ['lead', 'lead']);
  assert.equal(result.tier, 'clear');
  assert.deepEqual(result.counts, { confirmed: 0, strong: 0, lead: 2, unrelated: 0, noise: 0 });
});

test('passing and informational lines are not graded', () => {
  const { subject } = judged({ checks: [check('Other', { level: 'PASS', text: 'fine' }, { level: 'INFO', text: 'read 4 files' })] });
  assert.deepEqual(grades(subject), [null, null]);
});

test('one confirmed finding decides the verdict and leads the evidence', () => {
  const { result } = judged({ checks: [check('Other', 'Something odd'), check('Code', 'Running program contains executor code (5 functions) -> C:\\a\\b.exe')] });
  assert.equal(result.tier, 'confirmed');
  assert.equal(result.evidence[0].rule, 'code-ran');
  assert.equal(result.evidence[0].grade, 'confirmed');
  assert.equal(result.evidence[0].ask, 'What is this program?');
  assert.equal(result.evidence[0].means, 'A program holding executor code was running.');
  assert.equal(result.evidence[0].check, 'Code');
});

test('one strong finding asks questions, a second of the same kind adds nothing', () => {
  const one = judged({ checks: [check('Logs', 'History wiped at 10:00')] });
  assert.equal(one.result.tier, 'strong');
  const same = judged({ checks: [check('Logs', 'History wiped at 10:00', 'History wiped at 11:00')] });
  assert.equal(same.result.tier, 'strong');
  assert.equal(same.result.evidence.length, 1);
  assert.equal(same.result.evidence[0].count, 2);
});

test('two strong findings of different kinds confirm', () => {
  const { result } = judged({ checks: [check('Logs', 'History wiped at 10:00'), check('Named Files', 'Named file [zzcheat] -> C:\\Users\\x\\zzcheat.exe')] });
  assert.equal(result.tier, 'confirmed');
  assert.deepEqual(result.evidence.map((item) => item.grade), ['strong', 'strong']);
});

test('a named cheat seen in two independent launch records confirms that it ran', () => {
  const once = judged({ checks: [check('Launch History', 'Ran [zzcheat] -> C:\\t\\zzcheat.exe')] });
  assert.equal(once.result.tier, 'strong');
  const twice = judged({ checks: [check('Launch History', 'Ran [zzcheat] -> C:\\t\\zzcheat.exe'), check('Usage History', 'Used [zzcheat] -> C:\\t\\zzcheat.exe')] });
  assert.equal(twice.result.tier, 'confirmed');
});

test('a word that is only suspicious is one kind of evidence wherever it turns up', () => {
  const vague = compileRules({ ...RULES, words: { ...RULES.words, hackloader: 'strong' }, wordGroups: { hackloader: 'vague' }, solo: ['vague'] });
  const lines = [check('Launch History', 'Ran [hackloader] -> C:\\t\\hackloader.exe'), check('Usage History', 'Used [hackloader] -> C:\\t\\hackloader.exe'), check('Named Files', 'Named file [hackloader] -> C:\\t\\hackloader.exe')];
  const alone = view({ checks: lines });
  assert.equal(judge(alone, vague).tier, 'strong', 'three records of a vague name do not confirm anything');
  const backed = view({ checks: [...lines, check('Logs', 'History wiped at 10:00')] });
  assert.equal(judge(backed, vague).tier, 'strong', 'and a vague name never helps other evidence to confirm');
  const solid = view({ checks: [...lines, check('Logs', 'History wiped at 10:00'), check('Named Files', 'Named file [zzcheat] -> C:\\g\\zzcheat.exe')] });
  assert.equal(judge(solid, vague).tier, 'confirmed');
  assert.throws(() => compileRules({ wordGroups: { a: 7 } }), /wordGroups/);
  assert.throws(() => compileRules({ solo: 'vague' }), /solo/);
});

test('a rule can be limited to findings the script itself failed', () => {
  const limited = compileRules({ lines: [{ id: 'bare', match: 'tool\\.exe', grade: 'strong', level: 'FAIL' }] });
  const subject = view({ checks: [check('Any', 'Ran -> C:\\t\\tool.exe', { level: 'WARN', text: 'Old trace -> C:\\t\\tool.exe' })] });
  judge(subject, limited);
  assert.deepEqual(grades(subject), ['strong', 'lead']);
  assert.throws(() => compileRules({ lines: [{ id: 'x', match: 'a', grade: 'lead', level: 'LOUD' }] }), /level/);
});

test('a cheat name only counts as a whole word', () => {
  const lines = [
    'Named file [zzcheat] -> C:\\g\\zzcheat-v2.exe',
    'Named file [zzcheat] -> C:\\g\\ZzcheatUI.exe',
    'Named file [zzcheat] -> C:\\g\\zzcheaters guide.pdf',
    'Named file [zzcheat] -> C:\\g\\ZZCHEATERS.EXE',
    'Named file [zz engine] -> C:\\g\\ZZ Engine 7.5\\run.exe',
    'Named file [zz engine] -> C:\\g\\zzengine.exe',
  ];
  const { subject } = judged({ checks: [check('Named Files', ...lines)] });
  assert.deepEqual(grades(subject), ['strong', 'strong', 'lead', 'lead', 'strong', 'strong']);
});

test('a named cheat in a finding the script only warned about stays a lead', () => {
  const { subject, result } = judged({ checks: [check('Named Files', { level: 'WARN', text: 'Named file with no date [zzcheat] -> C:\\g\\zzcheat.exe' })] });
  assert.deepEqual(grades(subject), ['lead']);
  assert.equal(result.tier, 'clear');
  assert.deepEqual(result.fired, ['named-file:zzcheat'], 'it still counts towards how often the word holds up');
});

test('an everyday word and a word nobody listed stay leads', () => {
  const { subject, result } = judged({ checks: [check('Named Files', 'Named file [loader] -> C:\\g\\loader.exe', 'Named file [whatever] -> C:\\g\\whatever.exe')] });
  assert.deepEqual(grades(subject), ['lead', 'lead']);
  assert.equal(result.tier, 'clear');
});

test('known false alarms are set aside and counted separately', () => {
  const { subject, result } = judged({ checks: [check('Named Files', 'Named file [zzcheat] -> C:\\Users\\x\\FriendlyApp\\zzcheat.exe')] });
  assert.deepEqual(grades(subject), ['noise']);
  assert.equal(result.tier, 'clear');
  assert.equal(result.counts.noise, 1);
  assert.equal(result.evidence.length, 0);
});

test('findings about other games are kept apart from the verdict', () => {
  const { subject, result } = judged({ checks: [check('Signatures', 'Signed program next to an unsigned DLL -> D:\\PirateGames\\Game\\version.dll')] });
  assert.deepEqual(grades(subject), ['unrelated']);
  assert.equal(result.tier, 'clear');
  assert.equal(result.counts.unrelated, 1);
});

test('relay flags are graded by their code', () => {
  const { subject, result } = judged({ flags: [
    { level: 'FAIL', code: 'fast_scan', text: 'too fast' },
    { level: 'WARN', code: 'match_programs', text: 'programs' },
    { level: 'WARN', code: 'brand_new_flag', text: 'new' },
  ] });
  assert.deepEqual(subject.flags.map((flag) => flag.grade), ['strong', 'lead', 'lead']);
  assert.equal(result.tier, 'strong');
  assert.equal(result.evidence[0].ask, 'Run the check again.');
});

test('a flag raised as a warning is never more than a lead', () => {
  const { subject, result } = judged({ flags: [{ level: 'WARN', code: 'fast_scan', text: 'nearly too fast' }] });
  assert.equal(subject.flags[0].grade, 'lead');
  assert.equal(result.tier, 'clear');
});

test('what the scan itself found is counted apart from relay flags', () => {
  const live = { state: 'ENDED', elapsed: 60, counts: { fail: 2, warn: 0, info: 0 }, alerts: [{ at: '10:00:01', level: 'FAIL', text: 'Mouse input no device produced (41 moves)' }], log: [{ at: '10:00:01', level: 'FAIL', text: 'Mouse input no device produced (41 moves)' }, { at: '10:00:09', level: 'FAIL', text: 'Mouse input no device produced (12 moves)' }] };
  const { result } = judged({ live, checks: [check('Logs', 'History wiped at 10:00', 'Something odd')], flags: [{ level: 'FAIL', code: 'fast_scan', text: 'too fast' }] });
  assert.equal(result.solid, 3, 'one finding and two live alerts, the alerts counted once');
  assert.equal(result.counts.strong, 4);
});

test('a check without administrator rights is incomplete, unless something solid was found anyway', () => {
  assert.equal(judged({ admin: false }).result.tier, 'incomplete');
  assert.equal(judged({ admin: false, checks: [check('Logs', 'History wiped at 10:00')] }).result.tier, 'strong');
});

test('live monitor alerts are graded like findings', () => {
  const live = { state: 'RUNNING', elapsed: 60, counts: { fail: 1, warn: 0, info: 0 }, alerts: [{ at: '10:00:01', level: 'FAIL', text: 'Mouse input no device produced (41 moves)' }, { at: '10:00:02', level: 'INFO', text: 'started' }], log: [] };
  const { subject, result } = judged({ live });
  assert.equal(subject.live.alerts[0].grade, 'strong');
  assert.equal(subject.live.alerts[1].grade, undefined);
  assert.equal(result.tier, 'strong');
  assert.equal(result.evidence[0].check, 'Live monitor');
});

test('a file staff marked as safe stops raising findings, one marked as a cheat is strong', () => {
  const lines = ['Named file [zzcheat] -> C:\\g\\zzcheat.exe', 'Odd file -> C:\\g\\Helper Tool.exe'];
  const safe = judged({ checks: [check('Named Files', ...lines)] }, [{ kind: 'name', value: 'zzcheat.exe', verdict: 'safe' }]);
  assert.deepEqual(grades(safe.subject), ['noise', 'lead']);
  const cheat = judged({ checks: [check('Named Files', ...lines)] }, [{ kind: 'name', value: 'helper tool.exe', verdict: 'cheat' }]);
  assert.deepEqual(grades(cheat.subject), ['strong', 'strong']);
  assert.equal(cheat.result.tier, 'confirmed', 'a marked file and a named cheat are two different kinds of evidence');
});

test('a program staff marked as a cheat confirms when the PC ran it', () => {
  const hash = 'c'.repeat(64);
  const runs = [{ path: 'C:\\t\\renamed.exe', name: 'renamed.exe', at: 1, src: 'prefetch', sig: 'unsigned', hash }];
  const { result } = judged({ programs: { runs, matches: [] } }, [{ kind: 'hash', value: hash, verdict: 'cheat' }]);
  assert.equal(result.tier, 'confirmed');
  assert.equal(result.evidence[0].rule, 'mark:hash');
  assert.match(result.evidence[0].text, /renamed\.exe/);
});

test('a new build of a marked cheat is recognised by what it was built from', () => {
  const files = [
    { path: 'C:\\t\\fresh.exe', hash: 'd'.repeat(64), pdb: 'zzproject', thumb: '', imports: '', orig: '' },
    { path: 'C:\\t\\other.exe', hash: 'e'.repeat(64), pdb: '', thumb: 'AB12', imports: '', orig: '' },
    { path: 'C:\\t\\clean.exe', hash: 'f'.repeat(64), pdb: 'cleanproject', thumb: 'CD34', imports: 'ffff', orig: '' },
  ];
  const marks = [{ kind: 'pdb', value: 'zzproject', verdict: 'cheat' }, { kind: 'signer', value: 'ab12', verdict: 'cheat' }];
  const { result } = judged({ files }, marks);
  assert.equal(result.tier, 'strong', 'both are the same kind of evidence');
  assert.deepEqual(result.evidence.map((item) => item.rule), ['mark:family']);
  assert.equal(result.evidence[0].count, 2);
});

test('a hash marked safe is never held against the player by a family match', () => {
  const hash = 'd'.repeat(64);
  const files = [{ path: 'C:\\t\\fresh.exe', hash, pdb: 'zzproject', thumb: '', imports: '', orig: '' }];
  const { result } = judged({ files }, [{ kind: 'pdb', value: 'zzproject', verdict: 'cheat' }, { kind: 'hash', value: hash, verdict: 'safe' }]);
  assert.equal(result.tier, 'clear');
});

test('the judgement lists every rule that fired and which rules it used', () => {
  const { result } = judged({ checks: [check('Logs', 'History wiped at 10:00'), check('Other', 'Something odd')], flags: [{ level: 'FAIL', code: 'fast_scan', text: 'too fast' }] });
  assert.deepEqual(result.fired, ['flag:fast_scan', 'wiped']);
  assert.equal(result.rules, 7);
});

test('evidence is ordered by grade and keeps the strongest few', () => {
  const lines = Array.from({ length: 12 }, (_, index) => ({ level: 'WARN', text: `Unknown thing ${index}` }));
  const { result } = judged({ checks: [check('Other', ...lines), check('Logs', 'History wiped at 10:00'), check('Code', 'Running program contains executor code -> x')] });
  assert.deepEqual(result.evidence.slice(0, 2).map((item) => item.grade), ['confirmed', 'strong']);
  assert.ok(result.evidence.length <= 8);
});

test('without any rules every finding is a lead', () => {
  const subject = view({ checks: [check('Code', 'Running program contains executor code -> x')] });
  const result = judge(subject, compileRules(null));
  assert.equal(result.tier, 'clear');
  assert.equal(result.rules, 0);
});

test('badly formed rules are refused', () => {
  assert.throws(() => compileRules({ lines: [{ id: 'x', match: '(', grade: 'strong' }] }), /match/);
  assert.throws(() => compileRules({ lines: [{ id: 'x', match: 'a', grade: 'certain' }] }), /grade/);
  assert.throws(() => compileRules({ words: { a: 'confirmed' } }), /words/);
  assert.throws(() => compileRules({ noise: ['('] }), /noise/);
  assert.throws(() => compileRules({ lines: [{ match: 'a', grade: 'lead' }] }), /id/);
});
