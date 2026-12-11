import { frameUrl } from '../plan/routes.mjs';
import { element } from '../ui/dom.mjs';
import { watchProof } from '../reader/evidence.mjs';
import { alignOtherPage, goToSection, inspectReading, readHeadline, restoreSection } from './position.mjs';

export class FramePool {
  #records = new Map();   // 每页正在台上、读者可见的主记录
  #pending = new Map();   // 每页换版事务中、尚未提交的目标版次记录
  #sequence = 0;
  #origin;
  #events;

  constructor(origin, onEvent) {
    this.#origin = origin;
    this.#events = onEvent;
    watchProof(detail => this.#receive(detail));
  }

  #receive(detail) {
    const all = [...this.#records.values(), ...this.#pending.values()];
    for (const record of all) {
      if (record.frame.contentWindow !== detail.frame) continue;
      const { frame, ...payload } = detail;
      this.#events(record, payload);
      return;
    }
  }

  #isCurrent(record) {
    return this.#records.get(record.row.id) === record
      || this.#pending.get(record.row.id) === record;
  }

  #announce(record, type) {
    this.#events(record, {
      type,
      childNow: performance.timeOrigin + performance.now()
    });
  }

  #attachLoad(frame, record) {
    frame.addEventListener('load', () => {
      if (this.#isCurrent(record) && frame.contentDocument?.URL !== 'about:blank') {
        this.#announce(record, 'load');
      }
    });
  }

  mount(host, row, run) {
    this.remove(row.id);
    const address = frameUrl(this.#origin, row, run);
    const frame = element('iframe', {
      title: row.title + ' · ' + row.revision,
      data: { proof: row.id, revision: row.revision },
      src: address.href
    });
    const record = {
      frame, host, row, run, address,
      sequence: ++this.#sequence,
      pending: false,
      bodyReady: false,
      lastPosition: null,
      wantedSection: null
    };
    this.#records.set(row.id, record);
    this.#attachLoad(frame, record);
    this.#announce(record, 'mount');
    host.append(frame);
    return record;
  }

  // 换版期间把目标版次装进待换宿主；旧版主帧原封不动留在台上继续可读。
  mountPending(pageId, host, row, run) {
    this.removePending(pageId);
    const address = frameUrl(this.#origin, row, run);
    const frame = element('iframe', {
      title: row.title + ' · ' + row.revision,
      data: { proof: pageId, revision: row.revision },
      src: address.href
    });
    const record = {
      frame, host, row, run, address,
      sequence: ++this.#sequence,
      pending: true,
      bodyReady: false,
      lastPosition: null,
      wantedSection: null
    };
    this.#pending.set(pageId, record);
    this.#attachLoad(frame, record);
    this.#announce(record, 'mount');
    host.append(frame);
    return record;
  }

  removePending(pageId) {
    const record = this.#pending.get(pageId);
    if (!record) return;
    this.#announce(record, 'remove');
    record.frame.remove();
    this.#pending.delete(pageId);
  }

  // 新版正文真正可读后提交：按旧版当前段落接到新版对应段，再让新帧成为主帧。
  commitPending(pageId) {
    const pending = this.#pending.get(pageId);
    const current = this.#records.get(pageId);
    if (!pending) return null;
    const source = current ? this.position(pageId) : null;
    const section = source?.section || null;
    const moved = section ? goToSection(pending.frame, section) : inspectReading(pending.frame);
    pending.wantedSection = section;
    if (moved) pending.lastPosition = { y: moved.y, section: moved.section };

    if (current) {
      this.#announce(current, 'remove');
      current.frame.remove();
      this.#records.delete(pageId);
    }
    this.#pending.delete(pageId);
    pending.pending = false;
    this.#records.set(pageId, pending);
    return { source, target: this.position(pageId) };
  }

  // 回到排校样页时，把每个在台帧恢复到父池保存的最后已知段落。
  // 页签隐藏期间浏览器会把帧滚动归零且不补发位置事件，不恢复就会把换版接段错接到开页。
  restoreReading() {
    for (const record of this.#records.values()) {
      const section = record.lastPosition?.section;
      if (!section) continue;
      const moved = restoreSection(record.frame, section);
      if (moved) record.lastPosition = { y: moved.y, section: moved.section };
    }
  }

  // 换版提交时若读面在隐藏页签里，滚动可能未落地；回到排校样页时补一次接段。
  applyWantedPositions() {
    for (const record of this.#records.values()) {
      if (!record.wantedSection) continue;
      const moved = goToSection(record.frame, record.wantedSection);
      if (moved) record.lastPosition = { y: moved.y, section: moved.section };
      record.wantedSection = null;
    }
  }

  remove(pageId) {
    this.removePending(pageId);
    const record = this.#records.get(pageId);
    if (!record) return;
    this.#announce(record, 'remove');
    record.frame.remove();
    this.#records.delete(pageId);
  }

  clear() {
    for (const id of [...this.#pending.keys()]) this.removePending(id);
    for (const id of this.#records.keys()) this.remove(id);
  }

  list(runId) {
    // 交接页册只认正在台上的主记录；在途待换版次不算可交接版次。
    return [...this.#records.values()].filter(record => record.run.id === runId);
  }

  primary(pageId) {
    return this.#records.get(pageId) ?? null;
  }

  isReady(pageId) {
    return this.#records.get(pageId)?.bodyReady === true;
  }

  position(pageId) {
    const record = this.#records.get(pageId);
    return record ? inspectReading(record.frame, record.lastPosition) : null;
  }

  headline(pageId) {
    return readHeadline(this.#records.get(pageId)?.frame);
  }

  jump(pageId, section) {
    return goToSection(this.#records.get(pageId)?.frame, section);
  }

  align(sourceId, targetId) {
    const source = this.position(sourceId);
    const target = alignOtherPage(this.#records.get(targetId)?.frame, source);
    return { source, target };
  }
}
