import { SECTIONS, editionById } from '../plan/catalog.mjs';
import { presentLayout } from '../plan/layout.mjs';
import { action, element } from '../ui/dom.mjs';

function rowAction(label, row, actionName, invoke, enabled = true) {
  return action(label, { data: { action: actionName }, disabled: !enabled }, () => invoke(row.id));
}

function cardHeader(row, handlers) {
  const group = element('div', { classes: 'card-labels' }, [
    element('span', { classes: 'card-folio', text: row.folio }),
    element('div', {}, [
      element('h2', { text: row.title }),
      element('p', {
        classes: 'edition-line',
        text: row.lane + ' · ' + row.format + ' · ' + row.stamp,
        data: { editionLine: row.id }
      })
    ])
  ]);
  const phase = element('span', {
    text: '待打开',
    classes: 'badge neutral',
    data: { phase: row.id }
  });
  const tools = element('div', { classes: 'card-tools' }, [
    rowAction('换版', row, 'revise', handlers.revise),
    rowAction(row.reading === 'light' ? '切回常规' : '切到轻读', row, 'reading', handlers.reading),
    rowAction('上移', row, 'earlier', handlers.earlier, row.canMoveEarlier),
    rowAction('下移', row, 'later', handlers.later, row.canMoveLater),
    rowAction('撤下', row, 'remove', handlers.remove, row.canRemove)
  ]);
  return element('header', { classes: 'card-header' }, [group, phase, tools]);
}

function cardFooter(row, handlers) {
  const position = element('select', {
    'aria-label': row.title + '的跳转段落',
    data: { sectionFor: row.id }
  }, SECTIONS.map(item => element('option', { value: item.id, text: item.label })));
  return element('footer', { classes: 'card-footer' }, [
    element('span', { text: row.stock, classes: 'paper-stock' }),
    position,
    action('定位段落', { data: { action: 'jump' } }, () => handlers.jump(row.id, position.value))
  ]);
}

function proofSlot(row) {
  const slot = element('div', { classes: 'frame-slot', data: { slot: row.id } });
  const placeholder = element('div', { classes: 'placeholder' }, [
    element('strong', { text: '准备校样 ' + row.folio }),
    element('p', { text: row.detail })
  ]);
  slot.append(placeholder);
  return slot;
}

// 在台槽与待换槽叠放在同一网格区域：换版期间旧版槽保持可见可读，
// 目标版次在隐藏的待换槽里装载，就绪后再提升为在台槽。
function proofBody(row) {
  return element('div', { classes: 'frame-stack', data: { stack: row.id } }, [proofSlot(row)]);
}

export class PreviewStage {
  #container;
  #pool;
  #handlers;
  #cards = new Map();

  constructor(container, pool, handlers) {
    this.#container = container;
    this.#pool = pool;
    this.#handlers = handlers;
  }

  reset(layout, run) {
    this.#pool.clear();
    this.#cards.clear();
    this.#container.replaceChildren();
    this.#container.classList.toggle('compare', layout.compare);
    for (const row of presentLayout(layout)) this.#addCard(row, run);
  }

  #addCard(row, run) {
    const card = document.getElementById('proof-card').content.firstElementChild.cloneNode();
    card.dataset.page = row.id;
    const body = proofBody(row);
    const host = body.querySelector('[data-slot]');
    card.append(cardHeader(row, this.#handlers), body, cardFooter(row, this.#handlers));
    this.#container.append(card);
    this.#cards.set(row.id, card);
    if (run) this.#pool.mount(host, row, run);
    return card;
  }

  // 为一次换版事务准备隐藏的待换宿主；连点时旧的待换宿主会被弃用。
  preparePending(id, row) {
    const card = this.#cards.get(id);
    const stack = card?.querySelector('[data-stack]');
    if (!card || !stack) return null;
    stack.querySelector('[data-pending-slot]')?.remove();
    const pending = element('div', {
      classes: 'frame-slot frame-pending',
      data: { pendingSlot: id },
      hidden: true
    });
    stack.append(pending);
    card.dataset.switching = row.revision;
    return pending;
  }

  showPending(id) {
    const pending = this.#cards.get(id)?.querySelector('[data-pending-slot]');
    if (pending) pending.hidden = false;
  }

  // 新版正文就绪：旧在台槽连同旧帧一起移除，待换槽提升为正式槽并更新版次行。
  acceptPending(id, row) {
    const card = this.#cards.get(id);
    const stack = card?.querySelector('[data-stack]');
    if (!card || !stack) return;
    stack.querySelector('[data-slot]')?.remove();
    const pending = stack.querySelector('[data-pending-slot]');
    if (pending) {
      pending.hidden = false;
      pending.classList.remove('frame-pending');
      pending.setAttribute('data-slot', id);
      pending.removeAttribute('data-pending-slot');
    }
    const line = card.querySelector('[data-edition-line]');
    if (line) line.textContent = row.lane + ' · ' + row.format + ' · ' + editionById(row.revision).stamp;
    delete card.dataset.switching;
  }

  cancelPending(id) {
    const card = this.#cards.get(id);
    card?.querySelector('[data-pending-slot]')?.remove();
    if (card) delete card.dataset.switching;
  }

  replacePage(layout, id, run) {
    const row = presentLayout(layout).find(item => item.id === id);
    const oldCard = this.#cards.get(id);
    const anchor = oldCard?.nextElementSibling;
    oldCard?.remove();
    const next = this.#addCard(row, null);
    if (anchor) this.#container.insertBefore(next, anchor);
    if (run) this.#pool.mount(next.querySelector('[data-slot]'), row, run);
  }

  trim(layout, id) {
    this.#pool.remove(id);
    this.#cards.get(id)?.remove();
    this.#cards.delete(id);
    for (const row of presentLayout(layout)) {
      const card = this.#cards.get(row.id);
      card.querySelector('[data-action="earlier"]').disabled = !row.canMoveEarlier;
      card.querySelector('[data-action="later"]').disabled = !row.canMoveLater;
      card.querySelector('[data-action="remove"]').disabled = !row.canRemove;
    }
  }

  showPhase(id, value, kind) {
    const card = this.#cards.get(id);
    const phase = card?.querySelector('[data-phase]');
    if (phase) {
      phase.textContent = value;
      phase.className = 'badge ' + kind;
    }
  }

  focus(id) {
    const card = this.#cards.get(id);
    if (card) {
      card.scrollIntoView({ behavior: 'instant', block: 'start' });
      card.focus({ preventScroll: true });
    }
  }
}

export function proofIndex(layout, pinnedOrder, onFocus) {
  const rows = presentLayout(layout);
  const ordered = pinnedOrder.map(page => rows.find(row => row.id === page)).filter(Boolean);
  return ordered.map(row => action(row.title, {
    classes: row.focused ? 'picked' : '',
    data: { proofIndex: row.id },
    'aria-current': row.focused ? 'location' : null
  }, () => onFocus(row.id)));
}
