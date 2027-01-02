'use strict';

const { test, expect } = require('@playwright/test');

const LOCAL_SETTINGS = {
  difficulty: 'easy',
  trickDisplayMs: 0,
  // 保持较长的定主思考阶段，避免随机手牌在测试过程中自动弹出流程弹窗。
  declareThinkMs: 15000,
  autoIntervalMs: 200,
  autoStrategy: 'follow',
};

async function setLocalSettings(page, extra) {
  await page.addInitScript((settings) => {
    try {
      window.localStorage.setItem('ss-settings', JSON.stringify(settings));
      window.sessionStorage.clear();
    } catch (e) { /* ignore */ }
  }, { ...LOCAL_SETTINGS, ...(extra || {}) });
}

function trackPageErrors(page) {
  const errors = [];
  page.on('pageerror', (err) => errors.push(String(err && err.message ? err.message : err)));
  return errors;
}

async function gotoAndWaitNotice(page, pathname) {
  // 用 commit 而非等待 load：资源加载很慢时，等 load 返回可能已经超过 2 秒忠告时长。
  await page.goto(pathname || '/', { waitUntil: 'commit' });
  const notice = page.locator('#healthGameNotice');
  await expect(notice).toBeVisible();
  await expect(notice).toBeHidden({ timeout: 8000 });
}

async function waitForPlayTurn(page, maxMs) {
  const t0 = Date.now();
  while (Date.now() - t0 < (maxMs || 20000)) {
    const st = await page.evaluate(() => {
      const vis = (id) => {
        const e = document.getElementById(id);
        return !!e && !e.classList.contains('hidden') && !e.hidden;
      };
      return {
        playEval: !document.getElementById('playEval').hidden,
        declare: vis('modalDeclare'),
        kitty: vis('modalKitty'),
        result: vis('modalResult'),
        gameOver: vis('modalGameOver'),
      };
    });
    if (st.playEval) return true;
    if (st.declare) await page.locator('#btnPassDeclare').click({ timeout: 1500 }).catch(() => {});
    else if (st.kitty) {
      await page.locator('#btnKittyAuto').click({ timeout: 1500 }).catch(() => {});
      await page.locator('#btnKittyConfirm').click({ timeout: 1500 }).catch(() => {});
    } else if (st.result) await page.locator('#btnNextRound').click({ timeout: 1500 }).catch(() => {});
    else if (st.gameOver) await page.locator('#btnNewGame').click({ timeout: 1500 }).catch(() => {});
    await page.waitForTimeout(120);
  }
  return false;
}

test('健康游戏忠告展示约 2 秒、拦截真实点击、刷新后重现且不写存储抑制', async ({ page }) => {
  const errors = trackPageErrors(page);
  await setLocalSettings(page);
  await page.goto('/', { waitUntil: 'commit' });
  const notice = page.locator('#healthGameNotice');
  await expect(notice).toBeVisible();
  await expect(page.locator('#healthGameNoticeTitle')).toHaveText('健康游戏忠告');
  await expect(page.locator('#healthGameNoticeText')).toContainText('适度游戏益脑');

  // 用真实鼠标点击被遮罩盖住的「设置」按钮中心：应被遮罩拦截。
  const box = await page.locator('#btnSettings').boundingBox();
  expect(box).not.toBeNull();
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await expect(page.locator('#modalSettings')).toHaveClass(/hidden/);

  const storage = await page.evaluate(() => ({
    localKeys: Object.keys(window.localStorage),
    sessionKeys: Object.keys(window.sessionStorage),
  }));
  expect(storage.localKeys.filter((k) => /health|notice/i.test(k))).toEqual([]);
  expect(storage.sessionKeys.filter((k) => /health|notice/i.test(k))).toEqual([]);

  await expect(notice).toBeHidden({ timeout: 5000 });
  await expect(page.locator('#hand0 .card')).toHaveCount(25);

  // 刷新后再次显示并再次拦截，验证非持久化抑制。
  await page.reload({ waitUntil: 'commit' });
  await expect(notice).toBeVisible();
  const box2 = await page.locator('#btnSettings').boundingBox();
  expect(box2).not.toBeNull();
  await page.mouse.click(box2.x + box2.width / 2, box2.y + box2.height / 2);
  await expect(page.locator('#modalSettings')).toHaveClass(/hidden/);
  await expect(notice).toBeHidden({ timeout: 5000 });

  expect(errors).toEqual([]);
});

