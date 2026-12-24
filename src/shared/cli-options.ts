import { exec } from './exec';

const ADVERTISED_LONG_OPTION_LINE =
  /^[ \t]+(?:-[A-Za-z0-9],\s*)?(--[A-Za-z0-9][A-Za-z0-9_-]*)(?=$|[ \t=])/u;

/** The long options that CLI help lists, without the ones its prose mentions. */
export function parseAdvertisedLongOptions(helpOutput: string): ReadonlySet<string> {
  const advertised = new Set<string>();

  for (const line of helpOutput.split(/\r?\n/u)) {
    const option = ADVERTISED_LONG_OPTION_LINE.exec(line)?.[1];

    if (option !== undefined) {
      advertised.add(option);
    }
  }

  return advertised;
}

/** Whether the resolved CLI lists `option` for `monochange step <step>`. */
export async function stepSupportsOption(
  command: string,
  step: string,
  option: string,
): Promise<boolean> {
  const { stdout } = await exec(command, ['step', step, '--help']);

  return parseAdvertisedLongOptions(stdout).has(option);
}
