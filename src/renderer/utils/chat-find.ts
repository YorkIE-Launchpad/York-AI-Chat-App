/**
 * In-conversation find (Cmd/Ctrl+F). Matching is case-insensitive and stays
 * inside the open transcript — sidebar titles and the composer are not included.
 */

export const FIND_IN_CHAT_EVENT = 'growthos:find-in-chat';

export type ChatFindAction = 'open' | 'next' | 'previous';

const FIND_HIGHLIGHT = 'growthos-chat-find';
const FIND_ACTIVE_HIGHLIGHT = 'growthos-chat-find-active';

/** Nearest block whose text should be searched as one string (so "hel"+"lo" matches). */
const BLOCK_SELECTOR = 'p,li,pre,h1,h2,h3,h4,h5,h6,blockquote,td,th,div';

export interface FindTextPiece {
  text: string;
  /** Pieces with the same id are concatenated. A new id inserts a break so matches cannot cross blocks. */
  blockId: string;
}

export interface FindSegment {
  pieceIndex: number;
  /** Offset of this piece in the haystack. */
  start: number;
  length: number;
}

export interface FindPieceSpan {
  pieceIndex: number;
  start: number;
  end: number;
}

interface HighlightSet {
  delete(name: string): void;
  set(name: string, value: unknown): void;
}

interface FindKey {
  key: string;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
}

export function chatFindShortcutLabel(platform?: string): string {
  const mac =
    platform != null
      ? platform === 'darwin'
      : typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform);
  return mac ? '⌘F' : 'Ctrl+F';
}

function commandKey(event: FindKey, platform?: string): boolean {
  const mac =
    platform != null
      ? platform === 'darwin'
      : typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform);
  // macOS uses Ctrl+F to move the caret. Find is Command there, Control elsewhere.
  return mac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
}

/** Map a keydown to a find command. Null means the event is unrelated. */
export function chatFindAction(event: FindKey, platform?: string): ChatFindAction | null {
  if (event.altKey) return null;
  const key = event.key.toLowerCase();
  const command = commandKey(event, platform);
  if (command && !event.shiftKey && key === 'f') return 'open';
  if (command && key === 'g') return event.shiftKey ? 'previous' : 'next';
  if (!event.metaKey && !event.ctrlKey && event.key === 'F3') {
    return event.shiftKey ? 'previous' : 'next';
  }
  return null;
}

export function nextFindIndex(current: number, total: number, direction: 1 | -1): number {
  if (total <= 0) return 0;
  return (current + direction + total) % total;
}

/** Case-insensitive, non-overlapping matches. Empty queries match nothing. */
export function findMatchOffsets(
  text: string,
  query: string
): Array<{ start: number; end: number }> {
  const raw = query.trim();
  if (!raw) return [];
  const needle = raw.toLowerCase();
  const folded = text.toLowerCase();
  if (needle.length !== raw.length || folded.length !== text.length) {
    return findMatchOffsetsSlow(text, raw);
  }
  const offsets: Array<{ start: number; end: number }> = [];
  let from = 0;
  while (from <= folded.length - needle.length) {
    const idx = folded.indexOf(needle, from);
    if (idx < 0) break;
    offsets.push({ start: idx, end: idx + needle.length });
    from = idx + needle.length;
  }
  return offsets;
}

function findMatchOffsetsSlow(
  text: string,
  rawNeedle: string
): Array<{ start: number; end: number }> {
  const needle = rawNeedle.toLowerCase();
  const offsets: Array<{ start: number; end: number }> = [];
  const size = rawNeedle.length;
  if (size === 0 || needle.length !== size) return offsets;
  for (let i = 0; i <= text.length - size; ) {
    if (text.slice(i, i + size).toLowerCase() === needle) {
      offsets.push({ start: i, end: i + size });
      i += size;
    } else {
      i += 1;
    }
  }
  return offsets;
}

/**
 * Join visible text pieces. A block change inserts a newline so a query cannot
 * match the end of one message plus the start of the next.
 */
export function buildFindHaystack(pieces: FindTextPiece[]): {
  text: string;
  segments: FindSegment[];
} {
  let text = '';
  const segments: FindSegment[] = [];
  let lastBlock: string | null = null;
  pieces.forEach((piece, pieceIndex) => {
    if (!piece.text) return;
    if (lastBlock !== null && piece.blockId !== lastBlock) text += '\n';
    lastBlock = piece.blockId;
    segments.push({ pieceIndex, start: text.length, length: piece.text.length });
    text += piece.text;
  });
  return { text, segments };
}

