import { test } from 'node:test';
import assert from 'node:assert/strict';
import { documentById, editionById } from '../app/plan/catalog.mjs';
import { createLayout, cutPage, presentLayout, revisePage, setRevisionPage, shiftPage, toggleReading } from '../app/plan/layout.mjs';
import { frameUrl, parseDeskRoute, parseProofRoute, resumeUrl } from '../app/plan/routes.mjs';
import { adjustLayout, changeBoard, createDesk, selectProfile, startRun } from '../app/plan/session.mjs';
import { nextRevision, planRevisionClick } from '../app/preview/switch.mjs';
import { SampleLedger } from '../app/metrics/ledger.mjs';
import { compareRuns, removeAdvice, sheetCharge, summarizeRun } from '../app/metrics/budget.mjs';
import { compileDelivery, deliveryReceipt, deliveryStatus } from '../app/handoff/model.mjs';
import { handoffHtml } from '../app/handoff/export.mjs';
import { NoteRegister, noteLocation } from '../app/notes/register.mjs';
import { composeProof } from '../server/proofs.mjs';
import { proofFigure } from '../server/figures.mjs';
import { deliveryPlan } from '../server/network.mjs';

const origin = 'http://127.0.0.1:8120';
const platform = {
  performance: { now: () => 100 },
  crypto: { randomUUID: () => 'sample-id-proof-variant' }
};

test('three valid work orders open at their lead proof by default', () => {
  assert.deepEqual(createLayout('foldout').rows.map(row => row.id), ['cover', 'fold', 'appendix']);
  assert.equal(createLayout('parallel').compare, true);
  assert.equal(createLayout('binding', 'cover').focus, 'fold');
});

test('same layouts can move, cut, select edition and reading independently', () => {
  const state = createLayout('foldout');
  const moved = shiftPage(state, 'fold', -1);
  const changed = revisePage(moved, 'appendix');
  const light = toggleReading(changed, 'appendix');
  assert.deepEqual(presentLayout(light).map(row => [row.id, row.stamp]), [
    ['fold', 'P1'], ['cover', 'P1'], ['appendix', 'P2']
  ]);
  assert.equal(light.rows[2].reading, 'light');
  assert.equal(cutPage(light, 'cover').focus, 'fold');
});

test('run freezes the chosen board, proof order, edition and scenario', () => {
  let desk = createDesk({ board: 'foldout' });
  desk = adjustLayout(desk, 'appendix', 'revise');
  desk = selectProfile(desk, 'slow-art');
  desk = startRun(desk, platform);
  desk = selectProfile(desk, 'missing-art');
  assert.equal(desk.currentRun.profile, 'slow-art');
  assert.equal(desk.currentRun.editions.appendix, 'amended');
  assert.equal(changeBoard(desk, 'parallel').currentRun, null);
});

test('proof and desk URLs contain recognized local scenario identifiers', () => {
  const desk = startRun(createDesk({ board: 'parallel' }), platform);
  const url = frameUrl(origin, desk.layout.rows[1], desk.currentRun);
  const proof = parseProofRoute(url);
  assert.equal(proof.page.id, 'wide');
  assert.equal(proof.run, desk.currentRun.id);
  assert.deepEqual(parseDeskRoute(resumeUrl(origin, 'parallel', 'wide')), {
    board: 'parallel', focus: 'wide', autoStart: true
  });
});

test('ledger joins independent proof document lifetimes by sequence', () => {
  const desk = startRun(createDesk({ board: 'foldout' }), platform);
  const ledger = new SampleLedger(1000);
  const record = { row: desk.layout.rows[0], sequence: 1, run: desk.currentRun };
  ledger.begin(desk.currentRun);
  ledger.record(record, { type: 'mount', childNow: 1101 });
  ledger.record(record, { type: 'load', childNow: 1110 });
  ledger.record(record, { type: 'body', childNow: 1190 });
  assert.equal(ledger.current(desk.currentRun.id, 'cover').body, 90);
  ledger.record(record, { type: 'remove', childNow: 1220 });
  assert.equal(ledger.current(desk.currentRun.id, 'cover'), undefined);
  assert.equal(ledger.entries(desk.currentRun.id)[0].removed, 120);
});

