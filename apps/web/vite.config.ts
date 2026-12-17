import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

const api = process.env['DAMA_API'] ?? 'http://localhost:5810';

/** Onde a interface encontra o servidor, por modo de build. */
const TRANSPORT: Record<string, string> = {
  // App Android: servidor embutido no aparelho (SQLite WASM, workers).
  app: './src/local/transport.ts',
  // Página de visita servida pela sala do celular: sem servidor deste lado (ver room/web/).
  room: './src/room/web/transport.ts',
};

export default defineConfig(({ mode }) => ({
  plugins: [react()],
  resolve: {
    alias: {
      // Onde está o servidor: na rede local (navegador) ou embutido no aparelho (app Android).
      // Troca de arquivo no build, e não `if` em tempo de execução: o servidor embutido (SQLite
      // WASM, workers) nem entra no bundle do navegador.
      '@dama/transport': fileURLToPath(new URL(TRANSPORT[mode] ?? './src/lib/transport.ts', import.meta.url)),
    },
  },
  server: {
    port: 5173,
    host: true,
    proxy: {
      '/api': { target: api },
      '/ws': { target: api.replace(/^http/, 'ws'), ws: true },
    },
  },
  // Servidor embutido do app Android: o worker do servidor abre os workers da IA e carrega o
  // SQLite WebAssembly — precisa de workers em módulo ES. O pacote do SQLite traz o próprio .wasm.
  worker: { format: 'es' },
  optimizeDeps: { exclude: ['@sqlite.org/sqlite-wasm'] },
  // A página de visita leva só o ícone (embutido pelo HTML), não os ícones do app instalável.
  publicDir: mode === 'room' ? false : 'public',
  build: {
    target: 'es2023',
    sourcemap: false,
    // Nada embutido como data: URI — a CSP do servidor só aceita fontes e scripts da própria origem.
    assetsInlineLimit: 0,
    chunkSizeWarningLimit: 400,
    rolldownOptions: {
      // Modo `room`: só a página de quem entra numa sala de celular pelo navegador. Vai para
      // dist-app/sala e, dentro do APK, é servida pela própria sala (RoomWeb.java).
      ...(mode === 'room' ? { input: fileURLToPath(new URL('./sala.html', import.meta.url)) } : {}),
      output: {
        // React muda raramente: chunk próprio, cache longo entre versões do app.
        advancedChunks: {
          groups: [{ name: 'react', test: /node_modules[/](react|react-dom|scheduler)[/]/ }],
        },
      },
    },
  },
  test: {
    name: 'web',
    environment: 'jsdom',
    include: ['test/**/*.test.{ts,tsx}'],
  },
}));
