import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { isRecord } from '../shared/json';

const root = fileURLToPath(new URL('../../', import.meta.url));
const bundle = join(root, 'dist/index.mjs');

/** The CLI under test: the pinned release, or a newer build from `MONOCHANGE_TEST_CLI`. */
const cli =
  process.env.MONOCHANGE_TEST_CLI ?? join(root, 'node_modules/@monochange/cli/bin/monochange.js');

export const OWNER = 'acme';
export const REPO = 'widgets';

export interface PullRequest {
  number: number;
  state: string;
  title: string;
  body: string;
  head: string;
  base: string;
}

export interface CommandResult {
  status: number;
  stdout: string;
  stderr: string;
}

export interface ActionOptions {
  env?: Record<string, string>;
  inputs?: Record<string, string>;
}

export interface ActionResult extends CommandResult {
  outputs: Record<string, string>;
}

/** Read the `name<<delimiter` blocks that the action appends to `GITHUB_OUTPUT`. */
function parseOutputs(text: string): Record<string, string> {
  return Object.fromEntries(
    [...text.matchAll(/^(.+?)<<(.+)\n([\s\S]*?)\n?\2$/gmu)].map(([, name, , value]) => [
      String(name),
      String(value),
    ]),
  );
}

async function readBody(request: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: string[] = [];

  for await (const chunk of request) {
    chunks.push(String(chunk));
  }

  const parsed: unknown = JSON.parse(chunks.join('') || '{}');

  return isRecord(parsed) ? parsed : {};
}

/**
 * A bare `origin` with one commit on `main`, and a local mock of the GitHub API
 * that serves its pull requests.
 *
 * Nothing leaves the machine: pushes go to the bare repository and every API
 * request goes to the mock.
 */
export class ScratchRepository {
  readonly directory = mkdtempSync(join(tmpdir(), 'monochange-actions-'));
  readonly remote = join(this.directory, 'origin.git');
  /**
   * Logs the arguments of every call and then runs the real CLI. The action only
   * accepts an HTTPS app, so `MOCK_HOSTED_URL` sends hosted requests to the mock.
   */
  readonly cli = join(this.directory, 'monochange');
  readonly pulls: PullRequest[] = [];
  /** Commits of `main` whose checks passed. Without any, a cut starts at `HEAD`. */
  greenCommits: string[] = [];
  /** Requests that the hosted monochange app received. */
  readonly hosted: string[] = [];

  #server: Server | undefined;
  apiUrl = '';
  #checkouts = 0;
  readonly #calls = join(this.directory, 'calls');

  static async create(files: Record<string, string>): Promise<ScratchRepository> {
    const repository = new ScratchRepository();
    writeFileSync(
      repository.cli,
      `#!/bin/sh
echo "$*" >> '${repository.#calls}'
export MONOCHANGE_HOSTED_URL="\${MOCK_HOSTED_URL:-$MONOCHANGE_HOSTED_URL}"
exec '${cli}' "$@"
`,
      { mode: 0o755 },
    );
    await repository.#serve();
    await repository.git(
      repository.directory,
      'init',
      '--quiet',
      '--bare',
      '-b',
      'main',
      'origin.git',
    );
    await repository.commitToMain(files, 'initial');

    return repository;
  }

  async dispose(): Promise<void> {
    await new Promise((resolve) => {
      this.#server?.close(resolve);
    });
    rmSync(this.directory, { force: true, recursive: true });
  }

  /** Clone `main` into a new directory without a git identity, like a fresh runner. */
  async checkout(ref = 'main'): Promise<string> {
    this.#checkouts += 1;
    const path = join(this.directory, `checkout-${this.#checkouts}`);
    await this.git(this.directory, 'clone', '--quiet', 'origin.git', path);

    if (ref !== 'main') {
      await this.git(path, 'checkout', '--quiet', ref);
    }

    return path;
  }

  async commitToMain(files: Record<string, string>, subject: string): Promise<string> {
    const path = await this.checkout();

    for (const [name, contents] of Object.entries(files)) {
      mkdirSync(dirname(join(path, name)), { recursive: true });
      writeFileSync(join(path, name), contents);
    }

    await this.git(path, 'add', '--all');
    await this.git(
      path,
      '-c',
      'user.name=Seed',
      '-c',
      'user.email=seed@example.invalid',
      'commit',
      '--quiet',
      '-m',
      subject,
    );
    await this.git(path, 'push', '--quiet', 'origin', 'HEAD:main');

    return this.git(path, 'rev-parse', 'HEAD');
  }

