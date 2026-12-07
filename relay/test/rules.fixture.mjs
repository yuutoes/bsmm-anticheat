// Rules used by the tests. The league's real rules are never in this repository: they are uploaded
// to the relay with the admin secret, so reading the code says nothing about what is matched.
export const RULES = {
  version: 7,
  words: { zzcheat: 'strong', 'zz engine': 'strong', loader: 'lead' },
  noise: ['^Named Files \\| .*\\\\FriendlyApp\\\\'],
  unrelated: ['\\\\PirateGames\\\\'],
  lines: [
    { id: 'code-ran', match: '^Code \\| Running program contains executor code', grade: 'confirmed', group: 'code', means: 'A program holding executor code was running.', ask: 'What is this program?' },
    { id: 'named-file', match: '^Named Files \\| Named file', grade: 'word', group: 'disk', means: 'A file named after a known cheat is on the disk.', ask: 'Why is this file here?' },
    { id: 'named-ran', match: '^Launch History \\| Ran', grade: 'word', group: 'ran:launch' },
    { id: 'named-usage', match: '^Usage History \\| Used', grade: 'word', group: 'ran:usage' },
    { id: 'wiped', match: '^Logs \\| History wiped', grade: 'strong', group: 'wipe', ask: 'Why was the history cleared?' },
    { id: 'fake-input', match: '^Live monitor \\| Mouse input no device produced', grade: 'strong', group: 'input' },
    { id: 'side-load', match: '^Signatures \\| Signed program next to an unsigned DLL', grade: 'lead', group: 'sideload' },
  ],
  flags: {
    fast_scan: { grade: 'strong', group: 'report', ask: 'Run the check again.' },
    match_programs: { grade: 'lead' },
  },
  serve: { Keywords: ['zzcheat', 'loader'] },
};

export const view = (overrides = {}) => ({
  admin: true,
  checks: [{ name: 'Alpha', status: 'PASS', lines: [{ level: 'PASS', text: 'nothing found' }] }],
  flags: [],
  live: null,
  programs: { runs: [], matches: [] },
  files: [],
  ...overrides,
});

export const check = (name, ...lines) => ({
  name,
  status: 'FAIL',
  lines: lines.map((line) => (typeof line === 'string' ? { level: 'FAIL', text: line } : line)),
});
