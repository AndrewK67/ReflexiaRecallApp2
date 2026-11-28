// Backup import regression test (security audit RFX-07). Run: npm run test:backup
// Exercises storageService.previewBackup/applyBackup with good, bad and damaged files.
const store = new Map();
globalThis.localStorage = {
  getItem: (k) => (store.has(k) ? store.get(k) : null),
  setItem: (k, v) => { if (String(v).length > 5_000_000) throw new Error('QuotaExceededError'); store.set(k, String(v)); },
  removeItem: (k) => store.delete(k),
};
const { storageService } = await import(new URL('../../src/services/storageService.ts', import.meta.url));
let fails = 0;
const check = (l, ok, d = '') => { console.log(`  ${ok ? 'ok  ' : 'FAIL'}  ${l}${d ? ' — ' + d : ''}`); if (!ok) fails++; };
const file = (obj) => new File([typeof obj === 'string' ? obj : JSON.stringify(obj)], 'backup.json');
const entry = (id) => ({ id, type: 'reflection', date: '2026-11-01', content: `entry ${id}` });

storageService.saveEntries([entry('a'), entry('b'), entry('c')]);
console.log('\nBackup import (RFX-07)\n');

let p = await storageService.previewBackup(file('not json at all'));
check('non-JSON file rejected', !p.ok && /not valid JSON/.test(p.reason), p.reason);
p = await storageService.previewBackup(file([1, 2, 3]));
check('JSON array (not a backup) rejected', !p.ok);
p = await storageService.previewBackup(file({ profile: {} }));
check('backup without entries rejected', !p.ok && /no entries/.test(p.reason));
p = await storageService.previewBackup(file({ entries: [entry('x'), { id: 'y', type: 'hack', date: '2026' }] }));
check('damaged entry rejected and identified', !p.ok && /Entry 2/.test(p.reason), p.reason);
p = await storageService.previewBackup(file({ entries: [entry('x')], profile: 'oops' }));
check('damaged profile rejected', !p.ok);
check('rejected files changed nothing', storageService.loadEntries().length === 3);

p = await storageService.previewBackup(file({ entries: [entry('x'), entry('y')], exportedAt: '2026-10-01T10:00:00Z', version: 1 }));
check('valid backup previews correctly', p.ok && p.incomingEntries === 2 && p.currentEntries === 3 && p.exportedAt === '2026-10-01T10:00:00Z');
check('preview alone changed nothing', storageService.loadEntries().length === 3);
check('apply replaces entries', storageService.applyBackup(p.data) && storageService.loadEntries().map((e) => e.id).join() === 'x,y');

const before = storageService.loadEntries().length;
const huge = { entries: [{ ...entry('big'), content: 'x'.repeat(6_000_000) }] };
p = await storageService.previewBackup(file(huge));
check('apply reports failure when storage is full', p.ok && storageService.applyBackup(p.data) === false);
check('…and current entries are untouched', storageService.loadEntries().length === before);

const proto = JSON.parse('{"entries":[], "profile": {"__proto__": {"polluted": true}}}');
p = await storageService.previewBackup(file(proto));
if (p.ok) storageService.applyBackup(p.data);
storageService.saveProfile({});
check('"__proto__" in a backup does not pollute objects', ({}).polluted === undefined);

console.log(fails ? `\n${fails} FAILED` : '\nPASS'); process.exit(fails ? 1 : 0);
