import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const app = readFileSync(new URL('../assets/app.js', import.meta.url), 'utf8');
const input = app.slice(app.indexOf('function clearSignature('), app.indexOf('async function submitSignature('));

// 실제 입력·표시·PNG 변환 함수를 실행한다. 기기별 이벤트 순서와 DOM만 모의한다.
function signer({ pointer = true, captureError = false } = {}) {
  function target() {
    const handlers = new Map();
    return {
      addEventListener(type, callback, options) { handlers.set(type, { callback, options }); },
      fire(type, fields = {}) {
        const handler = handlers.get(type);
        assert.ok(handler, type + ' 미등록');
        let prevented = false;
        handler.callback({ type, cancelable: true, preventDefault() { prevented = true; }, ...fields });
        if (type.startsWith('touch')) {
          assert.equal(handler.options.passive, false);
          assert.ok(prevented);
        }
      }
    };
  }
  const pad = target(), window = target();
  if (pointer) window.PointerEvent = class {};
  if (captureError) pad.setPointerCapture = () => { throw new Error('NotFoundError'); };
  const rect = { left: 10, top: 20, width: 300, height: 220 };
  const lines = [], saved = [], png = [];
  const ink = {
    append: line => lines.push(line),
    replaceChildren: () => { lines.length = 0; },
    getBoundingClientRect: () => rect
  };
  const document = {
    createElementNS: () => ({ setAttribute(key, val) { this[key] = val; } }),
    createElement: tag => {
      assert.equal(tag, 'canvas');
      return {
        getContext: () => ({
          beginPath() { png.push([]); }, stroke() {},
          moveTo(x, y) { png.at(-1).push([x, y]); },
          lineTo(x, y) { png.at(-1).push([x, y]); }
        }),
        toDataURL(mime) {
          assert.deepEqual([this.width, this.height, mime], [600, 220, 'image/png']);
          return 'data:image/png;base64,DEMO';
        }
      };
    }
  };
  const state = { strokes: [], currentStroke: null };
  const run = new Function('state', 'window', 'document', '$', 'rememberCurrentSignature',
    input + '\nbindSignatureInput(); return { undoSignature, clearSignature, drawSignature, signatureDataUrl };');
  const methods = run(state, window, document, id => ({ signaturePad: pad, signatureInk: ink })[id],
    () => saved.push(structuredClone(state.strokes)));
  function touch(type, x, y, id = 0, other = []) {
    const t = { identifier: id, clientX: x, clientY: y };
    const ended = type === 'end' || type === 'cancel';
    pad.fire('touch' + type, { changedTouches: [t], touches: ended ? other : [t, ...other] });
  }
  function point(type, x, y, extra) {
    (type === 'down' || type === 'lost' ? pad : window).fire(type === 'lost' ? 'lostpointercapture' : 'pointer' + type,
      { clientX: x, clientY: y, button: 0, pointerId: 5, pointerType: 'touch', ...extra });
  }
  return { ...methods, state, lines, saved, png, rect, pad, window, touch, point };
}

test('포인터 지원 여부와 무관하게 터치만으로 선이 보이고 동일 좌표가 PNG에 들어간다', () => {
  for (const pointer of [true, false]) {
    const s = signer({ pointer });
    s.touch('start', 25, 95, 3);
    s.touch('move', 150, 95, 3);
    assert.equal(s.lines[0].d, 'M30.00 75.00 L280.00 75.00');
    s.touch('end', 205, 95, 3);
    assert.equal(s.saved.length, 1);
    assert.deepEqual(s.state.strokes, s.saved[0]);
    assert.match(s.signatureDataUrl(), /^data:image\/png/);
    assert.deepEqual(s.png, [[[30, 75], [280, 75], [390, 75]]]);
  }
});

