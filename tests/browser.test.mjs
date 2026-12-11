import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startDeskServer } from '../server/web.mjs';
import { launchChromium } from './chromium.mjs';

const dist = fileURLToPath(new URL('../dist', import.meta.url));
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

async function launchDesk() {
  const site = await startDeskServer({ files: dist });
  const chrome = await launchChromium();
  const page = await chrome.page();
  return {
    site, chrome, page,
    async close() {
      await page.close().catch(() => {});
      await chrome.close().catch(() => {});
      await site.close().catch(() => {});
    }
  };
}

test('real Chromium reads a two-iframe proof, records resources and hands it off', { timeout: 42000 }, async () => {
  const desk = await launchDesk();
  try {
    const { site, page } = desk;
    await page.goto(site.origin + '/?board=parallel');
    await page.wait('document.querySelector("#start-run")?.textContent === "开始校阅"');
    await page.click('#start-run');
    await page.wait('[...document.querySelectorAll("iframe[data-proof]")].filter(f => f.contentDocument?.querySelector("#opening p")).length === 2');
    const read = await page.evaluate('document.querySelector("iframe[data-proof=cover]").contentDocument.querySelector("#opening p").getBoundingClientRect().width');
    assert.ok(read > 0);
    await page.click('[data-view=samples]');
    await page.wait('document.querySelectorAll("[data-owner][data-kind=text]").length === 2');
    await page.click('#read-wire');
    await page.wait('document.querySelector("[data-path=\\"/media/text/cover\\"]")?.dataset.result === "200"');
    await page.click('[data-view=handoff]');
    await page.click('#confirm-delivery');
    assert.match(await page.evaluate('document.querySelector("#last-receipt").textContent'), /已入册 2 页/u);
    console.log('双版 iframe 正文、资源记录及交接确认已核对');
  } finally {
    await desk.close();
  }
});

