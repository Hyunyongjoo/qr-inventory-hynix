/**
 * Setup.gs
 * Apps Script 편집기에서 setupSpreadsheet() 함수를 한 번 실행하면
 * 필요한 시트와 헤더를 자동으로 생성합니다.
 * (스크립트 편집기 상단 함수 선택 드롭다운에서 setupSpreadsheet 선택 후 ▶ 실행)
 *
 * 없는 시트는 새로 만들고, 이미 있는 시트는 헤더가 다를 때만 다시 확인합니다:
 * 데이터가 없으면(2행 이후가 비어있으면) 헤더를 새 구조로 교체하고, 데이터가 있으면
 * 절대 건드리지 않습니다. 여러 번 실행해도 안전합니다.
 *
 * 사이트(이천/청주/용인)별로 구매발주및입고/출고/재고/사용자재/반납/장기보관자재 시트가 각각 분리되어 생성됩니다.
 * SITES 상수는 Code.gs에 정의되어 있습니다 (Apps Script는 모든 .gs 파일을
 * 하나의 전역 스코프로 병합하므로 여기서 다시 선언하지 않습니다).
 */

function setupSpreadsheet() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();

  createSheetIfMissing_(ss, 'Items', [
    'ItemID', 'ItemName', 'Spec', 'Unit', 'Category', 'CreatedAt', '신규여부'
  ], [6]); // CreatedAt

  createSheetIfMissing_(ss, 'Users', [
    'PIN', 'Name', 'Role', '사이트' // 사이트: 이천/청주/용인/전체 (세부사이트 코드는 Code.gs SUB_SITES / getUserSite)
  ], []);

  SITES.forEach(site => {
    createSheetIfMissing_(ss, site + '_구매발주및입고', [
      '구매요청번호', '요청일자', '신청자', '라인', 'F CODE', '자재코드',
      '자재명', '규격', '필요일자', '요청수량', '현재고수량', '재고사용(O,X)',
      '누적입고수량', '잔여수량', '입고여부', '최종입고일', '라인구매번호',
      '누적출고수량', '출고여부', '최종출고일', '비고', '특이사항1', '특이사항2'
    ], [2, 9, 16, 20]); // 요청일자, 필요일자, 최종입고일, 최종출고일

    createSheetIfMissing_(ss, site + '_출고', [
      '출고일자', '라인', '자재코드', '자재명', '규격', '단위',
      '출고수량', '담당자', '거래코드', '시간', 'S/N관리여부', 'F CODE', 'S/N', '수량', '라인', '층',
      '라인구매번호', '비고'
    ], [1]); // 출고일자 (비고 = 출고 특이사항, KEY-FOUNDRY 자동 표기)

    // 현재고: 입출고/반납/이관 이벤트마다 직접 증감되는 실제 재고(유일한 기준값).
    // 월초재고: 재고 대사(검증)용 기준값으로만 쓰는 수동 관리 열 — 자동으로 덮어쓰지 않는다.
    // 매월 1일에는 오른쪽 끝에 "YY-MM-DD 재고"(생성일) 스냅샷 열이 자동으로 추가된다(기록/참고용).
    const stockSheet = createSheetIfMissing_(ss, site + '_재고', [
      '자재코드', '자재명', '규격', '월초재고', '현재고', '최종업데이트'
    ], [6]); // 최종업데이트
    if (stockSheet) formatStockSheetNumberColumns_(stockSheet);

    createSheetIfMissing_(ss, site + '_사용자재', [
      '자재코드', 'F CODE', '품명', '규격', '사용설비', '비고', '한글검색'
    ], []);

    createSheetIfMissing_(ss, site + '_반납', [
      '반납일자', '자재코드', '자재명', '규격', '반납수량', '담당자', '비고'
    ], [1]); // 반납일자

    // 세트(묶음) 자재 구성표: 구매요청 화면에서 "*** 세트명"을 선택하면 이 시트에서
    // 세트명이 일치하는 행들을 찾아 구매발주및입고 시트에 구성 자재별로 나눠 등록한다.
    createSheetIfMissing_(ss, site + '_묶음자재', [
      '세트명', '자재코드', 'F CODE', '품명', '규격', '수량',
      '구별', '구매리스트', '입고확인', '재고관리', '출고관리' // Y/N, 빈칸 = Y (Set.gs)
    ], []);
  });

  // 사이트간 자재 이관(대여/반납) 원장. 사이트별로 분리하지 않고 한 시트에서 관리한다.
  //  - 이관번호 형식: TR26-0901-0001 (TR + 연도 끝 두자리 + '-' + 월일 4자리 + '-' + 당일 순번 4자리)
  //  - 상태값: 요청 / 승인 / 거절 / 반납
  //  - 재고 증감은 Code.gs의 approveTransfer_/returnTransfer_가 공급/요청 사이트 재고 시트에 직접 반영한다.
  createSheetIfMissing_(ss, TRANSFER_SHEET_NAME, [
    '이관번호', '요청일', '요청사이트', '공급사이트',
    '자재코드', '자재명', '규격', '단위', '출고수량',
    '반납예정일', '상태', '승인일', '반납일'
  ], [2, 10, 12, 13]); // 요청일, 반납예정일, 승인일, 반납일

  // 장기보관자재 시트: 외부 재고 파일(CSV)로 통째로 교체해 쓰는 시트라, 없을 때만 헤더와 함께 만들고
  // 이미 있으면 헤더/내용/서식을 절대 건드리지 않는다 (createSheetIfMissing_의 헤더 교체 규칙을 쓰지 않음).
  SITES.forEach(site => {
    const name = longTermSheetName_(site);
    if (!ss.getSheetByName(name)) {
      ss.insertSheet(name).getRange(1, 1, 1, LONG_TERM_HEADERS.length).setValues([LONG_TERM_HEADERS]);
    }
  });

  // 세트(묶음자재) 기능과 [사이트]_묶음자재 시트 구조는 그대로 둔다. 삼성용 세트 시드(TRITON 등)는 넣지 않는다.
  // 세트 구성은 [사이트]_묶음자재 / [사이트]_사용자재 시트에 직접 업로드하고 "세트 구성 점검" 메뉴로 확인한다.

  // 구매유형 조건표 · 유형제안규칙 시트 (없거나 비어 있을 때만 채움)
  setupPurchaseTypeSheet();

  // 매월 1일 00시에 현재고를 "YY-MM-DD 재고"(생성일) 열로 기록하는 스냅샷 트리거 (이전 롤오버 트리거는 제거됨)
  setupMonthlySnapshotTrigger();

  // 세정/수리 버튼 항목 시트 (없거나 비어 있을 때만 초기 항목을 채움)
  setupQuickItemSheet_(ss);
  // 출고 화면 특이사항 빠른 버튼 시트 (없을 때만 초기값으로 만듦, Code.gs ensureOutNoteButtonSheet_)
  ensureOutNoteButtonSheet_();

  // 사용자(PIN)는 코드에 넣지 않는다(저장소가 public). Users 시트에 직접 입력한다.
  // PIN 열은 서식을 '일반 텍스트'로 바꾼 뒤 입력해야 앞자리 0이 사라지지 않는다.

  // 기본 시트(Sheet1) 정리 (다른 시트가 이미 준비된 경우에만)
  const defaultSheet = ss.getSheetByName('Sheet1');
  if (defaultSheet && ss.getSheets().length > 1) {
    ss.deleteSheet(defaultSheet);
  }

  SpreadsheetApp.flush();
  Logger.log('설정 완료: Items, Users, 사이트별(이천/청주/용인) 구매발주및입고·출고·재고·사용자재·반납·묶음자재 시트 + 사이트이관 시트가 준비되었습니다. (데이터가 있는 기존 시트는 변경하지 않았습니다)');
}

// ------------------------- 세정수리항목 -------------------------
// 구매 메뉴 [세정]/[수리] 화면의 항목 버튼(Code.gs listQuickItems_). 열: 사이트 | 구분 | 버튼명 | 자재코드 | 순서 | 사용
// 자재코드가 그 사이트 사용자재 시트에 없으면 화면에서 버튼이 비활성으로 보인다.
const QUICK_ITEM_SEED_BASE = [
  ['세정', 'COOLING CHAMBER(L)', '9379-102-520', 1],
  ['세정', 'COOLING CHAMBER(R)', '9379-102-530', 2],
  ['세정', 'COOLING TRAP', '9379-102-540', 3],
  ['수리', 'Cooling Chamber 피팅', '9379-135-260', 1],
  ['수리', 'PPS 15kW 가로형', '1197-100-020', 2],
  ['수리', 'PPS 20kW 세로형', '1197-900-960', 3]
];
const QUICK_ITEM_SEED_SITES = ['이천', '청주'];

// 세정수리항목 시트를 만든다. 없으면 만들고, 데이터가 없을 때만 초기 항목을 넣는다(있으면 그대로 둔다).
function setupQuickItemSheet_(ss) {
  const book = ss || SpreadsheetApp.getActiveSpreadsheet();
  let sheet = book.getSheetByName(QUICK_ITEM_SHEET_NAME);
  if (!sheet) sheet = book.insertSheet(QUICK_ITEM_SHEET_NAME);
  if (sheet.getLastRow() >= 2) return '세정수리항목 시트에 이미 데이터가 있어 그대로 두었습니다.';
  sheet.clear();
  writeSheetHeader_(sheet, QUICK_ITEM_HEADERS, []);
  const rows = [];
  QUICK_ITEM_SEED_SITES.forEach(site => {
    QUICK_ITEM_SEED_BASE.forEach(b => rows.push([site, b[0], b[1], b[2], b[3], 'Y']));
  });
  // 자재코드가 날짜/숫자로 바뀌지 않도록 일반 텍스트 서식으로 쓴다.
  sheet.getRange(2, 1, rows.length, QUICK_ITEM_HEADERS.length).setNumberFormat('@').setValues(rows);
  return '세정수리항목 시트: 초기 항목 ' + rows.length + '개 입력';
}

