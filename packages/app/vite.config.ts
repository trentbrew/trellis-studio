import { defineConfig } from "vite"
import desktopPlugin from "./vite"

// Desktop sidecars are built on developer machines. Rollup's transform phase,
// minification and gzip reporting all peak together, so the low-memory profile
// trades bundle size for a build that fits in a 3 GB heap.
const lowmem = process.env.OPENCODE_WEB_LOW_MEM === "1"

export default defineConfig({
  plugins: [desktopPlugin] as any,
  optimizeDeps: {
    include: ["@excalidraw/excalidraw", "react", "react-dom", "react-dom/client"],
  },
  server: {
    host: "0.0.0.0",
    allowedHosts: true,
    port: 3000,
  },
  build: {
    target: "esnext",
    // sourcemap: true,
    ...(lowmem
      ? {
          minify: false as const,
          cssMinify: false as const,
          reportCompressedSize: false,
          rollupOptions: { maxParallelFileOps: 2 },
        }
      : {}),
  },
})