test('late body revision switch keeps the old paragraph readable and only registers the readable edition', { timeout: 90000 }, async () => {
  const desk = await launchDesk();
  try {
    const { site, page } = desk;
    await page.goto(site.origin + '/?board=foldout');
    await page.wait('document.querySelector("#start-run")?.textContent === "开始校阅"');
    await page.evaluate(`(() => {
      const select = document.querySelector('#profile-select');
      select.value = 'late-text';
      select.dispatchEvent(new Event('change', { bubbles: true }));
      return select.value;
    })()`);
    await page.click('#start-run');

    // 等初校（P1）正文真正到达，再把封面读到「折缝与对齐」段。
    await page.wait(`document.querySelector('article[data-page="cover"] [data-slot] iframe')?.contentDocument?.querySelector('#opening p')`, '初校正文到达', 15000);
    await page.evaluate(`(() => {
      const frame = document.querySelector('article[data-page="cover"] [data-slot] iframe');
      frame.contentDocument.getElementById('register').scrollIntoView({ block: 'start' });
    })()`);
    await page.wait(`(() => {
      const frame = document.querySelector('article[data-page="cover"] [data-slot] iframe');
      const current = [...frame.contentDocument.querySelectorAll('[data-section]')]
        .find(node => node.getBoundingClientRect().bottom > 140);
      return current?.id === 'register';
    })()`, '旧版停在折缝与对齐', 5000);
    await delay(250); // 让读页的位置上报 relay 到工作台

    await page.click('article[data-page="cover"] [data-action="revise"]');

    // 换版事务建立：旧 P1 仍是在台槽里的主帧且四段俱全；新 P2 在隐藏待换槽里取回正文。
    await page.wait(`(() => {
      const card = document.querySelector('article[data-page="cover"]');
      const slotFrame = card.querySelector('[data-slot] iframe');
      const pendingFrame = card.querySelector('[data-pending-slot] iframe');
      return slotFrame?.dataset.revision === 'proof'
        && pendingFrame?.dataset.revision === 'amended'
        && card.querySelector('[data-phase]')?.textContent.includes('换版中');
    })()`, '换版期间旧版留在台面', 3000);
    await page.wait(`document.querySelector('article[data-page="cover"] [data-pending-slot] iframe')?.contentDocument?.querySelector('.paper-wait p')?.textContent === '正在取回正文'`, '待换帧显示取回正文', 5000);

    const during = await page.evaluate(`(() => {
      const card = document.querySelector('article[data-page="cover"]');
      const slotFrame = card.querySelector('[data-slot] iframe');
      const pendingHost = card.querySelector('[data-pending-slot]');
      const pendingFrame = pendingHost?.querySelector('iframe');
      const current = [...slotFrame.contentDocument.querySelectorAll('[data-section]')]
        .find(node => node.getBoundingClientRect().bottom > 140);
      return {
        canonicalRevision: slotFrame.dataset.revision,
        canonicalSection: current?.id ?? null,
        canonicalSections: slotFrame.contentDocument.querySelectorAll('[data-section]').length,
        pendingRevision: pendingFrame?.dataset.revision ?? null,
        pendingHidden: pendingHost?.hidden ?? null,
        pendingSections: pendingFrame?.contentDocument?.querySelectorAll('[data-section]').length ?? -1,
        pendingWait: pendingFrame?.contentDocument?.querySelector('.paper-wait p')?.textContent ?? null,
        badge: card.querySelector('[data-phase]').textContent,
        badgeKind: card.querySelector('[data-phase]').className,
        editionLine: card.querySelector('[data-edition-line]').textContent,
        coverFrames: document.querySelectorAll('iframe[data-proof=cover]').length
      };
    })()`);
    assert.equal(during.canonicalRevision, 'proof');
    assert.equal(during.canonicalSection, 'register');
    assert.equal(during.canonicalSections, 4);
    assert.equal(during.pendingRevision, 'amended');
    assert.equal(during.pendingHidden, true);
    assert.equal(during.pendingSections, 0);
    assert.equal(during.pendingWait, '正在取回正文');
    assert.match(during.badge, /换版中/);
    assert.match(during.badgeKind, /pending/);
    assert.match(during.editionLine, /P1/);
    assert.equal(during.coverFrames, 2);

    // 趁改校正文仍在迟到（情境延迟约 2.1s），到交接台确认入册：
    // 页册必须列出真正可读的 P1 与旧版所在段落，而不是在途的 P2。
    await page.click('[data-view=handoff]');
    await page.wait('document.querySelector("#handoff tbody tr[data-delivered=\\"cover\\"]")', '交接页册封面行');
    const handoffDuring = await page.evaluate(`(() => {
      const row = document.querySelector('#handoff tbody tr[data-delivered="cover"]');
      const cells = [...row.querySelectorAll('td')].map(cell => cell.textContent);
      const pendingFrame = document.querySelector('article[data-page="cover"] [data-pending-slot] iframe');
      return {
        cells,
        ready: row.dataset.ready,
        confirmDisabled: document.querySelector('#confirm-delivery').disabled,
        pendingSections: pendingFrame?.contentDocument?.querySelectorAll('[data-section]').length ?? -1,
        pendingWait: pendingFrame?.contentDocument?.querySelector('.paper-wait p')?.textContent ?? null
      };
    })()`);
    assert.equal(handoffDuring.ready, 'true');
    assert.equal(handoffDuring.confirmDisabled, false);
    assert.equal(handoffDuring.cells[3], 'P1');
    assert.equal(handoffDuring.cells[4], '折缝与对齐');
    assert.equal(handoffDuring.cells[5], '可读');
    assert.equal(handoffDuring.pendingSections, 0);
    assert.equal(handoffDuring.pendingWait, '正在取回正文');

    await page.click('#confirm-delivery');
    await page.wait('document.querySelector("#last-receipt")', '换版期间的入册回执');
    const receiptDuring = await page.evaluate('document.querySelector("#last-receipt").textContent');
    assert.match(receiptDuring, /已入册 3 页/u);
    assert.match(receiptDuring, /01 P1 折缝与对齐/u);

    // 回到排校样页：隐藏页签曾把旧帧滚动归零，工作台必须把旧版恢复到刚才的段落。
    await page.click('[data-view=deck]');
    await page.wait(`(() => {
      const frame = document.querySelector('article[data-page="cover"] [data-slot] iframe');
      const current = [...frame.contentDocument.querySelectorAll('[data-section]')]
        .find(node => node.getBoundingClientRect().bottom > 140);
      return current?.id === 'register';
    })()`, '返回后旧版恢复到折缝与对齐', 4000);
    await page.wait(`(() => {
      const card = document.querySelector('article[data-page="cover"]');
      const frame = card.querySelector('[data-slot] iframe');
      return card.querySelector('[data-phase]')?.textContent === '可读'
        && card.querySelector('[data-edition-line]')?.textContent.includes('P2')
        && frame?.dataset.revision === 'amended'
        && !card.querySelector('[data-pending-slot]');
    })()`, '改校就绪并换台', 20000);

    const mapped = await page.evaluate(`(() => {
      const frame = document.querySelector('article[data-page="cover"] [data-slot] iframe');
      const current = [...frame.contentDocument.querySelectorAll('[data-section]')]
        .find(node => node.getBoundingClientRect().bottom > 140);
      return {
        revision: frame.dataset.revision,
        section: current?.id ?? null,
        y: Math.round(frame.contentWindow.scrollY),
        waitGone: !frame.contentDocument.querySelector('.paper-wait')
      };
    })()`);
    assert.equal(mapped.revision, 'amended');
    assert.equal(mapped.section, 'register');
    assert.ok(mapped.y > 200);
    assert.equal(mapped.waitGone, true);
    assert.equal(await page.evaluate('document.querySelectorAll(\'iframe[data-proof=cover]\').length'), 1);

    // 切换完成后旧回执已作废；再次入册应交新版本与接段位置。
    await page.click('[data-view=handoff]');
    await page.wait('document.querySelector("#handoff tbody tr[data-delivered=\\"cover\\"]")', '换版后的交接页册');
    const handoffAfter = await page.evaluate(`(() => {
      const row = document.querySelector('#handoff tbody tr[data-delivered="cover"]');
      return {
        cells: [...row.querySelectorAll('td')].map(cell => cell.textContent),
        hasReceipt: !!document.querySelector('#last-receipt'),
        confirmDisabled: document.querySelector('#confirm-delivery').disabled
      };
    })()`);
    assert.equal(handoffAfter.cells[3], 'P2');
    assert.equal(handoffAfter.cells[4], '折缝与对齐');
    assert.equal(handoffAfter.cells[5], '可读');
    assert.equal(handoffAfter.hasReceipt, false);
    assert.equal(handoffAfter.confirmDisabled, false);

    await page.click('#confirm-delivery');
    await page.wait('document.querySelector("#last-receipt")', '新版本入册回执');
    const receiptAfter = await page.evaluate('document.querySelector("#last-receipt").textContent');
    assert.match(receiptAfter, /已入册 3 页/u);
    assert.match(receiptAfter, /01 P2 折缝与对齐/u);
    console.log('正文后到换版：旧版续读、接段、在途入册与完成后新版入册均已核对');
    await page.close();
  } finally {
    await desk.close();
  }
});