function setupQuickItemSheetFromMenu() {
  const msg = setupQuickItemSheet_();
  clearQuickItemCache_();
  SpreadsheetApp.getUi().alert(msg);
}

// "자재관리 > 캐시 비우기" 메뉴: 세정·수리 항목 / 사용자재 / 자재 단위 캐시를 모두 지운다(다음 조회 때 시트를 새로 읽음).
function clearMaterialCachesFromMenu() {
  clearMaterialCaches_();
  SpreadsheetApp.getUi().alert('세정·수리 항목, 사용자재(검색용), 자재 단위 캐시를 비웠습니다. 다음 조회부터 시트를 새로 읽습니다.');
}

// ------------------------- BQMS → F CODE 헤더 이름 바꾸기 (1회용) -------------------------
// 하이닉스는 BQMS 대신 'F CODE'라는 명칭을 쓴다. 이미 만들어진 사이트별 구매발주및입고/출고/사용자재/묶음자재
// 시트 1행에서 'BQMS'(띄어쓰기·대소문자 무시) 헤더 셀만 'F CODE'로 바꾼다. 데이터·열 위치는 그대로.
// 여러 번 실행해도 안전하다(이미 바뀐 시트는 건너뜀). "자재관리 > BQMS → F CODE 헤더 바꾸기" 메뉴 / 편집기에서 실행.
function renameBqmsToFCode() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const lines = [];
  const lock = scriptLock_();
  lock.waitLock(60000);
  try {
    SITES.forEach(site => {
      [poInSheetName_(site), txSheetName_(site), usedMaterialsSheetName_(site), bundledMaterialsSheetName_(site)].forEach(name => {
        const sheet = ss.getSheetByName(name);
        if (!sheet) { lines.push(name + ': 시트 없음'); return; }
        const lastCol = sheet.getLastColumn();
        if (!lastCol) { lines.push(name + ': 헤더 없음'); return; }
        const heads = sheet.getRange(1, 1, 1, lastCol).getValues()[0];
        let changed = 0;
        heads.forEach((h, i) => {
          if (normalizeHeader_(h) === normalizeHeader_(LEGACY_FCODE_HEADER)) {
            sheet.getRange(1, i + 1).setValue(FCODE_HEADER);
            changed++;
          }
        });
        const hasF = heads.some(h => normalizeHeader_(h) === normalizeHeader_(FCODE_HEADER));
        lines.push(name + ': ' + (changed ? changed + '칸 변경' : hasF ? '이미 F CODE' : 'BQMS 열 없음'));
      });
    });
    SpreadsheetApp.flush();
  } finally {
    lock.releaseLock();
  }
  const msg = 'BQMS → F CODE 헤더 바꾸기 결과\n\n' + lines.join('\n');
  Logger.log(msg);
  try { SpreadsheetApp.getUi().alert(msg); } catch (e) { /* 편집기 실행 */ }
  return msg;
}

/**
 * 시트가 없으면 새로 만들고, 있으면 다음 규칙으로 처리한다:
 *  - 헤더가 이미 요청한 구조와 같으면 아무 것도 하지 않는다.
 *  - 헤더가 다르지만 데이터가 없으면(2행 이후가 비어있으면) 헤더만 새 구조로 교체한다.
 *  - 헤더가 다르고 데이터도 있으면 절대 건드리지 않고 경고만 로그로 남긴다.
 * 새로 만들거나 헤더를 교체할 때는 첫 행 고정 + 헤더 볼드/배경(#f1f3f4) 서식을 적용하고,
 * dateCols로 지정한 1-based 열에는 'yyyy-MM-dd' 날짜 서식을 적용한다.
 */
function createSheetIfMissing_(ss, name, headers, dateCols) {
  let sheet = ss.getSheetByName(name);

  if (!sheet) {
    sheet = ss.insertSheet(name);
    writeSheetHeader_(sheet, headers, dateCols);
    return sheet;
  }

  const lastCol = sheet.getLastColumn();
  const currentHeader = lastCol ? sheet.getRange(1, 1, 1, lastCol).getValues()[0] : [];
  if (arraysEqual_(currentHeader, headers)) return null; // 이미 최신 구조라 손댈 필요 없음

  if (sheet.getLastRow() <= 1) {
    // 헤더 행(또는 완전히 빈 시트)만 있고 실제 데이터는 없으므로 헤더를 새 구조로 교체해도 안전하다.
    sheet.clear();
    writeSheetHeader_(sheet, headers, dateCols);
    Logger.log('"' + name + '" 시트: 데이터가 없어 헤더를 새 구조로 교체했습니다.');
    return sheet;
  }

  Logger.log('경고: "' + name + '" 시트에 데이터가 있어 헤더가 달라도 그대로 두었습니다. 필요하면 수동으로 마이그레이션하세요.');
  return null;
}

function writeSheetHeader_(sheet, headers, dateCols) {
  sheet.getRange(1, 1, 1, headers.length).setValues([headers]);
  sheet.setFrozenRows(1);
  sheet.getRange(1, 1, 1, headers.length).setFontWeight('bold').setBackground('#f1f3f4');

  if (dateCols && dateCols.length) {
    const maxRows = sheet.getMaxRows();
    if (maxRows > 1) {
      dateCols.forEach(col => {
        sheet.getRange(2, col, maxRows - 1, 1).setNumberFormat('yyyy-MM-dd');
      });
    }
  }
}

function arraysEqual_(a, b) {
  if (a.length !== b.length) return false;
  return a.every((v, i) => v === b[i]);
}

// 재고 시트의 월초재고(4열, 대사 기준값)/현재고(5열) 컬럼을 숫자 서식으로 지정한다 (새로 만들어진 시트에만 호출됨).
function formatStockSheetNumberColumns_(sheet) {
  const maxRows = sheet.getMaxRows();
  if (maxRows < 2) return;
  sheet.getRange(2, 4, maxRows - 1, 1).setNumberFormat('#,##0'); // 월초재고
  sheet.getRange(2, 5, maxRows - 1, 1).setNumberFormat('#,##0'); // 현재고
}

// ------------------------- 월초 재고 스냅샷 -------------------------
// 현재고는 입고/출고/반납/이관 이벤트마다 직접 증감되는 "누적 실제값"이다(Code.gs setStockQuantity_ 참고).
// 매월 1일에는 그 시점 현재고를 각 사이트 _재고 시트 오른쪽 끝에 "YY-MM-DD 재고" 열로 새로 기록한다
// (날짜는 실제 생성일 — 자동 트리거면 보통 1일, 메뉴로 늦게 만들면 그 날짜). 한 달에 한 열만 만든다.
// 이 스냅샷은 순수 기록/참고용이라 재고 계산에 관여하지 않으며, 실패해도 현재고에는 영향이 없다.

// 트리거/keepAlive 안전망이 스냅샷을 자동으로 만들기 시작하는 달. 그 이전 달(2026-10)은 현재고를
// 버전 기록으로 복원한 뒤 "자재관리 > 이번 달 재고 스냅샷 생성" 메뉴로 수동 생성한다.
const SNAPSHOT_AUTO_START_MONTH = '2026-11';
const NOTIFY_LOG_SHEET_NAME = '알림로그';
const STOCK_RECONCILE_SHEET_NAME = '재고대사';
const INBOUND_AUDIT_SHEET_NAME = '입고상태점검';
const OUTBOUND_OVER_AUDIT_SHEET_NAME = '출고초과점검';
// 스크립트 속성 키: 스냅샷이 완료된 마지막 달 / 안전망의 마지막 시도 시각(ms).
const SNAPSHOT_DONE_PROP = 'STOCK_SNAPSHOT_DONE_MONTH';
const SNAPSHOT_ATTEMPT_PROP = 'STOCK_SNAPSHOT_LAST_ATTEMPT';
// 스크립트 속성에 NOTIFY_EMAIL을 지정하면 그 주소로, 없으면 실행 계정(트리거 소유자)에게 메일을 보낸다.
const NOTIFY_EMAIL_PROP = 'NOTIFY_EMAIL';

function currentMonth_() {
  return Utilities.formatDate(new Date(), 'Asia/Seoul', 'yyyy-MM');
}

// 새로 만드는 스냅샷 열 이름: 생성일 기준 "YY-MM-DD 재고" (예: 2026-11-01 생성 → "26-11-01 재고").
function snapshotLabel_(date) {
  return Utilities.formatDate(date, 'Asia/Seoul', 'yy-MM-dd') + ' 재고';
}

// 열 이름이 스냅샷 열이면 그 스냅샷의 연월('yyyy-MM')을, 아니면 null을 돌려준다.
// 새 형식("26-11-01 재고")과 이전 형식("2026-10 재고")을 모두 인식한다.
function snapshotMonthOfHeader_(header) {
  const text = String(header || '').trim();
  let m = text.match(/^(\d{2})-(\d{2})-(\d{2}) 재고$/);
  if (m) return '20' + m[1] + '-' + m[2];
  m = text.match(/^(\d{4})-(\d{2}) 재고$/);
  if (m) return m[1] + '-' + m[2];
  return null;
}

// 헤더 목록에서 해당 월(yyyy-MM)의 스냅샷 열 이름을 찾는다. 없으면 null.
// 열 이름에 생성일이 들어가 날짜마다 달라지므로, 중복 생성 여부는 열 이름이 아니라 "월"로 판단한다.
function findSnapshotHeaderForMonth_(heads, month) {
  const found = heads.find(h => snapshotMonthOfHeader_(h) === month);
  return found === undefined ? null : String(found);
}

/**
 * 매월 1일 00시에 monthlyStockSnapshot()을 호출하는 시간 트리거를 설치한다.
 * 이전 방식(monthlyStockRollover_, 월초재고 덮어쓰기) 트리거가 남아 있으면 함께 지운다.
 * setupSpreadsheet()에서도 호출되며, 편집기에서 setupMonthlySnapshotTrigger()를 직접 실행해도 된다.
 * (트리거는 이름이 _로 끝나는 비공개 함수를 호출하지 못하므로 핸들러는 공개 함수명을 쓴다.)
 */
