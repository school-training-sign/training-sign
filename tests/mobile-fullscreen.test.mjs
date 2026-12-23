import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const app = readFileSync(new URL('../assets/app.js', import.meta.url), 'utf8');
const source = app.slice(app.indexOf('function bindMobileFullscreen('), app.indexOf('function showPanel('));
const bind = new Function('navigator', 'window', 'document', '$', 'setHidden', 'showToast', 'shareToken',
  source + '\nbindMobileFullscreen();');

function phone({ coarse = true, enabled = true, denied = false, standalone = false,
  agent = 'Android', share = 'demo', webkit = false } = {}) {
  const requests = [], hints = [];
  const root = {};
  const element = () => ({
    hidden: true, classList: { toggle() {} },
    addEventListener(event, listener) { this[event] = listener; },
    setAttribute(key, value) { this[key] = value; }
  });
  const screenToggle = element(), trainingPanel = element();
  const document = { ...element(), documentElement: root };
  const change = value => {
    document[webkit ? 'webkitFullscreenElement' : 'fullscreenElement'] = value;
    document[webkit ? 'webkitfullscreenchange' : 'fullscreenchange']?.();
  };
  document[webkit ? 'webkitFullscreenEnabled' : 'fullscreenEnabled'] = enabled;
  document[webkit ? 'webkitExitFullscreen' : 'exitFullscreen'] = () => change(null);
  root[webkit ? 'webkitRequestFullscreen' : 'requestFullscreen'] = async options => {
    requests.push(options);
    if (denied) throw new Error('blocked');
    change(root);
  };
  const window = { matchMedia: query => ({ matches: query.includes('pointer') ? coarse : standalone }) };
  bind({ userAgent: agent }, window, document, id => ({ screenToggle, trainingPanel })[id],
    (el, hidden) => { el.hidden = hidden; }, message => hints.push(message), share);
  async function tap(selector, isTrusted = true, pointerType = 'touch') {
    const target = { closest: candidates => candidates.split(', ').includes(selector) };
    trainingPanel.click?.({ isTrusted, pointerType, target });
    await new Promise(resolve => setImmediate(resolve));
  }
  return { requests, hints, tap, button: screenToggle, exit: () => change(null) };
}

const card = '#trainingList button', view = '#trainingViews button';

test('공유 화면에서 직접 연수를 누를 때 한 번만 전체 화면을 요청하고 시스템 종료를 존중한다', async () => {
  const ui = phone();
  assert.equal(ui.button.hidden, false);
  await ui.tap(card, false);
  await ui.tap('#myDepartment');
  assert.deepEqual(ui.requests, []);
  await ui.tap(card);
  assert.deepEqual(ui.requests, [{ navigationUI: 'hide' }]);
  assert.equal(ui.button['aria-label'], '전체 화면 종료');
  ui.exit();
  await ui.tap(view);
  assert.equal(ui.requests.length, 1);
  assert.equal(ui.button['aria-label'], '전체 화면');
  await ui.button.click();
  assert.equal(ui.requests.length, 2);
  await ui.button.click();
  assert.equal(ui.button.title, '전체 화면');
});

test('미서명 탭을 첫 선택으로 사용할 수 있고 WebKit 방식으로도 종료할 수 있다', async () => {
  const ui = phone({ webkit: true });
  await ui.tap(view);
  assert.equal(ui.button.title, '전체 화면 종료');
  await ui.button.click();
  assert.equal(ui.button.title, '전체 화면');
  await ui.tap(card);
  assert.equal(ui.requests.length, 1);
});

test('일반 PC 클릭, 공유 키 없는 접속, 홈 화면 웹 앱에서는 자동 전환하지 않는다', async () => {
  const desktop = phone({ coarse: false });
  await desktop.tap(card, true, 'mouse');
  assert.equal(desktop.requests.length, 0);
  const admin = phone({ share: '' });
  await admin.tap(view);
  assert.equal(admin.requests.length, 0);
  const home = phone({ standalone: true });
  await home.tap(card);
  assert.equal(home.button.hidden, true);
  assert.equal(home.requests.length, 0);
});

test('내장 브라우저가 거절하면 자동 재시도 없이 수동 요청에만 도움말을 표시한다', async () => {
  const ui = phone({ denied: true });
  await ui.tap(view);
  await ui.tap(card);
  assert.equal(ui.requests.length, 1);
  assert.deepEqual(ui.hints, []);
  await ui.button.click();
  assert.equal(ui.requests.length, 2);
  assert.match(ui.hints[0], /브라우저/);
});

test('전체 화면을 지원하지 않는 iPhone은 버튼을 눌러 Safari 사용법을 확인한다', async () => {
  const ui = phone({ agent: 'iPhone', enabled: false });
  await ui.tap(card);
  assert.deepEqual(ui.hints, []);
  assert.equal(ui.button.title, '주소창 숨기는 방법');
  await ui.button.click();
  assert.deepEqual(ui.requests, []);
  assert.match(ui.hints[0], /Safari.*도구 막대 가리기/);
});