test('repeated revise clicks only keep the last selected edition once ready', { timeout: 90000 }, async () => {
  const desk = await launchDesk();
  try {
    const { site, page } = desk;
    await page.goto(site.origin + '/?board=foldout');
    await page.wait('document.querySelector("#start-run")?.textContent === "开始校阅"');
    await page.evaluate(`(() => {
      const select = document.querySelector('#profile-select');
      select.value = 'late-text';
      select.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
    await page.click('#start-run');
    await page.wait(`document.querySelector('article[data-page="cover"] [data-slot] iframe')?.contentDocument?.querySelector('#opening p')`, '初校正文到达', 15000);

    await page.evaluate(`(() => {
      const frame = document.querySelector('article[data-page="cover"] [data-slot] iframe');
      frame.contentDocument.getElementById('legend').scrollIntoView({ block: 'start' });
    })()`);
    await page.wait(`(() => {
      const frame = document.querySelector('article[data-page="cover"] [data-slot] iframe');
      const current = [...frame.contentDocument.querySelectorAll('[data-section]')]
        .find(node => node.getBoundingClientRect().bottom > 140);
      return current?.id === 'legend';
    })()`, '旧版停在路线与图例', 5000);
    await delay(250);

    // 连点三下：P1 -> P2(装载A) -> P1(取消A) -> P2(装载B，最后选定)。
    await page.click('article[data-page="cover"] [data-action="revise"]');
    await page.click('article[data-page="cover"] [data-action="revise"]');
    await page.click('article[data-page="cover"] [data-action="revise"]');

    await page.wait(`(() => {
      const card = document.querySelector('article[data-page="cover"]');
      return card.querySelector('[data-slot] iframe')?.dataset.revision === 'proof'
        && card.querySelector('[data-pending-slot] iframe')?.dataset.revision === 'amended'
        && card.querySelectorAll('iframe[data-proof=cover]').length === 2;
    })()`, '连点收敛到最后选定的改校', 3000);

    const coalesced = await page.evaluate(`(() => {
      const card = document.querySelector('article[data-page="cover"]');
      const slotFrame = card.querySelector('[data-slot] iframe');
      const current = [...slotFrame.contentDocument.querySelectorAll('[data-section]')]
        .find(node => node.getBoundingClientRect().bottom > 140);
      return {
        canonical: slotFrame.dataset.revision,
        canonicalSection: current?.id ?? null,
        pendingHosts: card.querySelectorAll('[data-pending-slot]').length,
        pendingFrames: card.querySelectorAll('[data-pending-slot] iframe').length,
        pendingRevision: card.querySelector('[data-pending-slot] iframe')?.dataset.revision
      };
    })()`);
    assert.equal(coalesced.canonical, 'proof');
    assert.equal(coalesced.canonicalSection, 'legend');
    assert.equal(coalesced.pendingHosts, 1);
    assert.equal(coalesced.pendingFrames, 1);
    assert.equal(coalesced.pendingRevision, 'amended');

    // 只有最后选定的 P2 就绪后才换台，并接到 legend 对应段。
    await page.wait(`(() => {
      const card = document.querySelector('article[data-page="cover"]');
      const frame = card.querySelector('[data-slot] iframe');
      return card.querySelector('[data-phase]')?.textContent === '可读'
        && card.querySelector('[data-edition-line]')?.textContent.includes('P2')
        && frame?.dataset.revision === 'amended'
        && !card.querySelector('[data-pending-slot]');
    })()`, '最后选定版次就绪换台', 20000);
    const mapped = await page.evaluate(`(() => {
      const frame = document.querySelector('article[data-page="cover"] [data-slot] iframe');
      const current = [...frame.contentDocument.querySelectorAll('[data-section]')]
        .find(node => node.getBoundingClientRect().bottom > 140);
      return { revision: frame.dataset.revision, section: current?.id ?? null };
    })()`);
    assert.equal(mapped.revision, 'amended');
    assert.equal(mapped.section, 'legend');
    assert.equal(await page.evaluate('document.querySelectorAll(\'iframe[data-proof=cover]\').length'), 1);

    // 已在 P2 时再连点两下：P2 -> P1 在途 -> 收敛回 P2（与在台相同）=> 取消，保持 P2。
    await page.click('article[data-page="cover"] [data-action="revise"]');
    await page.click('article[data-page="cover"] [data-action="revise"]');
    await delay(500);
    const stay = await page.evaluate(`(() => {
      const card = document.querySelector('article[data-page="cover"]');
      return {
        canonical: card.querySelector('[data-slot] iframe')?.dataset.revision,
        pendingHosts: card.querySelectorAll('[data-pending-slot]').length,
        frames: card.querySelectorAll('iframe[data-proof=cover]').length,
        badge: card.querySelector('[data-phase]').textContent,
        editionLine: card.querySelector('[data-edition-line]').textContent
      };
    })()`);
    assert.equal(stay.canonical, 'amended');
    assert.equal(stay.pendingHosts, 0);
    assert.equal(stay.frames, 1);
    assert.equal(stay.badge, '可读');
    assert.match(stay.editionLine, /P2/);
    console.log('连点换版收敛：仅最后选定且就绪的版次上台，回点取消保持在台版');
    await page.close();
  } finally {
    await desk.close();
  }
});
