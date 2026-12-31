export interface ChangedFile {
  path: string;
  /** Unified diff without file headers. GitHub leaves it out for binary and very large files. */
  patch?: string | undefined;
}

export interface DiffLine {
  /** Line number in the new version of the file. */
  line: number;
  kind: 'added' | 'unchanged';
  text: string;
}

const HUNK_HEADER = /^@@ -\d+(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/;

/** Lists the lines a comment on the new version of a file can point at. */
export function newSideLines(patch: string): DiffLine[] {
  const lines: DiffLine[] = [];
  let line = 0;
  // The header says how many lines follow. Counting them is the only way to tell a real
  // header from changed text that looks like one.
  let oldLeft = 0;
  let newLeft = 0;

  for (const row of patch.split('\n')) {
    if (oldLeft <= 0 && newLeft <= 0) {
      const header = HUNK_HEADER.exec(row);
      if (!header) continue;
      oldLeft = Number(header[1] ?? 1);
      line = Number(header[2]);
      newLeft = Number(header[3] ?? 1);
      continue;
    }
    const marker = row.charAt(0);
    if (marker === '\\') continue; // "\ No newline at end of file"
    if (marker === '-') {
      oldLeft -= 1;
      continue;
    }
    const added = marker === '+';
    if (!added) oldLeft -= 1;
    newLeft -= 1;
    lines.push({ line, kind: added ? 'added' : 'unchanged', text: row.slice(1) });
    line += 1;
  }
  return lines;
}

export function firstAddedLine(
  files: readonly ChangedFile[],
): { path: string; line: number } | undefined {
  for (const { path, patch } of files) {
    const added = newSideLines(patch ?? '').find(({ kind }) => kind === 'added');
    if (added) return { path, line: added.line };
  }
  return undefined;
}