test('顶栏设置/规则弹窗与单机双人同屏交互', async ({ page }) => {
  const errors = trackPageErrors(page);
  await setLocalSettings(page);
  await gotoAndWaitNotice(page);
  await expect(page.locator('#hand0 .card')).toHaveCount(25);

  // 规则弹窗可打开、显示规则正文并关闭。
  await page.click('#btnRules');
  await expect(page.locator('#modalRules')).toBeVisible();
  await expect(page.locator('#modalRules')).toContainText('双升扑克');
  await expect(page.locator('#modalRules')).toContainText('定主');
  await page.locator('[data-close="modalRules"]').click();
  await expect(page.locator('#modalRules')).toHaveClass(/hidden/);

  // 设置弹窗：可打开/关闭，切换为双人同屏后重开一局并出现对家手牌工具栏。
  await page.click('#btnSettings');
  await expect(page.locator('#modalSettings')).toBeVisible();
  await expect(page.locator('#modalSettings')).toContainText('机器人难度');
  await page.locator('[data-close="modalSettings"]').click();
  await expect(page.locator('#modalSettings')).toHaveClass(/hidden/);

  await page.click('#btnSettings');
  await page.selectOption('#partnerBot', 'human');
  // 切换对家会 startGame() 并关闭全部弹窗，随后双人同屏工具栏与第二手牌出现。
  await expect(page.locator('#modalSettings')).toHaveClass(/hidden/);
  await expect(page.locator('#handToolbar2')).toBeVisible();
  await expect(page.locator('#hand2 .card')).toHaveCount(25);
  await expect(page.locator('#btnAuto2')).toBeVisible();

  // 字号三档循环持久化。
  const beforeClass = await page.locator('body').getAttribute('class');
  await page.click('#btnFontSize');
  const afterClass = await page.locator('body').getAttribute('class');
  expect(afterClass).not.toBe(beforeClass);
  expect(afterClass).toMatch(/fs-large|fs-xl/);

  expect(errors).toEqual([]);
});

test('在线开桌、房间列表加入与双页落座开局', async ({ page, context }) => {
  test.setTimeout(60000);
  const errors = trackPageErrors(page);
  await setLocalSettings(page);
  await gotoAndWaitNotice(page);

  await page.click('#btnOnline');
  await expect(page.locator('#modalOnline')).toBeVisible();
  await page.fill('#myName', '东家');
  await page.click('#btnCreateRoom');
  await expect(page.locator('#modalLobby')).toBeVisible();
  const roomCode = (await page.locator('#lobbyBody .room-code').textContent()).trim();
  expect(roomCode).toHaveLength(2);
  await expect(page.locator('#chipRoom')).toContainText(roomCode);
  await expect(page.locator('#lobbyBody .lobby-seat')).toHaveCount(4);
  await expect(page.locator('#lobbyBody .lobby-seat[data-dir="E"]')).toHaveClass(/\bme\b/);

  // 第二个浏览器上下文加入同一房间。
  const pageB = await context.newPage();
  const errorsB = trackPageErrors(pageB);
  await setLocalSettings(pageB);
  await gotoAndWaitNotice(pageB);
  await pageB.click('#btnOnline');
  await expect(pageB.locator('#modalOnline')).toBeVisible();
  const roomItem = pageB.locator(`#roomList .room-item[data-room="${roomCode}"]`);
  await expect(roomItem).toBeVisible({ timeout: 10000 });
  await roomItem.click();
  await expect(pageB.locator('#joinCode')).toHaveValue(roomCode);
  await pageB.fill('#myName', '北家');
  await pageB.click('#btnJoinRoom');
  await expect(pageB.locator('#modalLobby')).toBeVisible();
  await expect(pageB.locator('#lobbyBody .lobby-seat[data-dir="N"]')).toHaveClass(/\bme\b/);

  // 东家把两个空位设为机器人并开始。
  await page.locator('#lobbyBody [data-bot="W"][data-on="1"]').click();
  await expect(page.locator('#lobbyBody [data-bot="W"][data-on="0"]')).toBeVisible();
  await page.locator('#lobbyBody [data-bot="S"][data-on="1"]').click();
  await expect(page.locator('#lobbyBody [data-bot="S"][data-on="0"]')).toBeVisible();
  await expect(page.locator('#btnLobbyStart')).toBeEnabled();
  await page.click('#btnLobbyStart');

  // 双方离开大厅，进入在线牌局；人员卡展示两名真人。
  for (const p of [page, pageB]) {
    await expect(p.locator('#modalLobby')).toHaveClass(/hidden/, { timeout: 10000 });
    await expect(p.locator('#memberCard')).toBeVisible();
    await expect(p.locator('#memberList')).toContainText('东家');
    await expect(p.locator('#memberList')).toContainText('北家');
    await expect(p.locator('#chipRoom')).toContainText(roomCode);
    const online = await p.evaluate(() => !!(window.ShuangShengApp && window.ShuangShengApp.G && window.ShuangShengApp.G.online));
    expect(online).toBe(true);
  }

  expect(errors).toEqual([]);
  expect(errorsB).toEqual([]);
});

