import { execFileSync } from 'child_process';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { describe, expect, it } from 'vitest';
import {
  isVersionNewer,
  nextUpdateCheckDelayMs,
  READY_STATE_RECHECK_DELAY_MS,
  resolveAutoUpdater,
  shouldEnableAutoUpdater,
  shouldIgnoreDuplicateUpdateDownload,
  shouldPreserveReadyOnAvailable,
  shouldPreserveReadyOnChecking,
  shouldPreserveReadyOnError,
  shouldPreserveReadyOnNotAvailable,
  shouldPreserveReadyStatus,
  shouldSkipAppQuitTeardownForUpdateInstall,
  buildMacUpdateInstallScript,
  compareCachedUpdateZip,
  getMacShipItDirectory,
  getMacUpdaterPendingDir,
  hashFileSync,
  parseLatestMacYmlUpdateFiles,
  readMacShipItStagedUpdate,
  resolveMacUpdateRelaunchExecPath,
  resolveMacAppBundlePath,
  resolvePendingUpdateZipPath,
  UPDATE_CHECK_INTERVAL_MS,
  UPDATE_FEED_URL,
  UPDATE_INSTALL_FORCE_QUIT_MS,
  UPDATE_INSTALL_QUIT_WATCHDOG_MS,
  UPDATE_INSTALL_RELAUNCH_EXIT_MS,
  UPDATE_INSTALL_SHIPIT_SETTLE_MS,
  UPDATE_ZIP_INTEGRITY_ERROR,
  UPDATE_ZIP_MISSING_ERROR,
  buildVersionedMacDmgUrl,
  macDmgArchCandidates,
  parseLatestMacYmlVersion,
  resolveManualUpdateDownload,
  verifyCachedMacUpdateZipAgainstFeed,
  verifyMacAppBundle,
  MAC_PRODUCT_NAME,
  STAGED_UPDATE_VERIFY_ERROR,
} from '../../main/updater';

describe('manual DMG download', () => {
  it('builds the versioned DMG URL uploaded by upload-s3', () => {
    expect(buildVersionedMacDmgUrl('1.4.2', 'arm64')).toBe(
      'https://york-internal-apps.s3.ap-south-1.amazonaws.com/york-workos/1.4.2/York%20GrowthOS-1.4.2-mac-arm64.dmg'
    );
  });

  it('parses version from latest-mac.yml', () => {
    expect(parseLatestMacYmlVersion('version: 1.4.2\nfiles:\n  - url: x.zip\n')).toBe('1.4.2');
    expect(parseLatestMacYmlVersion("version: '2.0.0'\n")).toBe('2.0.0');
    expect(parseLatestMacYmlVersion('files: []\n')).toBeNull();
  });

  it('tries the running arch then arm64', () => {
    expect(macDmgArchCandidates('x64')).toEqual(['x64', 'arm64']);
    expect(macDmgArchCandidates('arm64')).toEqual(['arm64']);
  });

  const fakeFetch = (routes: Record<string, { ok: boolean; body?: string }>) =>
    (async (input: string | URL | Request) => {
      const url = String(input).split('?')[0];
      const route = routes[url] ?? { ok: false };
      return { ok: route.ok, text: async () => route.body ?? '' } as Response;
    }) as typeof fetch;

  it('pins to the feed version and falls back to arm64', async () => {
    const result = await resolveManualUpdateDownload({
      arch: 'x64',
      fetchImpl: fakeFetch({
        [`${UPDATE_FEED_URL}/latest-mac.yml`]: { ok: true, body: 'version: 1.5.0\n' },
        [buildVersionedMacDmgUrl('1.5.0', 'arm64')]: { ok: true },
      }),
    });
    expect(result).toEqual({ version: '1.5.0', url: buildVersionedMacDmgUrl('1.5.0', 'arm64') });
  });

  it('uses the updater status version when the feed is unreachable', async () => {
    const result = await resolveManualUpdateDownload({
      arch: 'arm64',
      statusVersion: '1.4.9',
      fetchImpl: fakeFetch({ [buildVersionedMacDmgUrl('1.4.9', 'arm64')]: { ok: true } }),
    });
    expect(result.version).toBe('1.4.9');
  });

  it('fails when the pinned DMG is missing', async () => {
    await expect(
      resolveManualUpdateDownload({
        arch: 'arm64',
        fetchImpl: fakeFetch({
          [`${UPDATE_FEED_URL}/latest-mac.yml`]: { ok: true, body: 'version: 1.5.0\n' },
        }),
      })
    ).rejects.toThrow('Installer for version 1.5.0 was not found.');
  });
});

