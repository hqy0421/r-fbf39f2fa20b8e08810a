import { adjustLayout, changeBoard, createDesk, displayView, selectProfile, startRun } from '../plan/session.mjs';
import { parseDeskRoute } from '../plan/routes.mjs';
import { rowInLayout } from '../plan/layout.mjs';
import { ProfileBridge } from './request-bridge.mjs';
import { handoffPanel } from '../handoff/view.mjs';
import { compileDelivery } from '../handoff/model.mjs';
import { saveHandoff } from '../handoff/export.mjs';
import { SampleLedger } from '../metrics/ledger.mjs';
import { metricsPanel } from '../metrics/view.mjs';
import { timelinePanel } from '../metrics/timeline.mjs';
import { NoteRegister } from '../notes/register.mjs';
import { notePanel } from '../notes/view.mjs';
import { FramePool } from '../preview/frames.mjs';
import { PreviewStage, proofIndex } from '../preview/stage.mjs';
import { editionLabel, planRevisionClick } from '../preview/switch.mjs';
import { replacePreservingFocus, runPanel, selectNavigation } from '../ui/panels.mjs';

export class DeskController {
  #desk;
  #route;
  #pool;
  #stage;
  #register;
  #ledger;
  #bridge;
  #receipt;
  #updateScheduled = false;
  // pageId -> { target: 'proof'|'amended', record: 待换池记录 }
  // 只保留最后一次选定且仍在途的换版事务；连点时旧事务立即作废。
  #switches = new Map();

