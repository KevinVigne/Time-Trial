import { defineConfig } from "vite";

export default defineConfig({
  server: {
    port: 5173,
    host: true,
    // Utile dans Docker sur Windows / macOS pour détecter les changements de fichiers
    watch: { usePolling: true },
  },
});