test('터치와 포인터가 함께 전달되면 한 획만 그리고 되돌리기도 한 번에 된다', () => {
  for (const touchFirst of [false, true]) {
    const s = signer();
    for (const [pointer, touch, x] of [['down', 'start', 40], ['move', 'move', 100], ['up', 'end', 100]]) {
      if (touchFirst) s.touch(touch, x, 70);
      s.point(pointer, x, 70);
      if (!touchFirst) s.touch(touch, x, 70);
    }
    assert.equal(s.saved.length, 1);
    assert.equal(s.lines.length, 1);
    assert.equal(s.state.strokes[0].length, 2);
    s.undoSignature();
    assert.deepEqual(s.lines, []);
    assert.deepEqual(s.saved.at(-1), []);
  }
});

test('포인터가 시작만 되거나 중간에 취소되어도 손가락 이동이 이어진다', () => {
  for (const ending of ['cancel', 'lost', null]) {
    const s = signer();
    s.point('down', 40, 70);
    s.touch('start', 40, 70);
    if (ending) {
      s.point('move', 85, 90);
      s.point(ending, 0, 0);
    }
    s.touch('move', 160, 130);
    s.touch('end', 160, 130);
    assert.equal(s.lines.length, 1);
    assert.deepEqual(s.state.strokes[0].at(-1), { x: .5, y: .5 });
    assert.equal(s.state.currentStroke, null);
  }
});

test('두 번째 손가락은 첫 획을 방해하지 않고 터치 취소 후 다시 쓸 수 있다', () => {
  const s = signer();
  s.touch('start', 40, 70);
  s.touch('start', 200, 50, 4, [{ identifier: 0 }]);
  s.touch('move', 210, 60, 4, [{ identifier: 0 }]);
  s.touch('end', 210, 60, 4, [{ identifier: 0 }]);
  s.touch('move', 90, 80);
  s.touch('cancel', 0, 0);
  s.touch('start', 70, 70, 7);
  s.touch('move', 200, 90, 7);
  s.touch('end', 200, 90, 7);
  assert.deepEqual(s.state.strokes.map(line => line.length), [2, 2]);
  s.clearSignature();
  assert.deepEqual(s.lines, []);
  assert.deepEqual(s.state.strokes, []);
});

test('포인터 캡처 예외가 발생해도 펜·마우스·터치가 그려지고 다른 포인터는 무시한다', () => {
  for (const pointerType of ['pen', 'mouse', 'touch']) {
    const s = signer({ captureError: true });
    s.point('down', 10, 20, { pointerType });
    s.point('move', 170, 80, { pointerId: 3 });
    s.point('up', 170, 80, { pointerId: 3 });
    s.point('move', 350, 280, { pointerType });
    s.point('up', 350, 280, { pointerType });
    assert.deepEqual(s.state.strokes, [[{ x: 0, y: 0 }, { x: 1, y: 1 }]]);
    assert.equal(s.saved.length, 1);
  }
});

test('크기가 없는 상태는 무시하고 회전 뒤 기존 획과 새 획에 같은 비율을 쓴다', () => {
  const s = signer();
  s.rect.width = 0;
  s.touch('start', 30, 40);
  assert.equal(s.lines.length, 0);
  for (const width of [300, 600]) {
    s.rect.width = width;
    s.touch('start', 10, 20);
    s.touch('move', 10 + width / 2, 130);
    s.touch('end', 10 + width / 2, 130);
  }
  s.drawSignature();
  assert.equal(s.lines.length, 2);
  assert.equal(s.lines[0].d, s.lines[1].d);
  assert.deepEqual(s.state.strokes[0], s.state.strokes[1]);
});

test('단순 터치는 한 점으로 남고 창을 벗어나면 획이 끝난다', () => {
  const s = signer({ pointer: false });
  s.touch('start', 60, 45);
  s.touch('end', 60, 45);
  assert.equal(s.state.strokes[0].length, 1);
  s.pad.fire('mousedown', { clientX: 70, clientY: 80 });
  s.window.fire('mousemove', { clientX: 170, clientY: 180 });
  s.window.fire('blur');
  s.window.fire('mousemove', { clientX: 180, clientY: 185 });
  assert.equal(s.state.strokes[1].length, 2);
  assert.equal(s.state.currentStroke, null);
});
