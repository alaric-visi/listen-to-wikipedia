// Project-wide settings shared by the app and the build.

// The relay deployed on Fly.io (see relay/ and the README). Builds use it
// unless VITE_RELAY_URL is set: to another address, or to "off" to always
// connect to Wikimedia directly. ?relay=... overrides it in the browser.
export const DEFAULT_RELAY_URL = 'https://listen-to-wikipedia-relay.fly.dev';

/** The relay address for a build, from the VITE_RELAY_URL setting. */
export function resolveRelayUrl(setting) {
  if (setting === undefined || setting === null || setting === '') return DEFAULT_RELAY_URL;
  if (setting === 'off' || setting === 'none') return '';
  return setting;
}
