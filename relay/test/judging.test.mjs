import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ADMIN, PS_AGENT, createRelay, report } from './harness.mjs';
import { RULES } from './rules.fixture.mjs';

const WIPED = { name: 'Logs', lines: ['FAILURE: History wiped at 10:00'] };
const NAMED = { name: 'Named Files', lines: ['FAILURE: Named file [zzcheat] -> C:\\Users\\x\\zzcheat.exe'] };
const ODD = { name: 'Other', lines: ['FAILURE: Something odd', 'WARNING: Also odd'] };
const withChecks = (...extra) => ({ checks: [...report().checks, ...extra] });
const hashOf = (letter) => letter.repeat(64);
const program = (name, hash, extra = {}) => ({ path: `C:\\Tools\\${name}`, at: 1795000000, src: 'prefetch', sig: 'unsigned', hash, ...extra });

async function reported(relay, key, issue = {}, body = {}, seconds = 90) {
  const { check, session } = await relay.started(key, issue, seconds);
  const sent = await relay.send(session, report(body));
  assert.equal(sent.status, 200, sent.text);
  const read = async () => (await relay.call('GET', `/v1/checks/${check.id}`, { key })).json;
  return { check, session, detail: await read(), read };
}

// ---------------------------------------------------------------- rules

test('only the admin secret can read or replace the rules', async () => {
  const relay = createRelay({ rules: null });
  const { key } = await relay.tenant();
  assert.equal((await relay.call('PUT', '/admin/rules', { key, body: RULES })).status, 401);
  assert.equal((await relay.call('GET', '/admin/rules', { key })).status, 401);
  assert.equal((await relay.call('PUT', '/admin/rules', { body: RULES })).status, 401);

  const saved = await relay.call('PUT', '/admin/rules', { key: ADMIN, body: RULES });
  assert.equal(saved.status, 200, saved.text);
  assert.equal(saved.json.version, 7);
  assert.deepEqual((await relay.call('GET', '/admin/rules', { key: ADMIN })).json, RULES);
});

test('rules that do not compile are refused and the old ones stay', async () => {
  const relay = createRelay();
  await relay.tenant();
  const bad = await relay.call('PUT', '/admin/rules', { key: ADMIN, body: { lines: [{ id: 'x', match: '(', grade: 'strong' }] } });
  assert.equal(bad.status, 400);
  assert.match(bad.json.error, /match/);
  assert.equal((await relay.call('GET', '/admin/rules', { key: ADMIN })).json.version, 7);
});

test('the script is served with the private word list, which is not in the public script', async () => {
  const relay = createRelay({ rules: { ...RULES, serve: { Keywords: ['zzcheat', "it's"], Limit: 3, Pattern: 'a|b' } } });
  const { key } = await relay.tenant();
  const check = await relay.issue(key);
  const got = await relay.download(check.code);
  assert.match(got.text, /\$global:BsmmRules = @\{ Keywords = @\('zzcheat', 'it''s'\); Limit = 3; Pattern = 'a\|b' \}\r\n/);
  assert.ok(got.text.indexOf('$global:BsmmRules') < got.text.indexOf('$script:Brand'), 'the rules come before the script');
});

test('a relay without rules serves the script unchanged and grades everything as a lead', async () => {
  const relay = createRelay({ rules: null });
  const { key } = await relay.tenant();
  const { detail } = await reported(relay, key, {}, withChecks(WIPED, NAMED));
  assert.equal(detail.verdict.tier, 'clear');
  const check = await relay.issue(key);
  assert.doesNotMatch((await relay.download(check.code)).text, /BsmmRules/);
});

// ---------------------------------------------------------------- the verdict

test('a report with nothing solid is clear, whatever the number of leads', async () => {
  const relay = createRelay();
  const { key } = await relay.tenant();
  const { detail } = await reported(relay, key, { roblox_id: '1001' }, withChecks(ODD));
  assert.deepEqual(detail.verdict, { score: 100, label: 'TRUSTED', tier: 'clear' });
  assert.equal(detail.judgement.counts.lead, 2);
  assert.equal(detail.failed, 0);
  assert.equal(detail.review, 2);
});