function setupMonthlySnapshotTrigger() {
  ScriptApp.getProjectTriggers().forEach(t => {
    const handler = t.getHandlerFunction();
    if (handler === 'monthlyStockRollover_' || handler === 'monthlyStockSnapshot') {
      ScriptApp.deleteTrigger(t);
    }
  });
  ScriptApp.newTrigger('monthlyStockSnapshot')
    .timeBased()
    .onMonthDay(1)
    .atHour(0)
    .create();
  Logger.log('월초 재고 스냅샷 트리거를 설치했습니다 (매월 1일 00시). 현재 트리거: ' +
    ScriptApp.getProjectTriggers().map(t => t.getHandlerFunction()).join(', '));
}

// 트리거가 매월 1일 00시에 호출한다.
function monthlyStockSnapshot() {
  const month = currentMonth_();
  if (month < SNAPSHOT_AUTO_START_MONTH) {
    Logger.log(month + ' 스냅샷은 자동 생성 대상이 아닙니다 (' + SNAPSHOT_AUTO_START_MONTH + '부터 자동).');
    return;
  }
  runStockSnapshotWithNotify_('자동(트리거)');
}

// keepAlive()(5분마다)가 호출하는 안전망: 이번 달 스냅샷이 아직 없으면 직접 만든다.
// 1일 01시 이전에는 정규 트리거에 맡기고, 실패가 반복돼도 1시간에 한 번만 다시 시도한다.
function ensureMonthlySnapshot_() {
  const month = currentMonth_();
  if (month < SNAPSHOT_AUTO_START_MONTH) return;
  const props = PropertiesService.getScriptProperties();
  if (props.getProperty(SNAPSHOT_DONE_PROP) === month) return;

  const now = new Date();
  const day = Number(Utilities.formatDate(now, 'Asia/Seoul', 'd'));
  const hour = Number(Utilities.formatDate(now, 'Asia/Seoul', 'H'));
  if (day === 1 && hour < 1) return;

  const lastAttempt = Number(props.getProperty(SNAPSHOT_ATTEMPT_PROP)) || 0;
  if (now.getTime() - lastAttempt < 60 * 60 * 1000) return;
  props.setProperty(SNAPSHOT_ATTEMPT_PROP, String(now.getTime()));

  runStockSnapshotWithNotify_('안전망(정규 트리거 미실행 감지)');
}

// "자재관리 > 이번 달 재고 스냅샷 생성" 메뉴. 이미 모든 사이트에 생성돼 있으면 안내만 하고 다시 만들지 않는다.
function createStockSnapshotFromMenu() {
  const ui = SpreadsheetApp.getUi();
  const month = currentMonth_();
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const existing = [];
  const pending = SITES.filter(site => {
    const sheet = ss.getSheetByName(site + '_재고');
    if (!sheet) return false;
    const header = findSnapshotHeaderForMonth_(headers_(sheet), month);
    if (header) existing.push(site + ' "' + header + '"');
    return !header;
  });
  if (!pending.length) {
    ui.alert(month + ' 재고 스냅샷이 이미 모든 사이트에 있습니다. 다시 생성하지 않습니다.\n\n' + existing.join('\n'));
    return;
  }
  const outcome = runStockSnapshotWithNotify_('수동(메뉴)');
  ui.alert(outcome.status + '\n\n' + outcome.message);
}

// 스냅샷 생성 + 재고 대사 + 결과 알림(알림로그 시트 + 메일). 스냅샷과 대사는 서로 독립적으로 실패한다.
// 열 이름의 날짜는 이 함수가 실행된 시각(생성일)으로 정해진다.
function runStockSnapshotWithNotify_(source) {
  const now = new Date();
  let result;
  try {
    result = createStockSnapshot_(now);
  } catch (err) {
    result = { created: [], skipped: [], missing: [], errors: [{ site: '전체', message: String(err && err.message || err) }] };
  }

  const status = result.errors.length ? '실패' : (result.created.length ? '성공' : '이미 생성됨');
  const lines = [
    '대상 월: ' + Utilities.formatDate(now, 'Asia/Seoul', 'yyyy-MM') + ' / 열 이름: "' + snapshotLabel_(now) + '" / 실행: ' + source,
    '생성: ' + (result.created.join(', ') || '없음'),
    '이미 있음(건너뜀): ' + (result.skipped.join(', ') || '없음')
  ];
  if (result.missing.length) lines.push('재고 시트 없음: ' + result.missing.join(', '));
  result.errors.forEach(e => lines.push('오류 [' + e.site + ']: ' + e.message));

  try {
    const summary = runStockReconciliation_();
    lines.push('재고 대사: ' + summary.text);
  } catch (err) {
    lines.push('재고 대사 실패: ' + String(err && err.message || err));
  }

  const message = lines.join('\n');
  notify_('월초 재고 스냅샷', status, message);
  return { status, message };
}

// 각 사이트 _재고 시트에 "YY-MM-DD 재고"(now 기준 생성일) 열을 추가하고 그 시점 현재고를 복사한다.
// 같은 달의 스냅샷 열(새/이전 형식 모두)이 이미 있으면 건너뛴다(월 단위 멱등). 값을 먼저 쓰고 헤더를
// 마지막에 써서, 중간에 실패해도 "헤더만 있고 값이 빈" 열이 완료로 간주되는 일이 없게 한다.
// 현재고 열은 읽기만 한다.
function createStockSnapshot_(now) {
  const month = Utilities.formatDate(now, 'Asia/Seoul', 'yyyy-MM');
  const label = snapshotLabel_(now);
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const result = { created: [], skipped: [], missing: [], errors: [] };

  // 입출고 처리 도중의 값이 찍히지 않도록 입출고와 같은 스크립트 락을 잡는다.
  const lock = scriptLock_();
  lock.waitLock(60000);
  try {
    SITES.forEach(site => {
      try {
        const sheet = ss.getSheetByName(site + '_재고');
        if (!sheet) { result.missing.push(site); return; }
        const heads = headers_(sheet);
        const existingHeader = findSnapshotHeaderForMonth_(heads, month);
        if (existingHeader) { result.skipped.push(site + '("' + existingHeader + '")'); return; }
        const qtyIdx = heads.indexOf('현재고');
        if (qtyIdx === -1) throw new Error('현재고 열을 찾을 수 없습니다.');

        const col = sheet.getLastColumn() + 1;
        if (col > sheet.getMaxColumns()) sheet.insertColumnsAfter(sheet.getMaxColumns(), col - sheet.getMaxColumns());
        const lastRow = sheet.getLastRow();
        if (lastRow >= 2) {
          const values = sheet.getRange(2, qtyIdx + 1, lastRow - 1, 1).getValues()
            .map(r => [Number(r[0]) || 0]);
          sheet.getRange(2, col, values.length, 1).setValues(values).setNumberFormat('#,##0');
        }
        sheet.getRange(1, col).setNumberFormat('@').setValue(label)
          .setFontWeight('bold').setBackground('#f1f3f4');
        result.created.push(site);
      } catch (err) {
        result.errors.push({ site, message: String(err && err.message || err) });
      }
    });
    SpreadsheetApp.flush();
  } finally {
    lock.releaseLock();
  }

  if (!result.errors.length) {
    PropertiesService.getScriptProperties().setProperty(SNAPSHOT_DONE_PROP, month);
  }
  return result;
}

// ------------------------- 재고 대사(검증) -------------------------

// 모든 사이트의 현재고를 이력 기준 이론 재고(Code.gs calculateExpectedStockMap_)와 비교해
// 재고대사 시트에 차이 목록을 새로 기록한다. 현재고 값은 절대 고치지 않는다.
function runStockReconciliation_() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const rows = [];
  const perSite = [];
  SITES.forEach(site => {
    if (!ss.getSheetByName(site + '_재고')) return;
    const mismatches = reconcileStock_(site);
    perSite.push(site + ' ' + mismatches.length + '건');
    mismatches.forEach(m => rows.push([site, m.itemId, m.actual, m.expected, m.diff]));
  });

  let sheet = ss.getSheetByName(STOCK_RECONCILE_SHEET_NAME);
  if (!sheet) sheet = ss.insertSheet(STOCK_RECONCILE_SHEET_NAME);
  sheet.clear();
  const checkedAt = Utilities.formatDate(new Date(), 'Asia/Seoul', 'yyyy-MM-dd HH:mm:ss');
  sheet.getRange(1, 1, 1, 6).setValues([['사이트', '자재코드', '현재고', '이력 기준 재고', '차이', '확인시각 ' + checkedAt]])
    .setFontWeight('bold').setBackground('#f1f3f4');
  sheet.setFrozenRows(1);
  if (rows.length) sheet.getRange(2, 1, rows.length, 5).setValues(rows);

  const text = rows.length
    ? '차이 ' + rows.length + '건 (' + perSite.join(', ') + ') — "' + STOCK_RECONCILE_SHEET_NAME + '" 시트 확인'
    : '차이 없음';
  return { count: rows.length, text };
}

// "자재관리 > 재고 대사(검증)" 메뉴.
function runStockReconciliationFromMenu() {
  const summary = runStockReconciliation_();
  if (summary.count) notify_('재고 대사', '경고', summary.text);
  SpreadsheetApp.getUi().alert('재고 대사 결과: ' + summary.text +
    '\n\n이력 기준 재고는 참고값입니다(월초재고 기준값 + 전체 입고 − 출고 + 반납 ± 이관). 현재고는 변경하지 않았습니다.');
}

// ------------------------- 입고 상태 점검 -------------------------