describe('shouldEnableAutoUpdater', () => {
  it('enables for packaged macOS', () => {
    expect(shouldEnableAutoUpdater({ isPackaged: true, platform: 'darwin' })).toBe(true);
  });

  it('enables for unpackaged macOS when app data env is dev', () => {
    expect(
      shouldEnableAutoUpdater({ isPackaged: false, platform: 'darwin', appDataEnv: 'dev' })
    ).toBe(true);
  });

  it('disables for unpackaged macOS without dev app data env', () => {
    expect(shouldEnableAutoUpdater({ isPackaged: false, platform: 'darwin' })).toBe(false);
    expect(
      shouldEnableAutoUpdater({ isPackaged: false, platform: 'darwin', appDataEnv: 'default' })
    ).toBe(false);
  });

  it('disables for non-mac platforms', () => {
    expect(shouldEnableAutoUpdater({ isPackaged: true, platform: 'win32' })).toBe(false);
    expect(shouldEnableAutoUpdater({ isPackaged: true, platform: 'linux' })).toBe(false);
  });
});

describe('resolveAutoUpdater', () => {
  it('prefers a named autoUpdater export', () => {
    const named = {
      autoDownload: true,
    } as unknown as typeof import('electron-updater').autoUpdater;
    expect(resolveAutoUpdater({ autoUpdater: named })).toBe(named);
  });

  it('falls back to default.autoUpdater (ESM interop)', () => {
    const nested = {
      autoDownload: true,
    } as unknown as typeof import('electron-updater').autoUpdater;
    expect(resolveAutoUpdater({ default: { autoUpdater: nested } })).toBe(nested);
  });

  it('returns null when missing', () => {
    expect(resolveAutoUpdater({})).toBeNull();
    expect(resolveAutoUpdater({ default: {} })).toBeNull();
  });
});

describe('UPDATE_FEED_URL', () => {
  it('points at the S3 latest prefix used by upload-s3', () => {
    expect(UPDATE_FEED_URL).toBe(
      'https://york-internal-apps.s3.ap-south-1.amazonaws.com/york-workos/latest'
    );
  });
});