test('one strong finding asks questions and two different ones confirm', async () => {
  const relay = createRelay();
  const { key } = await relay.tenant();
  const one = await reported(relay, key, {}, withChecks(WIPED));
  assert.deepEqual(one.detail.verdict, { score: 50, label: 'SUSPICIOUS', tier: 'strong' });
  assert.equal(one.detail.judgement.evidence[0].ask, 'Why was the history cleared?');
  assert.equal(one.detail.checks.find((item) => item.name === 'Logs').lines[0].grade, 'strong');
  assert.equal(one.detail.failed, 1);

  const two = await reported(relay, key, {}, { ...withChecks(WIPED, NAMED), pc: hashOf('b') });
  assert.deepEqual(two.detail.verdict, { score: 10, label: 'HIGH RISK', tier: 'confirmed' });
});

test('a check without administrator rights reads as incomplete', async () => {
  const relay = createRelay();
  const { key } = await relay.tenant();
  const { detail } = await reported(relay, key, {}, { admin: false });
  assert.deepEqual(detail.verdict, { score: 80, label: 'REVIEW', tier: 'incomplete' });
});

test('a report that cannot be the real scan is strong evidence on its own', async () => {
  const relay = createRelay();
  const { key } = await relay.tenant();
  const { detail } = await reported(relay, key, {}, {}, 5);
  assert.equal(detail.verdict.tier, 'strong');
  assert.equal(detail.flags.find((flag) => flag.code === 'fast_scan').grade, 'strong');
});

test('the list shows the new verdict', async () => {
  const relay = createRelay();
  const { key } = await relay.tenant();
  const { check } = await reported(relay, key, {}, withChecks(WIPED));
  const listed = (await relay.call('GET', '/v1/checks', { key })).json.checks.find((item) => item.id === check.id);
  assert.deepEqual(listed.verdict, { score: 50, label: 'SUSPICIOUS', tier: 'strong' });
});

test('the Discord message leads with the verdict and the evidence behind it', async () => {
  const relay = createRelay();
  const { key } = await relay.tenant();
  await reported(relay, key, { player: 'Tester' }, withChecks(WIPED, ODD));
  const [summary, evidence] = relay.discord.at(-1).payload.embeds;
  assert.match(summary.title, /^STRONG EVIDENCE . Tester$/);
  assert.match(summary.footer.text, /1 strong, 2 leads/);
  assert.equal(evidence.title, 'Evidence');
  assert.match(evidence.description, /STRONG {2}Logs: History wiped at 10:00/);
  assert.match(evidence.description, /Ask: Why was the history cleared\?/);
});

// ---------------------------------------------------------------- re-grading

test('stored reports are graded again when the rules change', async () => {
  const relay = createRelay({ rules: null });
  const { key } = await relay.tenant();
  const first = await reported(relay, key, {}, withChecks(WIPED));
  const second = await reported(relay, key, {}, { ...withChecks(ODD), pc: hashOf('b') });
  assert.equal(first.detail.verdict.tier, 'clear');

  await relay.call('PUT', '/admin/rules', { key: ADMIN, body: RULES });
  assert.equal((await relay.call('POST', '/admin/regrade', { key, body: {} })).status, 401);
  const page = await relay.call('POST', '/admin/regrade', { key: ADMIN, body: { limit: 1 } });
  assert.deepEqual({ done: page.json.done, changed: page.json.changed }, { done: 1, changed: 1 });
  const rest = await relay.call('POST', '/admin/regrade', { key: ADMIN, body: { after: page.json.next } });
  assert.deepEqual(rest.json, { done: 1, changed: 0, next: null });

  const listed = (await relay.call('GET', '/v1/checks', { key })).json.checks;
  assert.equal(listed.find((item) => item.id === first.check.id).verdict.tier, 'strong');
  assert.equal(listed.find((item) => item.id === second.check.id).verdict.tier, 'clear');
});

// ---------------------------------------------------------------- staff marks

