/**
 * The cron lines under a workflow's `schedule:` key. This reads only that one block instead of parsing all of YAML, which
 * keeps the tool free of dependencies.
 */
export function findSchedules(yaml: string): string[] {
  const lines = yaml.split(/\r?\n/).map((l) => (/^\s*#/.test(l) ? '' : l.replace(/\s#.*$/, '')));
  const start = lines.findIndex((l) => /^\s*(['"]?)schedule\1\s*:/.test(l));
  if (start < 0) return [];
  const indent = lines[start]!.search(/\S/);
  const block = [lines[start]!];
  for (const line of lines.slice(start + 1)) {
    if (!line.trim()) continue;
    const at = line.search(/\S/);
    // A list may sit at the same indentation as its key.
    if (at < indent || (at === indent && line[at] !== '-')) break;
    block.push(line);
  }
  return [...block.join('\n').matchAll(/\bcron\s*:\s*(?:"([^"\n]*)"|'([^'\n]*)'|([^\n}\]]+))/g)].map((m) => (m[1] ?? m[2] ?? m[3] ?? '').trim()).filter(Boolean);
}
