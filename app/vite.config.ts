// Vite configuration for the linear-pay customer app (private vaults only).
//
// Midnight-specific items (see docs/MIDNIGHT-LESSONS.md, section "Browser UI"):
//   - publicDir: public/, with a link to the compiler output of the private
//     vault. FetchZkConfigProvider gets
//     <origin>/<contract>/keys/<circuit>.{prover,verifier},
//     <origin>/<contract>/zkir/<circuit>.bzkir and
//     <origin>/<contract>/compiler/contract-manifest.json. `vite build` copies
//     this directory into dist/.
//   - optimizeDeps.exclude: the dev server must not pre-bundle the WASM
//     packages. If it does, the page fails with
//     "Cannot access '__wbindgen_start' before initialization".
//   - resolve.dedupe: compact-runtime has its own copy of onchain-runtime-v4.
//     Two WASM instances of one runtime give errors at run time.
//   - Vite 8.1 and later load the WASM modules without vite-plugin-wasm.
//   - Node polyfills: parts of the SDK use Buffer and process.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { nodePolyfills } from 'vite-plugin-node-polyfills';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');

export default defineConfig({
  // public/private-vaults is a link to contracts/managed/private-vaults: the
  // app serves only the files of the private vault contract.
  publicDir: path.resolve(here, 'public'),
  plugins: [
    react(),
    tailwindcss(),
    nodePolyfills({
      include: ['buffer', 'process', 'util', 'events', 'stream'],
      globals: { Buffer: true, process: true },
    }),
  ],
  resolve: {
    dedupe: ['@midnightntwrk/onchain-runtime-v4', '@midnightntwrk/ledger-v9'],
  },
  optimizeDeps: {
    exclude: [
      '@midnightntwrk/ledger-v9',
      '@midnightntwrk/onchain-runtime-v4',
      '@midnight-ntwrk/onchain-runtime-v3',
      '@midnight-ntwrk/midnight-js-protocol',
    ],
  },
  server: {
    fs: {
      // The contract code is in ../contracts and ../src, and the
      // dependencies are in the root node_modules.
      allow: [root],
    },
  },
  build: {
    target: 'esnext',
    chunkSizeWarningLimit: 8000,
  },
});
