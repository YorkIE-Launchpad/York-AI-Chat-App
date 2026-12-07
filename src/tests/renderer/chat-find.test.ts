import { describe, expect, it } from 'vitest';
import {
  buildFindHaystack,
  chatFindAction,
  chatFindShortcutLabel,
  findMatchOffsets,
  nextFindIndex,
  spansForMatch,
} from '../../renderer/utils/chat-find';

describe('chat find', () => {
  it('maps Cmd+F on macOS and Ctrl+F on Windows, plus find next', () => {
    const base = { metaKey: false, ctrlKey: false, altKey: false, shiftKey: false };
    expect(chatFindAction({ ...base, key: 'f', metaKey: true }, 'darwin')).toBe('open');
    expect(chatFindAction({ ...base, key: 'f', ctrlKey: true }, 'darwin')).toBeNull();
    expect(chatFindAction({ ...base, key: 'F', ctrlKey: true }, 'win32')).toBe('open');
    expect(chatFindAction({ ...base, key: 'f', metaKey: true }, 'win32')).toBeNull();
    expect(
      chatFindAction({ ...base, key: 'f', metaKey: true, shiftKey: true }, 'darwin')
    ).toBeNull();
    expect(chatFindAction({ ...base, key: 'g', metaKey: true }, 'darwin')).toBe('next');
    expect(chatFindAction({ ...base, key: 'g', metaKey: true, shiftKey: true }, 'darwin')).toBe(
      'previous'
    );
    expect(chatFindAction({ ...base, key: 'g', ctrlKey: true }, 'win32')).toBe('next');
    expect(chatFindAction({ ...base, key: 'F3' }, 'darwin')).toBe('next');
    expect(chatFindAction({ ...base, key: 'F3', shiftKey: true }, 'win32')).toBe('previous');
    expect(chatFindAction({ ...base, key: 'f', altKey: true, metaKey: true }, 'darwin')).toBeNull();
    expect(chatFindAction({ ...base, key: 'k', metaKey: true }, 'darwin')).toBeNull();
  });

  it('labels the shortcut for macOS and Windows', () => {
    expect(chatFindShortcutLabel('darwin')).toBe('⌘F');
    expect(chatFindShortcutLabel('win32')).toBe('Ctrl+F');
  });

  it('finds case-insensitive non-overlapping matches and ignores a blank query', () => {
    expect(findMatchOffsets('Alpha beta BETA', 'beta')).toEqual([
      { start: 6, end: 10 },
      { start: 11, end: 15 },
    ]);
    expect(findMatchOffsets('aaaa', 'aa')).toEqual([
      { start: 0, end: 2 },
      { start: 2, end: 4 },
    ]);
    expect(findMatchOffsets('hello', '   ')).toEqual([]);
    expect(findMatchOffsets('hello', '')).toEqual([]);
  });

  it('wraps next and previous', () => {
    expect(nextFindIndex(0, 3, -1)).toBe(2);
    expect(nextFindIndex(2, 3, 1)).toBe(0);
    expect(nextFindIndex(0, 0, 1)).toBe(0);
  });

  it('joins text inside a block and refuses matches that cross messages', () => {
    const { text, segments } = buildFindHaystack([
      { text: 'hel', blockId: 'a' },
      { text: 'lo world', blockId: 'a' },
      { text: 'lo', blockId: 'b' },
    ]);
    expect(text).toBe('hello world\nlo');
    const hello = findMatchOffsets(text, 'hello');
    expect(hello).toEqual([{ start: 0, end: 5 }]);
    expect(spansForMatch(segments, hello[0].start, hello[0].end)).toEqual([
      { pieceIndex: 0, start: 0, end: 3 },
      { pieceIndex: 1, start: 0, end: 2 },
    ]);
    expect(findMatchOffsets(text, 'dlo')).toEqual([]);
    expect(findMatchOffsets(text, 'lo')).toEqual([
      { start: 3, end: 5 },
      { start: 12, end: 14 },
    ]);
  });
});
