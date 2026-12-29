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
