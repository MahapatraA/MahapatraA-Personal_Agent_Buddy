// Run privately on a full mirror; this only examines refs available locally.
import { execFileSync } from 'node:child_process';
import { contentRules, filenameRules, maxBlobBytes } from './secret-rules.mjs';

const git = args => execFileSync('git', args, { maxBuffer: 64 * 1024 * 1024 });
function scan() {
  if (git(['rev-parse', '--is-shallow-repository']).toString().trim() === 'true') {
    throw new Error('Refusing incomplete shallow history; use a complete clone or mirror.');
  }
  const commits = git(['rev-list', '--all']).toString().trim().split('\n').filter(Boolean);
  if (!commits.length) throw new Error('No commits found.');
  const blobs = new Map();
  const findings = [];
  const seenPaths = new Set();
  for (const commit of commits) {
    const rows = git(['ls-tree', '-rlz', commit]).toString().split('\0').filter(Boolean);
    for (const row of rows) {
      const tab = row.indexOf('\t');
      const [mode, type, oid, size] = row.slice(0, tab).trim().split(/\s+/);
      const path = row.slice(tab + 1);
      if (type === 'commit') { findings.push({ commit, path, rule: 'unreviewed-submodule' }); continue; }
      if (type !== 'blob') continue;
      const identity = `${oid}: ${path}`;
      if (!seenPaths.has(identity)) {
        seenPaths.add(identity);
        for (const rule of filenameRules(path)) findings.push({ oid, path, rule });
        if (mode === '120000') findings.push({ oid, path, rule: 'unreviewed-symlink' });
      }
      if (!blobs.has(oid)) blobs.set(oid, { path, size: Number(size) });
    }
    const message = git(['show', '-s', '--format=%B', commit]);
    for (const rule of contentRules(message)) findings.push({ commit, rule });
  }
  for (const [oid, {path, size}] of blobs) {
    const rules = size > maxBlobBytes ? ['unreviewed-oversize'] : contentRules(git(['cat-file', 'blob', oid]));
    for (const rule of rules) findings.push({ oid, path, rule });
  }
  console.log(`History screen: ${commits.length} local commits, ${blobs.size} distinct blobs, ${findings.length} findings.`);
  for (const finding of findings) console.error(JSON.stringify(finding));
  if (findings.length) process.exitCode = 1;
}
try { scan(); } catch { console.error('History screen could not complete; check clone/ref/object availability.'); process.exitCode = 1; }
