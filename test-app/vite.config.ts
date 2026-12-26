import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [
    react({
      // Like MobX projects: a Babel plugin resolved by name, relative to the current directory.
      babel: { plugins: [['@babel/plugin-proposal-decorators', { version: '2023-05' }]] },
    }),
  ],
});