test('staff can mark a file as a cheat or as safe, and every report follows', async () => {
  const relay = createRelay();
  const { key } = await relay.tenant();
  const hash = hashOf('c');
  const before = await reported(relay, key, {}, { programs: [program('renamed.exe', hash)] });
  assert.equal(before.detail.verdict.tier, 'clear');

  const marked = await relay.call('PUT', '/v1/marks', { key, body: { kind: 'hash', value: hash, verdict: 'cheat', by: 'Mod', note: 'seen in a clip' } });
  assert.equal(marked.status, 200, marked.text);
  const marks = (await relay.call('GET', '/v1/marks', { key })).json.marks;
  assert.deepEqual(marks.map(({ kind, value, verdict, by, note }) => ({ kind, value, verdict, by, note })), [{ kind: 'hash', value: hash, verdict: 'cheat', by: 'Mod', note: 'seen in a clip' }]);

  const reread = await before.read();
  assert.equal(reread.verdict.tier, 'confirmed', 'an earlier report follows the mark when it is opened');
  const listed = (await relay.call('GET', '/v1/checks', { key })).json.checks.find((item) => item.id === before.check.id);
  assert.equal(listed.verdict.tier, 'confirmed', 'and the list follows too');

  const later = await reported(relay, key, {}, { programs: [program('other-name.exe', hash)], pc: hashOf('b') });
  assert.equal(later.detail.verdict.tier, 'confirmed');
  assert.match(later.detail.judgement.evidence[0].text, /other-name\.exe/);

  assert.equal((await relay.call('DELETE', '/v1/marks', { key, body: { kind: 'hash', value: hash } })).status, 200);
  assert.equal((await before.read()).verdict.tier, 'clear');
});

test('marks are checked and belong to one league', async () => {
  const relay = createRelay();
  const { key } = await relay.tenant();
  const other = await relay.tenant('Other league');
  const put = (body, as = key) => relay.call('PUT', '/v1/marks', { key: as, body });
  assert.equal((await put({ kind: 'hash', value: 'nope', verdict: 'cheat' })).status, 400);
  assert.equal((await put({ kind: 'name', value: 'a.exe', verdict: 'maybe' })).status, 400);
  assert.equal((await put({ kind: 'colour', value: 'red', verdict: 'cheat' })).status, 400);
  assert.equal((await relay.call('PUT', '/v1/marks', { body: { kind: 'name', value: 'a.exe', verdict: 'safe' } })).status, 401);
  assert.equal((await put({ kind: 'name', value: 'Helper Tool.EXE', verdict: 'safe' })).status, 200);
  assert.equal((await relay.call('GET', '/v1/marks', { key })).json.marks[0].value, 'helper tool.exe');
  assert.deepEqual((await relay.call('GET', '/v1/marks', { key: other.key })).json.marks, []);
});

test('marking a cheat also teaches what it was built from, so a new build is recognised', async () => {
  const relay = createRelay();
  const { key } = await relay.tenant();
  const first = hashOf('c');
  const files = [{ path: 'C:\\Tools\\tool.exe', hash: first, pdb: 'zzproject', thumb: 'AB12CD34', orig: 'zz.exe', imports: hashOf('1'), import_count: 60, size: 4096, signer: 'Somebody', chain: 'local' }];
  const seen = await reported(relay, key, {}, { programs: [program('tool.exe', first)], files });
  assert.deepEqual(seen.detail.files[0], { path: 'C:\\Tools\\tool.exe', name: 'tool.exe', hash: first, pdb: 'zzproject', thumb: 'ab12cd34', orig: 'zz.exe', imports: hashOf('1'), import_count: 60, size: 4096, built: null, signer: 'Somebody', company: '', chain: 'local' });

  const marked = await relay.call('PUT', '/v1/marks', { key, body: { kind: 'hash', value: first, verdict: 'cheat', check_id: seen.check.id } });
  assert.equal(marked.json.added, 5, 'the file, its project, its certificate, its imports and its built-in name');

  const rebuilt = [{ path: 'C:\\Tools\\fresh.exe', hash: hashOf('d'), pdb: 'ZZPROJECT', thumb: '', orig: '', imports: '', import_count: 0 }];
  const later = await reported(relay, key, {}, { programs: [program('fresh.exe', hashOf('d'))], files: rebuilt, pc: hashOf('b') });
  assert.equal(later.detail.verdict.tier, 'strong');
  assert.equal(later.detail.judgement.evidence[0].rule, 'mark:family');

  await relay.call('DELETE', '/v1/marks', { key, body: { kind: 'hash', value: first } });
  assert.deepEqual((await relay.call('GET', '/v1/marks', { key })).json.marks, [], 'removing the mark removes what it taught');
});

