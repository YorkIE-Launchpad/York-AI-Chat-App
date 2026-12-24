import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const drawerPath = path.resolve(
  process.cwd(),
  'src/renderer/components/today/TodayDetailDrawer.tsx'
);
const boardPath = path.resolve(process.cwd(), 'src/renderer/components/today/TodayBoard.tsx');
const globalsPath = path.resolve(process.cwd(), 'src/renderer/styles/globals.css');

describe('Today detail drawer (scrollport-safe)', () => {
  it('portals to document.body and uses pointer-events inert flag', () => {
    const drawer = fs.readFileSync(drawerPath, 'utf8');
    expect(drawer).toContain('createPortal');
    expect(drawer).toContain('document.body');
    expect(drawer).toContain('data-drawer-open');
  });

  it('does not toggle overflow on .today-board-scroll', () => {
    const board = fs.readFileSync(boardPath, 'utf8');
    expect(board).toContain('TodayDetailDrawer');
    expect(board).not.toMatch(/today-board-scroll[\s\S]*style\.overflow\s*=\s*['"]hidden['"]/);
  });

  it('styles inert scroll without overflow:hidden', () => {
    const css = fs.readFileSync(globalsPath, 'utf8');
    expect(css).toContain("[data-drawer-open='true']");
    expect(css).toContain('pointer-events: none');
  });
});
