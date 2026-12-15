/// <reference types="vitest" />
import {defineConfig} from 'vite'

export default defineConfig({
    test: {
        disableConsoleIntercept: true,
        testTimeout: 30_000, // 30 seconds for integration tests
        include: [
            './tests/integration/**/*.test.ts',
        ],
        // Integration tests may need more time and different setup
        hookTimeout: 30_000,
        teardownTimeout: 30_000,
        // Run integration tests sequentially to avoid conflicts
        pool: 'forks',
        poolOptions: {
            forks: {
                singleFork: true
            }
        }
    },
})