test('a program with only a handful of imports does not teach an import fingerprint', async () => {
  const relay = createRelay();
  const { key } = await relay.tenant();
  const hash = hashOf('c');
  const files = [{ path: 'C:\\Tools\\tiny.exe', hash, imports: hashOf('1'), import_count: 3 }];
  const seen = await reported(relay, key, {}, { programs: [program('tiny.exe', hash)], files });
  const marked = await relay.call('PUT', '/v1/marks', { key, body: { kind: 'hash', value: hash, verdict: 'cheat', check_id: seen.check.id } });
  assert.equal(marked.json.added, 1);
});

// ---------------------------------------------------------------- outcomes and league memory

test('staff record how a check ended, and the relay measures which findings hold up', async () => {
  const relay = createRelay();
  const { key } = await relay.tenant();
  const banned = await reported(relay, key, {}, withChecks(WIPED, NAMED));
  const cleared = await reported(relay, key, {}, { ...withChecks(WIPED), pc: hashOf('b') });
  await reported(relay, key, {}, { ...withChecks(WIPED), pc: hashOf('d') });

  const set = (id, body) => relay.call('PUT', `/v1/checks/${id}/outcome`, { key, body });
  assert.equal((await set(banned.check.id, { outcome: 'forgiven' })).status, 400);
  assert.equal((await set('BSMM-22222222', { outcome: 'banned' })).status, 404);
  assert.equal((await set(banned.check.id, { outcome: 'banned', by: 'Mod', note: 'admitted it' })).status, 200);
  assert.equal((await set(cleared.check.id, { outcome: 'cleared', by: 'Mod' })).status, 200);

  const detail = await banned.read();
  assert.equal(detail.outcome.value, 'banned');
  assert.equal(detail.outcome.by, 'Mod');
  assert.equal(detail.outcome.note, 'admitted it');
  const listed = (await relay.call('GET', '/v1/checks', { key })).json.checks.find((item) => item.id === banned.check.id);
  assert.equal(listed.outcome, 'banned');

  const stats = (await relay.call('GET', '/v1/stats', { key })).json;
  assert.deepEqual(stats.outcomes, { banned: 1, cleared: 1, open: 1 });
  assert.deepEqual(stats.rules.find((item) => item.rule === 'wiped'), { rule: 'wiped', reports: 3, banned: 1, cleared: 1 });
  assert.deepEqual(stats.rules.find((item) => item.rule === 'named-file:zzcheat'), { rule: 'named-file:zzcheat', reports: 1, banned: 1, cleared: 0 });

  assert.equal((await set(banned.check.id, { outcome: null })).status, 200);
  assert.equal((await banned.read()).outcome, null);
});

test('each unknown program shows how many other checked PCs have it and how those checks ended', async () => {
  const relay = createRelay();
  const { key } = await relay.tenant();
  const hash = hashOf('c');
  const a = await reported(relay, key, {}, { programs: [program('tool.exe', hash)], pc: hashOf('1') });
  const b = await reported(relay, key, {}, { ...withChecks(WIPED), programs: [program('tool.exe', hash)], pc: hashOf('2') });
  await relay.call('PUT', `/v1/checks/${a.check.id}/outcome`, { key, body: { outcome: 'cleared' } });
  await relay.call('PUT', `/v1/checks/${b.check.id}/outcome`, { key, body: { outcome: 'banned' } });
  await relay.call('PUT', '/v1/marks', { key, body: { kind: 'hash', value: hashOf('e'), verdict: 'safe' } });

  const mine = await reported(relay, key, {}, { programs: [program('tool.exe', hash), program('known.exe', hashOf('e')), program('alone.exe', hashOf('f'))], pc: hashOf('3') });
  assert.deepEqual(mine.detail.league[hash], { pcs: 2, solid: 1, banned: 1, cleared: 1 });
  assert.deepEqual(mine.detail.league[hashOf('f')], { pcs: 0, solid: 0, banned: 0, cleared: 0 });
  assert.deepEqual(mine.detail.marks, [{ kind: 'hash', value: hashOf('e'), verdict: 'safe' }]);
});

