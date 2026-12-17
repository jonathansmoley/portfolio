// @ts-check
import { defineConfig } from 'astro/config';
import tailwindcss from '@tailwindcss/vite';
import svelte from '@astrojs/svelte';
import node from '@astrojs/node';

export default defineConfig({
  output: 'server',
  session: false,
  vite: {
    plugins: [tailwindcss()]
  },
  integrations: [svelte()],
  adapter: node({ mode: 'standalone' })
});