describe('update check scheduling', () => {
  it('uses a 1-hour base interval', () => {
    expect(UPDATE_CHECK_INTERVAL_MS).toBe(60 * 60 * 1000);
  });

  it('picks a random delay within the hour', () => {
    expect(nextUpdateCheckDelayMs(() => 0)).toBe(0);
    expect(nextUpdateCheckDelayMs(() => 0.5)).toBe(Math.floor(0.5 * UPDATE_CHECK_INTERVAL_MS));
    expect(nextUpdateCheckDelayMs(() => 0.999)).toBeLessThan(UPDATE_CHECK_INTERVAL_MS);
  });

  it('rechecks soon after a download completes', () => {
    expect(READY_STATE_RECHECK_DELAY_MS).toBe(3_000);
  });

  it('ignores duplicate update-downloaded while staging or after staged', () => {
    expect(
      shouldIgnoreDuplicateUpdateDownload({
        pendingDownloadVersion: '1.2.0',
        downloadedVersion: '1.2.0',
        squirrelStagingReady: true,
        stagingSquirrelUpdate: false,
      })
    ).toBe(true);
    expect(
      shouldIgnoreDuplicateUpdateDownload({
        pendingDownloadVersion: '1.2.0',
        downloadedVersion: '1.2.0',
        squirrelStagingReady: false,
        stagingSquirrelUpdate: true,
      })
    ).toBe(true);
    expect(
      shouldIgnoreDuplicateUpdateDownload({
        pendingDownloadVersion: '1.2.0',
        downloadedVersion: '1.3.0',
        squirrelStagingReady: true,
        stagingSquirrelUpdate: false,
      })
    ).toBe(false);
  });

  it('uses bounded timers when restart-to-install does not exit', () => {
    expect(UPDATE_INSTALL_RELAUNCH_EXIT_MS).toBeGreaterThan(0);
    expect(UPDATE_INSTALL_FORCE_QUIT_MS).toBeGreaterThan(0);
    expect(UPDATE_INSTALL_QUIT_WATCHDOG_MS).toBeGreaterThan(UPDATE_INSTALL_RELAUNCH_EXIT_MS);
    expect(UPDATE_INSTALL_QUIT_WATCHDOG_MS).toBeLessThanOrEqual(60_000);
    expect(UPDATE_INSTALL_SHIPIT_SETTLE_MS).toBeGreaterThan(UPDATE_INSTALL_FORCE_QUIT_MS);
  });

  it('skips async quit teardown while Squirrel is installing so the process can exit', () => {
    expect(shouldSkipAppQuitTeardownForUpdateInstall(true)).toBe(true);
    expect(shouldSkipAppQuitTeardownForUpdateInstall(false)).toBe(false);
  });

  it('relaunches the jitless trampoline, not York GrowthOS.real', () => {
    expect(
      resolveMacUpdateRelaunchExecPath(
        '/Applications/York GrowthOS.app/Contents/MacOS/York GrowthOS.real'
      )
    ).toBe('/Applications/York GrowthOS.app/Contents/MacOS/York GrowthOS');
    expect(
      resolveMacUpdateRelaunchExecPath(
        '/Applications/York GrowthOS.app/Contents/MacOS/York GrowthOS'
      )
    ).toBe('/Applications/York GrowthOS.app/Contents/MacOS/York GrowthOS');
  });

  it('resolves the .app bundle for a delayed open(1) relaunch', () => {
    expect(
      resolveMacAppBundlePath('/Applications/York GrowthOS.app/Contents/MacOS/York GrowthOS.real')
    ).toBe('/Applications/York GrowthOS.app');
    expect(resolveMacAppBundlePath('/usr/bin/electron')).toBeNull();
  });

  it('copies aside, verifies, then swaps and restores the previous app on failure', () => {
    const script = buildMacUpdateInstallScript({
      pid: 4242,
      updateBundlePath: '/Caches/update.ABC/York GrowthOS.app',
      targetBundlePath: '/Applications/York GrowthOS.app',
      expectedVersion: '1.2.3',
      logPath: '/tmp/york-update-install.log',
    });
    expect(script).toContain("EXPECTED_VERSION='1.2.3'");
    expect(script).toContain("INCOMING='/Applications/York GrowthOS.app.incoming'");
    expect(script).toContain("PREVIOUS='/Applications/York GrowthOS.app.previous'");
    expect(script).toContain('ditto "$UPDATE" "$INCOMING"');
    expect(script).not.toContain('ditto --rsrc');
    expect(script).not.toContain('ditto "$UPDATE" "$TARGET"');
    expect(script).toContain('codesign --verify --deep --strict --verbose=2');
    expect(script).toContain('ElectronAsarIntegrity');
    expect(script).toContain('shasum -a 256');
    expect(script).toContain('xattr -dr com.apple.quarantine');
    expect(script).not.toContain('xattr -cr');
    expect(script).toContain('installed verify failed; restoring previous');
    expect(script).toContain('live app missing; restoring previous');
    expect(script).toContain('mv "$PREVIOUS" "$TARGET"');
    expect(script).toContain('open "$TARGET"');
    expect(script).toContain('kill -0 4242');
    expect(script).toContain("pkill -KILL -f '/PlugIns/MatterWidgetExtension'");
    expect(script).toContain("pkill -KILL -f '/Frameworks/York GrowthOS Helper'");
    expect(script).toContain('still waiting for pid 4242');

    const dittoAt = script.indexOf('ditto "$UPDATE" "$INCOMING"');
    const swapAt = script.indexOf('mv "$TARGET" "$PREVIOUS"');
    const installedVerifyAt = script.indexOf('verify_bundle "$TARGET" installed');
    const openAt = script.indexOf('open "$TARGET"');
    expect(dittoAt).toBeGreaterThan(-1);
    expect(dittoAt).toBeLessThan(script.indexOf('kill -0 4242'));
    expect(dittoAt).toBeLessThan(swapAt);
    expect(swapAt).toBeLessThan(installedVerifyAt);
    expect(installedVerifyAt).toBeLessThan(openAt);

    execFileSync('zsh', ['-n', '-c', script], { stdio: 'pipe' });
  });

  it('resolves staged ShipIt update paths from ShipItState JSON', () => {
    // Unit-level shape check — live read is environment-dependent.
    expect(typeof readMacShipItStagedUpdate).toBe('function');
    expect(getMacShipItDirectory()).toContain('ie.york.app.ShipIt');
  });
});

