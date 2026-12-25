// Deterministic guard for tracked files, not a complete secret scanner.
import { execFileSync } from 'node:child_process';
import { readFileSync, lstatSync } from 'node:fs';
import { resolve } from 'node:path';
import { contentRules, filenameRules, maxBlobBytes } from './secret-rules.mjs';

const root = execFileSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' }).trim();
const files = execFileSync('git', ['ls-files', '-z'], { cwd: root }).toString().split('\0').filter(Boolean);
const findings = [];
for (const file of files) {
  const rules = filenameRules(file);
  try {
    const path = resolve(root, file);
    const stat = lstatSync(path);
    if (!stat.isFile()) rules.push('unreviewed-nonregular');
    else if (stat.size > maxBlobBytes) rules.push('unreviewed-oversize');
    else rules.push(...contentRules(readFileSync(path)));
  } catch { rules.push('unreviewed-unreadable'); }
  for (const rule of rules) findings.push({ file, rule });
}
if (findings.length) {
  console.error('Tracked files require review (matching values suppressed):');
  for (const finding of findings) console.error(JSON.stringify(finding));
  process.exitCode = 1;
} else console.log(`Tracked-file secret guard passed (${files.length} files).`);
