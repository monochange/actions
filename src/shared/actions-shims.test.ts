import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

import * as coreShim from './actions-core';
import * as execShim from './actions-exec';

describe('zero-dependency actions shims', () => {
  const originalEnv = { ...process.env };
  const tempDirs: string[] = [];

  afterEach(() => {
    vi.restoreAllMocks();
    process.exitCode = undefined;

    for (const key of Object.keys(process.env)) {
      if (!(key in originalEnv)) {
        delete process.env[key];
      }
    }

    Object.assign(process.env, originalEnv);

    while (tempDirs.length > 0) {
      const dir = tempDirs.pop();

      if (dir) {
        rmSync(dir, { recursive: true, force: true });
      }
    }
  });

  it('reads inputs, writes outputs, appends paths, masks secrets, and writes summaries', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'actions-shim-'));
    tempDirs.push(dir);
    const outputFile = join(dir, 'github_output');
    const pathFile = join(dir, 'github_path');
    const summaryFile = join(dir, 'github_summary');
    writeFileSync(outputFile, '', 'utf8');
    writeFileSync(pathFile, '', 'utf8');
    writeFileSync(summaryFile, '', 'utf8');

    process.env.INPUT_MY_KEY = '  hello  ';
    process.env.GITHUB_OUTPUT = outputFile;
    process.env.GITHUB_PATH = pathFile;
    process.env.GITHUB_STEP_SUMMARY = summaryFile;

    expect(coreShim.getInput('my key')).toBe('hello');
    expect(coreShim.getInput('my key', { trimWhitespace: false })).toBe('  hello  ');
    expect(() => coreShim.getInput('missing', { required: true })).toThrow(
      'Input required and not supplied: missing',
    );

    coreShim.setOutput('result', 'ok\nline2');
    const outputText = readFileSync(outputFile, 'utf8');
    expect(outputText).toMatch(
      /^result<<ghadelimiter_[\da-f-]+\nok\nline2\nghadelimiter_[\da-f-]+\n$/u,
    );

    coreShim.addPath('/custom/bin');
    expect(readFileSync(pathFile, 'utf8')).toContain('/custom/bin');
    expect(process.env.PATH?.startsWith('/custom/bin')).toBe(true);

    const stdoutSpy = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    coreShim.setSecret('top-secret');
    coreShim.info('hello');
    coreShim.warning('careful');
    coreShim.notice('note');
    coreShim.setFailed('boom');
    expect(process.exitCode).toBe(1);
    expect(stdoutSpy).toHaveBeenCalledWith('::add-mask::top-secret\n');
    expect(stdoutSpy).toHaveBeenCalledWith('hello\n');
    expect(stdoutSpy).toHaveBeenCalledWith('::warning::careful\n');
    expect(stdoutSpy).toHaveBeenCalledWith('::notice::note\n');
    expect(stdoutSpy).toHaveBeenCalledWith('::error::boom\n');

    await coreShim.summary.addRaw('## Summary', true).write();
    expect(readFileSync(summaryFile, 'utf8')).toBe('## Summary\n');
  });

  it('covers fallback commands, error inputs, delimiter collisions, windows EOL, and summary options', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'actions-shim-extra-'));
    tempDirs.push(dir);
    const outputFile = join(dir, 'github_output');
    const summaryFile = join(dir, 'github_summary');
    writeFileSync(outputFile, '', 'utf8');
    writeFileSync(summaryFile, 'initial', 'utf8');

    const stdoutSpy = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);

    // Non-file fallback for setOutput and addPath, plus toCommandValue / escapeProperty branches
    delete process.env.GITHUB_OUTPUT;
    delete process.env.GITHUB_PATH;
    delete process.env.PATH;

    coreShim.setOutput('key:a,b%\r\n', null);
    expect(stdoutSpy).toHaveBeenLastCalledWith('::set-output name=key%3Aa%2Cb%25%0D%0A::\n');

    coreShim.setOutput('empty', undefined);
    expect(stdoutSpy).toHaveBeenLastCalledWith('::set-output name=empty::\n');

    coreShim.setOutput('obj', { count: 2 });
    expect(stdoutSpy).toHaveBeenLastCalledWith('::set-output name=obj::{"count":2}\n');

    coreShim.addPath('/first/bin');
    expect(stdoutSpy).toHaveBeenLastCalledWith('::add-path::/first/bin\n');
    expect(process.env.PATH).toBe('/first/bin:');

    // Error instances for warning, error, notice, setFailed
    coreShim.warning(new Error('warn err'));
    expect(stdoutSpy).toHaveBeenLastCalledWith('::warning::Error: warn err\n');
    coreShim.error(new Error('err obj'));
    expect(stdoutSpy).toHaveBeenLastCalledWith('::error::Error: err obj\n');
    coreShim.notice(new Error('notice err'));
    expect(stdoutSpy).toHaveBeenLastCalledWith('::notice::Error: notice err\n');
    coreShim.setFailed(new Error('fail err'));
    expect(stdoutSpy).toHaveBeenLastCalledWith('::error::Error: fail err\n');

    // Delimiter collision validation in prepareKeyValueMessage
    process.env.GITHUB_OUTPUT = outputFile;
    vi.spyOn(globalThis.crypto, 'randomUUID').mockReturnValue(
      '11111111-1111-1111-1111-111111111111',
    );
    expect(() => {
      coreShim.setOutput('ghadelimiter_11111111-1111-1111-1111-111111111111', 'val');
    }).toThrow('name should not contain the delimiter');
    expect(() => {
      coreShim.setOutput('safe', 'prefix ghadelimiter_11111111-1111-1111-1111-111111111111');
    }).toThrow('value should not contain the delimiter');

    // Summary methods: addRaw default addEOL=false, stringify, emptyBuffer, overwrite, missing env
    coreShim.summary.emptyBuffer().addRaw('hello');
    expect(coreShim.summary.stringify()).toBe('hello');
    coreShim.summary.emptyBuffer();
    expect(coreShim.summary.stringify()).toBe('');

    delete process.env.GITHUB_STEP_SUMMARY;
    await expect(coreShim.summary.addRaw('x').write()).rejects.toThrow(
      'Unable to find environment variable for $GITHUB_STEP_SUMMARY',
    );

    process.env.GITHUB_STEP_SUMMARY = summaryFile;
    await coreShim.summary.emptyBuffer().addRaw('replaced').write({ overwrite: true });
    expect(readFileSync(summaryFile, 'utf8')).toBe('replaced');

    // Windows platform branches for EOL and PATH delimiter
    const originalPlatform = process.platform;
    Object.defineProperty(process, 'platform', { configurable: true, value: 'win32' });

    try {
      coreShim.info('win-line');
      expect(stdoutSpy).toHaveBeenLastCalledWith('win-line\r\n');
      coreShim.addPath(String.raw`C:\bin`);
      expect(String(process.env.PATH).startsWith(String.raw`C:\bin;`)).toBe(true);
    } finally {
      Object.defineProperty(process, 'platform', { configurable: true, value: originalPlatform });
    }
  });

  it('captures stdout, stderr, and exit codes in exec and getExecOutput', async () => {
    const out = await execShim.getExecOutput(
      process.execPath,
      ['-e', 'process.stdout.write("hi"); process.stderr.write("err");'],
      { silent: true },
    );
    expect(out).toEqual({ exitCode: 0, stdout: 'hi', stderr: 'err' });

    const nonZero = await execShim.getExecOutput(process.execPath, ['-e', 'process.exit(3)'], {
      ignoreReturnCode: true,
      silent: true,
    });
    expect(nonZero.exitCode).toBe(3);

    await expect(
      execShim.exec(process.execPath, ['-e', 'process.exit(2)'], { silent: true }),
    ).rejects.toThrow('failed with exit code 2');
  });

  it('streams non-silent output, invokes custom listeners, handles defaults, signals, and spawn errors', async () => {
    const stdoutSpy = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    const stderrSpy = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    const seenStdout: string[] = [];
    const seenStderr: string[] = [];

    const out = await execShim.getExecOutput(
      process.execPath,
      ['-e', 'process.stdout.write("out"); process.stderr.write("err");'],
      {
        listeners: {
          stderr: (chunk) => seenStderr.push(chunk.toString('utf8')),
          stdout: (chunk) => seenStdout.push(chunk.toString('utf8')),
        },
      },
    );

    expect(out).toEqual({ exitCode: 0, stdout: 'out', stderr: 'err' });
    expect(seenStdout.join('')).toBe('out');
    expect(seenStderr.join('')).toBe('err');
    expect(stdoutSpy).toHaveBeenCalled();
    expect(stderrSpy).toHaveBeenCalled();

    // Default arguments on exec and getExecOutput
    expect(await execShim.exec('true')).toBe(0);
    const defaultOutput = await execShim.getExecOutput('true');
    expect(defaultOutput.exitCode).toBe(0);

    // Signal termination (close event receives code === null -> status 1)
    const signaled = await execShim.exec(
      process.execPath,
      ['-e', 'process.kill(process.pid, "SIGKILL")'],
      { ignoreReturnCode: true, silent: true },
    );
    expect(signaled).toBe(1);

    // Quoted paths, inline args, multiple spaces, and escaped quotes/backslashes
    const quotedResult = await execShim.getExecOutput(
      String.raw`${JSON.stringify(process.execPath)}   -e "process.stdout.write(process.argv.slice(1).join('|'))" "a\"b" "c\\d" "e\f"`,
      ['extra'],
      { silent: true },
    );
    expect(quotedResult).toEqual({
      exitCode: 0,
      stderr: '',
      stdout: String.raw`a"b|c\\d|e\f|extra`,
    });

    await expect(execShim.exec('   ')).rejects.toThrow(
      "Parameter 'commandLine' cannot be null or empty.",
    );

    // Spawn error rejection
    await expect(execShim.exec('/nonexistent-monochange-binary-for-test')).rejects.toThrow();
  });
});
