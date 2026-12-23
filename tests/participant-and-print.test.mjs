import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const source = readFileSync(new URL('../apps-script/Code.gs', import.meta.url), 'utf8');
const today = '2026-12-23';
const earlier = '2026-12-03';
const user = { id: 'staff-0001', department: '교무부', name: '동명이', active: true, sortOrder: 1 };
const office = { ...user, id: 'staff-0002', department: '행정실', sortOrder: 2 };
const other = { ...user, id: 'staff-0003', department: '행정실무지원', name: '타부서', sortOrder: 3 };
const fixed = { id: 'training-fixed', title: '지난 연수', date: earlier, active: true, daily: false, sortOrder: 1 };
const daily = { ...fixed, id: 'training-daily', title: '매일 연수', date: '', daily: true, sortOrder: 2 };
const makeRecord = (person, training, scopeDate) => ({
  id: 'record-' + person.id, staffId: person.id, name: person.name, department: person.department,
  trainingId: training.id, signDate: today, signTime: '11:23:44', scopeDate,
  imageFileId: 'image-' + person.id, createdAt: today + 'T02:23:44Z'
});

// 실제 Apps Script의 조회, 등록부 작성, 이미지 배치 목록과 삭제 대상 스냅샷을 실행한다.
// 시트와 드라이브의 입출력만 메모리로 대체한다.
function harness({ staff, trainings, records }) {
  const out = { richNames: [], ranges: [], files: [], secretsChecked: 0 };
  const fake = (extra = {}) => new Proxy(extra, {
    get(obj, key, receiver) { return key in obj ? obj[key] : () => receiver; }
  });
  const sheet = fake({
    getRange(row, col) {
      return fake({
        setValues(values) { out.table = values; },
        setRichTextValues(values) { out.richNames.push(...values.flat()); }
      });
    }
  });
  const book = {
    getSheets: () => [sheet],
    getId: () => 'temp-0001',
    insertSheet: () => fake({ getRange: row => fake({ setValues(values) { if (row === 2) out.files = values; } }) })
  };
  const sheets = {
    create: () => book,
    BorderStyle: { SOLID: 1, SOLID_MEDIUM: 2 },
    newTextStyle: () => fake(),
    newRichTextValue: () => {
      let text;
      return fake({
        setText(value) { text = value; return this; },
        setTextStyle(start, end) {
          assert.ok(start >= 0 && start < end && end <= text.length);
          return this;
        },
        build() { return text; }
      });
    }
  };
  const drive = { getFileById: () => fake(), getFolderById: () => fake() };
  const properties = { getScriptProperties: () => ({ getProperty(key) {
    if (key === 'SHARE_TOKEN') { out.secretsChecked++; return 'valid-link'; }
    return '';
  } }) };
  const make = new Function('SpreadsheetApp', 'DriveApp', 'PropertiesService', 'Utilities', 'out', 'staff', 'trainings', 'records',
    source + '\n' + `
      requireInitialized_ = () => {};
      requireAdminSession_ = token => { if (token !== 'admin') apiError_('SESSION_EXPIRED', ''); };
      readCachedPublicData_ = () => null;
      writeCachedPublicData_ = (rev, date, data) => { out.publicData = data; };
      readSettings_ = () => ({ schoolName: '테스트 학교' });
      privacyReady_ = () => true;
      today_ = () => '2026-12-23';
      formatDate_ = () => '2026-12-23 12:00';
      readRows_ = def => def === SHEETS.STAFF ? staff : def === SHEETS.TRAININGS ? trainings : records;
      findRow_ = (def, key, id) => readRows_(def).find(row => row[key] === id);
      appendObject_ = (def, job) => { out.job = job; };
      audit_ = () => {};
      return {
        dispatch: dispatch_,
        mayPurge: record => signatureBelongsToExportPurge_(record, out.job, null, parseSignatureSnapshot_(out.job.signatureSnapshot))
      };
    `);
  return { ...make(sheets, drive, properties, { getUuid: () => 'job-test-001' }, out, staff, trainings, records), out };
}

