import { spawn } from 'node:child_process';

export interface ExecOptions {
  cwd?: string;
  env?: Record<string, string>;
  ignoreReturnCode?: boolean;
  silent?: boolean;
  listeners?: {
    stdout?: (data: Buffer) => void;
    stderr?: (data: Buffer) => void;
  };
}

export interface ExecOutput {
  exitCode: number;
  stdout: string;
  stderr: string;
}

function parseCommandLine(commandLine: string): string[] {
  const tokens: string[] = [];
  let inQuotes = false;
  let escaped = false;
  let current = '';

  const append = (char: string): void => {
    if (escaped && char !== '"') {
      current += '\\';
    }

    current += char;
    escaped = false;
  };

  for (const char of commandLine) {
    if (char === '"') {
      if (escaped) {
        append(char);
      } else {
        inQuotes = !inQuotes;
      }
    } else if (char === '\\' && escaped) {
      append(char);
    } else if (char === '\\' && inQuotes) {
      escaped = true;
    } else if (char === ' ' && !inQuotes) {
      if (current.length > 0) {
        tokens.push(current);
        current = '';
      }
    } else {
      append(char);
    }
  }

  if (current.length > 0) {
    tokens.push(current.trim());
  }

  return tokens;
}

export async function exec(
  commandLine: string,
  args: string[] = [],
  options: ExecOptions = {},
): Promise<number> {
  const [toolPath, ...inlineArgs] = parseCommandLine(commandLine);

  if (!toolPath) {
    throw new Error("Parameter 'commandLine' cannot be null or empty.");
  }

  const spawnArgs = [...inlineArgs, ...args];

  return new Promise<number>((resolve, reject) => {
    const child = spawn(toolPath, spawnArgs, {
      cwd: options.cwd,
      env: options.env ?? process.env,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });

    child.stdout.on('data', (chunk: Buffer) => {
      if (!options.silent) {
        process.stdout.write(chunk);
      }

      options.listeners?.stdout?.(chunk);
    });

    child.stderr.on('data', (chunk: Buffer) => {
      if (!options.silent) {
        process.stderr.write(chunk);
      }

      options.listeners?.stderr?.(chunk);
    });

    child.on('error', (err) => {
      reject(err);
    });

    child.on('close', (code) => {
      const status = typeof code === 'number' ? code : 1;

      if (status !== 0 && !options.ignoreReturnCode) {
        reject(new Error(`The process '${toolPath}' failed with exit code ${status}`));

        return;
      }

      resolve(status);
    });
  });
}

export async function getExecOutput(
  commandLine: string,
  args: string[] = [],
  options: ExecOptions = {},
): Promise<ExecOutput> {
  const stdoutChunks: Buffer[] = [];
  const stderrChunks: Buffer[] = [];

  const exitCode = await exec(commandLine, args, {
    ...options,
    listeners: {
      stdout(data) {
        stdoutChunks.push(data);
        options.listeners?.stdout?.(data);
      },
      stderr(data) {
        stderrChunks.push(data);
        options.listeners?.stderr?.(data);
      },
    },
  });

  return {
    exitCode,
    stdout: Buffer.concat(stdoutChunks).toString('utf8'),
    stderr: Buffer.concat(stderrChunks).toString('utf8'),
  };
}