/** Map a haystack match back onto the pieces that contain it. */
export function spansForMatch(
  segments: FindSegment[],
  start: number,
  end: number
): FindPieceSpan[] {
  const spans: FindPieceSpan[] = [];
  for (const segment of segments) {
    const segmentEnd = segment.start + segment.length;
    if (segmentEnd <= start || segment.start >= end) continue;
    spans.push({
      pieceIndex: segment.pieceIndex,
      start: Math.max(0, start - segment.start),
      end: Math.min(segment.length, end - segment.start),
    });
  }
  return spans;
}

export interface ChatFindMatch {
  ranges: Range[];
}

function isSearchableText(node: Text): boolean {
  const parent = node.parentElement;
  if (!parent) return false;
  if (parent.closest('[data-chat-find-ignore], [data-chat-find-bar], script, style, noscript')) {
    return false;
  }
  if (parent.closest('[hidden]')) return false;
  const tag = parent.tagName;
  if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'NOSCRIPT') return false;
  if (parent.closest('details:not([open])') && !parent.closest('summary')) return false;
  return Boolean(node.textContent);
}

/** Visible transcript matches. Each match may cover several text nodes (highlight.js, bold). */
export function collectChatFindMatches(root: HTMLElement, query: string): ChatFindMatch[] {
  const needle = query.trim();
  if (!needle) return [];

  const pieces: FindTextPiece[] = [];
  const nodes: Text[] = [];
  const blockIds = new Map<Element, string>();
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      return isSearchableText(node as Text) ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT;
    },
  });

  let current: Node | null = walker.nextNode();
  while (current) {
    const textNode = current as Text;
    const text = textNode.textContent ?? '';
    if (text) {
      const block = textNode.parentElement?.closest(BLOCK_SELECTOR) ?? textNode.parentElement;
      let blockId = 'loose';
      if (block) {
        blockId = blockIds.get(block) ?? String(blockIds.size + 1);
        blockIds.set(block, blockId);
      }
      nodes.push(textNode);
      pieces.push({ text, blockId });
    }
    current = walker.nextNode();
  }

  const { text, segments } = buildFindHaystack(pieces);
  return findMatchOffsets(text, needle).map((offset) => ({
    ranges: spansForMatch(segments, offset.start, offset.end).flatMap((span) => {
      const node = nodes[span.pieceIndex];
      if (!node || span.end <= span.start) return [];
      const range = document.createRange();
      range.setStart(node, span.start);
      range.setEnd(node, span.end);
      return [range];
    }),
  }));
}

export function clearChatFindHighlights(): void {
  const registry = highlightRegistry();
  if (!registry) return;
  registry.delete(FIND_HIGHLIGHT);
  registry.delete(FIND_ACTIVE_HIGHLIGHT);
}

export function paintChatFindHighlights(matches: ChatFindMatch[], activeIndex: number): void {
  const registry = highlightRegistry();
  const HighlightCtor = (
    globalThis as { Highlight?: new () => { add: (range: AbstractRange) => void } }
  ).Highlight;
  if (!registry || !HighlightCtor) return;

  const active = matches[activeIndex];
  const rest = matches.filter((_, index) => index !== activeIndex).flatMap((match) => match.ranges);
  if (rest.length > 0) registry.set(FIND_HIGHLIGHT, highlightFrom(HighlightCtor, rest));
  else registry.delete(FIND_HIGHLIGHT);
  if (active && active.ranges.length > 0) {
    registry.set(FIND_ACTIVE_HIGHLIGHT, highlightFrom(HighlightCtor, active.ranges));
  } else {
    registry.delete(FIND_ACTIVE_HIGHLIGHT);
  }
}

function highlightFrom(
  HighlightCtor: new () => { add: (range: AbstractRange) => void },
  ranges: Range[]
): { add: (range: AbstractRange) => void } {
  const highlight = new HighlightCtor();
  for (const range of ranges) highlight.add(range);
  return highlight;
}

export function scrollRangeIntoView(range: Range, container: HTMLElement): void {
  const rect = range.getBoundingClientRect();
  if (rect.width === 0 && rect.height === 0) return;
  const bounds = container.getBoundingClientRect();
  const padding = 48;
  if (rect.top >= bounds.top + padding && rect.bottom <= bounds.bottom - padding) return;
  const delta = rect.top - bounds.top - container.clientHeight / 2 + rect.height / 2;
  container.scrollTo({ top: Math.max(0, container.scrollTop + delta) });
}

function highlightRegistry(): HighlightSet | null {
  const css = (globalThis as { CSS?: { highlights?: HighlightSet } }).CSS;
  return css?.highlights ?? null;
}
