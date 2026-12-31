import { defineConfig } from "vite";

// Réglages recommandés par Tauri.
export default defineConfig({
  clearScreen: false,
  server: { port: 1420, strictPort: true, watch: { ignored: ["**/src-tauri/**"] } },
  worker: { format: "es" },
  envPrefix: ["VITE_", "TAURI_ENV_*"],
  build: { target: "es2021", minify: "esbuild", sourcemap: false, rollupOptions: { input: ["index.html", "ecran2.html"] } },
});