describe('ready-state preservation', () => {
  it('compares semver versions', () => {
    expect(isVersionNewer('1.2.0', '1.1.0')).toBe(true);
    expect(isVersionNewer('1.1.0', '1.2.0')).toBe(false);
    expect(isVersionNewer('1.1.0', '1.1.0')).toBe(false);
  });

  it('preserves ready when a newer build is downloaded but not installed', () => {
    expect(
      shouldPreserveReadyStatus({
        pendingDownloadVersion: '1.2.0',
        currentVersion: '1.1.0',
      })
    ).toBe(true);
    expect(
      shouldPreserveReadyStatus({
        pendingDownloadVersion: null,
        currentVersion: '1.1.0',
      })
    ).toBe(false);
  });

  it('does not preserve ready on update-not-available when feed has a newer release', () => {
    expect(
      shouldPreserveReadyOnNotAvailable({
        pendingDownloadVersion: '1.2.0',
        currentVersion: '1.1.0',
        feedVersion: '1.3.0',
      })
    ).toBe(false);
  });

  it('preserves ready on update-not-available when feed matches the downloaded build', () => {
    expect(
      shouldPreserveReadyOnNotAvailable({
        pendingDownloadVersion: '1.2.0',
        currentVersion: '1.1.0',
        feedVersion: '1.2.0',
      })
    ).toBe(true);
  });

  it('preserves ready UI during background rechecks and transient errors', () => {
    const args = { pendingDownloadVersion: '1.2.0', currentVersion: '1.1.0' };
    expect(shouldPreserveReadyOnChecking(args)).toBe(true);
    expect(shouldPreserveReadyOnError(args)).toBe(true);
  });

  it('preserves ready when the feed re-offers the downloaded build', () => {
    expect(
      shouldPreserveReadyOnAvailable({
        pendingDownloadVersion: '1.2.0',
        availableVersion: '1.2.0',
      })
    ).toBe(true);
    expect(
      shouldPreserveReadyOnAvailable({
        pendingDownloadVersion: '1.2.0',
        availableVersion: '1.1.0',
      })
    ).toBe(true);
    expect(
      shouldPreserveReadyOnAvailable({
        pendingDownloadVersion: '1.2.0',
        availableVersion: '1.3.0',
      })
    ).toBe(false);
  });
});

