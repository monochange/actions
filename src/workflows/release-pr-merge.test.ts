import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';

type WorkflowStep = {
  name?: string;
  uses?: string;
  with?: Record<string, unknown>;
};

type WorkflowJob = {
  name?: string;
  steps?: WorkflowStep[];
};

type WorkflowDocument = {
  jobs?: Record<string, WorkflowJob>;
};

type ActionDocument = {
  inputs?: Record<string, { default?: unknown }>;
};

const WORKFLOWS_DIR = '.github/workflows';
const MERGE_ACTION_PATH = 'merge/action.yml';

function isMergeStep(step: WorkflowStep): boolean {
  if (typeof step.uses !== 'string') {
    return false;
  }

  if (step.uses === './merge' || /^monochange\/actions\/merge(?:@.+)?$/u.test(step.uses)) {
    return true;
  }

  if (/^monochange\/actions(?:@.+)?$/u.test(step.uses)) {
    return step.with?.name === 'merge';
  }

  return false;
}

function getRequiredFailingCheckDefault(): string {
  const action = parse(readFileSync(MERGE_ACTION_PATH, 'utf8')) as ActionDocument;
  const defaultValue = action.inputs?.['required-failing-check']?.default;

  if (typeof defaultValue !== 'string') {
    throw new Error(
      `${MERGE_ACTION_PATH} must define a string default for required-failing-check.`,
    );
  }

  return defaultValue.trim();
}

function getEffectiveRequiredFailingCheck(step: WorkflowStep, defaultValue: string): string {
  const withInputs = step.with;

  if (withInputs && Object.hasOwn(withInputs, 'required-failing-check')) {
    const rawValue = withInputs['required-failing-check'];

    return typeof rawValue === 'string' ? rawValue.trim() : '';
  }

  return defaultValue;
}

function loadWorkflows(): { file: string; document: WorkflowDocument }[] {
  const files = readdirSync(WORKFLOWS_DIR)
    .filter((file) => file.endsWith('.yml') || file.endsWith('.yaml'))
    .toSorted();

  return files.map((file) => ({
    file: join(WORKFLOWS_DIR, file),
    document: (parse(readFileSync(join(WORKFLOWS_DIR, file), 'utf8')) ?? {}) as WorkflowDocument,
  }));
}

function collectProducedJobNames(workflows: { document: WorkflowDocument }[]): Set<string> {
  const names = new Set<string>();

  for (const { document } of workflows) {
    for (const [jobId, job] of Object.entries(document.jobs ?? {})) {
      const checkName =
        typeof job.name === 'string' && job.name.trim().length > 0 ? job.name.trim() : jobId;
      names.add(checkName);
    }
  }

  return names;
}

describe('workflow merge required-failing-check guard', () => {
  it('only requires failing checks that a workflow job actually produces', () => {
    const defaultBlocker = getRequiredFailingCheckDefault();
    const workflows = loadWorkflows();
    const producedJobNames = collectProducedJobNames(workflows);

    const mergeSteps: {
      file: string;
      jobId: string;
      stepName: string;
      effectiveRequiredFailingCheck: string;
    }[] = [];

    for (const { file, document } of workflows) {
      for (const [jobId, job] of Object.entries(document.jobs ?? {})) {
        for (const step of job.steps ?? []) {
          if (isMergeStep(step)) {
            mergeSteps.push({
              file,
              jobId,
              stepName: step.name ?? step.uses ?? 'unnamed step',
              effectiveRequiredFailingCheck: getEffectiveRequiredFailingCheck(step, defaultBlocker),
            });
          }
        }
      }
    }

    expect(mergeSteps.length).toBeGreaterThan(0);

    const missingChecks = mergeSteps.filter(
      (step) =>
        step.effectiveRequiredFailingCheck.length > 0 &&
        !producedJobNames.has(step.effectiveRequiredFailingCheck),
    );

    expect(
      missingChecks,
      `Merge steps require failing checks not produced by any workflow job: ${missingChecks
        .map(
          (step) =>
            `${step.file} (${step.jobId} / ${step.stepName}) -> ${step.effectiveRequiredFailingCheck}`,
        )
        .join(', ')}`,
    ).toEqual([]);
  });

  it('treats an omitted required-failing-check as the action.yml default', () => {
    const defaultBlocker = getRequiredFailingCheckDefault();

    expect(defaultBlocker).not.toBe('');
    expect(
      getEffectiveRequiredFailingCheck(
        { uses: 'monochange/actions/merge@v0.13.0', with: {} },
        defaultBlocker,
      ),
    ).toBe(defaultBlocker);
    expect(
      getEffectiveRequiredFailingCheck(
        {
          uses: 'monochange/actions/merge@v0.13.0',
          with: { 'required-failing-check': '' },
        },
        defaultBlocker,
      ),
    ).toBe('');
  });
});
