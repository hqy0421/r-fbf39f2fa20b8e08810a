import { sectionById } from '../plan/catalog.mjs';

export function inspectReading(frame, last = null) {
  const doc = frame?.contentDocument;
  if (!doc || !frame.contentWindow) return null;
  const links = [...doc.querySelectorAll('[data-section]')];
  const y = Math.round(frame.contentWindow.scrollY);
  const matched = links.find(node => node.getBoundingClientRect().bottom > 140);
  const hash = frame.contentWindow.location.hash.slice(1);
  // 读面位于隐藏页签时几何矩形全为 0，命中不到段落；沿用读页最后上报的位置，
  // 保证交接与换版接段仍对应读者正在看的那一段。
  const section = matched?.id || last?.section || hash || 'opening';
  return {
    y,
    section,
    title: sectionById(section)?.label ?? '开页文字'
  };
}

export function goToSection(frame, section) {
  const anchor = frame?.contentDocument?.getElementById(section);
  if (!anchor) return null;
  anchor.scrollIntoView({ block: 'start' });
  const win = frame.contentWindow;
  win.history.replaceState(null, '', '#' + section);
  return inspectReading(frame);
}

// 从隐藏页签返回时，浏览器会把 iframe 的滚动位置归零且不补发滚动事件。
// 直接在帧自己的窗口内滚到目标段落（不用 scrollIntoView，避免连带滚动外层校样台）。
export function restoreSection(frame, section) {
  const win = frame?.contentWindow;
  const anchor = frame?.contentDocument?.getElementById(section);
  if (!win || !anchor) return null;
  const top = anchor.getBoundingClientRect().top + win.scrollY;
  win.scrollTo(0, Math.max(0, Math.round(top)));
  win.history.replaceState(null, '', '#' + section);
  return { y: Math.round(win.scrollY), section };
}

export function alignOtherPage(frame, sample) {
  if (!frame?.contentWindow || !sample) return null;
  frame.contentWindow.scrollTo(0, sample.y);
  return inspectReading(frame);
}

export function readHeadline(frame) {
  if (!frame?.contentDocument) return '';
  const first = frame.contentDocument.querySelector('#opening p');
  return first?.textContent ?? '';
}
