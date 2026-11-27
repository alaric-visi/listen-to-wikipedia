// Entry point for the relay. Configure with environment variables:
//
//   PORT              port to listen on (default 8080)
//   ALLOWED_ORIGINS   comma-separated site origins allowed to connect,
//                     e.g. https://your-site.netlify.app (default *)
//   HOLD_MS           how long to wait for extra signals (default 1500)
//   STREAMS           comma-separated upstream streams (default: recentchange,
//                     page_change, revert risk, topics)
//   MAX_LISTENERS     cap on simultaneous listeners (default 2000)
//   MAX_PER_IP        cap on simultaneous listeners from one address (default 8)
//   CONTACT           URL or email for Wikimedia's User-Agent policy

import http from 'node:http';
import { createRelay, DEFAULT_STREAMS } from './relay.mjs';

const env = process.env;
const contact = env.CONTACT || 'https://github.com/alaric-visi/listen-to-wikipedia';

const relay = createRelay({
  streams: env.STREAMS ? env.STREAMS.split(',').map((s) => s.trim()).filter(Boolean) : DEFAULT_STREAMS,
  holdMs: Number(env.HOLD_MS || 1500),
  allowedOrigins: (env.ALLOWED_ORIGINS || '*').split(',').map((s) => s.trim()).filter(Boolean),
  maxClients: Number(env.MAX_LISTENERS || 2000),
  maxPerIp: Number(env.MAX_PER_IP || 8),
  // On Fly.io the proxy puts the visitor's address in Fly-Client-IP.
  trustProxy: Boolean(env.FLY_APP_NAME),
  userAgent: `listen-to-wikipedia-relay/1.0 (${contact})`,
});

const server = http.createServer(relay.handleRequest);
// SSE connections are long-lived; don't let Node time them out.
server.requestTimeout = 0;
server.headersTimeout = 30_000;
server.keepAliveTimeout = 75_000;

const port = Number(env.PORT || 8080);
server.listen(port, () => {
  console.info(`[relay] listening on :${port}`);
  relay.start();
});

function shutdown() {
  console.info('[relay] shutting down');
  relay.stop();
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 5_000).unref();
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
