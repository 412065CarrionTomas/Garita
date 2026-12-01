import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig, loadEnv } from 'vite';
import { VitePWA } from 'vite-plugin-pwa';
import type { Plugin } from 'vite';

const FCM_WORKER = 'firebase-messaging-sw.js';

/** Service worker de las notificaciones, con la configuración pública de Firebase. */
function fcmServiceWorker(config: Record<string, string>): Plugin {
  const enabled = Boolean(
    config.VITE_FIREBASE_MESSAGING_SENDER_ID && config.VITE_FIREBASE_VAPID_KEY,
  );
  const source = `importScripts('https://www.gstatic.com/firebasejs/12.10.0/firebase-app-compat.js');
importScripts('https://www.gstatic.com/firebasejs/12.10.0/firebase-messaging-compat.js');
firebase.initializeApp(${JSON.stringify({ apiKey: config.VITE_FIREBASE_API_KEY, authDomain: config.VITE_FIREBASE_AUTH_DOMAIN, projectId: config.VITE_FIREBASE_PROJECT_ID, appId: config.VITE_FIREBASE_APP_ID, messagingSenderId: config.VITE_FIREBASE_MESSAGING_SENDER_ID })});
firebase.messaging();`;
  return {
    name: 'garita-fcm-service-worker',
    generateBundle() {
      if (enabled) this.emitFile({ type: 'asset', fileName: FCM_WORKER, source });
    },
    // En desarrollo no hay build: sin esto Vite responde index.html y el navegador lo rechaza.
    configureServer(server) {
      if (!enabled) return;
      server.middlewares.use(`/${FCM_WORKER}`, (_request, response) => {
        response.setHeader('Content-Type', 'text/javascript');
        response.setHeader('Cache-Control', 'no-cache');
        response.end(source);
      });
    },
  };
}

export default defineConfig(({ mode }) => {
  const config = loadEnv(mode, process.cwd(), 'VITE_');
  return {
    plugins: [
      react(),
      tailwindcss(),
      fcmServiceWorker(config),
      VitePWA({
        registerType: 'autoUpdate',
        pwaAssets: {
          config: true,
          overrideManifestIcons: true,
        },
        // Lo default de Workbox más el worker de notificaciones, que no va en el precache de la PWA.
        workbox: {
          globIgnores: ['**/node_modules/**/*', `**/${FCM_WORKER}`],
        },
        manifest: {
          name: 'Garita',
          short_name: 'Garita',
          description: 'Control de rondas para empresas de seguridad privada',
          lang: 'es',
          start_url: '/',
          display: 'standalone',
          scope: '/',
          orientation: 'portrait-primary',
          theme_color: '#1B2540',
          background_color: '#F4F6F8',
        },
      }),
    ],
    resolve: {
      // Resuelve el alias "@/*" definido en tsconfig.app.json.
      tsconfigPaths: true,
    },
  };
});
