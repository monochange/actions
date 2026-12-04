import { createHash } from 'node:crypto';
import {
  access,
  chmod,
  constants,
  mkdtemp,
  readFile,
  rename,
  rm,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { execRequired } from './exec';
import { monochangeRelease } from './monochange-release';

const INTEGRITY_MARKER = '.integrity';

async function readCachedBinary(
  installDir: string,
  binary: string,
  expectedIntegrity: string,
): Promise<string | undefined> {
  try {
    const recordedRaw = await readFile(join(installDir, INTEGRITY_MARKER), 'utf8');
    const recorded = recordedRaw.trim();

    if (recorded !== expectedIntegrity) {
      return undefined;
    }

    await access(binary, process.platform === 'win32' ? constants.F_OK : constants.X_OK);

    return binary;
  } catch {
    return undefined;
  }
}

/** Download only a locked artifact, without consulting consumer package-manager configuration. */
export async function installMonochange(): Promise<string> {
  const target = getMonochangeTarget({
    platform: process.platform,
    arch: process.arch,
    report: process.platform === 'linux' ? process.report.getReport() : undefined,
  });
  const { version, integrities } = monochangeRelease;
  const integrity = integrities[target];

  if (!integrity) {
    throw new Error(
      `Automatic monochange setup is unsupported on ${target}. Provide a custom command.`,
    );
  }

  const binaryName = process.platform === 'win32' ? 'monochange.exe' : 'monochange';
  const cacheKey = createHash('sha256')
    .update(`${version}:${target}:${integrity}`)
    .digest('hex')
    .slice(0, 16);
  const installDir = join(tmpdir(), `monochange-${version}-${target}-${cacheKey}`);
  const cachedBinary = join(installDir, 'package', 'bin', binaryName);

  const existing = await readCachedBinary(installDir, cachedBinary, integrity);

  if (existing) {
    return existing;
  }

  const response = await fetch(
    `https://registry.npmjs.org/@monochange/cli-${target}/-/cli-${target}-${version}.tgz`,
    { redirect: 'error', signal: AbortSignal.timeout(60_000) },
  );

  if (!response.ok) {
    throw new Error(`Could not download monochange ${version}: HTTP ${response.status}.`);
  }

  const archive = Buffer.from(await response.arrayBuffer());
  const actualIntegrity = `sha512-${createHash('sha512').update(archive).digest('base64')}`;

  // Security: verify the build's locked checksum before extracting or executing any downloaded bytes.
  if (actualIntegrity !== integrity) {
    throw new Error(`Integrity check failed for monochange ${version} (${target}).`);
  }

  const stagingDir = await mkdtemp(join(tmpdir(), 'monochange-stage-'));
  const archivePath = join(stagingDir, 'cli.tgz');
  const stagedBinary = join(stagingDir, 'package', 'bin', binaryName);

  try {
    await writeFile(archivePath, archive);
    await execRequired(
      'tar',
      ['-xzf', archivePath, '-C', stagingDir, `package/bin/${binaryName}`],
      {
        cwd: stagingDir,
      },
    );
    await Promise.all([
      chmod(stagedBinary, 0o755),
      rm(archivePath),
      writeFile(join(stagingDir, INTEGRITY_MARKER), `${integrity}\n`),
    ]);

    try {
      await rename(stagingDir, installDir);
    } catch {
      const winner = await readCachedBinary(installDir, cachedBinary, integrity);

      if (winner) {
        await rm(stagingDir, { recursive: true, force: true });

        return winner;
      }

      // Fall back to keeping the verified staging directory if atomic rename failed across mounts.
      return stagedBinary;
    }

    return cachedBinary;
  } catch (error) {
    await rm(stagingDir, { recursive: true, force: true });
    throw error;
  }
}

/** Select the native package matching the runner, including Linux libc. */
export function getMonochangeTarget(options: {
  platform: NodeJS.Platform;
  arch: string;
  report?: object | undefined;
}): string {
  const { platform, arch, report } = options;
  const base = `${platform}-${arch}`;

  if (platform === 'win32') {
    return `${base}-msvc`;
  }

  if (platform !== 'linux') {
    return base;
  }

  const glibc =
    report !== undefined &&
    'header' in report &&
    typeof report.header === 'object' &&
    report.header !== null &&
    'glibcVersionRuntime' in report.header &&
    typeof report.header.glibcVersionRuntime === 'string';

  return `${base}-${glibc ? 'gnu' : 'musl'}`;
}