// 예전 스캔 입고(QR/OCR 공통)는 시트의 입고여부 컬럼만 보고 FIFO 대상을 골라, 구매요청번호가 없는
// (재고확인중/구매대기) 행에도 누적입고수량을 채웠다. 그런 행은 수량이 다 차도 입고확인 화면에서
// 입고완료로 보이지 않고, 정작 구매완료 행은 입고가 안 된 채로 남는다. 이 점검은 누적입고수량이 있는데
// 화면 상태(computeInboundStatus_)가 재고확인중/구매대기인 행(안전재고 건 제외)을 사이트별로 찾아
// 입고상태점검 시트에 기록만 한다. 시트 값은 고치지 않는다 — 담당자가 목록을 보고 수량을 옮긴다.
function runInboundStatusAudit_() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const rows = [];
  SITES.forEach(site => {
    if (!ss.getSheetByName(poInSheetName_(site))) return;
    const all = readAll_(sheet_(poInSheetName_(site)));
    all.forEach(r => {
      const cumulative = Number(r['누적입고수량']) || 0;
      if (cumulative <= 0 || isSafetyStockRow_(r)) return;
      const status = computeInboundStatus_(r).status;
      if (status !== '재고확인중' && status !== '구매대기') return;
      // 같은 자재코드의 구매완료/부분입고 행(입고가 들어갔어야 할 후보)을 시트 행 번호로 함께 적는다.
      const code = normalizeMaterialCode_(r['자재코드']);
      const targets = all
        .filter(o => normalizeMaterialCode_(o['자재코드']) === code && isReceivableRow_(o))
        .sort(poSortComparator_)
        .map(o => o._row + '행(' + (o['구매요청번호'] || '') + ', 잔여 ' + ((Number(o['요청수량']) || 0) - (Number(o['누적입고수량']) || 0)) + ')');
      rows.push([
        site, r._row, r['자재코드'] || '', r['자재명'] || '', r['라인'] || '', r['신청자'] || '',
        Number(r['요청수량']) || 0, cumulative, r['입고여부'] || '', status, r['최종입고일'] || '',
        r['신청자'] ? '' : '발주없음 직접입고 행', targets.join(', ')
      ]);
    });
  });

  let sheet = ss.getSheetByName(INBOUND_AUDIT_SHEET_NAME);
  if (!sheet) sheet = ss.insertSheet(INBOUND_AUDIT_SHEET_NAME);
  sheet.clear();
  const checkedAt = Utilities.formatDate(new Date(), 'Asia/Seoul', 'yyyy-MM-dd HH:mm:ss');
  const header = ['사이트', '시트 행', '자재코드', '자재명', '라인', '신청자', '요청수량', '누적입고수량',
    '입고여부(시트)', '화면 상태', '최종입고일', '비고', '같은 자재 입고대상 행 ' + checkedAt];
  sheet.getRange(1, 1, 1, header.length).setValues([header]).setFontWeight('bold').setBackground('#f1f3f4');
  sheet.setFrozenRows(1);
  if (rows.length) sheet.getRange(2, 1, rows.length, header.length).setValues(rows);
  return rows.length;
}

// "자재관리 > 입고 상태 점검" 메뉴.
function runInboundStatusAuditFromMenu() {
  const count = runInboundStatusAudit_();
  SpreadsheetApp.getUi().alert(count
    ? '구매요청번호 없는 행에 입고된 건 ' + count + '건 — "' + INBOUND_AUDIT_SHEET_NAME + '" 시트 확인\n\n시트 값은 변경하지 않았습니다.'
    : '점검 결과: 이상 없음');
}

// ------------------------- 출고 초과 점검 -------------------------

// 입고확인 화면 출고에 상한 검증(outboundLimitQty_)이 들어가기 전에 처리된 건, QR 스캔 출고(요청수량
// 기준 선입선출) 등으로 누적출고수량이 출고 상한(일반 건: 누적입고수량, 재고사용 건: 요청수량)을 넘은
// 행을 사이트별로 찾아 출고초과점검 시트에 기록만 한다. 시트 값은 고치지 않는다. 안전재고 건은 이 화면에서
// 출고하지 않으므로 출고수량이 있으면 그대로 목록에 올린다(상한 0).
function runOutboundOverAudit_() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const rows = [];
  SITES.forEach(site => {
    if (!ss.getSheetByName(poInSheetName_(site))) return;
    readAll_(sheet_(poInSheetName_(site))).forEach(r => {
      const shipped = Number(r['누적출고수량']) || 0;
      if (shipped <= 0 || isReplenishRow_(r)) return;
      const isSafety = isSafetyStockRow_(r);
      const limit = isSafety ? 0 : outboundLimitQty_(r);
      if (shipped <= limit) return;
      rows.push([
        site, r._row, r['자재코드'] || '', r['자재명'] || '', r['라인'] || '', r['구매요청번호'] || '',
        Number(r['요청수량']) || 0, Number(r['누적입고수량']) || 0, shipped, shipped - limit,
        isSafety ? '안전재고 건(이 화면 출고 대상 아님)' : outboundLimitBasis_(r) + ' ' + limit,
        computeInboundStatus_(r).status, sheetDateStr_(r['최종출고일'])
      ]);
    });
  });

  let sheet = ss.getSheetByName(OUTBOUND_OVER_AUDIT_SHEET_NAME);
  if (!sheet) sheet = ss.insertSheet(OUTBOUND_OVER_AUDIT_SHEET_NAME);
  sheet.clear();
  const checkedAt = Utilities.formatDate(new Date(), 'Asia/Seoul', 'yyyy-MM-dd HH:mm:ss');
  const header = ['사이트', '시트 행', '자재코드', '자재명', '라인', '구매요청번호', '요청수량', '누적입고',
    '누적출고', '초과 수량', '출고 상한', '화면 상태', '최종출고일 ' + checkedAt];
  sheet.getRange(1, 1, 1, header.length).setValues([header]).setFontWeight('bold').setBackground('#f1f3f4');
  sheet.setFrozenRows(1);
  if (rows.length) sheet.getRange(2, 1, rows.length, header.length).setValues(rows);
  return rows.length;
}

// "자재관리 > 출고 초과 점검" 메뉴.
function runOutboundOverAuditFromMenu() {
  const count = runOutboundOverAudit_();
  SpreadsheetApp.getUi().alert(count
    ? '출고수량이 입고(출고 상한)를 넘은 행 ' + count + '건 — "' + OUTBOUND_OVER_AUDIT_SHEET_NAME + '" 시트 확인\n\n시트 값은 변경하지 않았습니다.'
    : '점검 결과: 이상 없음');
}

// ------------------------- 취소 건 구매요청번호 표시 -------------------------

// "자재관리 > 취소 건 구매요청번호 표시 채우기" 메뉴.
// 구매 취소 시 구매요청번호 칸에 "취소"를 넣게 되기 전에 취소된 기존 행(재고사용(O,X)=취소)에도 같은
// 표시를 소급해 채운다. cancelPurchase_와 같은 규칙으로, 구매요청번호 칸이 비어 있거나 자동 표시값
// ("재고사용")인 행만 바꾸고 실제 번호가 적힌 행은 건드리지 않은 채 건수만 알려준다.
function fillCancelledPurchaseReqNoFromMenu() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const lines = [];
  // 구매 취소/구매요청 저장과 겹치지 않도록 같은 스크립트 락을 잡는다.
  const lock = scriptLock_();
  lock.waitLock(60000);
  try {
    SITES.forEach(site => {
      const sheet = ss.getSheetByName(poInSheetName_(site));
      if (!sheet) { lines.push(site + ': 구매발주및입고 시트 없음 (건너뜀)'); return; }
      const col = headers_(sheet).indexOf('구매요청번호') + 1;
      if (!col) { lines.push(site + ': 구매요청번호 열 없음 (건너뜀)'); return; }
      let filled = 0;
      let kept = 0;
      readAll_(sheet).forEach(r => {
        if (!isCancelledRow_(r)) return;
        const no = String(r['구매요청번호'] || '').trim();
        if (no === '취소') return;
        if (hasRealPurchaseReqNo_(r)) { kept++; return; }
        sheet.getRange(r._row, col).setValue('취소');
        filled++;
      });
      lines.push(site + ': 채움 ' + filled + '건' + (kept ? ', 실제 번호가 있어 그대로 둔 행 ' + kept + '건' : ''));
    });
    SpreadsheetApp.flush();
  } finally {
    lock.releaseLock();
  }
  SpreadsheetApp.getUi().alert('취소 건 구매요청번호 표시 결과\n\n' + lines.join('\n'));
}

// ------------------------- 알림 -------------------------

// 알림로그 시트에 한 줄 남기고 메일을 보낸다. 둘 중 하나가 실패해도 다른 하나는 시도한다.
function notify_(task, status, message) {
  const at = Utilities.formatDate(new Date(), 'Asia/Seoul', 'yyyy-MM-dd HH:mm:ss');
  try {
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    let sheet = ss.getSheetByName(NOTIFY_LOG_SHEET_NAME);
    if (!sheet) {
      sheet = ss.insertSheet(NOTIFY_LOG_SHEET_NAME);
      sheet.getRange(1, 1, 1, 4).setValues([['일시', '작업', '결과', '내용']])
        .setFontWeight('bold').setBackground('#f1f3f4');
      sheet.setFrozenRows(1);
    }
    sheet.appendRow([at, task, status, message]);
  } catch (err) {
    Logger.log('알림로그 기록 실패: ' + (err && err.message || err));
  }
  try {
    const to = PropertiesService.getScriptProperties().getProperty(NOTIFY_EMAIL_PROP) ||
      Session.getEffectiveUser().getEmail();
    if (to) MailApp.sendEmail(to, '[QR 재고] ' + task + ' ' + status, at + '\n\n' + message);
  } catch (err) {
    Logger.log('알림 메일 발송 실패: ' + (err && err.message || err));
  }
  Logger.log('[' + task + '] ' + status + '\n' + message);
}

