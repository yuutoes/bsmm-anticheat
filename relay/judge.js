// Turns what a scan found into a judgement. Findings are graded by rules the league uploads to the
// relay; nothing here names a program, so this file says how evidence is weighed and not what is matched.
//
//   confirmed   no innocent explanation
//   strong      a rare innocent explanation: one asks questions, two of different kinds confirm
//   lead        common on clean PCs, never decides anything
//   unrelated   real, but not about this game
//   noise       a known false alarm

const ORDER = ['confirmed', 'strong', 'lead', 'unrelated', 'noise'];
const WORD_GRADES = ['strong', 'lead', 'unrelated', 'noise'];
const FAMILY = { pdb: 'pdb', signer: 'thumb', imports: 'imports', origname: 'orig' };
const MAX_EVIDENCE = 8;
const LIVE_CHECK = 'Live monitor';

const stronger = (a, b) => (ORDER.indexOf(a) <= ORDER.indexOf(b) ? a : b);
const short = (value, max) => (typeof value === 'string' ? value.slice(0, max) : '');
const escape = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// Checks a rule document and compiles its patterns. Throws with the name of the part that is wrong.
export function compileRules(doc) {
  const source = doc && typeof doc === 'object' ? doc : {};
  const pattern = (value, where) => {
    try { return new RegExp(String(value), 'i'); } catch { throw new Error(`${where}: not a valid pattern`); }
  };
  const detail = (item) => ({ group: short(item.group, 40) || null, means: short(item.means, 300), ask: short(item.ask, 300), title: short(item.title, 120) });

  const words = new Map();
  for (const [word, grade] of Object.entries(source.words || {})) {
    if (!WORD_GRADES.includes(grade)) throw new Error(`words: ${word} needs one of ${WORD_GRADES.join(', ')}`);
    words.set(word.toLowerCase(), grade);
  }
  // A word that is suspicious rather than unmistakable gets one group, so however many places it shows
  // up in, it stays a single kind of evidence.
  const wordGroups = new Map();
  for (const [word, group] of Object.entries(source.wordGroups || {})) {
    if (typeof group !== 'string' || !group) throw new Error(`wordGroups: ${word} needs a group name`);
    wordGroups.set(word.toLowerCase(), short(group, 40));
  }
  if (source.solo !== undefined && !Array.isArray(source.solo)) throw new Error('solo: must be a list of group names');
  const lines = (source.lines || []).map((item, index) => {
    if (!item || !short(item.id, 60)) throw new Error(`lines[${index}]: id is required`);
    if (item.grade !== 'word' && !ORDER.includes(item.grade)) throw new Error(`lines[${index}]: grade is not one this relay knows`);
    if (item.level !== undefined && item.level !== 'FAIL' && item.level !== 'WARN') throw new Error(`lines[${index}]: level must be FAIL or WARN`);
    return { id: short(item.id, 60), re: pattern(item.match, `lines[${index}] match`), grade: item.grade, level: item.level || null, ...detail(item) };
  });
  const flags = {};
  for (const [code, item] of Object.entries(source.flags || {})) {
    if (!item || !ORDER.includes(item.grade)) throw new Error(`flags: ${code} grade is not one this relay knows`);
    flags[code] = { id: `flag:${code}`, grade: item.grade, ...detail(item) };
  }
  return {
    version: Number.isInteger(source.version) ? source.version : 0,
    words,
    wordGroups,
    // Groups whose evidence asks questions but never adds up with other evidence to confirm.
    solo: new Set((source.solo || []).map(String)),
    lines,
    flags,
    noise: (source.noise || []).map((value, index) => pattern(value, `noise[${index}]`)),
    unrelated: (source.unrelated || []).map((value, index) => pattern(value, `unrelated[${index}]`)),
    serve: source.serve && typeof source.serve === 'object' ? source.serve : {},
  };
}