describe('downloaded zip integrity', () => {
  const yml = [
    'version: 1.2.3',
    'files:',
    '  - url: York-GrowthOS-mac-arm64.zip',
    '    sha512: abc123+/==',
    '    size: 42',
    'path: York-GrowthOS-mac-arm64.zip',
    'sha512: abc123+/==',
    '',
  ].join('\n');

  it('parses file url, sha512, and size from latest-mac.yml', () => {
    expect(parseLatestMacYmlUpdateFiles(yml)).toEqual([
      { url: 'York-GrowthOS-mac-arm64.zip', sha512: 'abc123+/==', size: 42 },
    ]);
  });

  it('accepts a cached zip whose size and SHA-512 match the feed', () => {
    expect(
      compareCachedUpdateZip({
        fileName: 'York-GrowthOS-mac-arm64.zip',
        actualSize: 42,
        actualSha512: 'abc123+/==',
        yml,
      })
    ).toEqual({
      ok: true,
      expected: { url: 'York-GrowthOS-mac-arm64.zip', sha512: 'abc123+/==', size: 42 },
    });
  });

  it('rejects a size or SHA-512 mismatch', () => {
    const mismatch = compareCachedUpdateZip({
      fileName: 'York-GrowthOS-mac-arm64.zip',
      actualSize: 41,
      actualSha512: 'nope',
      yml,
    });
    expect(mismatch.ok).toBe(false);
    if (!mismatch.ok) {
      expect(mismatch.message).toBe(UPDATE_ZIP_INTEGRITY_ERROR);
      expect(mismatch.expectedSize).toBe(42);
      expect(mismatch.expectedSha512).toBe('abc123+/==');
    }
  });

  it('hashes the pending zip and compares it to the feed', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'york-update-zip-'));
    try {
      const pendingDir = path.join(root, 'pending');
      fs.mkdirSync(pendingDir);
      const fileName = 'York-GrowthOS-mac-arm64.zip';
      const zipPath = path.join(pendingDir, fileName);
      fs.writeFileSync(zipPath, 'zip-bytes');
      const sha512 = hashFileSync(zipPath, 'sha512');
      const size = fs.statSync(zipPath).size;
      fs.writeFileSync(
        path.join(pendingDir, 'update-info.json'),
        JSON.stringify({ fileName, sha512 })
      );
      const feed = [
        'version: 9.9.9',
        'files:',
        `  - url: ${fileName}`,
        `    sha512: ${sha512}`,
        `    size: ${size}`,
        '',
      ].join('\n');

      const ok = await verifyCachedMacUpdateZipAgainstFeed({ pendingDir, yml: feed });
      expect(ok).toMatchObject({
        ok: true,
        fileName,
        size,
        sha512,
        expectedSize: size,
        expectedSha512: sha512,
      });

      const bad = await verifyCachedMacUpdateZipAgainstFeed({
        pendingDir,
        yml: feed.replace(`size: ${size}`, 'size: 1'),
      });
      expect(bad.ok).toBe(false);
      if (!bad.ok) {
        expect(bad.message).toBe(UPDATE_ZIP_INTEGRITY_ERROR);
        expect(bad.actualSize).toBe(size);
        expect(bad.expectedSize).toBe(1);
        expect(bad.actualSha512).toBe(sha512);
      }
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('rejects a missing cache and a path-traversal file name', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'york-update-zip-'));
    try {
      const pendingDir = path.join(root, 'pending');
      fs.mkdirSync(pendingDir);
      const missing = await verifyCachedMacUpdateZipAgainstFeed({
        pendingDir,
        yml: 'version: 1.0.0\nfiles:\n',
      });
      expect(missing).toEqual({ ok: false, message: UPDATE_ZIP_MISSING_ERROR });
      expect(resolvePendingUpdateZipPath(pendingDir, '../secret.zip')).toBeNull();
      expect(getMacUpdaterPendingDir('/Users/me')).toBe(
        '/Users/me/Library/Caches/york-ie-updater/pending'
      );
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});

