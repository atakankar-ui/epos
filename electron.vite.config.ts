import { resolve } from 'node:path'
import { defineConfig } from 'electron-vite'
import react from '@vitejs/plugin-react'

// Three parts, built separately:
//   main     = the Windows program itself (window, local database, printer, drawer, displays)
//   preload  = the small, safe bridges between that program and the screens
//   renderer = the screens: the till the cashier uses, and the customer-facing display
export default defineConfig({
  main: {},
  preload: {
    build: {
      rollupOptions: {
        input: { index: resolve(__dirname, 'src/preload/index.ts'), customer: resolve(__dirname, 'src/preload/customer.ts') },
      },
    },
  },
  renderer: {
    plugins: [react()],
    build: {
      rollupOptions: {
        input: { index: resolve(__dirname, 'src/renderer/index.html'), customer: resolve(__dirname, 'src/renderer/customer.html') },
      },
    },
  },
})
