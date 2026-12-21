import { getBooleanInput, getOptionalInput } from './inputs';

export interface PublishPackagesCommandInputs {
  all: boolean;
  ecosystem: string;
  format: string;
  group: string;
  output: string;
  package: string;
  resume: string;
  streamOutput: boolean;
}

/** Read the inputs shared by the publish-packages and post-merge-release actions. */
export function readPublishPackagesInputs(): PublishPackagesCommandInputs {
  return {
    all: getBooleanInput('all'),
    ecosystem: getOptionalInput('ecosystem') ?? '',
    format: getOptionalInput('format') ?? 'json',
    group: getOptionalInput('group') ?? '',
    output: getOptionalInput('output') ?? '.monochange/publish-result.json',
    package: getOptionalInput('package') ?? '',
    resume: getOptionalInput('resume') ?? '',
    streamOutput: getBooleanInput('stream-output'),
  };
}

/** Build the `monochange step publish-packages` argv from resolved action inputs. */
export function buildPublishPackagesArgs(
  inputs: PublishPackagesCommandInputs,
  ref = 'HEAD',
): string[] {
  const args = ['step', 'publish-packages', '--output', inputs.output, '--format', inputs.format];

  if (ref !== 'HEAD') {
    args.push('--from', ref);
  }

  if (inputs.package) {
    args.push('--package', inputs.package);
  }

  if (inputs.group) {
    args.push('--group', inputs.group);
  }

  if (inputs.ecosystem) {
    args.push('--ecosystem', inputs.ecosystem);
  }

  if (inputs.resume) {
    args.push('--resume', inputs.resume);
  }

  if (inputs.all) {
    args.push('--all');
  }

  if (inputs.streamOutput) {
    args.push('--stream-output');
  }

  return args;
}
