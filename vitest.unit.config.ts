/// <reference types="vitest" />
import {defineConfig} from 'vite'

export default defineConfig({
    test: {
        disableConsoleIntercept: true,
        testTimeout: 10_000, // 10 seconds for unit tests
        include: [
            'src/**/*.test.ts',
            'src/**/__tests__/**/*.test.ts'
        ],
        // Exclude integration tests - they have their own config
        exclude: [
            './tests/integration/**/*.test.ts',
        ],
    },
})