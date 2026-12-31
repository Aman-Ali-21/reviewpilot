import { describe, expect, it } from 'vitest';
import { firstAddedLine, newSideLines } from './diff.ts';

const patch = (...lines: string[]) => lines.join('\n');

describe('newSideLines', () => {
  it('numbers added and unchanged lines as in the new file, across hunks', () => {
    const lines = newSideLines(
      patch(
        '@@ -1,3 +1,4 @@ function a() {',
        ' one',
        '-two',
        '+TWO',
        '+extra',
        ' three',
        '@@ -20,2 +21,2 @@',
        '-old',
        '+new',
        ' last',
      ),
    );
    expect(lines).toEqual([
      { line: 1, kind: 'unchanged', text: 'one' },
      { line: 2, kind: 'added', text: 'TWO' },
      { line: 3, kind: 'added', text: 'extra' },
      { line: 4, kind: 'unchanged', text: 'three' },
      { line: 21, kind: 'added', text: 'new' },
      { line: 22, kind: 'unchanged', text: 'last' },
    ]);
  });

  it('reads a new file, and a header without counts', () => {
    expect(newSideLines(patch('@@ -0,0 +1,2 @@', '+a', '+b')).map((l) => l.line)).toEqual([1, 2]);
    expect(newSideLines(patch('@@ -5 +5 @@', '-a', '+b'))).toEqual([
      { line: 5, kind: 'added', text: 'b' },
    ]);
  });

  it('returns nothing for a deleted file', () => {
    expect(newSideLines(patch('@@ -1,2 +0,0 @@', '-a', '-b'))).toEqual([]);
  });

  it('does not count the note about a missing final newline', () => {
    const note = '\\ No newline at end of file';
    expect(newSideLines(patch('@@ -1 +1,2 @@', '-a', note, '+a', '+b', note))).toEqual([
      { line: 1, kind: 'added', text: 'a' },
      { line: 2, kind: 'added', text: 'b' },
    ]);
  });

  it('is not confused by content that looks like a diff', () => {
    const lines = newSideLines(
      patch(
        '@@ -1,3 +1,3 @@',
        '--- a/file',
        '+++ b/file',
        '+@@ -9,9 +9,9 @@',
        '-@@ -1 +1 @@',
        ' x',
      ),
    );
    expect(lines).toEqual([
      { line: 1, kind: 'added', text: '++ b/file' },
      { line: 2, kind: 'added', text: '@@ -9,9 +9,9 @@' },
      { line: 3, kind: 'unchanged', text: 'x' },
    ]);
  });

  it('keeps carriage returns, blank lines and Unicode in place', () => {
    expect(newSideLines(patch('@@ -1,2 +1,3 @@', ' a\r', ' ', '+سلام\u2028x'))).toEqual([
      { line: 1, kind: 'unchanged', text: 'a\r' },
      { line: 2, kind: 'unchanged', text: '' },
      { line: 3, kind: 'added', text: 'سلام\u2028x' },
    ]);
  });

  it.each(['', 'not a diff', '+added without a header', '@@ broken @@\n+a'])(
    'returns nothing for %j',
    (text) => {
      expect(newSideLines(text)).toEqual([]);
    },
  );

  it('returns only what is there when the diff is cut off', () => {
    expect(newSideLines(patch('@@ -1,9 +1,9 @@', '+a'))).toHaveLength(1);
  });
});

describe('firstAddedLine', () => {
  const removal = { path: 'removal.ts', patch: patch('@@ -1,2 +1 @@', ' a', '-b') };
  const change = { path: 'src/new name.ts', patch: patch('@@ -7,2 +8,3 @@', ' a', '+b', ' c') };

  it('finds the first file with an added line', () => {
    const binary = { path: 'logo.png' };
    expect(firstAddedLine([binary, removal, change])).toEqual({ path: 'src/new name.ts', line: 9 });
  });

  it('finds nothing when no line was added', () => {
    expect(firstAddedLine([removal])).toBeUndefined();
    expect(firstAddedLine([])).toBeUndefined();
  });
});
