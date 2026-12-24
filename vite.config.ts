import { defineConfig } from 'vite-plus';

import { readMonochangeRelease } from './scripts/monochange-release';

export default defineConfig({
  define: { __MONOCHANGE_RELEASE__: JSON.stringify(readMonochangeRelease()) },
  fmt: {
    ignorePatterns: ['coverage/**', 'dist/**'],
    semi: true,
    singleQuote: true,
    sortPackageJson: true,
  },
  lint: {
    ignorePatterns: ['coverage/**', 'dist/**'],
    options: {
      typeAware: true,
      typeCheck: true,
    },
  },
  test: {
    include: ['src/**/*.test.ts'],
    coverage: {
      // Test support for the suites that run the built action, not action code.
      exclude: ['src/integration/**'],
      reporter: ['text', 'html', 'json', 'lcov'],
      thresholds: {
        statements: 100,
        branches: 100,
        functions: 100,
        lines: 100,
      },
    },
  },
});
