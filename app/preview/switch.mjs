import { editionById } from '../plan/catalog.mjs';

// 每张校样只有初校（proof）与改校（amended）两个版次，「换版」每次在两版间翻转。
// 换版事务在途时连点：以最后一次选定的目标版次作为下一次翻转的基次；
// 若收敛结果恰好是当前仍在台可读的版次，则这次事务应当取消，不展示任何中间装载。
export function nextRevision(committedRevision, pendingRevision = null) {
  const base = pendingRevision ?? committedRevision;
  return base === 'proof' ? 'amended' : 'proof';
}

export function editionLabel(revision) {
  return editionById(revision).label;
}

// 一次点击后的处置：mount = 需要装载目标版次；cancel = 回到在台版次，撤掉在途装载。
export function planRevisionClick(committedRevision, pendingRevision = null) {
  const target = nextRevision(committedRevision, pendingRevision);
  return { target, cancel: target === committedRevision };
}