  /** Fast-forward the base of pull request `number` to its head, and close it. */
  async merge(number: number): Promise<PullRequest> {
    const pull = this.#pull(number);
    await this.git(this.remote, 'update-ref', `refs/heads/${pull.base}`, `refs/heads/${pull.head}`);
    pull.state = 'closed';

    return pull;
  }

  async git(cwd: string, ...args: string[]): Promise<string> {
    const result = await this.#run(['git', ...args], cwd);

    if (result.status !== 0) {
      throw new Error(`git ${args.join(' ')} failed: ${result.stderr}`);
    }

    return result.stdout.trimEnd();
  }

  async monochange(cwd: string, ...args: string[]): Promise<CommandResult> {
    return this.#run([this.cli, ...args], cwd);
  }

  /** The commit of `branch` in `origin`. */
  async tip(branch: string): Promise<string> {
    return this.git(this.remote, 'rev-parse', `refs/heads/${branch}`);
  }

  /** Every branch of `origin` with its commit. */
  async branches(): Promise<Record<string, string>> {
    const refs = await this.git(
      this.remote,
      'for-each-ref',
      '--format=%(refname:short) %(objectname)',
      'refs/heads',
    );

    return Object.fromEntries(
      refs.split('\n').map((line): [string, string] => {
        const [name, commit] = line.split(' ');

        return [String(name), String(commit)];
      }),
    );
  }

  /** The steps that changed something since the last call, in order. */
  steps(): string[] {
    const calls = existsSync(this.#calls) ? readFileSync(this.#calls, 'utf8').split('\n') : [];
    rmSync(this.#calls, { force: true });

    return calls
      .filter((call) => call.startsWith('step ') && !/ --(?:dry-run|help)\b/u.test(call))
      .map((call) => String(call.split(' ')[1]));
  }

  /** Run the built action in `cwd`, as the runner does. */
  async action(
    name: string,
    cwd: string,
    { env = {}, inputs = {} }: ActionOptions = {},
  ): Promise<ActionResult> {
    const output = join(this.directory, 'github-output');
    writeFileSync(output, '');
    const values: Record<string, string> = {
      name,
      'github-token': 'workflow-token',
      'setup-monochange': this.cli,
      ...inputs,
    };
    const result = await this.#run([process.execPath, bundle], cwd, {
      GITHUB_OUTPUT: output,
      ...Object.fromEntries(
        Object.entries(values).map(([key, value]) => [`INPUT_${key.toUpperCase()}`, value]),
      ),
      ...env,
    });

    return { ...result, outputs: parseOutputs(readFileSync(output, 'utf8')) };
  }

