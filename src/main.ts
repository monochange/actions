import * as core from '@actions/core';

import { normalizeName } from './shared/inputs';

async function run(): Promise<void> {
  const inputName = core.getInput('name').trim();
  const pathName = process.env.GITHUB_ACTION_PATH?.split('/').pop();
  const requestedName = inputName !== '' ? inputName : (pathName ?? '');
  const name = normalizeName(requestedName);

  switch (name) {
    case 'change-classification': {
      const mod = await import('./actions/change-classification');
      await mod.runChangeClassification();

      return;
    }
    case 'merge': {
      const mod = await import('./actions/merge');
      await mod.runMerge();

      return;
    }
    case 'setup-monochange': {
      const mod = await import('./actions/setup-monochange');
      await mod.runSetupMonochange();

      return;
    }
    case 'changeset-policy': {
      const mod = await import('./actions/changeset-policy');
      await mod.runChangesetPolicy();

      return;
    }
    case 'check': {
      const mod = await import('./actions/check');
      await mod.runCheck();

      return;
    }
    case 'ci': {
      const mod = await import('./actions/ci');
      await mod.runCi();

      return;
    }
    case 'release-preview': {
      const mod = await import('./actions/release-preview');
      await mod.runReleasePreview();

      return;
    }
    case 'release-record': {
      const mod = await import('./actions/release-record');
      await mod.runReleaseRecord();

      return;
    }
    case 'open-release-request': {
      const mod = await import('./actions/open-release-request');
      await mod.runOpenReleaseRequest();

      return;
    }
    case 'release-pr': {
      const mod = await import('./actions/release-pr');
      await mod.runReleasePr();

      return;
    }
    case 'hosted-release': {
      const mod = await import('./actions/hosted-release');
      await mod.runHostedRelease();

      return;
    }
    case 'tag-release': {
      const mod = await import('./actions/tag-release');
      await mod.runTagRelease();

      return;
    }
    case 'publish-draft-releases': {
      const mod = await import('./actions/publish-draft-releases');
      await mod.runPublishDraftReleases();

      return;
    }
    case 'publish-readiness': {
      const mod = await import('./actions/publish-readiness');
      await mod.runPublishReadiness();

      return;
    }
    case 'publish-packages': {
      const mod = await import('./actions/publish-packages');
      await mod.runPublishPackages();

      return;
    }
    case 'post-merge-release': {
      const mod = await import('./actions/post-merge-release');
      await mod.runPostMergeRelease();

      return;
    }
    case 'sync-release': {
      const mod = await import('./actions/sync-release');
      await mod.runSyncRelease();

      return;
    }
    case 'fail-when': {
      const mod = await import('./actions/fail-when');
      await mod.runFailWhen();

      return;
    }
    default:
      throw new Error(
        `Unsupported action variant \`${name}\`. Supported values: change-classification, merge, setup-monochange, changeset-policy, check, ci, release-preview, release-record, open-release-request, release-pr, hosted-release, tag-release, publish-draft-releases, publish-readiness, publish-packages, post-merge-release, sync-release, fail-when.`,
      );
  }
}

void run().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  core.setOutput('result', 'failed');
  core.setOutput('merged', 'false');
  core.setFailed(message);
});