function billingEntry({ page, bytes }) {
  return {
    page, live: true, load: 30, resources: [
      { name: origin + '/app/shared.mjs', transfer: 22, encoded: 15 },
      { name: origin + '/media/text/' + page, transfer: bytes, encoded: bytes - 10 }
    ]
  };
}

test('budget uses browser transfer bytes for proof payloads', () => {
  const entries = [billingEntry({ page: 'cover', bytes: 5000 }), billingEntry({ page: 'fold', bytes: 2500 })];
  assert.equal(sheetCharge(entries[0]).requests, 1);
  assert.equal(summarizeRun(entries, 8000).remaining, 500);
  assert.equal(summarizeRun(entries, 6000).mostCostly, 'cover');
  assert.equal(removeAdvice(entries, 'fold').savings, 2500);
});

test('samples from different proof desks cannot be directly compared', () => {
  const ledger = { entries: () => [billingEntry({ page: 'cover', bytes: 5000 })] };
  assert.equal(compareRuns({ board: 'parallel' }, { board: 'foldout' }, ledger, 9000).compatible, false);
  assert.equal(compareRuns(null, { board: 'foldout' }, ledger, 9000).compatible, false);
});

test('notes stay local to their own desk and expose the folio pair', () => {
  const backing = new Map();
  const notes = new NoteRegister({ getItem: key => backing.get(key), setItem: (...values) => backing.set(...values) });
  const note = notes.add('parallel', { source: 'cover', other: 'wide', text: '复核页眉', sourcePosition: { section: 'opening' } });
  assert.match(noteLocation(note), /手册正面.*展板宽版/u);
  assert.equal(notes.read('foldout').length, 0);
  notes.remove('parallel', note.id);
  assert.equal(notes.read('parallel').length, 0);
});

test('handoff serialization escapes the title and note content', () => {
  const model = {
    board: { id: 'parallel', label: '双版 & 对照', workOrder: '校阅' },
    run: 'sample', resume: origin + '/?open=1', complete: true, budget: { remaining: 3202, spent: 27 },
    pages: [{ id: 'cover', folio: '01', title: '手册', stamp: 'P1', url: origin + '/proof/cover', edition: 'proof' }],
    notes: [{ source: 'cover', sourceSection: 'opening', text: 'A < B & C' }]
  };
  assert.match(handoffHtml(model), /双版 &amp; 对照/u);
  assert.match(handoffHtml(model), /A &lt; B &amp; C/u);
  assert.equal(deliveryReceipt(model).pages[0].edition, 'proof');
  assert.equal(deliveryStatus(model), '可交接');
});

test('legitimate local documents include section anchors and synthetic art with distinct revisions', () => {
  const proof = composeProof(documentById('cover'), editionById('amended'));
  assert.equal(proof.sections.length, 4);
  assert.equal(proof.sections[0].stamp, 'P2');
  assert.notDeepEqual(proofFigure('river', 'proof'), proofFigure('river', 'amended'));
  assert.equal(proofFigure('river', 'proof').subarray(1, 4).toString(), 'PNG');
  assert.equal(deliveryPlan('plate', { id: 'missing-art' }, 'proof').status, 404);
});

