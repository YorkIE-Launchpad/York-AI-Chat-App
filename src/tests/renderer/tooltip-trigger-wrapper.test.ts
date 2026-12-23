/**
 * Tooltip trigger wrappers must not break flex rows (sidebar) or flex-1 headers (chat).
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const root = join(dirname(fileURLToPath(import.meta.url)), '../..');

describe('Tooltip trigger wrapper classes', () => {
  it('uses flex-1 / w-full aware wrappers instead of shrink-0 only', () => {
    const tooltip = readFileSync(join(root, 'renderer/components/ui/Tooltip.tsx'), 'utf8');
    expect(tooltip).toContain('flex min-w-0 flex-1');
    expect(tooltip).toContain('flex w-full min-w-0');
    expect(tooltip).toMatch(/truncate/);
  });

  it('keeps chat header title in a flex-1 cluster separate from shared badge', () => {
    const header = readFileSync(join(root, 'renderer/components/chat/ChatHeader.tsx'), 'utf8');
    expect(header).toContain('flex min-w-0 flex-1 items-center gap-2 overflow-hidden');
    expect(header).toMatch(/\{title\}\s*<\/h2>\s*<\/Tooltip>\s*\{shared \?/);
    expect(header).toContain('fixed -left-[9999px]');
  });
});
