import { expect, it, vi } from 'vitest';

import { parseAdvertisedLongOptions, stepSupportsOption } from './cli-options';
import { exec } from './exec';

vi.mock('./exec', () => ({ exec: vi.fn() }));

const HELP = [
  'Options:',
  '      --from <FROM>  Git ref',
  '  -h, --help         Print help',
  'Notes:',
  '  - Pass --cohort to select one.',
].join('\n');

it('lists only the options that help advertises', () => {
  expect([...parseAdvertisedLongOptions(HELP)]).toEqual(['--from', '--help']);
});

it('checks an option of one step', async () => {
  vi.mocked(exec).mockResolvedValue({ exitCode: 0, stderr: '', stdout: HELP });

  expect(await stepSupportsOption('monochange', 'commit-release', '--from')).toBe(true);
  expect(await stepSupportsOption('monochange', 'commit-release', '--cohort')).toBe(false);
  expect(exec).toHaveBeenCalledWith('monochange', ['step', 'commit-release', '--help']);
});