/**
 * 5분마다 keepAlive()(Code.gs)를 호출하는 시간 트리거를 설치한다.
 * 스크립트 편집기에서 한 번 수동으로 실행한다 (setupSpreadsheet()에서는 자동 호출하지 않음).
 * 기존에 설치된 keepAlive 트리거가 있으면 지우고 다시 만들어 중복 등록을 막는다.
 */
function setupTrigger() {
  ScriptApp.getProjectTriggers().forEach(t => {
    if (t.getHandlerFunction() === 'keepAlive') {
      ScriptApp.deleteTrigger(t);
    }
  });
  ScriptApp.newTrigger('keepAlive')
    .timeBased()
    .everyMinutes(5)
    .create();
  Logger.log('트리거 설정 완료');
}

/**
 * 스프레드시트를 열 때마다 자동으로 실행되는 심플 트리거(함수명 고정, Apps Script가 직접 호출).
 * 상단에 "자재관리" 메뉴(자재 동기화 / 이번 달 재고 스냅샷 생성 / 재고 대사 / 입고 상태 점검 / 출고 초과 점검 / 취소 건 구매요청번호 표시 채우기 / 장기보관 표시 새로고침)를 추가한다.
 */
function onOpen() {
  SpreadsheetApp.getUi()
    .createMenu('자재관리')
    .addItem('자재 동기화', 'syncMaterials_')
    .addSeparator()
    .addItem('이번 달 재고 스냅샷 생성', 'createStockSnapshotFromMenu')
    .addItem('재고 대사(검증)', 'runStockReconciliationFromMenu')
    .addItem('입고 상태 점검', 'runInboundStatusAuditFromMenu')
    .addItem('출고 초과 점검', 'runOutboundOverAuditFromMenu')
    .addItem('취소 건 구매요청번호 표시 채우기', 'fillCancelledPurchaseReqNoFromMenu')
    .addSeparator()
    .addItem('장기보관 표시 새로고침', 'refreshLongTermMarksFromMenu')
    .addSeparator()
    .addItem('구매유형 시트 만들기', 'setupPurchaseTypeSheetFromMenu')
    .addItem('구매유형 조건표 교체(백업 후)', 'applyPurchaseTypeTableFromMenu')
    .addItem('유형제안규칙 시트 만들기', 'setupProposalRuleSheetFromMenu')
    .addItem('구매유형·제안규칙 캐시 새로고침', 'refreshPurchaseTypeCacheFromMenu')
    .addItem('유형 제안 진단', 'diagnoseTypeProposalFromMenu')
    .addItem('휴일 시트 만들기 · 공휴일 확인', 'setupHolidaySheetFromMenu')
    .addItem('환경안전팀 지급 품목 재고사용 처리', 'applyHqSafetySupplyFromMenu')
    .addItem('환경안전용품 재고 행 확인', 'listEnvSafetyStockRowsFromMenu')
    .addItem('구매경로 열 채우기(세부사이트)', 'fillPurchaseRouteColumnFromMenu')
    .addItem('세부사이트 · 구매경로 테스트', 'testSubSiteSafetySupply')
    .addItem('특이사항 단어 규칙 정리(백업 후)', 'applyNoteWordRulesFromMenu')
    .addItem('ERP 등록중 → 대기 되돌리기', 'resetErpRunningFromMenu')
    .addSeparator()
    .addItem('BQMS → F CODE 헤더 바꾸기(1회)', 'renameBqmsToFCode')
    .addItem('세정수리항목 시트 만들기', 'setupQuickItemSheetFromMenu')
    .addItem('캐시 비우기(세정·수리 항목 · 사용자재 · 자재 단위)', 'clearMaterialCachesFromMenu')
    .addSeparator()
    .addItem('출고 자동등록 준비(조건 시트·출고번호 열)', 'setupOutAutomationFromMenu')
    .addItem('출고조건 교체(백업 후)', 'replaceOutConditionsFromMenu')
    .addItem('출고 시작일 이전 행 수동등록 표시', 'markOutManualBeforeStartFromMenu')
    .addSeparator()
    .addItem('5단계 시트 반영(보충·출고구분 열, 보류 정리)', 'applyStage5SheetsFromMenu')
    .addSeparator()
    .addItem('묶음자재 열 추가(7단계)', 'addBundleFlagColumnsFromMenu')
    .addItem('세트 구성 점검', 'auditBundlesFromMenu')
    .addToUi();
}

/**
 * 하이닉스 5단계(요청 기반 흐름) 시트 반영. 여러 번 실행해도 안전하다.
 *  1) 사이트별 구매발주및입고 시트 맨 오른쪽에 '보충' 열([출고+보충] 판정 표시, Code.gs REFILL_COLUMN)
 *  2) 사이트별 출고 시트 맨 오른쪽에 '출고구분' 열(요청출고 / 직접출고, 기존 행은 빈칸)
 *  3) 재고사용(O,X)이 '보류'인 행(구매보류는 없앰)을 빈칸으로 바꾼다 — 화면에서는 이미 '입고 요청'으로 보인다.
 * 열은 앱이 처음 그 시트를 쓸 때도 자동으로 붙지만(sheet_), 미리 만들어 두면 시트에서 바로 확인할 수 있다.
 * 기존 '출고보충' 구매경로 값은 그대로 두고 '직접출고'와 같은 것으로 읽는다(바꾸지 않음).
 */
function applyStage5Sheets_() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const lines = [];
  const lock = scriptLock_();
  lock.waitLock(30000);
  try {
    SITES.forEach(site => {
      const po = ss.getSheetByName(poInSheetName_(site));
      if (po) {
        ensureColumns_(po, [REFILL_COLUMN]);
        let held = 0;
        const heads = headers_(po);
        const col = heads.indexOf('재고사용(O,X)') + 1;
        if (col && po.getLastRow() >= 2) {
          const range = po.getRange(2, col, po.getLastRow() - 1, 1);
          const vals = range.getValues();
          vals.forEach((v, i) => {
            if (String(v[0] || '').trim() === '보류') {
              po.getRange(i + 2, col).setValue('');
              held++;
            }
          });
        }
        lines.push(site + '_구매발주및입고: 보충 열 확인, 보류 → 빈칸 ' + held + '행');
      } else {
        lines.push(site + '_구매발주및입고 시트 없음');
      }
      const tx = ss.getSheetByName(txSheetName_(site));
      if (tx) {
        ensureColumns_(tx, [OUT_KIND_COLUMN]);
        lines.push(site + '_출고: 출고구분 열 확인');
      } else {
        lines.push(site + '_출고 시트 없음');
      }
    });
  } finally {
    lock.releaseLock();
  }
  const msg = '5단계 시트 반영\n\n' + lines.join('\n');
  Logger.log(msg);
  return msg;
}

function applyStage5SheetsFromMenu() {
  const msg = applyStage5Sheets_();
  try { SpreadsheetApp.getUi().alert(msg); } catch (e) { /* 편집기 실행 */ }
  return msg;
}

/**
 * 심플 트리거: 구매유형/유형제안규칙 시트를 편집하면 캐시(10분)를 지워 PWA에 바로 반영되게 한다.
 * 세정수리항목 / [사이트]_사용자재 / Items 시트를 고치면 자재 목록 캐시(Code.gs MATERIAL_CACHE_SEC)도 지운다.
 * (시트를 '가져오기'로 통째로 바꾸는 등 onEdit가 실행되지 않는 변경은 "캐시 비우기" 메뉴를 쓰거나 10분 뒤 자동 반영)
 * 다른 시트 편집에는 아무 것도 하지 않는다.
 */
function onEdit(e) {
  try {
    const name = e && e.range ? e.range.getSheet().getName() : '';
    if (name === PURCHASE_TYPE_SHEET_NAME) clearPurchaseTypeCache_();
    else if (name === PROPOSAL_RULE_SHEET_NAME) clearProposalRuleCache_();
    else if (name === OUT_COND_SHEET_NAME || name === OUT_LINE_SHEET_NAME) clearOutConfigCache_();
    else if (name === PURCHASE_LINE_SHEET_NAME) clearPurchaseLineCache_();
    else if (name === QUICK_ITEM_SHEET_NAME) clearQuickItemCache_();
    else if (name === 'Items') clearItemUnitCache_();
    else if (name.slice(-5) === '_사용자재') {
      const site = name.slice(0, -5);
      clearUsedMaterialCache_(site);
      clearQuickItemCache_(site);
    }
  } catch (err) {
    // 심플 트리거 실패는 무시 (캐시는 10분 뒤 자동 만료)
  }
}

// ------------------------- 구매유형 조건표 -------------------------

