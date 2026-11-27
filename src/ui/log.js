// "Recent changes" console. Built with DOM nodes and textContent, so
// usernames and titles can never inject markup.

import { topicParts } from '../data/enrich.js';

const LIMIT = 20;
const REVERT_LABEL = { undo: '(undo)', rollback: '(rollback)', manual: '(revert)' };

function link(text, href) {
  const a = document.createElement('a');
  a.textContent = text;
  a.href = href;
  a.target = '_blank';
  a.rel = 'noopener';
  return a;
}

function tag(text, className) {
  const span = document.createElement('span');
  span.className = className;
  span.textContent = text;
  return span;
}

export function describeChange(changeSize) {
  if (changeSize < 0) {
    const n = Math.abs(changeSize);
    return ` removed ${n.toLocaleString('en')} ${n === 1 ? 'byte' : 'bytes'} from `;
  }
  if (changeSize === 0) return ' edited ';
  return ` added ${changeSize.toLocaleString('en')} ${changeSize === 1 ? 'byte' : 'bytes'} to `;
}

export class ChangeLog {
  constructor(list) {
    this.list = list;
  }

  push(li) {
    this.list.prepend(li);
    while (this.list.children.length > LIMIT) this.list.lastElementChild.remove();
  }

  addEdit(edit) {
    const li = document.createElement('li');
    li.append(link(edit.user, edit.userUrl), describeChange(edit.changeSize), link(edit.title, edit.url));
    if (edit.isNew) li.append(' ', tag('(new article)', 'log-new'));
    if (edit.isAnon) li.append(' ', tag('(unregistered user)', 'log-anon'));
    if (edit.isBot) li.append(' ', tag('(bot)', 'log-bot'));
    if (edit.isRevert) li.append(' ', tag(REVERT_LABEL[edit.revert?.method] || '(undo)', 'log-undo'));
    if (edit.risk !== null && edit.risk >= 0.5) {
      li.append(' ', tag(`(revert risk ${Math.round(edit.risk * 100)}%)`, 'log-risk'));
    }
    if (edit.topics.length) li.append(' ', tag(`· ${topicParts(edit.topics[0]).topic}`, 'lang'));
    li.append(' ', tag(`(${edit.langCode})`, 'lang'));
    this.push(li);
  }

  addNewUser(edit) {
    const li = document.createElement('li');
    const where = edit.lang.code === 'wikidata' ? 'Wikidata' : `${edit.langCode} Wikipedia`;
    li.append(link(edit.user, edit.userTalkUrl), ` joined ${where}! Welcome!`);
    this.push(li);
  }
}
