import { defineConfig } from 'tsdown'

export default defineConfig({
    entry: './src/index.ts',
    platform: 'node',
    exports: true,
    clean: true,
    format: 'esm'
});