test('rapid revision clicks converge on the last chosen edition and can cancel back', () => {
  // 台面停在初校，连点三下：改校 -> 回到初校（取消在途）-> 再选改校。
  let pending = null;
  const targets = [];
  for (let click = 0; click < 3; click += 1) {
    const decision = planRevisionClick('proof', pending);
    targets.push(decision.target);
    pending = decision.cancel ? null : decision.target;
  }
  assert.deepEqual(targets, ['amended', 'proof', 'amended']);
  assert.equal(pending, 'amended');
  // 在途目标是改校时再点一次，翻转回台面初校 => 取消事务。
  assert.equal(planRevisionClick('proof', 'amended').target, 'proof');
  assert.equal(planRevisionClick('proof', 'amended').cancel, true);
  assert.equal(planRevisionClick('proof', null).cancel, false);
  // 台面已是改校、在途是初校时再点，同样收敛回在台版次。
  assert.equal(planRevisionClick('amended', 'proof').cancel, true);
  assert.equal(nextRevision('amended', 'proof'), 'amended');

  const layout = createLayout('foldout');
  const committed = setRevisionPage(layout, 'cover', 'amended');
  assert.equal(committed.rows[0].revision, 'amended');
  assert.equal(layout.rows[0].revision, 'proof');
  assert.equal(setRevisionPage(layout, 'cover', 'unknown'), layout);
  const desk = adjustLayout(createDesk({ board: 'foldout' }), 'cover', 'set-revision', 'amended');
  assert.equal(desk.layout.rows[0].revision, 'amended');
});

test('handoff registers the readable on-stage edition and position while a switch is pending', () => {
  const desk = startRun(createDesk({ board: 'foldout' }), platform);
  const run = desk.currentRun;
  const proofRow = desk.layout.rows[0];
  const amendedRow = { ...proofRow, revision: 'amended' };
  const proofRecord = {
    row: proofRow, sequence: 1, run,
    address: new URL(origin + '/proof/cover?revision=proof'),
    bodyReady: true
  };
  const pendingRecord = {
    row: amendedRow, sequence: 9, run,
    address: new URL(origin + '/proof/cover?revision=amended'),
    bodyReady: false
  };
  const ledger = new SampleLedger(1000);
  ledger.begin(run);
  ledger.record(proofRecord, { type: 'mount', childNow: 1101 });
  ledger.record(proofRecord, { type: 'load', childNow: 1110 });
  ledger.record(proofRecord, { type: 'body', childNow: 1190 });
  ledger.record(pendingRecord, { type: 'mount', childNow: 5000 });
  ledger.record(pendingRecord, { type: 'load', childNow: 5010 });

  // 换版在途：pool.list 只返回台上的初校主记录，在途改校不可交接。
  const pendingPool = {
    list: () => [proofRecord],
    position: () => ({ y: 513, section: 'register', title: '折缝与对齐' }),
    headline: () => '初校正文'
  };
  const during = compileDelivery(desk, pendingPool, ledger, [], origin);
  const coverDuring = during.pages.find(page => page.id === 'cover');
  assert.equal(coverDuring.edition, 'proof');
  assert.equal(coverDuring.stamp, 'P1');
  assert.equal(coverDuring.section, 'register');
  assert.equal(coverDuring.sectionTitle, '折缝与对齐');
  assert.equal(coverDuring.ready, true);
  assert.equal(during.complete, true);
  const receiptDuring = deliveryReceipt(during);
  assert.equal(receiptDuring.pages[0].edition, 'proof');
  assert.equal(receiptDuring.pages[0].section, 'register');

  // 新版正文就绪并提交后：权威版次与在台记录都换成改校，回执以新版本入册。
  const committedRecord = { ...pendingRecord, bodyReady: true };
  const committedDesk = adjustLayout(desk, 'cover', 'set-revision', 'amended');
  const committedPool = {
    list: () => [committedRecord],
    position: () => ({ y: 520, section: 'register', title: '折缝与对齐' }),
    headline: () => '改校正文'
  };
  const after = compileDelivery(committedDesk, committedPool, ledger, [], origin);
  const coverAfter = after.pages.find(page => page.id === 'cover');
  assert.equal(coverAfter.edition, 'amended');
  assert.equal(coverAfter.stamp, 'P2');
  assert.equal(coverAfter.ready, true);
  assert.equal(deliveryReceipt(after).pages[0].edition, 'amended');
  assert.equal(deliveryStatus(after), '可交接');
});
