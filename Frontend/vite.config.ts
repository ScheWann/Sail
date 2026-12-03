import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react-swc'

// Production builds are served under https://arcade.evl.uic.edu/sail/; development stays at /.
export default defineConfig(({ mode }) => ({
  base: mode === 'production' ? '/sail/' : '/',
  plugins: [react()],
  server: {
    host: '0.0.0.0',
    port: 5173,
    strictPort: true,
    // Bind mounts (Docker Desktop on Windows in particular) often miss file events
    watch: {
      usePolling: true,
      interval: 200,
    },
  },
}))
