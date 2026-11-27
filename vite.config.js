import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { defineConfig, loadEnv } from 'vite';
import { resolveRelayUrl } from './src/config.js';

// Netlify reads security headers from dist/_headers. They are generated at
// build time so the Content Security Policy allows the relay's origin
// (src/config.js, or VITE_RELAY_URL from Netlify's environment variables).
function netlifyHeaders(env) {
  return {
    name: 'netlify-headers',
    apply: 'build',
    closeBundle() {
      let relayOrigin = '';
      const relayUrl = resolveRelayUrl(env.VITE_RELAY_URL);
      if (relayUrl) {
        try {
          relayOrigin = new URL(relayUrl).origin;
        } catch {
          throw new Error(`VITE_RELAY_URL is not a valid URL: ${relayUrl}`);
        }
      }
      const connect = ["'self'", 'https://stream.wikimedia.org', relayOrigin].filter(Boolean).join(' ');
      const csp = [
        "default-src 'self'",
        "script-src 'self'",
        "style-src 'self'",
        "img-src 'self' data:",
        "media-src 'self'",
        `connect-src ${connect}`,
        "frame-ancestors 'none'",
        "base-uri 'self'",
      ].join('; ');
      const headers = `/*
  X-Content-Type-Options: nosniff
  Referrer-Policy: strict-origin-when-cross-origin
  Permissions-Policy: camera=(), microphone=(), geolocation=()
  Content-Security-Policy: ${csp}

/assets/*
  Cache-Control: public, max-age=31536000, immutable

/sounds/*
  Cache-Control: public, max-age=604800

/recordings/*
  Cache-Control: public, max-age=86400
`;
      writeFileSync(resolve('dist', '_headers'), headers);
    },
  };
}

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), 'VITE_');
  return {
    plugins: [netlifyHeaders(env)],
    build: {
      target: 'es2022',
      outDir: 'dist',
      assetsInlineLimit: 0,
    },
    test: {
      environment: 'node',
      include: ['tests/**/*.test.js'],
    },
  };
});