test('a PC counts as flagged for what its scan found or how its check ended, not for the number of failed checks', async () => {
  const relay = createRelay();
  const { key } = await relay.tenant();
  const hash = hashOf('c');
  const shared = { programs: [program('tool.exe', hash)] };
  for (const pc of ['1', '2', '3']) await reported(relay, key, {}, { ...withChecks(WIPED), ...shared, pc: hashOf(pc) });
  for (const pc of ['4', '5', '6', '7', '8', '9']) await reported(relay, key, {}, { ...withChecks(ODD), pc: hashOf(pc) });
  const noisy = await reported(relay, key, {}, { ...withChecks(ODD), ...shared, pc: hashOf('a') });
  assert.equal(noisy.detail.flags.find((flag) => flag.code === 'shared_program')?.level, 'FAIL');
});

// ---------------------------------------------------------------- program patterns

test('a program that keeps starting together with Roblox is pointed out', async () => {
  const relay = createRelay();
  const { key } = await relay.tenant();
  const day = 86_400;
  const starts = [0, day, 2 * day, 3 * day].map((offset) => 1795000000 + offset);
  const programs = [
    ...starts.map((at) => ({ path: 'C:\\Program Files\\Roblox\\RobloxPlayerBeta.exe', at, src: 'prefetch', sig: 'signed' })),
    ...starts.slice(0, 3).map((at) => program('helper.exe', hashOf('c'), { at: at + 90 })),
    ...starts.map((at) => program('daily.exe', hashOf('d'), { at: at + 4 * 3600 })),
    ...starts.map((at) => ({ path: 'C:\\Program Files\\Chat\\chat.exe', at: at + 30, src: 'prefetch', sig: 'signed' })),
  ];
  const { detail } = await reported(relay, key, {}, { programs, clock: 1795000000 + 4 * day });
  const flag = detail.flags.find((item) => item.code === 'roblox_companion');
  assert.ok(flag, 'the companion is flagged');
  assert.equal(flag.level, 'WARN');
  assert.match(flag.text, /helper\.exe \(3 of 3 starts\)/);
  assert.doesNotMatch(flag.text, /daily\.exe|chat\.exe/);
});

test('the live monitor keeps a strong alert after it scrolls out of the newest alerts', async () => {
  const relay = createRelay();
  const { key } = await relay.tenant();
  const { check, session } = await relay.started(key, { mode: 'monitor' });
  const update = (seq, recent, counts) => relay.send(session, { ...report(), state: 'RUNNING', elapsed: seq * 30, counts, recent }, { path: '/v1/live', seq });
  await update(1, ['[10:00:01] [FAIL] Mouse input no device produced (41 moves)'], { fail: 1, warn: 0, info: 0 });
  const sent = await update(2, ['[10:00:31] [INFO] Still running'], { fail: 1, warn: 0, info: 1 });
  assert.equal(sent.status, 200, sent.text);
  const detail = (await relay.call('GET', `/v1/checks/${check.id}`, { key })).json;
  assert.equal(detail.verdict.tier, 'strong');
  assert.match(relay.discord.at(-1).payload.embeds[0].title, /^Live monitor RUNNING . STRONG EVIDENCE/);
});

test('PowerShell is still the only thing that gets the script', async () => {
  const relay = createRelay();
  const { key } = await relay.tenant();
  const check = await relay.issue(key);
  const browser = await relay.call('GET', `/c/${check.code}`, { headers: { 'user-agent': 'Mozilla/5.0 Chrome' } });
  assert.doesNotMatch(browser.text, /BsmmRules|zzcheat/);
  assert.match((await relay.call('GET', `/c/${check.code}`, { headers: { 'user-agent': PS_AGENT } })).text, /BsmmRules/);
});
