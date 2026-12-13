import * as actionsExec from '@actions/exec';

export interface ExecResult {
  exitCode: number;
  stdout: string;
  stderr: string;
}

export async function exec(
  command: string,
  args: string[],
  options?: {
    cwd?: string;
    env?: { [key: string]: string };
    ignoreReturnCode?: boolean;
    silent?: boolean;
  },
): Promise<ExecResult> {
  const stdoutChunks: Buffer[] = [];
  const stderrChunks: Buffer[] = [];

  const exitCode = await actionsExec.exec(command, args, {
    ...(options?.cwd ? { cwd: options.cwd } : {}),
    ...(options?.env ? { env: options.env } : {}),
    ignoreReturnCode: options?.ignoreReturnCode ?? true,
    silent: options?.silent ?? true,
    listeners: {
      stdout(data) {
        stdoutChunks.push(data);
      },
      stderr(data) {
        stderrChunks.push(data);
      },
    },
  });

  return {
    exitCode,
    stderr: Buffer.concat(stderrChunks).toString('utf8'),
    stdout: Buffer.concat(stdoutChunks).toString('utf8'),
  };
}

export async function execRequired(
  command: string,
  args: string[],
  options?: {
    cwd?: string;
    env?: { [key: string]: string };
    silent?: boolean;
  },
): Promise<string> {
  const result = await exec(command, args, {
    ...options,
    ignoreReturnCode: true,
  });

  if (result.exitCode !== 0) {
    const message = result.stderr.trim() || result.stdout.trim() || `${command} failed`;
    throw new Error(message);
  }

  return result.stdout.trim();
}
