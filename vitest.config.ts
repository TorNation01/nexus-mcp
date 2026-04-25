import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    globals: false,
    environment: 'node',
    include: ['**/*.test.ts', '**/__tests__/**/*.ts'],
    exclude: ['node_modules/**', 'dist/**', 'modules/_template/**'],
    pool: 'forks',
  },
});
