/// <reference types="vitest" />
import {defineConfig} from 'vite'

export default defineConfig({
    test: {
        disableConsoleIntercept: true,
        testTimeout: 30_000, // 30 seconds for all kind of tests
    },
})