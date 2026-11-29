import { defineConfig } from 'vitest/config';
import { resolve } from 'node:path';
import { execSync } from 'node:child_process';

/** Output of a git command, or '' outside a repository. */
const git = (args: string) => {
  try {
    return execSync(`git ${args}`, { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim();
  } catch {
    return '';
  }
};
// the last tag (v0.5, v0.5-3-gabc1234) or the commit; "-dirty" for uncommitted changes
const version = git('describe --tags --always --dirty') || 'dev';
const versionDate = git('log -1 --format=%cd --date=format:%Y-%m-%d');

export default defineConfig({
  // Relative base so the build works under https://<owner>.github.io/ctext-editor/
  base: './',
  define: {
    __APP_VERSION__: JSON.stringify(version),
    __APP_VERSION_DATE__: JSON.stringify(versionDate),
  },
  build: {
    rollupOptions: {
      input: {
        main: resolve(import.meta.dirname, 'index.html'),
      },
    },
  },
  test: {
    include: ['test/**/*.test.ts'],
  },
});
