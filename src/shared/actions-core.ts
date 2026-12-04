export interface InputOptions {
  required?: boolean;
  trimWhitespace?: boolean;
}

interface FsOps {
  appendFileSync: (path: string, data: string, options: { encoding: 'utf8' }) => void;
  writeFileSync: (path: string, data: string, options: { encoding: 'utf8' }) => void;
}

function getEol(): string {
  return process.platform === 'win32' ? '\r\n' : '\n';
}

function getPathDelimiter(): string {
  return process.platform === 'win32' ? ';' : ':';
}

let cachedFs: FsOps | undefined;

function getFs(): FsOps {
  cachedFs ??= process.getBuiltinModule('node:fs');

  return cachedFs;
}

function escapeData(value: unknown): string {
  return toCommandValue(value).replace(/%/gu, '%25').replace(/\r/gu, '%0D').replace(/\n/gu, '%0A');
}

function escapeProperty(value: unknown): string {
  return toCommandValue(value)
    .replace(/%/gu, '%25')
    .replace(/\r/gu, '%0D')
    .replace(/\n/gu, '%0A')
    .replace(/:/gu, '%3A')
    .replace(/,/gu, '%2C');
}

function toCommandValue(value: unknown): string {
  if (value === null || value === undefined) {
    return '';
  }

  if (typeof value === 'string') {
    return value;
  }

  return JSON.stringify(value);
}

function issueCommand(command: string, properties: Record<string, string>, message: unknown): void {
  let cmd = `::${command}`;
  const entries = Object.entries(properties);

  if (entries.length > 0) {
    cmd += ` ${entries.map(([key, val]) => `${key}=${escapeProperty(val)}`).join(',')}`;
  }

  process.stdout.write(`${cmd}::${escapeData(message)}${getEol()}`);
}

function prepareKeyValueMessage(key: string, value: unknown): string {
  const delimiterToken = `ghadelimiter_${globalThis.crypto.randomUUID()}`;
  const convertedValue = toCommandValue(value);

  if (key.includes(delimiterToken)) {
    throw new Error(`Unexpected input: name should not contain the delimiter "${delimiterToken}"`);
  }

  if (convertedValue.includes(delimiterToken)) {
    throw new Error(`Unexpected input: value should not contain the delimiter "${delimiterToken}"`);
  }

  const eol = getEol();

  return `${key}<<${delimiterToken}${eol}${convertedValue}${eol}${delimiterToken}`;
}

export function getInput(name: string, options?: InputOptions): string {
  const val = process.env[`INPUT_${name.replace(/ /gu, '_').toUpperCase()}`] ?? '';

  if (options?.required && !val) {
    throw new Error(`Input required and not supplied: ${name}`);
  }

  if (options?.trimWhitespace === false) {
    return val;
  }

  return val.trim();
}

export function setOutput(name: string, value: unknown): void {
  const filePath = process.env.GITHUB_OUTPUT;

  if (filePath) {
    getFs().appendFileSync(filePath, `${prepareKeyValueMessage(name, value)}${getEol()}`, {
      encoding: 'utf8',
    });

    return;
  }

  issueCommand('set-output', { name }, toCommandValue(value));
}

export function setSecret(secret: string): void {
  issueCommand('add-mask', {}, secret);
}

export function addPath(inputPath: string): void {
  const filePath = process.env.GITHUB_PATH;

  if (filePath) {
    getFs().appendFileSync(filePath, `${inputPath}${getEol()}`, { encoding: 'utf8' });
  } else {
    issueCommand('add-path', {}, inputPath);
  }

  process.env.PATH = `${inputPath}${getPathDelimiter()}${process.env.PATH ?? ''}`;
}

export function info(message: string): void {
  process.stdout.write(`${message}${getEol()}`);
}

export function warning(message: string | Error): void {
  issueCommand('warning', {}, message instanceof Error ? message.toString() : message);
}

export function error(message: string | Error): void {
  issueCommand('error', {}, message instanceof Error ? message.toString() : message);
}

export function notice(message: string | Error): void {
  issueCommand('notice', {}, message instanceof Error ? message.toString() : message);
}

export function setFailed(message: string | Error): void {
  process.exitCode = 1;
  error(message);
}

class Summary {
  private buffer = '';

  addRaw(text: string, addEOL = false): this {
    this.buffer += text;

    if (addEOL) {
      this.buffer += getEol();
    }

    return this;
  }

  emptyBuffer(): this {
    this.buffer = '';

    return this;
  }

  stringify(): string {
    return this.buffer;
  }

  async write(options?: { overwrite?: boolean }): Promise<this> {
    const filePath = process.env.GITHUB_STEP_SUMMARY;

    if (!filePath) {
      throw new Error(
        'Unable to find environment variable for $GITHUB_STEP_SUMMARY. Check if your runtime environment supports job summaries.',
      );
    }

    const content = this.buffer;
    this.buffer = '';

    await Promise.resolve();
    const fsMod = getFs();
    (options?.overwrite ? fsMod.writeFileSync : fsMod.appendFileSync)(filePath, content, {
      encoding: 'utf8',
    });

    return this;
  }
}

export const summary = new Summary();
