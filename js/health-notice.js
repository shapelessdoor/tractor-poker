/* ============================================================
 * 健康游戏忠告 · 公共首屏遮罩组件（无框架、无持久化）
 *
 * 行为约定：
 *   - 每次页面打开/刷新立即展示，2 秒后消失；不读取/写入 cookie、localStorage、
 *     sessionStorage，也不依赖后端或 Nginx。
 *   - 遮罩以固定全屏高 z-index 覆盖游戏首屏；期间拦截真实用户的鼠标/触摸/键盘/滚轮
 *     输入（通过 ev.isTrusted 区分真实输入，避免影响自动化测试/程序化调用）。
 *   - 不延迟游戏自身初始化，游戏逻辑可先在遮罩后方就绪；遮罩消失后即可操作。
 *   - BFCache（pageshow.persisted）恢复页面时重新计时 2 秒。
 *   - 页面在后台打开时暂停计时，切到前台可见后再开始/继续计时。
 *
 * 复用方式：
 *   1) 在页面 <head> 引入 css/health-notice.css，并在 </body> 前引入本文件；
 *   2) 在 <body> 最前面放置 #healthGameNotice 结构（见 index.html）；
 *   3) 脚本加载后自动启动；需要手动重放时可调用 window.HealthGameNotice.show()。
 * ============================================================ */
(function () {
  'use strict';

  var DURATION_MS = 2000;
  var FADE_MS = 180;
  var BLOCK_EVENTS = [
    'keydown', 'keypress', 'keyup', 'beforeinput', 'input',
    'pointerdown', 'pointerup', 'pointercancel',
    'mousedown', 'mouseup', 'click', 'dblclick', 'contextmenu',
    'touchstart', 'touchmove', 'touchend',
    'wheel', 'gesturestart', 'gesturechange', 'gestureend',
    'dragstart', 'selectstart'
  ];

  var notice = null;
  var active = false;
  var fading = false;
  var remainingMs = DURATION_MS;
  var startedAt = 0;
  var timerId = null;
  var fadeTimerId = null;
  var inputWired = false;

  function now() {
    return Date.now ? Date.now() : new Date().getTime();
  }

  function clearTimers() {
    if (timerId !== null) {
      clearTimeout(timerId);
      timerId = null;
    }
    if (fadeTimerId !== null) {
      clearTimeout(fadeTimerId);
      fadeTimerId = null;
    }
  }

  function blockUserInput(ev) {
    if (!active || !ev || ev.isTrusted === false) return;
    if (ev.preventDefault) ev.preventDefault();
    if (ev.stopPropagation) ev.stopPropagation();
    if (ev.stopImmediatePropagation) ev.stopImmediatePropagation();
  }

  function wireInputBlocking() {
    if (inputWired) return;
    inputWired = true;
    BLOCK_EVENTS.forEach(function (evt) {
      document.addEventListener(evt, blockUserInput, { capture: true, passive: false });
    });
    document.addEventListener('focusin', function (ev) {
      if (!active || !notice || !ev || ev.isTrusted === false) return;
      if (ev.target === notice || (notice.contains && notice.contains(ev.target))) return;
      try { notice.focus({ preventScroll: true }); } catch (e) { /* ignore */ }
    }, true);
  }

  function startTimer(ms) {
    if (timerId !== null) {
      clearTimeout(timerId);
      timerId = null;
    }
    if (ms <= 0) {
      remainingMs = 0;
      finish(false);
      return;
    }
    remainingMs = ms;
    startedAt = now();
    timerId = setTimeout(function () {
      timerId = null;
      remainingMs = 0;
      finish(true);
    }, ms);
  }

  function pauseTimer() {
    if (timerId === null) return;
    clearTimeout(timerId);
    timerId = null;
    var elapsed = now() - startedAt;
    remainingMs = Math.max(0, remainingMs - elapsed);
  }

  function resumeTimer() {
    if (!active || fading || document.hidden) return;
    if (timerId === null) {
      startTimer(remainingMs > 0 ? remainingMs : DURATION_MS);
    }
  }

  function finish(animate) {
    if (!active || fading) return;
    if (timerId !== null) {
      clearTimeout(timerId);
      timerId = null;
    }
    fading = true;
    notice.classList.remove('is-counting');
    if (!animate || !notice.classList) {
      hideNow();
      return;
    }
    notice.classList.add('is-leaving');
    fadeTimerId = setTimeout(function () {
      fadeTimerId = null;
      hideNow();
    }, FADE_MS);
  }

  function hideNow() {
    clearTimers();
    active = false;
    fading = false;
    if (!notice) return;
    notice.hidden = true;
    notice.classList.remove('is-counting', 'is-leaving');
    notice.setAttribute('aria-hidden', 'true');
    if (document.activeElement === notice && notice.blur) notice.blur();
  }

  function show() {
    if (!notice) return;
    clearTimers();
    active = true;
    fading = false;
    remainingMs = DURATION_MS;
    notice.hidden = false;
    notice.removeAttribute('aria-hidden');
    notice.classList.remove('is-counting', 'is-leaving');
    // 触发一次重排，确保再次展示时进度条动画从头播放
    void notice.offsetWidth;
    notice.classList.add('is-counting');
    try {
      notice.focus({ preventScroll: true });
    } catch (e) {
      try { notice.focus(); } catch (e2) { /* ignore */ }
    }
    if (document.hidden) return;
    startTimer(DURATION_MS);
  }

  function dismiss() {
    if (!notice) return;
    hideNow();
  }

  function onVisibilityChange() {
    if (!active || fading) return;
    if (document.hidden) {
      pauseTimer();
    } else {
      resumeTimer();
    }
  }

  function onPageShow(ev) {
    // 从 BFCache 返回（前进/后退/恢复标签页）时也重新完整展示 2 秒
    if (ev && ev.persisted) show();
  }

  function boot() {
    notice = document.getElementById('healthGameNotice');
    if (!notice) return;
    notice.setAttribute('aria-hidden', 'false');
    wireInputBlocking();
    show();
    window.addEventListener('pageshow', onPageShow, false);
    document.addEventListener('visibilitychange', onVisibilityChange, false);
  }

  if (document.readyState === 'loading') {
    if (document.getElementById('healthGameNotice')) {
      boot();
    } else {
      document.addEventListener('DOMContentLoaded', boot, { once: true });
    }
  } else {
    boot();
  }

  window.HealthGameNotice = {
    durationMs: DURATION_MS,
    show: show,
    dismiss: dismiss,
    isActive: function () { return active; }
  };
})();
