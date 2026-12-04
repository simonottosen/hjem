import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import cssInjectedByJsPlugin from "vite-plugin-css-injected-by-js";
import path from "path";

export default defineConfig({
  plugins: [react(), tailwindcss(), cssInjectedByJsPlugin()],
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
    },
  },
  base: "/dist/",
  build: {
    outDir: "dist",
    rollupOptions: {
      output: {
        // Every file but index.html is named by its content, so a name is
        // never reused for other bytes. Unhashed, a page loaded before a
        // deploy could fetch the new map chunk under the old name and load it
        // against the old main bundle, and fail. The build empties dist first, so old builds do not pile
        // up in the embedded binary. index.html, which names the current
        // files, is the one file the server tells browsers not to keep.
        entryFileNames: "app-[hash].js",
        chunkFileNames: "[name]-[hash].js",
        assetFileNames: "assets/[name]-[hash].[ext]",
      },
    },
  },
  server: {
    port: 3000,
    proxy: {
      "/api": "http://localhost:8080",
      "/download": "http://localhost:8080",
    },
  },
});
