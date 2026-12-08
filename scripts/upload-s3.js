#!/usr/bin/env node

/**
 * Upload release artifacts to S3:
 *   - macOS: DMG + zipped .app + latest-mac.yml
 *   - Windows: NSIS .exe + latest-win.yml
 * then generate release notes from the previous git tag, upload them,
 * then create and push an annotated v{version} tag (skip create if already present).
 *
 * Layout:
 *   s3://york-internal-apps/york-workos/{version}/{filename}
 *   s3://york-internal-apps/york-workos/latest/{stable-filename}
 *   s3://york-internal-apps/york-workos/latest/latest-mac.yml
 *   s3://york-internal-apps/york-workos/latest/latest-win.yml
 *
 * Env:
 *   YORK_S3_SKIP_TAG=1  — skip creating/pushing the git tag (CI / Windows-only uploads)
 *
 * Usage:
 *   npm run upload:s3
 *   npm run build:s3   (includes build:speech-transcriber via npm run build)
 */

'use strict';

const { execFileSync, spawn } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { fileDigest, buildLatestMacYml } = require('./update-feed');
const { verifyMacAppSignatureStrict } = require('./verify-macos-app-signature');

const BUCKET = 'york-internal-apps';
const REGION = 'ap-south-1';
const PREFIX = 'york-workos';

const ROOT = path.resolve(__dirname, '..');
const RELEASE_DIR = path.join(ROOT, 'release');
const pkg = require(path.join(ROOT, 'package.json'));
const VERSION = pkg.version;
const TAG_NAME = `v${VERSION}`;

/** @type {Record<string, string>} */
const COMMIT_SECTIONS = {
  feat: 'New Features',
  fix: 'Bug Fixes',
};

/** Section order for generated RELEASE_NOTES.md */
const SECTION_ORDER = ['New Features', 'Bug Fixes'];

/**
 * Run a git command and return trimmed stdout, or null on failure.
 * @param {string[]} args
 * @returns {string | null}
 */
