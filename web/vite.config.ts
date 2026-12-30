import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// "onepage" puts everything into one script and one stylesheet for demo_factory/bake.py.
export default defineConfig(({ mode }) => ({
  plugins: [react()],
  server: { proxy: { "/api": "http://localhost:8000" } },
  build:
    mode === "onepage"
      ? { outDir: "dist-onepage", assetsInlineLimit: 1e7, rolldownOptions: { output: { codeSplitting: false } } }
      : { chunkSizeWarningLimit: 700 },
}));
