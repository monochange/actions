import { exec } from './exec';

const DEFAULT_IDENTITY = {
  EMAIL: '41898282+github-actions[bot]@users.noreply.github.com',
  NAME: 'github-actions[bot]',
};

/**
 * Return git variables for the parts of the commit identity that neither the
 * environment nor the git configuration of `cwd` sets.
 *
 * A fresh runner has no identity and git refuses to commit without one. These
 * variables only reach the CLI, so the configuration itself doesn't change.
 */
export async function defaultGitIdentity(cwd: string): Promise<Record<string, string>> {
  const { stdout } = await exec(
    'git',
    ['config', '--get-regexp', String.raw`^(user|author|committer)\.(name|email)$`],
    { cwd },
  );
  // A key without a value, like `user.name `, doesn't identify anyone.
  const configured = new Set(
    stdout
      .split('\n')
      .filter((line) => /^\S+ \S/u.test(line))
      .map((line) => line.split(' ', 1)[0]),
  );
  const identity: Record<string, string> = {};

  for (const role of ['AUTHOR', 'COMMITTER']) {
    for (const [field, fallback] of Object.entries(DEFAULT_IDENTITY)) {
      const variable = `GIT_${role}_${field}`;
      const keys = [`user.${field.toLowerCase()}`, `${role}.${field}`.toLowerCase()];

      if (!process.env[variable] && !keys.some((key) => configured.has(key))) {
        identity[variable] = fallback;
      }
    }
  }

  return identity;
}

/** The environment of the CLI, or `undefined` to inherit the current one. */
export function cliEnvironment(
  githubToken: string,
  identity: Record<string, string> = {},
): Record<string, string> | undefined {
  const overrides = { ...identity, ...(githubToken ? { GITHUB_TOKEN: githubToken } : {}) };

  if (Object.keys(overrides).length === 0) {
    return undefined;
  }

  const inherited = Object.entries(process.env).filter(
    (entry): entry is [string, string] => entry[1] !== undefined,
  );

  return { ...Object.fromEntries(inherited), ...overrides };
}