  async #run(
    [command, ...args]: [string, ...string[]],
    cwd: string,
    env: Record<string, string> = {},
  ): Promise<CommandResult> {
    return new Promise((resolve) => {
      execFile(
        command,
        args,
        {
          cwd,
          // Start from nothing but `PATH`, so neither the developer's git
          // settings nor the CI job around the tests can leak in.
          env: {
            PATH: String(process.env.PATH),
            HOME: this.directory,
            TMPDIR: this.directory,
            GIT_CONFIG_GLOBAL: '/dev/null',
            GIT_CONFIG_NOSYSTEM: '1',
            GITHUB_API_URL: this.apiUrl,
            GITHUB_REPOSITORY: `${OWNER}/${REPO}`,
            GITHUB_TOKEN: 'workflow-token',
            MONOCHANGE_NO_PROGRESS: '1',
            MONOCHANGE_RELEASE_DATE: '2026-09-10',
            NO_COLOR: '1',
            ...env,
          },
          maxBuffer: 64 * 1024 * 1024,
        },
        (error, stdout, stderr) => {
          resolve({ status: Number(error?.code ?? 0), stderr, stdout });
        },
      );
    });
  }

  #open(base: unknown, head: unknown, { body, title }: Record<string, unknown>): PullRequest {
    const pull = {
      base: String(base),
      body: String(body),
      head: String(head),
      number: this.pulls.length + 1,
      state: 'open',
      title: String(title),
    };
    this.pulls.push(pull);

    return pull;
  }

  #pull(number: number): PullRequest {
    const pull = this.pulls[number - 1];

    if (!pull) {
      throw new Error(`Missing pull request #${number}.`);
    }

    return pull;
  }

  /** GitHub's view of `pull`, with the current branch tips of `origin`. */
  async #view(pull: PullRequest): Promise<Record<string, unknown>> {
    const branches = await this.branches();
    const branch = (ref: string): Record<string, unknown> => ({
      ref,
      repo: { full_name: `${OWNER}/${REPO}` },
      // The hosted app of the mock reports a commit, but creates no branch.
      sha: branches[ref] ?? 'c0ffee',
    });

    return {
      ...pull,
      base: branch(pull.base),
      head: branch(pull.head),
      html_url: `https://github.com/${OWNER}/${REPO}/pull/${pull.number}`,
      labels: [],
      node_id: `PR_${pull.number}`,
    };
  }

  async #respond(request: IncomingMessage): Promise<unknown> {
    const url = new URL(String(request.url), 'http://127.0.0.1');
    const path = url.pathname.replace(`/repos/${OWNER}/${REPO}`, '');
    const body = await readBody(request);

    if (path.startsWith('/api/')) {
      this.hosted.push(path);
    }

    const number = Number(/^\/pulls\/(\d+)$/u.exec(path)?.[1]);

    if (path === '/graphql') {
      return {
        data: {
          repository: {
            ref: {
              target: {
                history: {
                  nodes: this.greenCommits.map((oid) => ({
                    oid,
                    statusCheckRollup: { state: 'SUCCESS' },
                  })),
                },
              },
            },
          },
        },
      };
    }

    if (path.endsWith('/permission')) {
      return { permission: 'write', role_name: 'maintain' };
    }

    if (path === '/pulls' && request.method === 'POST') {
      return this.#view(this.#open(body.base, body.head, body));
    }

    // The endpoint for requests with an OIDC token, which wraps the change request.
    if (path === '/api/hosted_release_request' && isRecord(body.request)) {
      const change = isRecord(body.request.request) ? body.request.request : {};
      const pull = this.#open(change.base_branch, change.head_branch, change);

      return { number: pull.number, operation: 'created' };
    }

    if (path === '/pulls') {
      const matches = (parameter: string, branch: string): boolean => {
        const expected = url.searchParams.get(parameter)?.replace(`${OWNER}:`, '');

        return expected === undefined || expected === branch;
      };

      return Promise.all(
        this.pulls
          .filter(
            (pull) =>
              pull.state === 'open' && matches('head', pull.head) && matches('base', pull.base),
          )
          .map(async (pull) => this.#view(pull)),
      );
    }

    if (Number.isInteger(number)) {
      return this.#view(Object.assign(this.#pull(number), body));
    }

    // No release has been published for any tag yet.
    if (path.startsWith('/releases/tags/')) {
      return undefined;
    }

    // Git objects, releases, labels, and the endpoints of the hosted monochange app.
    return {
      commit: 'c0ffee',
      html_url: `https://github.com/${OWNER}/${REPO}`,
      id: 1,
      message: 'initial',
      number: 7,
      object: { sha: 'c0ffee' },
      operation: 'created',
      parents: [],
      sha: 'c0ffee',
      status: 'completed',
      tree: { sha: 'base-tree' },
      value: 'oidc-token',
      verification: { reason: 'valid', verified: true },
      verified: true,
    };
  }

  async #serve(): Promise<void> {
    this.#server = createServer((request, response) => {
      void this.#respond(request).then((body) => {
        response.writeHead(body === undefined ? 404 : 200, {
          connection: 'close',
          'content-type': 'application/json',
        });
        response.end(JSON.stringify(body ?? { message: 'Not Found' }));
      });
    });
    const server = this.#server;
    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', resolve);
    });
    const address = server.address();
    this.apiUrl = `http://127.0.0.1:${isRecord(address) ? String(address.port) : ''}`;
  }
}