  constructor() {
    this.#route = parseDeskRoute(location);
    this.#desk = createDesk(this.#route);
    this.#register = new NoteRegister(localStorage);
    this.#ledger = new SampleLedger(performance.timeOrigin);
    this.#pool = new FramePool(location.origin, (record, event) => this.#event(record, event));
    this.#bridge = new ProfileBridge(location.origin);
    this.#stage = new PreviewStage(document.getElementById('proof-stage'), this.#pool, {
      remove: id => this.#remove(id),
      revise: id => this.#revise(id),
      reading: id => this.#reading(id),
      earlier: id => this.#move(id, -1),
      later: id => this.#move(id, 1),
      jump: (id, section) => this.#jump(id, section)
    });
  }

  open() {
    for (const button of document.querySelectorAll('.main-nav button')) {
      button.addEventListener('click', () => this.#navigate(button.dataset.view));
    }
    this.#stage.reset(this.#desk.layout, null);
    this.#refreshSetup();
    this.#navigate('deck');
    if (this.#route.autoStart) {
      this.#start();
      if (this.#route.focus !== this.#desk.layout.board.lead) this.#stage.focus(this.#route.focus);
    } else {
      this.#tell('选择校样台并开始校阅');
    }
  }

  #board(id) {
    this.#switches.clear();
    this.#pool.clear();
    this.#desk = changeBoard(this.#desk, id);
    this.#receipt = null;
    this.#bridge.reset();
    this.#stage.reset(this.#desk.layout, null);
    this.#refreshSetup();
    this.#refreshCurrent();
    this.#tell('已切换到' + this.#desk.layout.board.label);
  }

  #profile(id) {
    this.#desk = selectProfile(this.#desk, id);
    this.#refreshSetup();
    this.#tell('网络情境将在下一轮应用');
  }

  #start() {
    this.#switches.clear();
    this.#desk = startRun(this.#desk);
    this.#ledger.begin(this.#desk.currentRun);
    this.#bridge.reset();
    this.#stage.reset(this.#desk.layout, this.#desk.currentRun);
    this.#refreshSetup();
    this.#refreshCurrent();
    this.#tell('当前运行 ' + this.#desk.currentRun.id);
  }

  #move(id, direction) {
    this.#switches.clear();
    this.#desk = adjustLayout(this.#desk, id, 'move', direction);
    this.#stage.reset(this.#desk.layout, this.#desk.currentRun);
    this.#refreshCurrent();
    this.#tell('已重新排入校样 ' + rowInLayout(this.#desk.layout, id).folio);
  }

  #remove(id) {
    const layout = this.#desk.layout;
    this.#desk = adjustLayout(this.#desk, id, 'remove');
    if (layout === this.#desk.layout) return;
    this.#switches.delete(id);
    this.#stage.trim(this.#desk.layout, id);
    this.#refreshCurrent();
    this.#tell('已从校样台撤下该页');
  }

  #revise(id) {
    const run = this.#desk.currentRun;
    // 开跑前没有在台帧，沿用整卡重建的轻量路径。
    if (!run) {
      this.#desk = adjustLayout(this.#desk, id, 'revise');
      this.#stage.replacePage(this.#desk.layout, id, null);
      this.#refreshCurrent();
      this.#tell('已切换版次');
      return;
    }

    const committed = rowInLayout(this.#desk.layout, id);
    const active = this.#switches.get(id);
    const decision = planRevisionClick(committed.revision, active?.target);

    // 连点收敛回当前在台版次：撤掉在途的目标装载，旧版从未离开台面。
    if (decision.cancel) {
      this.#cancelRevision(id);
      this.#tell('最后选定的仍是' + editionLabel(committed.revision) + '版，继续阅读当前段落');
      this.#refreshCurrent();
      return;
    }

    // 每一次点击都以最后选定的目标重新开一趟换版；旧待换帧由池与舞台立即作废。
    const targetRow = { ...committed, revision: decision.target };
    const pendingHost = this.#stage.preparePending(id, targetRow);
    const record = this.#pool.mountPending(id, pendingHost, targetRow, run);
    this.#switches.set(id, { target: decision.target, record });
    this.#stage.showPhase(id, '换版中 · ' + editionLabel(decision.target), 'pending');
    // 既有入册回执只对应旧版；换版完成后需以新版本重新入册。
    this.#receipt = null;
    this.#tell('正在取回' + editionLabel(decision.target) + '正文，旧版段落仍可继续阅读');
    this.#refreshCurrent();
  }

  #cancelRevision(id) {
    this.#pool.removePending(id);
    this.#stage.cancelPending(id);
    this.#switches.delete(id);
    const ready = this.#pool.isReady(id);
    this.#stage.showPhase(id, ready ? '可读' : '在打开', ready ? 'ready' : 'neutral');
  }

  #commitRevision(id, state) {
    const targetRow = state.record.row;
    // 先让待换槽具备布局，再接段、换记录、移除旧帧，整个提交在同一同步任务内完成。
    this.#stage.showPending(id);
    const moved = this.#pool.commitPending(id);
    this.#stage.acceptPending(id, targetRow);
    // 权威版次只在新版真正可读后推进；此前交接台读到的一直是旧版。
    this.#desk = adjustLayout(this.#desk, id, 'set-revision', state.target);
    this.#switches.delete(id);
    this.#receipt = null;
    this.#stage.showPhase(id, '可读', 'ready');
    const sectionTitle = moved?.source?.title ?? moved?.target?.title ?? '开页文字';
    this.#tell('已换版到' + editionLabel(state.target) + '，并接到「' + sectionTitle + '」');
    this.#refreshCurrent();
  }

  #reading(id) {
    this.#switches.delete(id);
    this.#desk = adjustLayout(this.#desk, id, 'reading');
    this.#stage.replacePage(this.#desk.layout, id, this.#desk.currentRun);
    this.#refreshCurrent();
    this.#tell(rowInLayout(this.#desk.layout, id).reading === 'light' ? '已调整为轻读' : '已调整为常规阅读');
  }

  #focus(id, scroll = true) {
    this.#desk = adjustLayout(this.#desk, id, 'focus');
    this.#refreshCurrent();
    if (scroll) this.#stage.focus(id);
  }

  #jump(id, section) {
    this.#focus(id, false);
    const position = this.#pool.jump(id, section);
    this.#tell(position ? '已定位 · ' + position.title : '段落还未准备好');
  }

  #companion() {
    const layout = this.#desk.layout;
    return layout.compare ? layout.rows.find(row => row.id !== layout.focus)?.id : null;
  }

  #align() {
    const target = this.#companion();
    if (!target) return;
    const alignment = this.#pool.align(this.#desk.layout.focus, target);
    const section = alignment.target?.title;
    this.#tell(section ? '另一页已滚动 · ' + section : '另一页还未准备好');
  }

  #saveNote(text) {
    const layout = this.#desk.layout;
    const note = this.#register.add(layout.board.id, {
      source: layout.focus,
      sourcePosition: this.#pool.position(layout.focus),
      other: this.#companion(),
      text
    });
    if (note) {
      this.#refreshCurrent();
      this.#tell('已记下校阅笔记');
    }
  }

  #openNote(note) {
    this.#focus(note.source);
    this.#pool.jump(note.source, note.sourceSection);
    if (note.target) this.#pool.jump(note.target, note.targetSection);
    this.#tell('已打开笔记位置');
  }

  #removeNote(id) {
    this.#register.remove(this.#desk.layout.board.id, id);
    this.#refreshCurrent();
  }

  #navigate(view) {
    this.#desk = displayView(this.#desk, view);
    selectNavigation(view);
    if (view === 'deck') {
      // 先恢复各旧帧被隐藏页签坍缩掉的阅读位置，再补提交时落在隐藏页签里的接段。
      this.#pool.restoreReading();
      this.#pool.applyWantedPositions();
    }
    this.#refreshCurrent();
  }

  #event(record, event) {
    this.#ledger.record(record, event);
    if (this.#desk.currentRun?.id !== record.run.id) return;

    if (event.type === 'position' && event.section) {
      // 隐藏页签导致几何坍缩时子页会上报空段落，不能用它覆盖读者最后所在的段落。
      record.lastPosition = { y: event.y ?? 0, section: event.section, hash: event.hash || '' };
    }

    if (record.pending) {
      this.#handlePendingEvent(record, event);
    } else {
      this.#handlePrimaryEvent(record, event);
    }

    if (this.#desk.view !== 'deck' && !this.#updateScheduled) {
      this.#updateScheduled = true;
      requestAnimationFrame(() => {
        this.#updateScheduled = false;
        this.#refreshCurrent();
      });
    }
  }

  #handlePrimaryEvent(record, event) {
    const id = record.row.id;
    if (event.type === 'mount') {
      if (!this.#switches.has(id)) this.#stage.showPhase(id, '在打开', 'neutral');
    } else if (event.type === 'body') {
      // 以正文真正到达并装入读面为“可读”，iframe 的 load 只代表外壳。
      record.bodyReady = true;
      if (!this.#switches.has(id)) this.#stage.showPhase(id, '可读', 'ready');
    } else if (event.type === 'body-error') {
      record.bodyFailed = true;
      if (!this.#switches.has(id)) this.#stage.showPhase(id, '正文未取回', 'warning');
    }
  }

  #handlePendingEvent(record, event) {
    const id = record.row.id;
    const state = this.#switches.get(id);
    // 连点已让该次装载作废（或已取消）：它的迟到事件一律不触发换台。
    if (!state || state.record !== record) return;
    if (event.type === 'body') {
      record.bodyReady = true;
      this.#commitRevision(id, state);
    } else if (event.type === 'body-error') {
      const committed = rowInLayout(this.#desk.layout, id);
      this.#cancelRevision(id);
      this.#tell(editionLabel(state.target) + '正文未取回，仍显示' + editionLabel(committed?.revision ?? 'proof') + '版');
      this.#refreshCurrent();
    }
  }

  async #readWire() {
    const run = this.#desk.currentRun;
    if (!run) return;
    try {
      await this.#bridge.read(run.id);
      this.#refreshCurrent();
      this.#tell('已取到本地服务请求账');
    } catch (error) {
      this.#tell(error.message);
    }
  }

  #refreshSetup() {
    const setup = document.getElementById('run-panel');
    replacePreservingFocus(setup, runPanel(this.#desk, {
      board: id => this.#board(id),
      profile: id => this.#profile(id),
      start: () => this.#start()
    }));
  }

  #refreshCurrent() {
    const view = this.#desk.view;
    const layout = this.#desk.layout;
    const notes = this.#register.read(layout.board.id);
    if (view === 'deck') {
      const plan = document.getElementById('intake-plan');
      const visible = plan.querySelector('details')?.open ?? false;
      plan.replaceChildren(intakePanel(layout, visible));
      replacePreservingFocus(document.getElementById('proof-index'),
        proofIndex(layout, layout.board.pages, id => this.#focus(id)));
      const form = document.getElementById('note-message');
      const draft = form?.value;
      replacePreservingFocus(document.getElementById('notes'), notePanel(layout, notes, {
        align: () => this.#align(),
        save: text => this.#saveNote(text),
        open: note => this.#openNote(note),
        remove: id => this.#removeNote(id)
      }));
      const next = document.getElementById('note-message');
      if (draft && next) next.value = draft;
    } else if (view === 'samples') {
      const wire = this.#bridge.current(this.#desk.currentRun?.id);
      const child = metricsPanel(this.#desk, this.#ledger, wire, {
        inspect: id => {
          this.#navigate('deck');
          this.#focus(id);
        },
        wire: () => this.#readWire()
      });
      const entries = this.#ledger.entries(this.#desk.currentRun?.id);
      const timeline = timelinePanel(entries);
      replacePreservingFocus(document.getElementById('samples'), timeline ? [...child, timeline] : child);
    } else if (view === 'handoff') {
      const model = compileDelivery(this.#desk, this.#pool, this.#ledger, notes, location.origin);
      replacePreservingFocus(document.getElementById('handoff'), handoffPanel(model, this.#receipt, {
        tell: message => this.#tell(message),
        confirm: receipt => {
          this.#receipt = receipt;
          this.#refreshCurrent();
          this.#tell('本轮校样已入册');
        },
        export: choice => saveHandoff(choice)
      }));
    }
  }

  #tell(message) {
    document.getElementById('desk-status').textContent = message;
  }
}
