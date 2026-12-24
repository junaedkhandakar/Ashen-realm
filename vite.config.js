import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// GitHub Pages serves a project site from /<repo>/, so the build must emit
// asset URLs under that prefix. Local builds stay rooted at '/'.
const repoName = process.env.GITHUB_REPOSITORY?.split('/')[1];
const isPagesBuild = Boolean(process.env.GITHUB_ACTIONS && repoName);

// https://vite.dev/config/
export default defineConfig({
  plugins: [react()],
  base: isPagesBuild ? `/${repoName}/` : '/',
  envPrefix: ['VITE_', 'NEXT_PUBLIC_'],
  build: {
    rolldownOptions: {
      output: {
        manualChunks(id) {
          if (id.includes('@babylonjs')) return 'babylon';
          if (id.includes('node_modules')) return 'vendor';
        },
      },
    },
  },
})
