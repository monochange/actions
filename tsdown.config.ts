import { resolve } from 'node:path';

import { defineConfig } from 'tsdown';

import { readMonochangeRelease } from './scripts/monochange-release.ts';

const coreShimPath = resolve('src/shared/actions-core.ts');
const execShimPath = resolve('src/shared/actions-exec.ts');

export default defineConfig({
  entry: { index: 'src/main.ts' },
  format: 'esm',
  target: 'node24',
  outDir: 'dist',
  clean: true,
  sourcemap: false,
  platform: 'node',
  plugins: [
    {
      name: 'zero-dep-actions-shims',
      resolveId: {
        order: 'pre',
        handler(source) {
          if (source === '@actions/core') {
            return coreShimPath;
          }

          if (source === '@actions/exec') {
            return execShimPath;
          }

          return null;
        },
      },
    },
  ],
  deps: {
    alwaysBundle: ['@actions/core', '@actions/exec'],
    onlyBundle: false,
  },
  dts: false,
  minify: true,
  report: false,
  define: { __MONOCHANGE_RELEASE__: JSON.stringify(readMonochangeRelease()) },
});