// "xeno" is a word in "xeno-v2.exe" and "XenoUI.exe", but not in "xenoverse.exe".
function wholeWord(text, word) {
  const body = text.replace(/\[[^\]]*\]/g, ' ');
  const finder = new RegExp(word.split(/\s+/).map(escape).join('[\\s._-]*'), 'gi');
  for (const match of body.matchAll(finder)) {
    const before = body[match.index - 1] || '';
    const after = body[match.index + match[0].length] || '';
    const starts = !/[a-z]/i.test(before) || (/[a-z]/.test(before) && /[A-Z]/.test(match[0][0]));
    const ends = !/[a-z]/i.test(after) || (/[A-Z]/.test(after) && /[a-z]/.test(match[0].at(-1)));
    if (starts && ends) return true;
  }
  return false;
}

// File names a finding talks about: the last part of each path, and anything in quotes.
function fileNames(text) {
  const found = new Set();
  for (const match of text.matchAll(/[^\\/'"<>|]+\.[a-z0-9]{2,5}(?=$|[\s'")\],;])/gi)) {
    found.add(match[0].trim().replace(/-[0-9a-f]{8}\.pf$/i, '').toLowerCase());
  }
  return found;
}

function gradeLine(rules, marks, checkName, { text, level }) {
  const subject = `${checkName} | ${text}`;
  if (rules.noise.some((re) => re.test(subject))) return { grade: 'noise' };
  const names = marks.name.size ? fileNames(text) : [];
  for (const name of names) if (marks.name.get(name) === 'safe') return { grade: 'noise' };

  let found = { grade: 'lead' };
  if (rules.unrelated.some((re) => re.test(subject))) found = { grade: 'unrelated' };
  else {
    const rule = rules.lines.find((item) => (!item.level || item.level === level) && item.re.test(subject));
    if (rule && rule.grade !== 'word') found = { grade: rule.grade, rule, key: rule.id };
    else if (rule) {
      found = { grade: 'lead', rule, key: rule.id };
      for (const [, tag] of text.matchAll(/\[([^\]]{1,40})\]/g)) {
        const word = tag.toLowerCase();
        const grade = rules.words.get(word);
        if (!grade || !wholeWord(text, word) || stronger(grade, found.grade) === found.grade) continue;
        found = { grade, rule, key: `${rule.id}:${word}`, group: rules.wordGroups.get(word) };
      }
      // Where the script itself only warned (a trace with no date, say), a name is not enough.
      if (level === 'WARN' && found.grade === 'strong') found.grade = 'lead';
    }
  }
  for (const name of names) {
    if (marks.name.get(name) === 'cheat' && stronger('strong', found.grade) !== found.grade) return { grade: 'strong', rule: MARKED_NAME, key: MARKED_NAME.id };
  }
  return found;
}

const MARKED_NAME = { id: 'mark:name', group: 'mark', means: 'Staff marked a file with this name as a cheat.', ask: '', title: '' };
const MARKED_HASH = { id: 'mark:hash', group: 'mark', means: 'This exact file was marked as a cheat by staff, and this PC ran it.', ask: '', title: '' };
const MARKED_FILE = { id: 'mark:file', group: 'mark', means: 'This exact file was marked as a cheat by staff. There is no record of it running.', ask: '', title: '' };
const MARKED_FAMILY = { id: 'mark:family', group: 'family', means: 'Built from the same project, or signed with the same certificate, as a file staff marked as a cheat.', ask: '', title: '' };

function indexMarks(marks) {
  const index = { name: new Map(), hash: new Map(), pdb: new Set(), signer: new Set(), imports: new Set(), origname: new Set() };
  for (const mark of marks || []) {
    const value = String(mark.value || '').toLowerCase();
    if (!value) continue;
    if (mark.kind === 'name' || mark.kind === 'hash') index[mark.kind].set(value, mark.verdict);
    else if (index[mark.kind] && mark.verdict === 'cheat') index[mark.kind].add(value);
  }
  return index;
}

// Grades every finding in the report in place and returns the judgement.
export function judge(view, rules, marks = []) {
  const index = indexMarks(marks);
  const counts = { confirmed: 0, strong: 0, lead: 0, unrelated: 0, noise: 0 };
  const evidence = new Map();
  const fired = new Set();
  const note = (grade, rule, key, check, text, group) => {
    counts[grade] += 1;
    if (rule) fired.add(key);
    if (grade === 'noise' || grade === 'unrelated') return;
    const id = key || `lead:${check}`;
    const entry = evidence.get(id);
    if (entry) { entry.count += 1; return; }
    evidence.set(id, { rule: key || null, grade, group: group || rule?.group || id, check, text: short(text, 300), count: 1, title: rule?.title || '', means: rule?.means || '', ask: rule?.ask || '' });
  };
  const grade = (item, check, counted = true) => {
    delete item.grade;
    delete item.rule;
    if (item.level !== 'FAIL' && item.level !== 'WARN') return;
    const found = gradeLine(rules, index, check, item);
    item.grade = found.grade;
    if (found.key) item.rule = found.key;
    if (counted) note(found.grade, found.rule, found.key, check, item.text, found.group);
  };

  for (const check of view.checks || []) for (const line of check.lines) grade(line, check.name);
  // What the scan itself found. Relay flags are left out, so comparing PCs cannot feed on its own flags.
  const solid = counts.confirmed + counts.strong;
  for (const flag of view.flags || []) {
    const rule = rules.flags[flag.code];
    // A flag raised as a warning is never more than a lead, whatever its code.
    const capped = flag.level !== 'FAIL' && (rule?.grade === 'confirmed' || rule?.grade === 'strong');
    flag.grade = !rule || capped ? 'lead' : rule.grade;
    note(flag.grade, rule, rule?.id, 'Relay', flag.text);
  }
  if (view.live) {
    // The alerts are the newest few; the kept list and the final log hold the whole match.
    const whole = view.live.log?.length ? view.live.log : view.live.kept?.length ? view.live.kept : null;
    for (const entry of view.live.alerts || []) grade(entry, LIVE_CHECK, !whole);
    for (const entry of whole || []) grade(entry, LIVE_CHECK);
  }

  // Files staff have marked, whatever they are called now.
  const ran = new Map((view.programs?.runs || []).filter((run) => run.hash).map((run) => [run.hash, run.name]));
  const files = new Map((view.files || []).filter((file) => file.hash).map((file) => [file.hash, file]));
  for (const hash of new Set([...ran.keys(), ...files.keys()])) {
    const name = ran.get(hash) || files.get(hash).path.split(/[\\/]/).pop();
    const verdict = index.hash.get(hash);
    if (verdict === 'cheat') {
      if (ran.has(hash)) note('confirmed', MARKED_HASH, MARKED_HASH.id, 'Programs', `${name} ran on this PC`);
      else note('strong', MARKED_FILE, MARKED_FILE.id, 'Programs', `${name} is on this PC`);
    } else if (verdict !== 'safe' && files.has(hash)) {
      const file = files.get(hash);
      const related = Object.entries(FAMILY).some(([kind, field]) => file[field] && index[kind].has(String(file[field]).toLowerCase()));
      if (related) note('strong', MARKED_FAMILY, MARKED_FAMILY.id, 'Programs', `${name} is a new build of a marked cheat`);
    }
  }

  const ranked = [...evidence.values()].sort((a, b) => ORDER.indexOf(a.grade) - ORDER.indexOf(b.grade) || b.count - a.count);
  const kinds = new Set(ranked.filter((item) => item.grade === 'strong').map((item) => item.group));
  const adding = [...kinds].filter((group) => !rules.solo.has(group));
  let tier = 'clear';
  if (counts.confirmed || adding.length >= 2) tier = 'confirmed';
  else if (kinds.size) tier = 'strong';
  else if (!view.admin) tier = 'incomplete';

  const live = view.live ? ranked.filter((item) => item.check === LIVE_CHECK && (item.grade === 'confirmed' || item.grade === 'strong')).reduce((sum, item) => sum + item.count, 0) : 0;
  return { tier, counts, solid: solid + live, evidence: ranked.slice(0, MAX_EVIDENCE), fired: [...fired].sort(), rules: rules.version };
}