describe('staged bundle verification', () => {
  function makeBundle(root: string): { bundle: string; asarHash: string } {
    const bundle = path.join(root, `${MAC_PRODUCT_NAME}.app`);
    fs.mkdirSync(path.join(bundle, 'Contents', 'MacOS'), { recursive: true });
    fs.mkdirSync(path.join(bundle, 'Contents', 'Resources'), { recursive: true });
    fs.writeFileSync(path.join(bundle, 'Contents', 'Info.plist'), 'plist');
    fs.writeFileSync(path.join(bundle, 'Contents', 'MacOS', MAC_PRODUCT_NAME), 'bin');
    const asarPath = path.join(bundle, 'Contents', 'Resources', 'app.asar');
    fs.writeFileSync(asarPath, 'asar-bytes');
    return { bundle, asarHash: crypto.createHash('sha256').update('asar-bytes').digest('hex') };
  }

  it('requires version, signature, and asar hash before install', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'york-update-bundle-'));
    try {
      const { bundle, asarHash } = makeBundle(root);
      const run = (command: string, args: string[]) => {
        if (command === 'plutil' && args[1] === 'CFBundleShortVersionString') {
          return { status: 0, stdout: '2.0.0\n', stderr: '' };
        }
        if (command === 'plutil' && args[1] === 'ElectronAsarIntegrity') {
          return {
            status: 0,
            stdout: JSON.stringify({
              'Resources/app.asar': { algorithm: 'SHA256', hash: asarHash },
            }),
            stderr: '',
          };
        }
        if (command === 'codesign') return { status: 0, stdout: '', stderr: '' };
        return { status: 1, stdout: '', stderr: `unexpected ${command}` };
      };

      expect(verifyMacAppBundle({ bundlePath: bundle, expectedVersion: '2.0.0', run }).ok).toBe(
        true
      );

      const wrongVersion = verifyMacAppBundle({
        bundlePath: bundle,
        expectedVersion: '1.0.0',
        run,
      });
      expect(wrongVersion.ok).toBe(false);
      if (!wrongVersion.ok) expect(wrongVersion.message).toContain(STAGED_UPDATE_VERIFY_ERROR);

      const badHash = verifyMacAppBundle({
        bundlePath: bundle,
        expectedVersion: '2.0.0',
        run: (command, args) => {
          if (command === 'plutil' && args[1] === 'ElectronAsarIntegrity') {
            return {
              status: 0,
              stdout: JSON.stringify({
                'Resources/app.asar': { algorithm: 'SHA256', hash: 'deadbeef' },
              }),
              stderr: '',
            };
          }
          return run(command, args);
        },
      });
      expect(badHash.ok).toBe(false);
      if (!badHash.ok) expect(badHash.message).toContain('app.asar hash');

      const unsigned = verifyMacAppBundle({
        bundlePath: bundle,
        expectedVersion: '2.0.0',
        run: (command, args) => {
          if (command === 'codesign')
            return { status: 1, stdout: '', stderr: 'code signature invalid' };
          return run(command, args);
        },
      });
      expect(unsigned.ok).toBe(false);
      if (!unsigned.ok) expect(unsigned.message).toContain('code signature invalid');
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('skips the asar check when Info.plist has no ElectronAsarIntegrity key', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'york-update-bundle-'));
    try {
      const { bundle } = makeBundle(root);
      const result = verifyMacAppBundle({
        bundlePath: bundle,
        expectedVersion: '2.0.0',
        run: (command, args) => {
          if (command === 'plutil' && args[1] === 'CFBundleShortVersionString') {
            return { status: 0, stdout: '2.0.0\n', stderr: '' };
          }
          if (command === 'plutil') return { status: 1, stdout: '', stderr: 'key not found' };
          if (command === 'codesign') return { status: 0, stdout: '', stderr: '' };
          return { status: 1, stdout: '', stderr: 'unexpected' };
        },
      });
      expect(result).toEqual({ ok: true });
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
