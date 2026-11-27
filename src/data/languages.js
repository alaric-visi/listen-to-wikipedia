// Wikis the app can listen to. `server` matches EventStreams' `server_name`
// field; `wiki` matches its `wiki` field (database name), which is what
// account-creation events carry, because they come from auth.wikimedia.org.

const WIKIPEDIAS = [
  ['en', 'English'],
  ['de', 'German'],
  ['ru', 'Russian'],
  ['uk', 'Ukrainian'],
  ['ja', 'Japanese'],
  ['es', 'Spanish'],
  ['fr', 'French'],
  ['nl', 'Dutch'],
  ['it', 'Italian'],
  ['sv', 'Swedish'],
  ['ar', 'Arabic'],
  ['fa', 'Farsi'],
  ['he', 'Hebrew'],
  ['id', 'Indonesian'],
  ['zh', 'Chinese'],
  ['as', 'Assamese'],
  ['hi', 'Hindi'],
  ['bn', 'Bengali'],
  ['pa', 'Punjabi'],
  ['te', 'Telugu'],
  ['ta', 'Tamil'],
  ['ml', 'Malayalam'],
  ['mr', 'Marathi'],
  ['kn', 'Kannada'],
  ['or', 'Odia'],
  ['sa', 'Sanskrit'],
  ['gu', 'Gujarati'],
  ['pl', 'Polish'],
  ['mk', 'Macedonian'],
  ['be', 'Belarusian'],
  ['sr', 'Serbian'],
  ['bg', 'Bulgarian'],
  ['hu', 'Hungarian'],
  ['fi', 'Finnish'],
  ['no', 'Norwegian'],
  ['el', 'Greek'],
  ['eo', 'Esperanto'],
  ['pt', 'Portuguese'],
  ['et', 'Estonian'],
  ['ur', 'Urdu'],
  ['ro', 'Romanian'],
  ['hy', 'Armenian'],
];

export const LANGUAGES = [
  ...WIKIPEDIAS.map(([code, name]) => ({
    code,
    name,
    label: `${name} Wikipedia`,
    server: `${code}.wikipedia.org`,
    wiki: `${code.replace(/-/g, '_')}wiki`,
  })),
  {
    code: 'wikidata',
    name: 'Wikidata',
    label: 'Wikidata',
    server: 'www.wikidata.org',
    wiki: 'wikidatawiki',
  },
];

export const DEFAULT_LANG = 'en';

const byCode = new Map(LANGUAGES.map((l) => [l.code, l]));
const byServer = new Map(LANGUAGES.map((l) => [l.server, l]));
const byWiki = new Map(LANGUAGES.map((l) => [l.wiki, l]));

export function languageByCode(code) {
  return byCode.get(code) || null;
}

export function languageByWiki(wiki) {
  return byWiki.get(wiki) || null;
}

/** Find the language for a raw EventStreams event (edits or sign-ups). */
export function languageForEvent(raw) {
  return byServer.get(raw.server_name) || byWiki.get(raw.wiki) || null;
}
