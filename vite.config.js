import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// GitHub Pages serves project sites from /<repository-name>/.
const base = process.env.GITHUB_ACTIONS === 'true' ? '/XencyNote/' : '/';

export default defineConfig({
  base,
  plugins: [react()],
});

