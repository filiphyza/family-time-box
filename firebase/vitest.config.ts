import { defineConfig } from 'vitest/config';

// The rules tests share one emulated database, so files run one after another.
export default defineConfig({ test: { include: ['*.test.ts'], fileParallelism: false, testTimeout: 20000, hookTimeout: 60000 } });