test('手机视口：菜单开合可用、弹窗可开、无横向溢出', async ({ page }) => {
  const errors = trackPageErrors(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await setLocalSettings(page);
  await gotoAndWaitNotice(page);
  await expect(page.locator('#btnControls')).toBeVisible();
  await expect(page.locator('#hand0 .card').first()).toBeVisible();
  await expect(page.locator('#hand0 .card')).toHaveCount(25);

  // 菜单初始收起（标签按钮在 .ctl-more 内），点击后展开并变为「收起」。
  await expect(page.locator('#btnControls')).toHaveAttribute('aria-expanded', 'false');
  await page.click('#btnControls');
  await expect(page.locator('#btnControls')).toHaveAttribute('aria-expanded', 'true');
  await expect(page.locator('.topbar')).toHaveClass(/\bopen\b/);
  await expect(page.locator('#btnRules')).toBeVisible();

  await page.click('#btnRules');
  await expect(page.locator('#modalRules')).toBeVisible();
  await page.locator('[data-close="modalRules"]').click();
  await expect(page.locator('#modalRules')).toHaveClass(/hidden/);

  // 关闭菜单后测量横向溢出：页面、body、手牌区均不得超出视口。
  await page.click('#btnControls');
  await expect(page.locator('#btnControls')).toHaveAttribute('aria-expanded', 'false');
  const metrics = await page.evaluate(() => ({
    innerWidth: window.innerWidth,
    docScrollWidth: document.documentElement.scrollWidth,
    bodyScrollWidth: document.body.scrollWidth,
    handDockScrollWidth: document.getElementById('handDock').scrollWidth,
    handDockClientWidth: document.getElementById('handDock').clientWidth,
  }));
  expect(metrics.docScrollWidth).toBeLessThanOrEqual(metrics.innerWidth + 1);
  expect(metrics.bodyScrollWidth).toBeLessThanOrEqual(metrics.innerWidth + 1);
  expect(metrics.handDockScrollWidth).toBeLessThanOrEqual(metrics.handDockClientWidth + 1);

  expect(errors).toEqual([]);
});

test('手机横屏 844×390：牌桌撑满全屏、状态/手牌叠加、抽屉与原弹窗紧凑可用', async ({ page }) => {
  const errors = trackPageErrors(page);
  await page.setViewportSize({ width: 844, height: 390 });
  await setLocalSettings(page); // declareThinkMs=15000，避免初始流程弹窗挡住点击
  await gotoAndWaitNotice(page);
  await expect(page.locator('#hand0 .card')).toHaveCount(25);

  const shell = await page.evaluate(() => {
    const b = document.body;
    const cs = (sel) => getComputedStyle(document.querySelector(sel));
    const r = (sel) => document.querySelector(sel).getBoundingClientRect();
    return {
      layout: b.getAttribute('data-layout'),
      tier: b.getAttribute('data-tier'),
      scrollH: document.documentElement.scrollHeight,
      scrollW: document.documentElement.scrollWidth,
      vh: window.innerHeight, vw: window.innerWidth,
      tableBorder: cs('.table').borderTopWidth,
      tableRadius: cs('.table').borderTopLeftRadius,
      statusPos: cs('#statusbar').position,
      dockPos: cs('#handDock').position,
      dockBottom: Math.round(r('#handDock').bottom),
      tableH: Math.round(r('.table').height),
      boardH: Math.round(r('.board').height),
      topbarH: Math.round(r('.topbar').height),
      evalToggleHidden: document.getElementById('btnEvalToggle').hidden,
    };
  });
  expect(shell.layout).toBe('phone-landscape');
  expect(shell.tier).toBe('L2');
  expect(shell.scrollH).toBeLessThanOrEqual(shell.vh + 1);
  expect(shell.scrollW).toBeLessThanOrEqual(shell.vw + 1);
  expect(shell.tableBorder).toBe('0px');
  expect(shell.tableRadius).toBe('0px');
  expect(shell.statusPos).toBe('fixed');
  expect(shell.dockPos).toBe('fixed');
  expect(shell.dockBottom).toBeLessThanOrEqual(shell.vh + 1);
  // 牌桌区域占满顶栏下方，并且手牌带叠加在牌桌区域内（不是把牌桌挤出页面）。
  expect(shell.tableH).toBeGreaterThan(100);
  expect(shell.boardH).toBeGreaterThanOrEqual(shell.vh - shell.topbarH - 2);

  // 主牌药丸 → 右侧「本局信息」抽屉
  await page.click('#chipTrump');
  await expect(page.locator('#infoDrawer')).toBeVisible();
  await expect(page.locator('#infoDrawerBody')).toContainText('当前定主');
  await expect(page.locator('#infoDrawerBody')).toContainText('本局得分');
  await expect(page.locator('#infoDrawerBody')).toContainText('对局概况');
  const drawer = await page.locator('#infoDrawer').boundingBox();
  expect(drawer.y).toBeLessThanOrEqual(1);
  expect(drawer.height).toBeGreaterThanOrEqual(shell.vh - 2);

  // 抽屉内入口 → 原 #modalCounter 横向紧凑、内部可滚
  await page.click('#infoBtnCounter');
  await expect(page.locator('#modalCounter')).toBeVisible();
  await expect(page.locator('#infoDrawer')).toBeHidden();
  const counter = await page.evaluate(() => {
    const card = document.querySelector('#modalCounter .modal-card').getBoundingClientRect();
    const body = document.querySelector('#modalCounter .modal-body');
    return {
      bottom: Math.round(card.bottom), vh: window.innerHeight,
      w: Math.round(card.width), sw: body.scrollWidth, cw: body.clientWidth,
    };
  });
  expect(counter.bottom).toBeLessThanOrEqual(counter.vh + 1);
  expect(counter.sw).toBeLessThanOrEqual(counter.cw + 1);
  await page.locator('[data-close="modalCounter"]').click();

  // 设置弹窗同样限高在可视区内，弹窗体内部滚动
  await page.click('#btnSettings');
  await expect(page.locator('#modalSettings')).toBeVisible();
  const settings = await page.evaluate(() => {
    const card = document.querySelector('#modalSettings .modal-card').getBoundingClientRect();
    const body = document.querySelector('#modalSettings .modal-body');
    return {
      bottom: Math.round(card.bottom), vh: window.innerHeight,
      bodySH: body.scrollHeight, bodyCH: body.clientHeight,
      overflowY: getComputedStyle(body).overflowY,
    };
  });
  expect(settings.bottom).toBeLessThanOrEqual(settings.vh + 1);
  expect(settings.bodySH).toBeGreaterThan(settings.bodyCH);
  expect(settings.overflowY).toBe('auto');
  await page.locator('[data-close="modalSettings"]').click();

  expect(errors).toEqual([]);
});

test('手机横屏出牌评估折叠为「推荐▾」覆盖层并可展开/收起', async ({ page }) => {
  test.setTimeout(60000);
  const errors = trackPageErrors(page);
  await page.setViewportSize({ width: 844, height: 390 });
  await setLocalSettings(page, { declareThinkMs: 0 });
  await gotoAndWaitNotice(page);
  await expect(page.locator('#hand0 .card')).toHaveCount(25);
  const reached = await waitForPlayTurn(page, 25000);
  expect(reached).toBe(true);

  const toggle = page.locator('#btnEvalToggle');
  await expect(toggle).toBeVisible();
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await expect(page.locator('#playEval')).toBeHidden();
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  await expect(page.locator('#playEval')).toBeVisible();
  const box = await page.evaluate(() => {
    const b = document.body;
    const p = document.getElementById('playEval').getBoundingClientRect();
    const t = document.querySelector('.table').getBoundingClientRect();
    const a = document.getElementById('actionbar').getBoundingClientRect();
    return {
      evalOpen: b.classList.contains('eval-open'),
      pevLeft: Math.round(p.left), pevTop: Math.round(p.top),
      pevRight: Math.round(p.right), pevBottom: Math.round(p.bottom),
      armTop: Math.round(a.top), armLeft: Math.round(a.left),
      vw: window.innerWidth, vh: window.innerHeight,
      scrollH: document.documentElement.scrollHeight,
      tableVisible: t.width > 100 && t.height > 100,
      pevInsideViewport: p.left >= -1 && p.right <= window.innerWidth + 1 &&
        p.top >= -1 && p.bottom <= window.innerHeight + 1,
      pevAboveActionbar: p.bottom <= a.top + 1,
    };
  });
  expect(box.evalOpen).toBe(true);
  expect(box.pevInsideViewport).toBe(true);
  expect(box.pevAboveActionbar).toBe(true);
  expect(box.scrollH).toBeLessThanOrEqual(box.vh + 1);
  expect(box.tableVisible).toBe(true);
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await expect(page.locator('#playEval')).toBeHidden();
  expect(errors).toEqual([]);
});

test('手机竖屏 390×844：单屏不滚、手牌自动两行、抽屉底部上推、触摸端双人标签', async ({ page }) => {
  const errors = trackPageErrors(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await setLocalSettings(page, { partnerHuman: true });
  await gotoAndWaitNotice(page);
  await expect(page.locator('#hand0 .card')).toHaveCount(25);

  // 双人同屏（触摸端）：P1/P2 标签切换，不同时堆两行手牌
  await expect(page.locator('#handTabs')).toBeVisible();
  await expect(page.locator('#handTab0')).toHaveClass(/active/);
  await expect(page.locator('#handRow0')).toBeVisible();
  await expect(page.locator('#handRow2')).toBeHidden();
  await page.click('#handTab2');
  await expect(page.locator('#handRow2')).toBeVisible();
  await expect(page.locator('#handRow0')).toBeHidden();
  await expect(page.locator('#handToolbar2')).toBeVisible();
  await expect(page.locator('#handToolbar1')).toBeHidden();
  await expect(page.locator('#hand2 .card')).toHaveCount(25);
  await page.click('#handTab0');
  await expect(page.locator('#handRow0')).toBeVisible();
  await expect(page.locator('#handRow2')).toBeHidden();

  const metrics = await page.evaluate(() => {
    const b = document.body;
    const hand = document.getElementById('hand0');
    const cols = getComputedStyle(hand).gridTemplateColumns.trim().split(/\s+/).filter(Boolean);
    return {
      layout: b.getAttribute('data-layout'),
      tier: b.getAttribute('data-tier'),
      scrollH: document.documentElement.scrollHeight,
      scrollW: document.documentElement.scrollWidth,
      vh: window.innerHeight, vw: window.innerWidth,
      handTwoRow: hand.classList.contains('hand-two-row'),
      cols: cols.length,
      cardCount: hand.querySelectorAll('.card').length,
    };
  });
  expect(metrics.layout).toBe('phone-portrait');
  expect(metrics.tier).toBe('L2');
  expect(metrics.scrollH).toBeLessThanOrEqual(metrics.vh + 1);
  expect(metrics.scrollW).toBeLessThanOrEqual(metrics.vw + 1);
  expect(metrics.handTwoRow).toBe(true);
  expect(metrics.cols).toBe(Math.ceil(metrics.cardCount / 2));

  // 主牌药丸 → 底部上推抽屉（贴底、宽度铺满）
  await page.click('#chipTrump');
  await expect(page.locator('#infoDrawer')).toBeVisible();
  const drawer = await page.locator('#infoDrawer').boundingBox();
  expect(Math.round(drawer.y + drawer.height)).toBeGreaterThanOrEqual(metrics.vh - 2);
  expect(Math.round(drawer.width)).toBe(metrics.vw);
  await expect(page.locator('#infoDrawerBody')).toContainText('当前定主');
  await page.click('#btnInfoDrawerClose');
  await expect(page.locator('#infoDrawer')).toBeHidden();

  expect(errors).toEqual([]);
});

test('PC 桌面：顶栏+状态条单行应用栏、左右信息栏常驻、Esc 关闭非阻断层、F 全屏', async ({ page }) => {
  const errors = trackPageErrors(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await setLocalSettings(page);
  await gotoAndWaitNotice(page);
  await expect(page.locator('#hand0 .card')).toHaveCount(25);

  const shell = await page.evaluate(() => {
    const r = (sel) => document.querySelector(sel).getBoundingClientRect();
    const cs = (sel) => getComputedStyle(document.querySelector(sel));
    return {
      layout: document.body.getAttribute('data-layout'),
      tier: document.body.getAttribute('data-tier'),
      topbar: r('.topbar').toJSON(), status: r('#statusbar').toJSON(),
      sideL: r('.side-left').toJSON(), sideR: r('.side-right').toJSON(),
      board: r('.board').toJSON(),
      sideLDisp: cs('.side-left').display, sideRDisp: cs('.side-right').display,
      statusWrap: cs('#statusbar').flexWrap,
      scrollH: document.documentElement.scrollHeight, scrollW: document.documentElement.scrollWidth,
      vh: window.innerHeight, vw: window.innerWidth,
      railHidden: document.getElementById('btnRailToggle').hidden,
    };
  });
  expect(shell.layout).toBe('pc');
  expect(shell.tier).toBe('L0');
  // 顶栏与状态条同一行（top 相同、高度一致），且纵向不折行。
  expect(Math.round(shell.topbar.top)).toBe(0);
  expect(Math.round(shell.status.top)).toBe(0);
  expect(Math.round(shell.topbar.height)).toBe(Math.round(shell.status.height));
  expect(shell.status.left).toBeGreaterThan(shell.topbar.width - 2);
  expect(shell.status.right).toBeLessThanOrEqual(shell.vw + 1);
  expect(shell.statusWrap).toBe('nowrap');
  // 左右信息栏常驻、牌桌在中间三栏内。
  expect(shell.sideLDisp).toBe('flex');
  expect(shell.sideRDisp).toBe('flex');
  expect(shell.sideL.width).toBeGreaterThan(150);
  expect(shell.sideR.width).toBeGreaterThan(180);
  expect(shell.board.top).toBeGreaterThanOrEqual(shell.topbar.bottom - 1);
  expect(shell.railHidden).toBe(true);
  expect(shell.scrollH).toBeLessThanOrEqual(shell.vh + 1);
  expect(shell.scrollW).toBeLessThanOrEqual(shell.vw + 1);

  // Esc 关闭非阻断弹窗（规则）
  await page.click('#btnRules');
  await expect(page.locator('#modalRules')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('#modalRules')).toHaveClass(/hidden/);

  // 输入控件聚焦时 Esc / F 不抢键
  await page.click('#btnSettings');
  await expect(page.locator('#modalSettings')).toBeVisible();
  await page.focus('#partnerBot');
  await page.keyboard.press('Escape');
  await expect(page.locator('#modalSettings')).toBeVisible();
  await page.keyboard.press('Escape'); // 焦点已从 select 移开？先点标题空白确保 target 非输入
  await page.locator('#modalSettings .modal-head h2').click();
  await page.keyboard.press('Escape');
  await expect(page.locator('#modalSettings')).toHaveClass(/hidden/);

  // Esc 关闭统一信息抽屉并同步 aria-expanded
  await page.click('#chipTrump');
  await expect(page.locator('#infoDrawer')).toBeVisible();
  await expect(page.locator('#chipTrump')).toHaveAttribute('aria-expanded', 'true');
  await page.keyboard.press('Escape');
  await expect(page.locator('#infoDrawer')).toBeHidden();
  await expect(page.locator('#chipTrump')).toHaveAttribute('aria-expanded', 'false');

  // Esc 不关闭阻断型流程弹窗（#modalDeclare 无 [data-close]）
  await page.evaluate(() => document.getElementById('modalDeclare').classList.remove('hidden'));
  await page.locator('body').click({ position: { x: 5, y: 5 } }).catch(() => {});
  await page.keyboard.press('Escape');
  await expect(page.locator('#modalDeclare')).toBeVisible();
  await page.evaluate(() => document.getElementById('modalDeclare').classList.add('hidden'));

  // F 全屏快捷键（stub requestFullscreen，避免无头浏览器限制）
  await page.evaluate(() => {
    window.__fsCalls = 0;
    const de = document.documentElement;
    de.requestFullscreen = function () { window.__fsCalls++; return Promise.resolve(); };
  });
  await page.locator('body').click({ position: { x: 5, y: 5 } }).catch(() => {});
  await page.keyboard.press('f');
  expect(await page.evaluate(() => window.__fsCalls)).toBe(1);
  await page.locator('#btnSettings').click();
  await page.focus('#partnerBot');
  await page.keyboard.press('f');
  expect(await page.evaluate(() => window.__fsCalls)).toBe(1);
  await page.locator('[data-close="modalSettings"]').click();

  // 进入出牌阶段后再验证 hover / 点击选牌（定主阶段点牌不进入选牌）
  const reached = await waitForPlayTurn(page, 25000);
  expect(reached).toBe(true);
  // 鼠标 hover 与点击选牌反馈（非唯一反馈：selected 类 + 位移）
  // 取最右一张牌（叠放时只有它整张露出，不会被后一张盖住）
  const card = page.locator('#hand0 .card').last();
  const idleBox = await card.boundingBox();
  await card.hover();
  await page.waitForTimeout(180);
  const hoverBox = await card.boundingBox();
  expect(hoverBox.y).toBeLessThan(idleBox.y);
  await card.click();
  await expect(card).toHaveClass(/selected/);

  expect(errors).toEqual([]);
});

test('PC 紧凑档 1024×768：L1 单行应用栏不挤爆、三栏与完整出牌评估保留', async ({ page }) => {
  const errors = trackPageErrors(page);
  await page.setViewportSize({ width: 1024, height: 768 });
  await setLocalSettings(page);
  await gotoAndWaitNotice(page);
  await expect(page.locator('#hand0 .card')).toHaveCount(25);
  const shell = await page.evaluate(() => {
    const r = (sel) => document.querySelector(sel).getBoundingClientRect();
    const sb = document.getElementById('statusbar');
    return {
      layout: document.body.getAttribute('data-layout'),
      tier: document.body.getAttribute('data-tier'),
      topbarH: Math.round(r('.topbar').height),
      statusH: Math.round(r('#statusbar').height),
      statusOverflow: sb.scrollWidth > sb.clientWidth + 1,
      sideLDisp: getComputedStyle(document.querySelector('.side-left')).display,
      sideRDisp: getComputedStyle(document.querySelector('.side-right')).display,
      tableW: Math.round(r('.table').width),
      cardW: Math.round(r('#hand0 .card').width),
      cardH: Math.round(r('#hand0 .card').height),
      scrollH: document.documentElement.scrollHeight,
      scrollW: document.documentElement.scrollWidth,
      vh: window.innerHeight, vw: window.innerWidth,
    };
  });
  expect(shell.layout).toBe('pc');
  expect(shell.tier).toBe('L1');
  expect(shell.topbarH).toBe(shell.statusH);
  expect(shell.statusOverflow).toBe(false);
  expect(shell.sideLDisp).toBe('flex');
  expect(shell.sideRDisp).toBe('flex');
  expect(shell.tableW).toBeGreaterThan(420);
  expect(shell.cardW).toBe(52);
  expect(shell.cardH).toBe(74);
  expect(shell.scrollH).toBeLessThanOrEqual(shell.vh + 1);
  expect(shell.scrollW).toBeLessThanOrEqual(shell.vw + 1);
  expect(errors).toEqual([]);
});

test('PAD 横屏 1180×820：左侧对局信息栏可收起、评估横条可展开、底部 58×83 大手牌', async ({ browser }) => {
  test.setTimeout(60000);
  const ctx = await browser.newContext({ viewport: { width: 1180, height: 820 }, hasTouch: true });
  const page = await ctx.newPage();
  const errors = trackPageErrors(page);
  await setLocalSettings(page, { declareThinkMs: 0 });
  await gotoAndWaitNotice(page);
  await expect(page.locator('#hand0 .card')).toHaveCount(25);

  const base = await page.evaluate(() => {
    const r = (sel) => document.querySelector(sel).getBoundingClientRect();
    const card = document.querySelector('#hand0 .card').getBoundingClientRect();
    return {
      layout: document.body.getAttribute('data-layout'),
      tier: document.body.getAttribute('data-tier'),
      sideLDisp: getComputedStyle(document.querySelector('.side-left')).display,
      sideRDisp: getComputedStyle(document.querySelector('.side-right')).display,
      sideLW: Math.round(r('.side-left').width),
      tableW: Math.round(r('.table').width),
      cardW: Math.round(card.width), cardH: Math.round(card.height),
      boardDisp: getComputedStyle(document.querySelector('.board')).display,
      railVisible: !document.getElementById('btnRailToggle').hidden,
      railExpanded: document.getElementById('btnRailToggle').getAttribute('aria-expanded'),
      scrollH: document.documentElement.scrollHeight,
      scrollW: document.documentElement.scrollWidth,
      vh: window.innerHeight, vw: window.innerWidth,
    };
  });
  expect(base.layout).toBe('pad-landscape');
  expect(base.tier).toBe('L0');
  expect(base.boardDisp).toBe('grid');
  expect(base.sideLDisp).toBe('flex');
  expect(base.sideRDisp).toBe('none');
  expect(base.sideLW).toBeGreaterThan(150);
  expect(base.cardW).toBe(58);
  expect(base.cardH).toBe(83);
  expect(base.railVisible).toBe(true);
  expect(base.railExpanded).toBe('true');
  expect(base.scrollH).toBeLessThanOrEqual(base.vh + 1);
  expect(base.scrollW).toBeLessThanOrEqual(base.vw + 1);

  // 收起左栏 → 对局信息隐藏、牌桌吃满整行
  await page.click('#btnRailToggle');
  await expect(page.locator('#btnRailToggle')).toHaveAttribute('aria-expanded', 'false');
  await expect(page.locator('#sidePanel')).toBeHidden();
  const collapsed = await page.evaluate(() => ({
    tableW: Math.round(document.querySelector('.table').getBoundingClientRect().width),
    cls: document.body.classList.contains('rail-collapsed'),
  }));
  expect(collapsed.cls).toBe(true);
  expect(collapsed.tableW).toBeGreaterThan(base.tableW + 150);
  await page.click('#btnRailToggle');
  await expect(page.locator('#sidePanel')).toBeVisible();

  // 进入出牌阶段：评估折叠为「推荐▾」，展开为横条（贴满宽度、内部可滚、在视口内）
  const reached = await waitForPlayTurn(page, 25000);
  expect(reached).toBe(true);
  const toggle = page.locator('#btnEvalToggle');
  await expect(toggle).toBeVisible();
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await expect(page.locator('#playEval')).toBeHidden();
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  await expect(page.locator('#playEval')).toBeVisible();
  const bar = await page.evaluate(() => {
    const p = document.getElementById('playEval').getBoundingClientRect();
    const a = document.getElementById('actionbar').getBoundingClientRect();
    const dock = document.getElementById('handDock').getBoundingClientRect();
    return {
      w: Math.round(p.width), left: Math.round(p.left), right: Math.round(p.right),
      top: Math.round(p.top), bottom: Math.round(p.bottom),
      actionTop: Math.round(a.top), dockTop: Math.round(dock.top),
      vw: window.innerWidth, vh: window.innerHeight,
      overflowY: getComputedStyle(document.getElementById('playEval')).overflowY,
      scrollH: document.documentElement.scrollHeight,
    };
  });
  expect(bar.w).toBeGreaterThan(900);
  expect(bar.left).toBeGreaterThanOrEqual(0);
  expect(bar.right).toBeLessThanOrEqual(bar.vw + 1);
  expect(bar.bottom).toBeLessThanOrEqual(bar.dockTop + 1);
  expect(bar.top).toBeGreaterThanOrEqual(0);
  expect(bar.overflowY).toBe('auto');
  expect(bar.scrollH).toBeLessThanOrEqual(bar.vh + 1);
  await toggle.click();
  await expect(page.locator('#playEval')).toBeHidden();

  expect(errors).toEqual([]);
  await ctx.close();
});

test('PAD 竖屏 820×1180：无侧栏、52dvh 三乘三牌桌、底部大手牌与悬浮操作簇', async ({ browser }) => {
  test.setTimeout(60000);
  const ctx = await browser.newContext({ viewport: { width: 820, height: 1180 }, hasTouch: true });
  const page = await ctx.newPage();
  const errors = trackPageErrors(page);
  await setLocalSettings(page, { declareThinkMs: 0 });
  await gotoAndWaitNotice(page);
  await expect(page.locator('#hand0 .card')).toHaveCount(25);
  const reached = await waitForPlayTurn(page, 25000);
  expect(reached).toBe(true);

  const m = await page.evaluate(() => {
    const r = (sel) => document.querySelector(sel).getBoundingClientRect();
    const card = document.querySelector('#hand0 .card').getBoundingClientRect();
    const a = r('#actionbar');
    const t = r('.table');
    const dock = r('#handDock');
    const cs = getComputedStyle(document.querySelector('.table'));
    return {
      layout: document.body.getAttribute('data-layout'),
      tier: document.body.getAttribute('data-tier'),
      sideLDisp: getComputedStyle(document.querySelector('.side-left')).display,
      sideRDisp: getComputedStyle(document.querySelector('.side-right')).display,
      tableAreas: cs.gridTemplateAreas,
      tableH: Math.round(t.height), vh: window.innerHeight,
      cardW: Math.round(card.width), cardH: Math.round(card.height),
      actionPos: getComputedStyle(document.getElementById('actionbar')).position,
      actionRight: Math.round(a.right), actionLeft: Math.round(a.left),
      actionBottom: Math.round(a.bottom),
      dockTop: Math.round(dock.top),
      actionHasBtns: document.getElementById('actionbar').classList.contains('has-actions'),
      railHidden: document.getElementById('btnRailToggle').hidden,
      evalToggleHidden: document.getElementById('btnEvalToggle').hidden,
      scrollH: document.documentElement.scrollHeight,
      scrollW: document.documentElement.scrollWidth,
      vw: window.innerWidth,
    };
  });
  expect(m.layout).toBe('pad-portrait');
  expect(m.tier).toBe('L0');
  expect(m.sideLDisp).toBe('none');
  expect(m.sideRDisp).toBe('none');
  expect(m.railHidden).toBe(true);
  expect(m.evalToggleHidden).toBe(true);
  expect(m.tableAreas).toMatch(/left trick\s+right/);
  expect(m.tableAreas).not.toContain('trick trick trick');
  // 牌桌约 45–55% 可视高度
  expect(m.tableH / m.vh).toBeGreaterThanOrEqual(0.45);
  expect(m.tableH / m.vh).toBeLessThanOrEqual(0.55);
  expect(m.cardW).toBe(58);
  expect(m.cardH).toBe(83);
  // 操作簇脱离手牌文档流、悬浮在右下（贴近手牌带上方）
  expect(m.actionPos).toBe('absolute');
  expect(m.actionHasBtns).toBe(true);
  expect(m.actionLeft).toBeGreaterThan(m.vw * 0.5);
  expect(m.actionRight).toBeLessThanOrEqual(m.vw + 1);
  expect(m.actionBottom).toBeLessThanOrEqual(m.dockTop + 1);
  expect(m.scrollH).toBeLessThanOrEqual(m.vh + 1);
  expect(m.scrollW).toBeLessThanOrEqual(m.vw + 1);

  expect(errors).toEqual([]);
  await ctx.close();
});
