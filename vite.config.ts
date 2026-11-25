import { defineConfig } from "vite";

// Фронтенд живёт в frontend/, собранный бандл отдаёт Express из public/dist.
export default defineConfig({
  root: "frontend",
  build: {
    outDir: "../public/dist",
    emptyOutDir: true,
  },
  server: {
    port: 5173,
    proxy: {
      "/api": "http://localhost:3000",
      "/media": "http://localhost:3000",
    },
  },
});
