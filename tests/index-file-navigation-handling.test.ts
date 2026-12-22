import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const indexPath = path.resolve(process.cwd(), 'src/main/index.ts');
const navigationGuardsPath = path.resolve(
  process.cwd(),
  'src/main/windows/renderer-navigation-guards.ts'
);

describe('Main process file navigation handling', () => {
  it('treats raw file:// links as local reveal targets in window navigation hooks', () => {
    const guardsSource = fs.readFileSync(navigationGuardsPath, 'utf8');
    const indexSource = fs.readFileSync(indexPath, 'utf8');

    expect(guardsSource).toContain("if (parsed.protocol === 'file:') {");
    expect(guardsSource).toContain('return localPathFromFileUrl(url);');
    expect(guardsSource).toContain('void revealNavigationTarget(url);');
    expect(guardsSource).toContain('return revealFileInFolder(localPath);');
    expect(indexSource).toContain('attachAppRendererNavigationGuards');
  });

  it('searches workspace outputs and avoids empty default_working_dir fallback', () => {
    const source = fs.readFileSync(indexPath, 'utf8');
    expect(source).toContain('findFileByNameInRoots');
    expect(source).toContain('shouldOpenMissingFileParent');
    expect(source).toContain('file not found (not opening empty parent)');
  });
});