test('내 미서명은 공개 연수와 본인 대상 부서에 한정하고 기준일·동명이인을 구분한다', () => {
  const teachers = { ...fixed, id: 'only-teachers', sortOrder: 3, audienceMode: 'departments', audienceDepartments: '["교무부"]' };
  const trainings = [
    fixed, daily, teachers, { ...fixed, id: 'not-active', active: false },
    { ...fixed, id: 'tomorrow', date: '2026-12-24' },
    { ...teachers, id: 'only-office', audienceDepartments: '["행정실"]' }
  ];
  const records = [makeRecord(user, fixed, earlier), makeRecord(office, teachers, earlier), makeRecord(user, daily, '2026-12-22')];
  const { dispatch, out } = harness({ staff: [user, office, { ...other, active: false }], trainings, records });
  const query = { action: 'get_my_unsigned_trainings', staffId: user.id, shareToken: 'valid-link', date: earlier };
  assert.throws(() => dispatch({ ...query, shareToken: 'wrong' }), { apiCode: 'INVALID_LINK' });
  assert.throws(() => dispatch({ ...query, staffId: other.id }), { apiCode: 'STAFF_NOT_FOUND' });
  assert.throws(() => dispatch({ ...query, staffId: 'nonexistent' }), { apiCode: 'STAFF_NOT_FOUND' });
  assert.throws(() => dispatch({ action: 'get_training_signature_status', shareToken: 'valid-link' }), { apiCode: 'SESSION_EXPIRED' });
  assert.deepEqual(dispatch(query), { trainingIds: [daily.id, teachers.id], serverDate: today });
  assert.deepEqual(dispatch({ ...query, staffId: office.id }).trainingIds, [fixed.id, daily.id, 'only-office']);
  records.push(makeRecord(user, daily, today), makeRecord(user, teachers, earlier));
  assert.deepEqual(dispatch(query), { trainingIds: [], serverDate: today });
  assert.equal(out.secretsChecked, 6);
  assert.doesNotMatch(JSON.stringify(out.publicData), /trainingIds|imageFileId|signTime|signedCount/);
});

const start = { action: 'start_export', trainingId: fixed.id, date: earlier, showRate: true, sessionToken: 'admin', columns: 2 };

for (const outputType of ['pdf', 'xlsx', 'print']) {
  for (const excludeOffice of [false, true]) {
    for (const showSignTime of [false, true]) {
      test([outputType, '행정실 제외', excludeOffice, '일시 표시', showSignTime].join(' '), () => {
        const inactive = { ...office, id: 'staff-0004', department: ' 행정실 ', active: false };
        const removed = { ...office, id: 'staff-0005', department: '행정 실' };
        const records = [user, office, inactive, removed].map(person => makeRecord(person, fixed, earlier));
        const before = structuredClone(records);
        const { dispatch, out, mayPurge } = harness({ staff: [user, office, other, inactive], trainings: [fixed], records });
        const job = dispatch({ ...start, outputType, excludeOffice, showSignTime });
        const ids = excludeOffice ? [records[0]] : records;
        assert.equal(job.outputType, outputType);
        assert.equal(job.total, ids.length);
        assert.deepEqual(out.files.map(row => row[1]), ids.map(row => row.imageFileId));
        assert.deepEqual(out.files.map(row => row[0]), excludeOffice ? [0] : [0, 1, 3, 4]);
        assert.deepEqual(JSON.parse(out.job.signatureSnapshot), ids.map(row => row.id));
        assert.equal(mayPurge(records[1]), !excludeOffice);
        assert.equal(mayPurge(records[2]), !excludeOffice);
        assert.equal(mayPurge(records[3]), !excludeOffice);
        const name = showSignTime ? '동명이\n12.23 11:23' : '동명이';
        assert.equal(out.table[4][2], name);
        assert.equal(out.richNames[0], name);
        assert.equal(out.richNames.filter(item => item === name).length, ids.length);
        assert.equal(out.table.at(-2)[0], excludeOffice
          ? '대상 2명 · 서명 1명 · 미서명 1명 · 서명률 50%'
          : '대상 5명 · 서명 4명 · 미서명 1명 · 서명률 80%');
        assert.match(out.table[0][4], /연수일/);
        assert.match(out.table.at(-1)[0], /생성 시각/);
        assert.equal(out.table.flat().includes('행정실'), !excludeOffice);
        assert.ok(out.table.flat().includes('행정실무지원'));
        assert.deepEqual(records, before);
      });
    }
  }
}

test('기존 출력 요청은 행정실·시각을 포함한다. 대상이 모두 제외되면 파일 생성 전에 멈춘다', () => {
  const { dispatch, out } = harness({ staff: [office], trainings: [daily], records: [makeRecord(office, daily, today)] });
  const request = { ...start, trainingId: daily.id, date: today, sort: 'department', columns: 1 };
  assert.throws(() => dispatch({ ...request, excludeOffice: true }), { apiCode: 'EMPTY_ROSTER' });
  assert.equal(out.table, undefined);
  dispatch(request);
  assert.deepEqual(out.richNames, ['동명이\n11:23']);
});
