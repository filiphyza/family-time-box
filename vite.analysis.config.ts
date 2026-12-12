import path from 'path';
import { defineConfig } from 'vite';

// The analysis page for the photo-analysis Cloud Function (see functions/README.md).
export default defineConfig({
  root: path.resolve(__dirname, 'analysis'),
  base: '/',
  publicDir: false, // the build script copies only the model files the workers need
  build: { outDir: path.resolve(__dirname, 'functions/harness'), emptyOutDir: true, target: 'chrome120' },
});