function git(args) {
  try {
    return execFileSync('git', args, {
      cwd: ROOT,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();
  } catch {
    return null;
  }
}

/**
 * Public HTTPS URL for an S3 object key.
 * @param {string} key
 * @returns {string}
 */
function publicUrl(key) {
  const encoded = key
    .split('/')
    .map((segment) => encodeURIComponent(segment))
    .join('/');
  return `https://${BUCKET}.s3.${REGION}.amazonaws.com/${encoded}`;
}

/**
 * @returns {void}
 */
function requireAwsCli() {
  try {
    execFileSync('aws', ['--version'], { stdio: 'pipe' });
  } catch {
    console.error('ERROR: AWS CLI not found. Install awscli and configure credentials.');
    process.exit(1);
  }
}

/**
 * @returns {boolean}
 */
function tagExists(tag) {
  return git(['rev-parse', '--verify', `refs/tags/${tag}`]) !== null;
}

/**
 * Nearest ancestor tag used as the release-notes baseline.
 * @returns {string | null}
 */
function findPreviousTag() {
  if (tagExists(TAG_NAME)) {
    return git(['describe', '--tags', '--abbrev=0', `${TAG_NAME}^`]);
  }
  return git(['describe', '--tags', '--abbrev=0']);
}

/**
 * @param {string} subject
 * @returns {{ type: string; description: string } | null}
 */
function parseConventionalSubject(subject) {
  const trimmed = subject.trim();
  if (!trimmed) return null;
  if (/^Merge\b/i.test(trimmed)) return null;
  if (/^merge(\(.+\))?:/i.test(trimmed)) return null;

  const match = trimmed.match(/^(\w+)(?:\([^)]*\))?(!)?:\s*(.+)$/);
  if (!match) {
    return { type: 'other', description: trimmed };
  }

  const type = match[1].toLowerCase();
  if (type === 'merge') return null;

  return { type, description: match[3].trim() };
}

/**
 * Short user-facing bullet: capitalize first letter, strip trailing period.
 * @param {string} description
 * @returns {string}
 */
function formatReleaseBullet(description) {
  let text = description.trim();
  if (!text) return '';
  text = text.replace(/\.+$/, '');
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/**
 * Build markdown release notes from commits since the previous tag.
 * Only feat → New Features and fix → Bug Fixes; other types are skipped.
 * @param {string} outPath
 * @returns {{ previousTag: string | null; path: string }}
 */
function generateReleaseNotes(outPath) {
  const previousTag = findPreviousTag();
  const range = previousTag ? `${previousTag}..HEAD` : 'HEAD';
  const logOutput = git(['log', range, '--pretty=format:%s']) || '';
  const subjects = logOutput.split('\n').filter(Boolean);

  /** @type {Record<string, string[]>} */
  const groups = {
    'New Features': [],
    'Bug Fixes': [],
  };
  /** @type {Record<string, Set<string>>} */
  const seen = {
    'New Features': new Set(),
    'Bug Fixes': new Set(),
  };

  for (const subject of subjects) {
    const parsed = parseConventionalSubject(subject);
    if (!parsed) continue;

    const section = COMMIT_SECTIONS[parsed.type];
    if (!section) continue;

    const bullet = formatReleaseBullet(parsed.description);
    if (!bullet || seen[section].has(bullet)) continue;
    seen[section].add(bullet);
    groups[section].push(bullet);
  }

  const lines = [`# York GrowthOS v${VERSION}`, ''];
  if (previousTag) {
    lines.push(`Changes since \`${previousTag}\`.`, '');
  } else {
    lines.push('Initial release.', '');
  }

  let hasItems = false;
  for (const section of SECTION_ORDER) {
    const items = groups[section];
    if (items.length === 0) continue;
    hasItems = true;
    lines.push(`## ${section}`, '');
    for (const item of items) {
      lines.push(`- ${item}`);
    }
    lines.push('');
  }

  if (!hasItems) {
    lines.push('_No notable commits in this range._', '');
  }

  fs.writeFileSync(outPath, lines.join('\n'), 'utf8');
  return { previousTag, path: outPath };
}

/**
 * Create annotated tag v{VERSION} if missing, then push to origin.
 * @returns {void}
 */
function createReleaseTag() {
  if (process.env.YORK_S3_SKIP_TAG === '1') {
    console.log(
      `\n[upload-s3] YORK_S3_SKIP_TAG=1 — skipping create/push of ${TAG_NAME}`
    );
    return;
  }

  if (tagExists(TAG_NAME)) {
    console.log(`\n[upload-s3] Tag ${TAG_NAME} already exists — skipping create.`);
  } else {
    console.log(`\n[upload-s3] Creating annotated tag ${TAG_NAME}`);
    execFileSync(
      'git',
      ['tag', '-a', TAG_NAME, '-m', `York GrowthOS v${VERSION}`],
      { cwd: ROOT, stdio: 'inherit' }
    );
    console.log(`  ✓ Created ${TAG_NAME}`);
  }

  console.log(`[upload-s3] Pushing tag ${TAG_NAME} to origin`);
  execFileSync('git', ['push', 'origin', TAG_NAME], {
    cwd: ROOT,
    stdio: 'inherit',
  });
  console.log(`  ✓ Pushed ${TAG_NAME}`);
}

/**
 * @returns {{ localPath: string; versionedKey: string; latestKey: string; label: string }[]}
 */
function discoverDmgs() {
  if (!fs.existsSync(RELEASE_DIR)) return [];

  const versionToken = `-${VERSION}-`;
  return fs
    .readdirSync(RELEASE_DIR)
    .filter((f) => f.endsWith('.dmg'))
    .flatMap((filename) => {
      if (!filename.includes(versionToken)) {
        console.warn(
          `[upload-s3] Skipping DMG not matching v${VERSION}: ${filename}`
        );
        return [];
      }
      const archMatch = filename.match(/-mac-([^.]+)\.dmg$/);
      const arch = archMatch ? archMatch[1] : 'unknown';
      const stable = `York-GrowthOS-mac-${arch}.dmg`;
      return [
        {
          localPath: path.join(RELEASE_DIR, filename),
          versionedKey: `${PREFIX}/${VERSION}/${filename}`,
          latestKey: `${PREFIX}/latest/${stable}`,
          label: filename,
        },
      ];
    });
}

/**
 * Discover Windows NSIS installers matching electron-builder artifactName.
 * @returns {{ localPath: string; versionedKey: string; latestKey: string; label: string; stableFilename: string; arch: string }[]}
 */
function discoverExes() {
  if (!fs.existsSync(RELEASE_DIR)) return [];

  const versionToken = `-${VERSION}-`;
  return fs
    .readdirSync(RELEASE_DIR)
    .filter((f) => f.endsWith('.exe') && !/uninstall/i.test(f))
    .flatMap((filename) => {
      if (!filename.includes(versionToken) || !filename.includes('-win-')) {
        console.warn(
          `[upload-s3] Skipping exe not matching v${VERSION} Windows installer: ${filename}`
        );
        return [];
      }
      const archMatch = filename.match(/-win-([^.]+)\.exe$/);
      const arch = archMatch ? archMatch[1] : 'x64';
      const stable = `York-GrowthOS-win-${arch}.exe`;
      return [
        {
          localPath: path.join(RELEASE_DIR, filename),
          versionedKey: `${PREFIX}/${VERSION}/${filename}`,
          latestKey: `${PREFIX}/latest/${stable}`,
          label: filename,
          stableFilename: stable,
          arch,
        },
      ];
    });
}

/**
 * Zip each .app under release/mac-* and return upload descriptors.
 * @param {string} tmpDir
 * @returns {{ localPath: string; versionedKey: string; latestKey: string; label: string; stableFilename: string; arch: string }[]}
 */
function discoverAndZipApps(tmpDir) {
  if (!fs.existsSync(RELEASE_DIR)) return [];

  const macDirs = fs
    .readdirSync(RELEASE_DIR)
    .filter((d) => d.startsWith('mac-'))
    .map((d) => path.join(RELEASE_DIR, d))
    .filter((p) => fs.statSync(p).isDirectory());

  /** @type {{ localPath: string; versionedKey: string; latestKey: string; label: string; stableFilename: string; arch: string }[]} */
  const artifacts = [];

  for (const macDir of macDirs) {
    const arch = path.basename(macDir).replace(/^mac-/, '');
    const apps = fs.readdirSync(macDir).filter((f) => f.endsWith('.app'));

    for (const appName of apps) {
      const appPath = path.join(macDir, appName);
      if (!fs.statSync(appPath).isDirectory()) continue;

      const baseName = appName.replace(/\.app$/, '');
      const zipFilename = `${baseName}-${VERSION}-mac-${arch}.zip`;
      const zipPath = path.join(tmpDir, zipFilename);
      const stable = `York-GrowthOS-mac-${arch}.zip`;

      if (process.env.SKIP_MACOS_SIGNATURE_VERIFY !== '1') {
        console.log(`[upload-s3] Verifying macOS code signature (strict) for ${appName}…`);
        verifyMacAppSignatureStrict(appPath, { label: appName, assessGatekeeper: true });
        console.log('  ✓ Signature OK for auto-update');
      } else {
        console.warn('[upload-s3] SKIP_MACOS_SIGNATURE_VERIFY=1 — skipping strict codesign check');
      }

      console.log(`\n[upload-s3] Zipping ${appName} → ${zipFilename}`);
      execFileSync(
        'ditto',
        ['-c', '-k', '--sequesterRsrc', '--keepParent', appPath, zipPath],
        { stdio: 'inherit' }
      );

      const sizeMb = (fs.statSync(zipPath).size / 1024 / 1024).toFixed(1);
      console.log(`  ✓ ${sizeMb}MB`);

      artifacts.push({
        localPath: zipPath,
        versionedKey: `${PREFIX}/${VERSION}/${zipFilename}`,
        latestKey: `${PREFIX}/latest/${stable}`,
        label: zipFilename,
        stableFilename: stable,
        arch,
      });
    }
  }

  return artifacts;
}

/**
 * Prefer arm64 as the primary path entry for latest-mac.yml.
 * @param {{ arch: string; stableFilename: string; localPath: string }[]} zips
 * @returns {{ url: string; sha512: string; size: number }[]}
 */
function buildMacUpdateFiles(zips) {
  const ordered = [...zips].sort((a, b) => {
    if (a.arch === 'arm64') return -1;
    if (b.arch === 'arm64') return 1;
    return a.arch.localeCompare(b.arch);
  });

  return ordered.map((zip) => {
    const digest = fileDigest(zip.localPath);
    return {
      url: zip.stableFilename,
      sha512: digest.sha512,
      size: digest.size,
    };
  });
}

/**
 * @param {string} localPath
 * @param {string} key
 * @returns {void}
 */
/**
 * Stream an uploaded object back and require its size and SHA-512 to match the local file.
 * Callers must do this before publishing latest-mac.yml.
 * @param {string} key
 * @param {string} localPath
 * @returns {Promise<void>}
 */
function verifyUploadedObjectMatchesLocal(key, localPath) {
  const local = fileDigest(localPath);
  return new Promise((resolve, reject) => {
    const child = spawn(
      'aws',
      ['s3', 'cp', `s3://${BUCKET}/${key}`, '-', '--region', REGION, '--only-show-errors'],
      { stdio: ['ignore', 'pipe', 'pipe'] }
    );
    const hash = crypto.createHash('sha512');
    let size = 0;
    let stderr = '';
    child.stdout.on('data', (chunk) => {
      size += chunk.length;
      hash.update(chunk);
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString();
      if (stderr.length > 4000) stderr = stderr.slice(-4000);
    });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code !== 0) {
        reject(
          new Error(
            `aws s3 cp failed for s3://${BUCKET}/${key} (exit ${code}): ${stderr.trim()}`
          )
        );
        return;
      }
      const sha512 = hash.digest('base64');
      if (size !== local.size || sha512 !== local.sha512) {
        reject(
          new Error(
            `Uploaded object s3://${BUCKET}/${key} does not match ${path.basename(localPath)} ` +
              `(remote size ${size}, local size ${local.size}, sha512 ${
                sha512 === local.sha512 ? 'match' : 'mismatch'
              }). latest-mac.yml was not published.`
          )
        );
        return;
      }
      console.log(`  ✓ verified s3://${BUCKET}/${key} (${size} bytes, sha512 match)`);
      resolve();
    });
  });
}