// 구매유형 조건표. 열 순서는 아래 PURCHASE_TYPE_SEED_COLUMNS이고,
// 나머지 열은 buildPurchaseTypeSeedObjects_가 채운다:
//  설비구분=SCRUBBER, 사용=Y, 등록단위=주간묶음(PURCHASE_TYPE_WEEKLY_CODES)/건별, 입력항목=명칭템플릿에 {PART}가 있으면 PART.
// 하이닉스 구매유형 조건표(프로젝트 문서 정리 결과). 공통: 설비구분 SCRUBBER, 원인부서 하이닉스팀,
// 기타요청사유 = 명칭과 동일, 라인분리 N. 명칭의 날짜는 등록일 YYMMDD 6자리({YYMMDD}, Erp.gs erpTemplateValues_).
// 이천 명칭은 "[SCR] 이천 하이닉스 …", 청주 명칭은 "[SCR]청주 하이닉스 …"([SCR] 뒤 띄어쓰기 없음). 용인은 아직 비활성이라 유형 없음.
// 유무상/유무상상세(4단계 확정): 유상 유형 전부 → 유상 / REPAIR 유상자재,
//   환경안전(I-05·C-04) → 무상 / 환경안전용품, I-07 → 무상 / PART 보증기간 무상, C-05 → 무상 / REPAIR 무상자재.
//   이천 I-05·청주 C-04 환경안전용품은 소모품(사용설비 '소모품')까지 포함해 하나로 취합 구매한다(명칭에 {PART} 없음).
//   이천 I-04 무상 소모품·I-06 환경안전 소모품은 없앴다(이천 환경안전 통합) — 미등록 구매 행은 조건표 교체 때 I-05로 바꾼다
//   (PURCHASE_TYPE_CODE_REMAP). 이미 만든 시트는 "구매유형 조건표 교체(백업 후)" 메뉴로 반영.
// KEY-FOUNDRY 건은 별도 유형 없음(일반 구매 유형, 청주 C-01). 긴급 건 명칭 표기 TODO는 Erp.gs ERP_URGENT_REASON_SUFFIX 참고.
const PURCHASE_TYPE_SEED_COLUMNS = [
  '사이트', '유형코드', '구매유형', '기본값', '용도', '유무상', '유무상상세', '원인부서', '사유1', '사유2',
  '기타요청사유', '명칭템플릿', '라인분리'
];
// 주간 묶음 등록 유형 코드(삼성용 예: 주차별 CS무상). 하이닉스는 없음.
const PURCHASE_TYPE_WEEKLY_CODES = [];
const HX_PAID = '유상';
const HX_FREE = '무상';
const HX_PAID_DETAIL = 'REPAIR 유상자재';
const HX_ENV_DETAIL = '환경안전용품';
const HX_DEPT = '하이닉스팀';
const HX_SAME = '{명칭과 동일}';
const HX_CONSUMABLE = '소모성자재(볼트,장갑,가스,포장지 등)';
// 하이닉스 6단계: 청주 일반 구매 행에 라인(M11/M15)이 들어가지만 구매 청구서는 라인으로 나누지 않는다(라인분리 N,
// 명칭에 {라인} 없음). TODO(청주 구매 라인분리): 라인별로 청구서를 나눠야 하면 구매유형 시트의 청주 유형 '라인분리'를 Y로만
// 바꾸면 된다(Erp.gs 배치 묶음 키가 라인을 더한다). 명칭에 라인을 넣으려면 명칭템플릿에 {라인}, 표기는 구매라인 시트.
// 조건표에서 없앤 유형코드 → 대신 쓸 코드(사이트별). 조건표 교체 때 ERP 등록 전(ERP상태 빈값/실패, 취소 아님) 구매 행만
// 코드를 바꾸고(유형상태·제안근거 등은 그대로), 대기/등록중/완료 행은 그대로 둔다(applyPurchaseTypeTable_).
const PURCHASE_TYPE_CODE_REMAP = {
  '이천': { 'I-04': 'I-05', 'I-06': 'I-05' }
};
const PURCHASE_TYPE_SEED_ROWS = [
  ['이천', 'I-01', '유상 일반', 'Y', 'A/S자재', HX_PAID, HX_PAID_DETAIL, HX_DEPT, 'CS유상', '고객판매', HX_SAME, '[SCR] 이천 하이닉스 유상 {YYMMDD} 유상자재', 'N'],
  ['이천', 'I-02', '유상 세정', '', 'A/S자재', HX_PAID, HX_PAID_DETAIL, HX_DEPT, 'CS유상', '고객판매', HX_SAME, '[SCR] 이천 하이닉스 유상 {YYMMDD} 세정품목 발주', 'N'],
  ['이천', 'I-03', '유상 수리', '', 'A/S자재', HX_PAID, HX_PAID_DETAIL, HX_DEPT, 'CS유상', '고객판매', HX_SAME, '[SCR] 이천 하이닉스 유상 {YYMMDD} 수리품목 발주', 'N'],
  ['이천', 'I-05', '환경안전용품', '', '환경안전용품', HX_FREE, HX_ENV_DETAIL, HX_DEPT, '점검관리', '안전용품', HX_SAME, '[SCR] 이천 하이닉스 환경안전용품 {YYMMDD}', 'N'],
  ['이천', 'I-07', 'CS무상', '', 'A/S자재', HX_FREE, 'PART 보증기간 무상', HX_DEPT, 'CS귀책 무상', '설비 WTY OUT 고장 대응', HX_SAME, '[SCR] 이천 하이닉스 무상 {YYMMDD} {PART}', 'N'],
  ['청주', 'C-01', '유상 일반', 'Y', 'A/S자재', HX_PAID, HX_PAID_DETAIL, HX_DEPT, 'CS유상', '고객판매', HX_SAME, '[SCR]청주 하이닉스 유상 {YYMMDD} {PART}', 'N'],
  ['청주', 'C-02', '유상 수리', '', 'A/S자재', HX_PAID, HX_PAID_DETAIL, HX_DEPT, 'CS유상', '고객판매', HX_SAME, '[SCR]청주 하이닉스 유상 {YYMMDD} {PART} 수리', 'N'],
  ['청주', 'C-03', '유상 세정', '', 'A/S자재', HX_PAID, HX_PAID_DETAIL, HX_DEPT, 'CS유상', '고객판매', HX_SAME, '[SCR]청주 하이닉스 유상 {YYMMDD} {PART} 세정', 'N'],
  ['청주', 'C-04', '환경안전용품', '', '환경안전용품', HX_FREE, HX_ENV_DETAIL, HX_DEPT, '점검관리', '안전용품', HX_SAME, '[SCR]청주 하이닉스 환경안전용품 {YYMMDD}', 'N'],
  ['청주', 'C-05', 'CS무상 (W/I)', '', 'A/S자재', HX_FREE, 'REPAIR 무상자재', HX_DEPT, 'CS귀책 무상', '설비 WTY IN 고장 대응', HX_SAME, '[SCR]청주 하이닉스 무상 {YYMMDD} {PART}', 'N']
];

// 조건표 행을 { 열이름: 값 } 객체로 만든다(PURCHASE_TYPE_HEADERS의 모든 열 포함).
function buildPurchaseTypeSeedObjects_() {
  return PURCHASE_TYPE_SEED_ROWS.map(row => {
    const o = {};
    PURCHASE_TYPE_HEADERS.forEach(h => { o[h] = ''; });
    PURCHASE_TYPE_SEED_COLUMNS.forEach((h, i) => { o[h] = row[i]; });
    o['설비구분'] = PURCHASE_TYPE_DEFAULT_EQUIPMENT;
    o['사용'] = 'Y';
    o['등록단위'] = PURCHASE_TYPE_WEEKLY_CODES.indexOf(o['유형코드']) !== -1 ? '주간묶음' : '건별';
    o['입력항목'] = String(o['명칭템플릿']).indexOf('{PART}') !== -1 ? 'PART' : '';
    return o;
  });
}

// 구매유형 시트의 데이터 행을 조건표로 바꾼다. 기존 열(순서 포함)은 그대로 두고, 없는 열만 맨 오른쪽에 추가한다.
function writePurchaseTypeRows_(sheet) {
  const lastCol = sheet.getLastColumn();
  const heads = lastCol ? sheet.getRange(1, 1, 1, lastCol).getValues()[0].map(h => String(h || '').trim()) : [];
  while (heads.length && !heads[heads.length - 1]) heads.pop();
  PURCHASE_TYPE_HEADERS.forEach(h => { if (heads.indexOf(h) === -1) heads.push(h); });
  writeSheetHeader_(sheet, heads, []);
  if (sheet.getLastRow() >= 2) {
    sheet.getRange(2, 1, sheet.getLastRow() - 1, Math.max(sheet.getLastColumn(), heads.length)).clearContent();
  }
  const objs = buildPurchaseTypeSeedObjects_();
  const values = objs.map(o => heads.map(h => (o[h] === undefined ? '' : o[h])));
  sheet.getRange(2, 1, values.length, heads.length).setNumberFormat('@').setValues(values);
  return objs.length;
}

/**
 * 구매유형 시트를 만든다. 시트가 없으면 만들고, 데이터가 없을 때만 조건표를 넣는다.
 * 이미 데이터가 있으면 아무 것도 바꾸지 않는다. 유형제안규칙 시트도 없거나 비어 있으면 초기 규칙으로 만든다.
 * 편집기에서 한 번 실행하면 ERP 기능에 필요한 권한(외부 요청 등) 승인 창도 함께 뜬다.
 */
function setupPurchaseTypeSheet() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sheet = ss.getSheetByName(PURCHASE_TYPE_SHEET_NAME);
  if (!sheet) sheet = ss.insertSheet(PURCHASE_TYPE_SHEET_NAME);
  let msg;
  if (sheet.getLastRow() >= 2) {
    msg = '구매유형 시트에 이미 데이터가 있어 그대로 두었습니다.';
  } else {
    msg = '구매유형 시트 생성: ' + writePurchaseTypeRows_(sheet) + '개 유형 입력';
  }
  const ruleMsg = setupProposalRuleSheet_(false);
  clearPurchaseTypeCache_();
  clearProposalRuleCache_();
  Logger.log(msg + ' / ' + ruleMsg);
  return msg + '\n' + ruleMsg;
}

// 유형제안규칙 시트를 만든다. overwrite=false면 비어 있을 때만 초기 규칙을 넣는다.
function setupProposalRuleSheet_(overwrite) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sheet = ss.getSheetByName(PROPOSAL_RULE_SHEET_NAME);
  if (!sheet) sheet = ss.insertSheet(PROPOSAL_RULE_SHEET_NAME);
  if (!overwrite && sheet.getLastRow() >= 2) return '유형제안규칙 시트에 이미 데이터가 있어 그대로 두었습니다.';
  sheet.clear();
  writeSheetHeader_(sheet, PROPOSAL_RULE_HEADERS, []);
  sheet.getRange(2, 1, PROPOSAL_RULE_SEED_ROWS.length, PROPOSAL_RULE_HEADERS.length).setValues(PROPOSAL_RULE_SEED_ROWS);
  sheet.getRange(2, 2, PROPOSAL_RULE_SEED_ROWS.length, PROPOSAL_RULE_HEADERS.length - 1).setNumberFormat('@');
  clearProposalRuleCache_();
  return '유형제안규칙 시트: 초기 규칙 ' + PROPOSAL_RULE_SEED_ROWS.length + '개 입력';
}