function uploadFile(localPath, key) {
  const s3Uri = `s3://${BUCKET}/${key}`;
  console.log(`  → ${s3Uri}`);
  /** @type {string[]} */
  const args = [
    's3',
    'cp',
    localPath,
    s3Uri,
    '--acl',
    'public-read',
    '--region',
    REGION,
  ];
  if (localPath.endsWith('.md')) {
    args.push('--content-type', 'text/markdown; charset=utf-8');
  } else if (localPath.endsWith('.yml') || localPath.endsWith('.yaml')) {
    args.push('--content-type', 'text/yaml; charset=utf-8');
  }
  execFileSync('aws', args, { stdio: 'inherit' });
}

async function main() {
  requireAwsCli();

  if (!fs.existsSync(RELEASE_DIR)) {
    console.error(`ERROR: No release directory at ${RELEASE_DIR}. Run npm run build first.`);
    process.exit(1);
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'york-s3-upload-'));
  /** @type {string[]} */
  const urls = [];

  try {
    const dmgs = discoverDmgs();
    const apps = discoverAndZipApps(tmpDir);
    const exes = discoverExes();
    const all = [...dmgs, ...apps, ...exes];

    if (all.length === 0) {
      console.error(
        'ERROR: No .dmg, .app, or Windows .exe artifacts found in release/. Run npm run build first.'
      );
      process.exit(1);
    }

    console.log(`\n[upload-s3] Uploading ${all.length} artifact(s) for v${VERSION}`);
    console.log(`  bucket: s3://${BUCKET}`);
    console.log(`  region: ${REGION}`);

    for (const artifact of all) {
      console.log(`\n[upload-s3] ${artifact.label}`);
      uploadFile(artifact.localPath, artifact.versionedKey);
      uploadFile(artifact.localPath, artifact.latestKey);
      urls.push(publicUrl(artifact.versionedKey));
      urls.push(publicUrl(artifact.latestKey));
    }

    const notesPath = path.join(tmpDir, 'RELEASE_NOTES.md');
    const { previousTag } = generateReleaseNotes(notesPath);
    const notesVersionedKey = `${PREFIX}/${VERSION}/RELEASE_NOTES.md`;
    const notesLatestKey = `${PREFIX}/latest/RELEASE_NOTES.md`;

    console.log(
      `\n[upload-s3] RELEASE_NOTES.md` +
        (previousTag ? ` (since ${previousTag})` : ' (initial release)')
    );
    uploadFile(notesPath, notesVersionedKey);
    uploadFile(notesPath, notesLatestKey);
    urls.push(publicUrl(notesVersionedKey));
    urls.push(publicUrl(notesLatestKey));

    if (apps.length > 0) {
      console.log('\n[upload-s3] Re-checking uploaded mac zip SHA-512 before publishing the feed');
      for (const appZip of apps) {
        await verifyUploadedObjectMatchesLocal(appZip.versionedKey, appZip.localPath);
        await verifyUploadedObjectMatchesLocal(appZip.latestKey, appZip.localPath);
      }

      const ymlPath = path.join(tmpDir, 'latest-mac.yml');
      const yml = buildLatestMacYml({
        version: VERSION,
        files: buildMacUpdateFiles(apps),
        releaseDate: new Date().toISOString(),
      });
      fs.writeFileSync(ymlPath, yml, 'utf8');

      const ymlVersionedKey = `${PREFIX}/${VERSION}/latest-mac.yml`;
      const ymlLatestKey = `${PREFIX}/latest/latest-mac.yml`;

      console.log(`\n[upload-s3] latest-mac.yml (v${VERSION})`);
      uploadFile(ymlPath, ymlVersionedKey);
      uploadFile(ymlPath, ymlLatestKey);
      urls.push(publicUrl(ymlVersionedKey));
      urls.push(publicUrl(ymlLatestKey));
    } else if (dmgs.length > 0 || process.platform === 'darwin') {
      console.warn(
        '\n[upload-s3] WARNING: No mac zip artifacts — skipped latest-mac.yml (auto-update feed unchanged).'
      );
    }

    if (exes.length > 0) {
      const ymlPath = path.join(tmpDir, 'latest-win.yml');
      const yml = buildLatestMacYml({
        version: VERSION,
        files: exes.map((exe) => {
          const digest = fileDigest(exe.localPath);
          return {
            url: exe.stableFilename,
            sha512: digest.sha512,
            size: digest.size,
          };
        }),
        releaseDate: new Date().toISOString(),
      });
      fs.writeFileSync(ymlPath, yml, 'utf8');

      const ymlVersionedKey = `${PREFIX}/${VERSION}/latest-win.yml`;
      const ymlLatestKey = `${PREFIX}/latest/latest-win.yml`;

      console.log(`\n[upload-s3] latest-win.yml (v${VERSION})`);
      uploadFile(ymlPath, ymlVersionedKey);
      uploadFile(ymlPath, ymlLatestKey);
      urls.push(publicUrl(ymlVersionedKey));
      urls.push(publicUrl(ymlLatestKey));
    }

    createReleaseTag();

    console.log('\n════════════════════════════════════════');
    console.log(`  Upload complete — York GrowthOS v${VERSION}`);
    console.log('════════════════════════════════════════');
    console.log('\nPublic URLs:\n');
    for (const url of urls) {
      console.log(`  ${url}`);
    }
    console.log('');

    if (process.env.GITHUB_STEP_SUMMARY) {
      const lines = [
        `## York GrowthOS v${VERSION} — S3 upload`,
        '',
        '### Public URLs',
        '',
        ...urls.map((url) => `- ${url}`),
        '',
      ];
      fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, lines.join('\n'), 'utf8');
    }
  } finally {
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {
      // best-effort cleanup
    }
  }
}

main().catch((err) => {
  console.error('\n[upload-s3] ERROR:', err instanceof Error ? err.message : err);
  process.exit(1);
});