// 같은 이름이 있으면 _2, _3...을 붙인 백업 시트 이름.
function uniqueSheetName_(ss, base) {
  if (!ss.getSheetByName(base)) return base;
  for (let i = 2; ; i++) {
    if (!ss.getSheetByName(base + '_' + i)) return base + '_' + i;
  }
}

/**
 * 구매유형 조건표 교체:
 *  1) 현재 구매유형 시트를 '구매유형_백업_YYYYMMDD'로 복사
 *  2) 데이터 행을 조건표(PURCHASE_TYPE_SEED_ROWS)로 모두 바꿈(기존 열 유지, 원인부서/기타요청사유/라인분리는 맨 오른쪽에 추가)
 *  3) 유형제안규칙 시트를 '유형제안규칙_백업_YYYYMMDD'로 복사한 뒤 초기 규칙(PROPOSAL_RULE_SEED_ROWS)으로 교체
 *  4) PURCHASE_TYPE_CODE_REMAP: ERP 등록 전 행의 없앤 코드를 대신 쓸 코드로 바꿈(이천 I-04·I-06 → I-05)
 *  5) 사이트별 구매발주및입고에서 ERP상태 빈값/실패이고 구매유형코드가 삭제된 코드인 행을 다시 제안(유형상태=제안)
 */
function applyPurchaseTypeTable_() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const lock = scriptLock_();
  lock.waitLock(60000);
  try {
    const lines = [];
    let sheet = ss.getSheetByName(PURCHASE_TYPE_SHEET_NAME);
    if (sheet) {
      const backupName = uniqueSheetName_(ss, PURCHASE_TYPE_SHEET_NAME + '_백업_' + Utilities.formatDate(new Date(), 'Asia/Seoul', 'yyyyMMdd'));
      sheet.copyTo(ss).setName(backupName);
      lines.push('백업: ' + backupName);
    } else {
      sheet = ss.insertSheet(PURCHASE_TYPE_SHEET_NAME);
    }
    lines.push('구매유형 시트 교체: ' + writePurchaseTypeRows_(sheet) + '개 유형');
    // 유형제안규칙도 조건표와 짝이 맞아야 하므로(유형코드가 바뀜) 백업 후 초기 규칙으로 바꾼다.
    const ruleSheet = ss.getSheetByName(PROPOSAL_RULE_SHEET_NAME);
    if (ruleSheet && ruleSheet.getLastRow() >= 2) {
      const ruleBackup = uniqueSheetName_(ss, PROPOSAL_RULE_SHEET_NAME + '_백업_' + Utilities.formatDate(new Date(), 'Asia/Seoul', 'yyyyMMdd'));
      ruleSheet.copyTo(ss).setName(ruleBackup);
      lines.push('백업: ' + ruleBackup);
    }
    lines.push(setupProposalRuleSheet_(true));
    SpreadsheetApp.flush();
    clearPurchaseTypeCache_();
    clearProposalRuleCache_();
    SITES.forEach(site => {
      if (!ss.getSheetByName(poInSheetName_(site))) return;
      const remap = remapPurchaseTypeCodes_(site);
      if (remap) lines.push(site + ': ' + remap);
      lines.push(site + ': 삭제된 유형 행 다시 제안 ' + reproposeRows_(site, 'deleted') + '건');
    });
    SpreadsheetApp.flush();
    const msg = lines.join('\n');
    Logger.log(msg);
    return msg;
  } finally {
    lock.releaseLock();
  }
}

// 사이트 구매발주및입고에서 PURCHASE_TYPE_CODE_REMAP 코드를 바꾼다. ERP 등록 전(ERP상태 빈값/실패, 취소 아님) 행만
// 바꾸고, 등록된(대기/등록중/완료) 행은 그대로 두고 건수만 알린다. 바꿀 표가 없는 사이트는 ''. 호출부에서 락을 잡는다.
function remapPurchaseTypeCodes_(site) {
  const map = PURCHASE_TYPE_CODE_REMAP[site];
  if (!map || !Object.keys(map).length) return '';
  const sheet = sheet_(poInSheetName_(site));
  const heads = headers_(sheet);
  if (heads.indexOf('구매유형코드') === -1) return '구매유형코드 열 없음(코드 바꾸기 건너뜀)';
  const updates = {};
  const changed = {};
  const kept = {};
  readAll_(sheet).forEach(r => {
    const code = String(r['구매유형코드'] || '').trim();
    if (!Object.prototype.hasOwnProperty.call(map, code)) return;
    const st = erpStatusOf_(r);
    if ((st !== '' && st !== ERP_STATUS.FAILED) || isCancelledRow_(r)) {
      kept[code] = (kept[code] || 0) + 1;
      return;
    }
    updates[r._row] = { '구매유형코드': map[code] };
    changed[code] = (changed[code] || 0) + 1;
  });
  writeErpUpdates_(sheet, heads, updates);
  const fmt = o => Object.keys(o).map(k => k + ' ' + o[k] + '건').join(', ') || '없음';
  return '유형코드 바꿈(' + Object.keys(map).map(k => k + '→' + map[k]).join(', ') + ') ' + Object.keys(updates).length +
    '건 [' + fmt(changed) + '] / 등록·취소 건 그대로 [' + fmt(kept) + ']';
}

function setupPurchaseTypeSheetFromMenu() {
  SpreadsheetApp.getUi().alert(setupPurchaseTypeSheet());
}

// "자재관리 > 구매유형 조건표 교체(백업 후)" 메뉴: 시트에서 직접 고친 내용은 백업 시트에만 남으므로 확인을 받는다.
function applyPurchaseTypeTableFromMenu() {
  const ui = SpreadsheetApp.getUi();
  const answer = ui.alert('구매유형 조건표 교체',
    '현재 구매유형 시트를 백업한 뒤 코드에 들어 있는 조건표(' + PURCHASE_TYPE_SEED_ROWS.length +
    '개 유형)로 바꿉니다. 유형제안규칙 시트도 백업 후 코드의 초기 규칙으로 바뀝니다. 조건표에 없는 유형은 삭제되고, 그 유형이 지정된 미등록 구매 행은 다시 제안됩니다. 계속할까요?',
    ui.ButtonSet.YES_NO);
  if (answer !== ui.Button.YES) return;
  ui.alert(applyPurchaseTypeTable_());
}

// "자재관리 > 유형 제안 진단" 메뉴: "이천 6907-901-240" 또는 "청주 1234"(행 번호)처럼 입력하면
// 그 행에 유형제안규칙을 우선순위대로 적용한 과정을 보여 준다(시트는 바꾸지 않음, 실행 로그에도 남음).
function diagnoseTypeProposalFromMenu() {
  const ui = SpreadsheetApp.getUi();
  const res = ui.prompt('유형 제안 진단', '사이트와 자재코드(또는 시트 행 번호)를 띄어서 입력하세요.\n예: 이천 6907-901-240', ui.ButtonSet.OK_CANCEL);
  if (res.getSelectedButton() !== ui.Button.OK) return;
  const parts = res.getResponseText().trim().split(/\s+/);
  try {
    ui.alert(diagnoseTypeProposal_(parts[0], parts.slice(1).join('')));
  } catch (e) {
    ui.alert('진단 실패: ' + (e && e.message || e));
  }
}

// "자재관리 > 구매경로 열 채우기" 메뉴(1회 실행용, Erp.gs fillPurchaseRouteColumn_). 다시 실행해도 안전.
function fillPurchaseRouteColumnFromMenu() {
  const msg = fillPurchaseRouteColumn_();
  try { SpreadsheetApp.getUi().alert(msg); } catch (e) { /* 편집기 실행 */ }
  return msg;
}

// "자재관리 > 세부사이트 · 구매경로 테스트" 메뉴 / 편집기 실행(시트는 바꾸지 않음).
function testSubSiteSafetySupply() {
  const msg = testSubSiteSafetySupply_();
  Logger.log(msg);
  try { SpreadsheetApp.getUi().alert(msg); } catch (e) { /* 편집기 실행 */ }
  return msg;
}

// "자재관리 > 특이사항 단어 규칙 정리(백업 후)" 메뉴.
function applyNoteWordRulesFromMenu() {
  const msg = applyNoteWordRules_();
  try { SpreadsheetApp.getUi().alert(msg); } catch (e) { /* 편집기 실행 */ }
  return msg;
}

// "자재관리 > ERP 등록중 → 대기 되돌리기" 메뉴: 배치ID(앞부분) 또는 사이트명을 입력받는다.
function resetErpRunningFromMenu() {
  const ui = SpreadsheetApp.getUi();
  const res = ui.prompt('ERP 등록중 → 대기 되돌리기',
    '배치ID(앞부분만 써도 됨) 또는 사이트명을 입력하세요.\n예: B20261116-112814-IC  또는  이천', ui.ButtonSet.OK_CANCEL);
  if (res.getSelectedButton() !== ui.Button.OK) return;
  try {
    ui.alert(resetErpRunningToWaiting_(res.getResponseText()));
  } catch (e) {
    ui.alert('실패: ' + (e && e.message || e));
  }
}

function setupProposalRuleSheetFromMenu() {
  SpreadsheetApp.getUi().alert(setupProposalRuleSheet_(false));
}

function refreshPurchaseTypeCacheFromMenu() {
  clearPurchaseTypeCache_();
  clearProposalRuleCache_();
  clearOutConfigCache_();
  clearPurchaseLineCache_();
  const types = loadPurchaseTypes_();
  const rules = loadProposalRules_();
  const outConds = loadOutConditions_();
  const outLines = loadOutLines_();
  const purchaseLines = loadPurchaseLines_();
  const incomplete = types.filter(t => t.incomplete);
  SpreadsheetApp.getUi().alert('구매유형 ' + types.length + '개, 유형제안규칙 ' + rules.length + '개, 출고조건 ' + outConds.length +
    '개, 출고라인 ' + outLines.length +
    '개, 구매라인 ' + purchaseLines.length + '개를 다시 읽었습니다.' +
    (incomplete.length ? '\n\n조건 미완성: ' + incomplete.map(t => t.code + '(' + t.missing.join(', ') + ')').join(', ') : ''));
}

/**
 * "자재관리 > 장기보관 표시 새로고침" 메뉴.
 * 사이트별 구매발주및입고 시트 전체를 현재 [사이트]_장기보관자재 시트와 대조해 자재코드/라인 셀의
 * 빨간색 표시(LONG_TERM_MARK_COLOR)를 다시 맞춘다. 목록에서 빠졌거나 라인이 달라진 셀은 그 색일 때만
 * 배경을 지우고, 다른 색 서식은 건드리지 않는다. 장기보관자재 시트가 없거나 ERP CODE/사이트 열을
 * 못 찾은 사이트는 칠하지도 지우지도 않고 알림으로 알려준다.
 */
function refreshLongTermMarksFromMenu() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const lines = [];
  // 구매요청 저장(행 추가)과 겹치지 않도록 같은 스크립트 락을 잡는다.
  const lock = scriptLock_();
  lock.waitLock(60000);
  try {
    SITES.forEach(site => {
      const poSheet = ss.getSheetByName(poInSheetName_(site));
      if (!poSheet) { lines.push(site + ': 구매발주및입고 시트 없음 (건너뜀)'); return; }
      const result = markLongTermRows_(site, poSheet, 2, poSheet.getLastRow());
      if (result.error) lines.push(site + ': ' + result.error + ' (표시 변경 안 함)');
      else lines.push(site + ': 칠함 ' + result.painted + '칸, 해제 ' + result.cleared + '칸');
    });
    SpreadsheetApp.flush();
  } finally {
    lock.releaseLock();
  }
  SpreadsheetApp.getUi().alert('장기보관 표시 새로고침 결과\n\n' + lines.join('\n'));
}

/**
 * "자재관리 > 자재 동기화" 메뉴가 호출하는 함수.
 * 사이트(이천/청주/용인)별 구매발주및입고 시트를 전체 스캔해서 각 행의 자재코드가
 * Items 시트 / 그 사이트의 사용자재 시트에 없으면 자동으로 한 줄씩 추가한다(있으면 건너뜀 -
 * 기존 값은 절대 덮어쓰지 않는다). 구매발주및입고 시트에는 단위 컬럼이 없으므로 Unit은
 * 항상 기본값 'EA'로 채워진다.
 */
function syncMaterials_() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const itemsSheet = ss.getSheetByName('Items');
  if (!itemsSheet) throw new Error('Items 시트를 찾을 수 없습니다. Setup.gs의 setupSpreadsheet()를 먼저 실행하세요.');

  const existingItemIds = new Set(
    readAll_(itemsSheet).map(r => String(r['ItemID'] || '').trim()).filter(Boolean)
  );
  const today = Utilities.formatDate(new Date(), 'Asia/Seoul', 'yyyy-MM-dd');

  let itemsAdded = 0;
  let usedMaterialsAdded = 0;

  SITES.forEach(site => {
    const poSheet = ss.getSheetByName(site + '_구매발주및입고');
    if (!poSheet) return;

    const usedSheet = ss.getSheetByName(site + '_사용자재');
    const existingUsedCodes = usedSheet
      ? new Set(readAll_(usedSheet).map(r => String(r['자재코드'] || '').trim()).filter(Boolean))
      : null;

    readAll_(poSheet).forEach(r => {
      const itemId = String(r['자재코드'] || '').trim();
      if (!itemId) return;
      const itemName = String(r['자재명'] || '').trim();
      const spec = String(r['규격'] || '').trim();
      const unit = String(r['단위'] || '').trim() || 'EA';

      if (!existingItemIds.has(itemId)) {
        itemsSheet.appendRow([itemId, itemName, spec, unit, '', today, '★신규']);
        existingItemIds.add(itemId);
        itemsAdded++;
      }

      if (usedSheet && !existingUsedCodes.has(itemId)) {
        usedSheet.appendRow([itemId, '', itemName, spec, '', '동기화추가', '']);
        existingUsedCodes.add(itemId);
        usedMaterialsAdded++;
      }
    });
  });

  const message = '동기화 완료: Items ' + itemsAdded + '개 추가, 사용자재 ' + usedMaterialsAdded + '개 추가';
  Logger.log(message);

  // 위 구매발주및입고 → 사용자재/Items 동기화가 끝난 뒤 사용자재 → Items 경로를 이어서 실행한다.
  const usedResult = syncUsedMaterialsToItems_(ss, itemsSheet);
  Logger.log(usedResult.logText);
  clearMaterialCaches_();
  SpreadsheetApp.getUi().alert(message + '\n\n' + usedResult.summary);
}

// 팝업에 자재코드를 나열할 때 사이트별 최대 개수 (넘치면 "외 N건"으로 줄이고, 전체 목록은 로그에 남긴다)
const USED_SYNC_POPUP_CODE_MAX = 30;

/**
 * 사이트별 사용자재 시트를 읽어 Items에 없는 자재코드를 Items에 한 줄씩 추가한다.
 * 비교는 normalizeMaterialCode_(공백 제거 + 대문자) 기준이고, Items에 이미 있는 코드는 건드리지 않는다.
 * 여러 사이트에 같은 코드가 있으면 SITES 순서상 처음 나온 행의 값으로 1행만 추가하고,
 * 다른 사이트의 품명/규격이 다르면 결과에 어느 값을 썼는지 표시한다.
 * 열 매핑: 자재코드 → ItemID, 품명 → ItemName, 규격 → Spec. 사용자재에 없는 Unit/Category는 비워 두고,
 * CreatedAt/신규여부는 기존 동기화와 같게 오늘 날짜/'★신규'를 넣는다.
 * 반환: { summary: 팝업용 문자열, logText: 로그용 전체 문자열 }
 */
function syncUsedMaterialsToItems_(ss, itemsSheet) {
  const existing = new Set(
    readAll_(itemsSheet).map(r => normalizeMaterialCode_(r['ItemID'])).filter(Boolean)
  );
  const today = Utilities.formatDate(new Date(), 'Asia/Seoul', 'yyyy-MM-dd');

  const picked = {};     // 정규화 코드 → { code, name, spec, site }
  const order = [];      // 추가할 정규화 코드 (처음 나온 순서)
  const conflicts = {};  // 정규화 코드 → ['이천: 품명/규격', ...]
  const perSite = {};    // 사이트 → { added: [코드], skippedBlank: n, missing: bool }

  SITES.forEach(site => {
    const stat = { added: [], skippedBlank: 0, missing: false };
    perSite[site] = stat;
    const usedSheet = ss.getSheetByName(usedMaterialsSheetName_(site));
    if (!usedSheet) { stat.missing = true; return; }

    readAll_(usedSheet).forEach(r => {
      const code = String(r['자재코드'] || '').trim();
      if (!normalizeMaterialCode_(code)) { stat.skippedBlank++; return; }
      if (isSetItemName_(r['품명'])) return; // 세트 줄(F코드)은 재고·QR 대상이 아니라 Items에 넣지 않는다
      const key = normalizeMaterialCode_(code);
      if (existing.has(key)) return;

      const name = String(r['품명'] || '').trim();
      const spec = String(r['규격'] || '').trim();
      const first = picked[key];
      if (!first) {
        picked[key] = { code, name, spec, site };
        order.push(key);
        stat.added.push(code);
      } else if (first.name !== name || first.spec !== spec) {
        (conflicts[key] = conflicts[key] || []).push(site + ': ' + (name || '(빈칸)') + ' / ' + (spec || '(빈칸)'));
      }
    });
  });

  if (order.length) {
    const heads = headers_(itemsSheet);
    const rows = order.map(key => {
      const p = picked[key];
      const obj = { ItemID: p.code, ItemName: p.name, Spec: p.spec, CreatedAt: today, '신규여부': '★신규' };
      return heads.map(h => (obj[h] !== undefined ? obj[h] : ''));
    });
    itemsSheet.getRange(itemsSheet.getLastRow() + 1, 1, rows.length, heads.length).setValues(rows);
  }

  const listCodes = (codes, max) => codes.length <= max
    ? codes.join(', ')
    : codes.slice(0, max).join(', ') + ' 외 ' + (codes.length - max) + '건';

  const build = max => {
    const lines = ['사용자재 → Items 추가 ' + order.length + '건(사이트별)'];
    SITES.forEach(site => {
      const s = perSite[site];
      if (s.missing) { lines.push('- ' + site + ': 사용자재 시트 없음 (건너뜀)'); return; }
      lines.push('- ' + site + ': ' + s.added.length + '건' +
        (s.skippedBlank ? ' (자재코드 빈칸 ' + s.skippedBlank + '행 건너뜀)' : ''));
      if (s.added.length) lines.push('    ' + listCodes(s.added, max));
    });
    const conflictKeys = order.filter(k => conflicts[k]);
    if (conflictKeys.length) {
      lines.push('', '사이트마다 품명/규격이 다른 자재 ' + conflictKeys.length + '건 (Items에는 앞 사이트 값 사용):');
      conflictKeys.slice(0, max).forEach(k => {
        const p = picked[k];
        lines.push('- ' + p.code + ' → ' + p.site + ' 값 사용: ' + (p.name || '(빈칸)') + ' / ' + (p.spec || '(빈칸)') +
          ' | 다른 값: ' + conflicts[k].join(', '));
      });
      if (conflictKeys.length > max) lines.push('  외 ' + (conflictKeys.length - max) + '건 (전체는 실행 로그 참고)');
    }
    return lines.join('\n');
  };

  return { summary: build(USED_SYNC_POPUP_CODE_MAX), logText: build(Infinity) };
}
