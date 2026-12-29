/**
 * Erp.gs — 구매유형 지정 · 청구서/긴급 등록 · ERP 자동등록 PC용 API
 *
 * 흐름
 *  1) 구매요청이 들어오면(submitPurchase_) '유형제안규칙' 시트의 규칙을 우선순위대로 검사해 처음 맞는 유형을
 *     구매발주및입고 시트 맨 오른쪽 신규 열의 구매유형코드에 넣고 유형상태=제안, 제안근거를 남긴다.
 *     안전용품구매인데 사용설비로 유형을 못 정하면 구매유형코드 빈값 + 유형상태=확인필요(등록 불가).
 *  2) 관리자/자재관리자(Users 시트 '사이트' 열로 담당 사이트 지정)가 PWA "청구서 관리" 화면에서 구매대기(구매필요 확정) 건을 골라
 *     유형 저장 / 청구서 등록 / 긴급 등록을 누른다(erpUpdateRequests_). 등록 버튼은 ERP상태=대기로만 바꾼다.
 *  3) 사이트별 사무실 PC의 등록 프로그램이 GET ?action=pending 으로 대기 건을 배치 단위로 가져가고
 *     (ERP상태=등록중), ERP 등록 후 POST action=result 로 완료/실패를 돌려준다.
 *  4) PC는 POST action=heartbeat 로 살아 있음을 알린다(스크립트 속성에만 저장, 시트 쓰기 없음).
 *
 * ERP 등록은 관리자가 버튼을 눌렀을 때만 진행된다. 시간 기반 트리거는 만들지 않는다.
 *
 * 스크립트 속성
 *  - ERP_BOT_TOKEN            : PC 프로그램 인증 토큰 (필수, 비어 있으면 모든 PC 요청 거부)
 *  - ERP_ALERT_EMAIL          : 실패/로그인필요 알림 메일 기본 수신자
 *  - ERP_ALERT_EMAIL_<사이트> : 사이트별 수신자 (예: ERP_ALERT_EMAIL_이천). 없으면 ERP_ALERT_EMAIL
 *  - ERP_BOT_LAST_<사이트>    : heartbeat가 자동 기록 (직접 설정하지 않음)
 */

const PURCHASE_TYPE_SHEET_NAME = '구매유형';
// 1~14열은 요청 명세의 열 구성 그대로, 15열 '확인필요'는 조건표 초안의 확인 메모를 보존하기 위한 참고 열이다.
// 16~18열은 조건표 교체(2026-11) 때 맨 오른쪽에 추가한 열. 시트에서는 열 이름으로 찾으므로 순서가 달라도 된다.
//  - 라인분리=Y   : 같은 버튼 클릭이라도 라인이 다르면 배치를 나눈다(명칭의 {라인}이 하나만 들어가게).
//  - 원인부서      : ERP 원인부서 칸 값.
//  - 기타요청사유  : ERP 기타요청사유 칸 문구. {명칭과 동일}이면 만들어진 명칭을 그대로 쓴다.
const PURCHASE_TYPE_HEADERS = [
  '사이트', '유형코드', '구매유형', '용도', '유무상', '유무상상세', '사유1', '사유2', '설비구분',
  '명칭템플릿', '입력항목', '등록단위', '기본값', '사용', '확인필요', '라인분리', '원인부서', '기타요청사유'
];
// 이 중 하나라도 비어 있거나 '확인필요'로 적혀 있으면 조건 미완성 유형으로 보고 등록을 막는다.
const PURCHASE_TYPE_REQUIRED_FIELDS = ['용도', '유무상', '유무상상세', '사유1', '사유2', '명칭템플릿'];
const PURCHASE_TYPE_PLACEHOLDER = '확인필요';
const PURCHASE_TYPE_CACHE_KEY = 'purchaseTypes:v2';
const PURCHASE_TYPE_CACHE_SEC = 600;
const PURCHASE_TYPE_DEFAULT_EQUIPMENT = 'SCRUBBER';
// 기타요청사유 템플릿에서 "만들어진 명칭 그대로"를 뜻하는 변수.
const ERP_REASON_SAME_AS_TITLE = '명칭과 동일';
// 긴급 등록 배치는 기타요청사유 끝에 이 문구를 붙인다(명칭은 그대로).
const ERP_URGENT_REASON_SUFFIX = ' 긴급요망';
// TODO(인터뷰): 하이닉스 긴급 건 명칭 표기([긴급] 접두어를 명칭에 붙이는지) 확인 후 반영. 지금은 기타요청사유 끝 '긴급요망'만 붙인다.
// 결재라인: 이천·청주는 결재창에 팀장이 기본 결재자로 들어가 있어 PC 프로그램은 불러오기 없이 바로 상신한다
// (erp_auto approval_lines 기본값 "기본"; 결재라인을 지정할 때만 config.json approval_lines에 이름을 넣는다).

// 구매유형 자동 제안 규칙 시트. 시트를 고치면 코드 수정 없이 반영된다(10분 캐시, 편집 시 onEdit가 캐시 삭제).
const PROPOSAL_RULE_SHEET_NAME = '유형제안규칙';
const PROPOSAL_RULE_HEADERS = ['우선순위', '사이트', '조건종류', '조건값', '유형코드', '사용', '설명'];
const PROPOSAL_RULE_CACHE_KEY = 'proposalRules:v2';
const PROPOSAL_RULE_ALL_SITES = '전체';
const RULE_KIND = {
  ROUTE: '구매경로',
  SAFETY_EQUIPMENT: '안전용품 사용설비',
  NOTE_WORD: '특이사항 단어',
  NAME_CONTAINS: '자재명 포함',
  LAST_CONFIRMED: '이전 확정',
  DEFAULT: '기본값'
};
// 특이사항 단어 규칙. 한글은 띄어쓰기 무시 포함, 영문(WI/WO)은 단어 단위.
// 더 구체적인 단어(예: '영업무상', 우선순위 30)가 일반 단어('무상', 35)보다 먼저 검사되어야 한다.
// "자재관리 > 특이사항 단어 규칙 정리" 메뉴가 시트를 이 목록으로 바꾼다.
// 행 형식: [우선순위, 사이트, '특이사항 단어', 단어, 유형코드, 'Y', 설명]
// 하이닉스(4단계): 특이사항 '무상' → 이천 I-07 CS무상 / 청주 C-05 CS무상(W/I).
//  - 우선순위 20: [세정]/[수리] 화면 요청(구매경로 규칙, 10)이 먼저다 — 세정·수리 유형은 그대로 유지.
//  - 키파운드리는 규칙이 아니라 구매요청 저장 시 구매후출고로 표시하는 것이라(Code.gs submitPurchase_) 충돌하지 않는다
//    (키파운드리 + 무상이면 무상 유형으로 제안: 출고도 비고 '무상'으로 무상 출고되므로 구매·출고 유무상이 같아진다).
//  - 사용설비가 환경안전용품·소모품인 자재는 이 규칙을 적용하지 않고 환경안전 취합 유형(ENV_COLLECT_TYPE_CODES)을 따른다
//    (proposeTypeForRow_).
const NOTE_WORD_RULE_ROWS = [
  [20, '이천', '특이사항 단어', '무상', 'I-07', 'Y', '특이사항 무상 → CS무상'],
  [20, '청주', '특이사항 단어', '무상', 'C-05', 'Y', '특이사항 무상 → CS무상(W/I)']
];
// 초기 규칙. 열 순서는 PROPOSAL_RULE_HEADERS와 같다. 시트가 비어 있으면 setupPurchaseTypeSheet가,
// 이미 있으면 "구매유형 조건표 교체(백업 후)" 메뉴가 이 규칙으로 바꾼다.
//  - 구매 메뉴 [세정]/[수리] 화면(구매경로 세정/수리) → 유상 세정 / 유상 수리
//  - [안전용품구매](구매경로 안전용품) → 환경안전용품
//  - 그 외(일반 구매·출고보충) → 같은 자재의 이전 확정 유형, 없으면 기본값(유상 일반)
// KEY-FOUNDRY 건은 별도 유형 없이 일반 구매 유형(청주 C-01 유상 일반)으로 제안한다(구매경로만 구매후출고로 바뀜).
const PROPOSAL_RULE_SEED_ROWS = [
  ...NOTE_WORD_RULE_ROWS,
  [10, '이천', '구매경로', '세정', 'I-02', 'Y', '[세정] 화면 요청 → 유상 세정'],
  [10, '이천', '구매경로', '수리', 'I-03', 'Y', '[수리] 화면 요청 → 유상 수리'],
  [10, '이천', '구매경로', '안전용품', 'I-05', 'Y', '[안전용품구매] 요청 → 환경안전용품'],
  [10, '청주', '구매경로', '세정', 'C-03', 'Y', '[세정] 화면 요청 → 유상 세정'],
  [10, '청주', '구매경로', '수리', 'C-02', 'Y', '[수리] 화면 요청 → 유상 수리'],
  [10, '청주', '구매경로', '안전용품', 'C-04', 'Y', '[안전용품구매] 요청 → 환경안전용품'],
  [90, '전체', '이전 확정', '', '', 'Y', '같은 사이트·자재코드의 마지막 확정 유형'],
  [99, '전체', '기본값', '', '', 'Y', '구매유형 시트의 기본값=Y 유형(유상 일반)']
];

// 구매발주및입고 시트 맨 오른쪽에 추가하는 열(기존 열 위치 불변 — sheet_()의 ensureColumns_가 끝에 덧붙인다).
// '제안근거'는 조건표 교체(2026-11) 때 추가한 열(자동 제안이 어느 규칙으로 정해졌는지).
const ERP_COLUMNS = [
  '구매유형코드', '유형상태', '긴급', '명칭변수', 'ERP상태', 'ERP명칭', 'ERP처리일시', 'ERP메시지', '배치ID', '처리자', '제안근거',
  '구매경로' // = PURCHASE_ROUTE_COLUMN(Code.gs). 파일 로드 순서에 기대지 않도록 글자로 적는다.
];
const ERP_STATUS = { WAITING: '대기', RUNNING: '등록중', DONE: '완료', FAILED: '실패' };
// 구매요청번호 열(시트 1열, 기존 열). ERP 완료 결과의 erp_number(PC가 ERP 목록에서 읽은 번호)를 기록한다.
const PURCHASE_REQ_NO_COLUMN = '구매요청번호';
// 화면에서 직접 입력할 때 허용하는 형식(예: PR26-1113-0041).
const PURCHASE_REQ_NO_PATTERN = /^PR\d{2}-\d{4}-\d{4}$/;
const PURCHASE_REQ_NO_CHECK_MESSAGE = '구매요청번호 확인 필요';
// 필요일자가 빈 행의 배치 엑셀 기본값: 오늘(배치 생성일, Asia/Seoul) + N일, 휴일이면 그다음 첫 평일.
const ERP_DUE_DAYS_NORMAL = 14;
const ERP_DUE_DAYS_URGENT = 1;
// 대한민국 공휴일(대체공휴일 포함) 공개 캘린더. 연도별 결과를 스크립트 속성에 하루 동안 보관한다.
const KR_HOLIDAY_CALENDAR_ID = 'ko.south_korea#holiday@group.v.calendar.google.com';
const KR_HOLIDAY_PROP_PREFIX = 'KR_HOLIDAYS_';
const KR_HOLIDAY_REFRESH_MS = 24 * 60 * 60 * 1000;
// 회사 휴무일 시트(열: 날짜 | 설명). 창립기념일, 하계휴가 등.
const HOLIDAY_SHEET_NAME = '휴일';
const HOLIDAY_SHEET_HEADERS = ['날짜', '설명'];
const ERP_HOLIDAY_FAIL_MESSAGE = '공휴일 캘린더 확인 실패';
// 이 상태의 행은 유형·명칭변수·요청수량을 바꿀 수 없다(실패 행은 수정 후 재처리 가능).
const ERP_LOCKED_STATUSES = [ERP_STATUS.WAITING, ERP_STATUS.RUNNING, ERP_STATUS.DONE];
// 확인필요: 안전용품구매인데 사용설비로 유형을 정하지 못한 행. 자재관리자가 유형을 고르기 전까지 등록 불가.
const TYPE_STATE = { PROPOSED: '제안', CONFIRMED: '확정', NEEDS_CHECK: '확인필요' };
// 사용자가 행의 유형을 직접 바꿨을 때 남기는 제안근거.
const TYPE_REASON_MANUAL = '직접 지정';
// 명칭템플릿 변수 중 입력칸 없이 자동으로 채우는 것({라인} = {SITE}, {NN} = ISO 주차, {YYMMDD} = 등록일 6자리).
const ERP_AUTO_VARS = ['SITE', '라인', 'MM', 'N', 'NN', 'YYMMDD'];
// 등록중인데 이 시간 동안 결과가 없으면 대기로 되돌린다(PC 중단 대비).
const ERP_STALE_MS = 20 * 60 * 1000;
// 구매 pending 한 번에 내려주는 최대 배치 수(PC v25는 빈 응답이 올 때까지 반복해서 받는다).
const ERP_PENDING_MAX_BATCHES = 8;
// heartbeat가 이 시간 이상 끊기면 PWA에서 빨간색/경고로 표시한다.
const ERP_BOT_OFFLINE_MS = 10 * 60 * 1000;
// 로그인필요 알림 메일은 같은 상태가 반복되면 이 간격에 1회까지만 보낸다.
const ERP_ALERT_INTERVAL_MS = 60 * 60 * 1000;
// pending 빠른 경로용 캐시 플래그 수명(CacheService 최대값). 사라지면 시트를 한 번 읽어 다시 계산한다.
const ERP_FLAG_TTL_SEC = 21600;
// 청구서 관리 화면 "진행·완료" 탭에 보여 줄 완료 건 기간.
const ERP_DONE_VIEW_DAYS = 7;
const ERP_URGENT_NOTE_KEYWORD = '긴급';
// 청구서 관리 권한: 관리자(전체 사이트) / 자재관리자(Users 시트 '사이트' 열의 사이트만, '전체'면 전체).
const ERP_ADMIN_ROLE = '관리자';
const ERP_SITE_MANAGER_ROLE = '자재관리자';
const ERP_SITE_ALL = '전체';
// 관리자(전체 담당)가 고를 수 있는 사이트.
// (Code.gs SITES와 같게. 파일 로드 순서에 기대지 않도록 글자로 적는다.)
const ERP_SITES = ['이천', '청주', '용인'];

// ------------------------- 구매유형 조건표 -------------------------

function isPurchaseTypeBlank_(v) {
  const s = String(v == null ? '' : v).trim();
  return !s || s.indexOf(PURCHASE_TYPE_PLACEHOLDER) !== -1;
}

function templateVars_(template) {
  const out = [];
  String(template || '').replace(/\{([^}]+)\}/g, (m, v) => {
    const name = v.trim();
    if (name && out.indexOf(name) === -1) out.push(name);
    return m;
  });
  return out;
}

// 입력칸으로 보여 줄 변수 목록. 입력항목 열의 순서를 따르되(괄호 설명 제거), 명칭템플릿에 실제로 있는
// 변수만 쓰고 {SITE}/{MM}/{N}은 자동이라 뺀다. 입력항목에 빠진 템플릿 변수도 뒤에 덧붙인다.
function typeInputVars_(t) {
  const tplVars = templateVars_(t['명칭템플릿']).filter(v => ERP_AUTO_VARS.indexOf(v) === -1);
  const vars = [];
  String(t['입력항목'] || '').split(/[,，]/).forEach(tok => {
    const name = tok.replace(/\(.*?\)/g, '').trim();
    if (tplVars.indexOf(name) !== -1 && vars.indexOf(name) === -1) vars.push(name);
  });
  tplVars.forEach(v => { if (vars.indexOf(v) === -1) vars.push(v); });
  return vars;
}

// 구매유형 시트 전체를 읽어 유형 객체 배열로 돌려준다(10분 캐시). 시트가 없으면 빈 배열.
// 시트를 편집하면 onEdit(Setup.gs)가 캐시를 지워 바로 반영된다.
function loadPurchaseTypes_() {
  const cache = CacheService.getScriptCache();
  const cached = cache.get(PURCHASE_TYPE_CACHE_KEY);
  if (cached) {
    try { return JSON.parse(cached); } catch (e) { /* 다시 읽는다 */ }
  }
  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(PURCHASE_TYPE_SHEET_NAME);
  let types = [];
  if (sheet && sheet.getLastRow() >= 2) {
    const heads = headers_(sheet).map(h => String(h || '').trim());
    const values = sheet.getRange(2, 1, sheet.getLastRow() - 1, heads.length).getValues();
    types = values
      .map(row => {
        const t = {};
        PURCHASE_TYPE_HEADERS.forEach(h => {
          const i = heads.indexOf(h);
          t[h] = i === -1 ? '' : String(row[i] == null ? '' : row[i]).trim();
        });
        return t;
      })
      .filter(t => t['사이트'] && t['유형코드'])
      .map(t => ({
        site: t['사이트'],
        code: t['유형코드'],
        name: t['구매유형'],
        fields: {
          '설비구분': t['설비구분'] || PURCHASE_TYPE_DEFAULT_EQUIPMENT,
          '용도': t['용도'],
          '유무상': t['유무상'],
          '유무상상세': t['유무상상세'],
          '사유1': t['사유1'],
          '사유2': t['사유2'],
          '원인부서': t['원인부서']
        },
        template: t['명칭템플릿'],
        reasonTemplate: t['기타요청사유'],
        lineSplit: t['라인분리'].toUpperCase() === 'Y',
        inputVars: typeInputVars_(t),
        weekly: String(t['등록단위']).replace(/\s/g, '').indexOf('묶음') !== -1,
        unit: t['등록단위'],
        isDefault: t['기본값'].toUpperCase() === 'Y',
        enabled: t['사용'].toUpperCase() !== 'N',
        incomplete: PURCHASE_TYPE_REQUIRED_FIELDS.some(h => isPurchaseTypeBlank_(t[h])),
        missing: PURCHASE_TYPE_REQUIRED_FIELDS.filter(h => isPurchaseTypeBlank_(t[h]))
      }));
  }
  try {
    cache.put(PURCHASE_TYPE_CACHE_KEY, JSON.stringify(types), PURCHASE_TYPE_CACHE_SEC);
  } catch (e) {
    Logger.log('구매유형 캐시 저장 실패: ' + (e && e.message || e));
  }
  return types;
}

function clearPurchaseTypeCache_() {
  CacheService.getScriptCache().remove(PURCHASE_TYPE_CACHE_KEY);
}

function purchaseTypesForSite_(site) {
  return loadPurchaseTypes_().filter(t => t.site === site);
}

function findPurchaseType_(site, code) {
  const c = String(code || '').trim();
  if (!c) return null;
  return purchaseTypesForSite_(site).find(t => t.code === c) || null;
}

function defaultPurchaseType_(site) {
  return purchaseTypesForSite_(site).find(t => t.isDefault && t.enabled) || null;
}

// ------------------------- 구매라인 시트 -------------------------
// 구매 청구서 명칭의 {라인}/{SITE}에 넣을 표기값과 라인별 요청자(PC가 ERP 요청자 칸에 넣음).
// 배치 묶음·라인 분리는 QR 라인값 그대로이고, 표기·요청자만 이 시트로 바꾼다. 행이 없는 사이트/라인은
// 표기 = QR 라인값 그대로, 요청자 = 빈칸. QR라인값 비교는 띄어쓰기·대소문자 무시(normalizeLine_).
// 시트가 없으면 처음 읽을 때 아래 초기값으로 만든다(10분 캐시, 편집·캐시 새로고침 메뉴로 바로 반영).
const PURCHASE_LINE_SHEET_NAME = '구매라인';
const PURCHASE_LINE_HEADERS = ['사이트', 'QR라인값', '청구서표기', '요청자'];
// 하이닉스: 이천·용인은 라인 구분이 없고, 청주(6단계 M11/M15)는 구매 청구서를 라인으로 나누지 않아 빈 표 유지.
// TODO(청주 구매 라인분리): 나눌 때 명칭 표기·요청자가 라인마다 다르면 여기(또는 구매라인 시트)에 청주 행을 넣는다.
const PURCHASE_LINE_SEED_ROWS = [];
const PURCHASE_LINE_CACHE_KEY = 'purchaseLines:v1';

function loadPurchaseLines_() {
  return loadOutConfigSheet_(PURCHASE_LINE_SHEET_NAME, PURCHASE_LINE_HEADERS, PURCHASE_LINE_SEED_ROWS, PURCHASE_LINE_CACHE_KEY)
    .map(o => ({
      site: o['사이트'],
      key: normalizeLine_(o['QR라인값']),
      label: o['청구서표기'],
      requester: o['요청자']
    }))
    .filter(l => l.key);
}

function clearPurchaseLineCache_() {
  CacheService.getScriptCache().remove(PURCHASE_LINE_CACHE_KEY);
}

// QR 라인값 하나 → { label, requester }. site가 없거나 표에 없으면 { label: 원래 값, requester: '' }.
function purchaseLineInfo_(site, line, list) {
  const raw = String(line == null ? '' : line).trim();
  const key = normalizeLine_(raw);
  if (!site || !key) return { label: raw, requester: '' };
  const hit = (list || loadPurchaseLines_()).find(l => l.site === site && l.key === key);
  if (!hit) return { label: raw, requester: '' };
  return { label: hit.label || raw, requester: hit.requester || '' };
}

// 묶음 행들의 라인 정보: lines(QR 라인값, 중복 제거·첫 등장 순), labels(청구서표기, 중복 제거),
// requester(모든 라인의 요청자가 한 사람으로 같을 때만, 아니면 '').
function batchLineInfo_(site, rows) {
  const lines = [];
  (rows || []).forEach(r => {
    const z = String(r['라인'] || '').trim();
    if (z && lines.indexOf(z) === -1) lines.push(z);
  });
  const list = site && lines.length ? loadPurchaseLines_() : [];
  const labels = [];
  const requesters = [];
  lines.forEach(z => {
    const info = purchaseLineInfo_(site, z, list);
    if (info.label && labels.indexOf(info.label) === -1) labels.push(info.label);
    requesters.push(info.requester);
  });
  const requester = requesters.length && requesters.every(n => n && n === requesters[0]) ? requesters[0] : '';
  return { lines, labels, requester };
}


// ------------------------- 명칭 생성 -------------------------

// 해당 월의 주차: 월요일 시작, 1일이 속한 주 = 1주차.
function weekOfMonth_(date) {
  const y = Number(Utilities.formatDate(date, 'Asia/Seoul', 'yyyy'));
  const m = Number(Utilities.formatDate(date, 'Asia/Seoul', 'M'));
  const d = Number(Utilities.formatDate(date, 'Asia/Seoul', 'd'));
  const firstDow = new Date(y, m - 1, 1).getDay(); // 스크립트 시간대 = Asia/Seoul
  const offset = (firstDow + 6) % 7; // 월요일=0
  return Math.floor((d - 1 + offset) / 7) + 1;
}

// ISO 8601 주차(월요일 시작, 그 해 첫 목요일이 있는 주 = 1주차). 등록일 기준 Asia/Seoul.
function isoWeek_(date) {
  const y = Number(Utilities.formatDate(date, 'Asia/Seoul', 'yyyy'));
  const m = Number(Utilities.formatDate(date, 'Asia/Seoul', 'M'));
  const d = Number(Utilities.formatDate(date, 'Asia/Seoul', 'd'));
  const t = new Date(Date.UTC(y, m - 1, d));
  t.setUTCDate(t.getUTCDate() + 3 - ((t.getUTCDay() + 6) % 7)); // 그 주의 목요일
  const yearStart = new Date(Date.UTC(t.getUTCFullYear(), 0, 1));
  return Math.floor((t - yearStart) / 86400000 / 7) + 1;
}

// 명칭/기타요청사유 템플릿에 넣을 값.
//  - {SITE}·{라인}: 묶음 행들의 라인 값을 구매라인 시트의 청구서표기로 바꿔 중복 제거 후 ', ' 연결
//                  (site가 없거나 표에 없는 라인은 라인 값 그대로. 예: 이천 M10 → 구매라인 시트의 청구서표기)
//  - {MM}: 등록일 월, {N}: 월 기준 주차, {NN}: ISO 주차 2자리, {YYMMDD}: 등록일 YYMMDD 6자리(예: 261216)
//  - {PART}: 명칭변수 PART를 입력했으면 그 값. 비어 있으면 배치의 품목 수(서로 다른 자재코드 수)로 정한다:
//            1개 → 그 품목의 자재명 / 2개 이상 → 'PART'. 1개일 때는 템플릿의 "{PART} 등"에서 " 등"을 지운다.
const ERP_PART_MULTI = 'PART';
const ERP_PART_SINGLE_FLAG = '__partSingle';
function erpTemplateValues_(rows, vars, date, site) {
  const d = date || new Date();
  const list = rows || [];
  const values = Object.assign({}, vars || {});
  values.SITE = batchLineInfo_(site, list).labels.join(', ');
  values['라인'] = values.SITE;
  values.MM = Utilities.formatDate(d, 'Asia/Seoul', 'M');
  values.N = String(weekOfMonth_(d));
  values.NN = ('0' + isoWeek_(d)).slice(-2);
  values.YYMMDD = Utilities.formatDate(d, 'Asia/Seoul', 'yyMMdd');
  if (!String(values.PART == null ? '' : values.PART).trim() && list.length) {
    const codes = [];
    list.forEach(r => {
      const c = normalizeMaterialCode_(r['자재코드']) || String(r['자재명'] || '').trim();
      if (codes.indexOf(c) === -1) codes.push(c);
    });
    if (codes.length === 1) {
      values.PART = String(list[0]['자재명'] || list[0]['자재코드'] || '').trim();
      values[ERP_PART_SINGLE_FLAG] = true;
    } else {
      values.PART = ERP_PART_MULTI;
    }
  }
  return values;
}

// 템플릿의 {변수}를 값으로 바꾼다. 값이 빈 괄호 변수("({버전})")는 괄호째 지우고 연속 공백을 정리한다.
function fillErpTemplate_(template, values) {
  const valueOf = name => String(values[name.trim()] == null ? '' : values[name.trim()]).trim();
  let s = String(template || '');
  // PART를 자동으로 채웠고 품목이 1개면 "{PART} 등"의 " 등"을 지운다.
  if (values[ERP_PART_SINGLE_FLAG]) s = s.replace(/\{\s*PART\s*\}\s*등(?=\s|$)/g, '{PART}');
  s = s.replace(/\(\s*\{([^}]+)\}\s*\)/g, (m, v) => {
    const val = valueOf(v);
    return val ? '(' + val + ')' : '';
  });
  s = s.replace(/\{([^}]+)\}/g, (m, v) => valueOf(v));
  return s.replace(/\s{2,}/g, ' ').trim();
}

/**
 * ERP 구매요청서 명칭을 만든다.
 *  - typeRow: 유형 객체(loadPurchaseTypes_) 또는 { '명칭템플릿': ... } / { template: ... }
 *  - rows: 묶음에 포함된 구매발주및입고 행들
 *  - vars: 입력 변수 { PART: 'PRE-WET', ... }
 *  - date: 등록일
 *  - site: 사이트(구매라인 시트의 청구서표기를 찾을 때 사용. 생략하면 typeRow.site, 그것도 없으면 라인 값 그대로)
 * 변수 규칙은 erpTemplateValues_ 참고.
 */
function buildErpTitle(typeRow, rows, vars, date, site) {
  const template = String((typeRow && (typeRow.template || typeRow['명칭템플릿'])) || '');
  return fillErpTemplate_(template, erpTemplateValues_(rows, vars, date, site || (typeRow && typeRow.site) || ''));
}

/**
 * ERP 기타요청사유를 만든다. {명칭과 동일}은 title로, 나머지 변수는 명칭과 같은 규칙으로 바꾼다.
 * 긴급 등록 배치는 끝에 " 긴급요망"을 붙인다(명칭은 그대로).
 */
function buildErpReason(typeRow, rows, vars, date, title, urgent, site) {
  const template = String((typeRow && (typeRow.reasonTemplate || typeRow['기타요청사유'])) || '');
  const s = site || (typeRow && typeRow.site) || '';
  const values = erpTemplateValues_(rows, vars, date, s);
  values[ERP_REASON_SAME_AS_TITLE] = title == null ? buildErpTitle(typeRow, rows, vars, date, s) : title;
  const reason = fillErpTemplate_(template, values);
  return urgent && reason ? reason + ERP_URGENT_REASON_SUFFIX : reason;
}

// ------------------------- 구매유형 자동 제안 -------------------------

// 글자 비교용: NFC 정규화 + 모든 공백 제거 + 대문자 ("안전 용품" = "안전용품", "환경안전 용품 - 공구" = "환경안전용품-공구").
function ruleNorm_(s) {
  return stripSpaces_(normalizeForSearch_(s)).toUpperCase();
}

// 쉼표(전각 포함)로 나눈 값 목록(정규화, 빈값 제외).
function ruleList_(s) {
  return String(s == null ? '' : s).split(/[,，]/).map(ruleNorm_).filter(Boolean);
}

// 유형제안규칙 시트를 읽어 사용 중인 규칙을 우선순위(같으면 시트 순서)대로 돌려준다(10분 캐시).
function loadProposalRules_() {
  const cache = CacheService.getScriptCache();
  const cached = cache.get(PROPOSAL_RULE_CACHE_KEY);
  if (cached) {
    try { return JSON.parse(cached); } catch (e) { /* 다시 읽는다 */ }
  }
  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(PROPOSAL_RULE_SHEET_NAME);
  let rules = [];
  if (sheet && sheet.getLastRow() >= 2) {
    const heads = headers_(sheet).map(h => String(h || '').trim());
    const values = sheet.getRange(2, 1, sheet.getLastRow() - 1, heads.length).getValues();
    const get = (row, h) => {
      const i = heads.indexOf(h);
      return i === -1 ? '' : String(row[i] == null ? '' : row[i]).trim();
    };
    rules = values
      .map((row, i) => ({
        order: i,
        priority: Number(get(row, '우선순위')) || 0,
        site: get(row, '사이트'),
        kind: ruleNorm_(get(row, '조건종류')),
        kindLabel: get(row, '조건종류'),
        value: get(row, '조건값'),
        code: get(row, '유형코드'),
        enabled: get(row, '사용').toUpperCase() !== 'N'
      }))
      .filter(r => r.enabled && r.kind && r.site)
      .sort((a, b) => a.priority - b.priority || a.order - b.order);
  }
  try {
    cache.put(PROPOSAL_RULE_CACHE_KEY, JSON.stringify(rules), PURCHASE_TYPE_CACHE_SEC);
  } catch (e) {
    Logger.log('유형제안규칙 캐시 저장 실패: ' + (e && e.message || e));
  }
  return rules;
}

function clearProposalRuleCache_() {
  CacheService.getScriptCache().remove(PROPOSAL_RULE_CACHE_KEY);
}

// ------------------------- 본사 환경안전팀 지급 품목(구매하지 않음) -------------------------
// 안전용품구매 경로 + 자재코드 값 '환경안전용품' + 사용자재 시트 사용설비 '환경안전용품'(띄어쓰기·대소문자 무시)인 행은
// 구매하지 않고 본사 환경안전팀에서 받아오므로 재고사용(O)으로 처리한다. 재고사용=O인 행은 구매대기가 아니라서
// 청구서 관리 목록·청구서/긴급 등록·pending 배치 대상에서 자동으로 빠진다(isErpCandidateRow_).
// 사용설비만 환경안전용품이고 자재코드가 실제 코드인 품목은 대상이 아니다(유형 제안 규칙 H-07/G-06 등을 따름).
const HQ_SAFETY_SUPPLY_VALUE = '환경안전용품';
const HQ_SAFETY_SUPPLY_REASON = '본사 환경안전팀 지급(재고사용)';

// 환경안전용품 판정 공통 함수(띄어쓰기·대소문자 무시). 구매 재고사용(isHqSafetySupplyRow_),
// 출고 자동등록 제외(Out.gs buildOutGroups_), 거래명세서 다운로드 제외(Code.gs getTransactionDownload_)가 함께 쓴다.
function isEnvSafetyValue_(s) {
  return ruleNorm_(s) === ruleNorm_(HQ_SAFETY_SUPPLY_VALUE);
}

// 자재코드 값이 '환경안전용품'인 품목(띄어쓰기·대소문자 무시). 재고 관리 제외 대상:
// 재고 0이어도 출고되고, 재고 시트 행을 만들거나 현재고를 바꾸지 않으며, 재고 목록·입고대기에 나오지 않는다.
// 사용설비만 '환경안전용품'이고 자재코드가 실제 코드인 품목은 대상이 아니다(지금처럼 재고 관리).
function isEnvSafetyCode_(code) {
  return isEnvSafetyValue_(code);
}

// (하이닉스 4단계) 출고 자동등록·거래명세서 제외는 자재코드가 '환경안전용품'인 품목(isEnvSafetyCode_)만 본다.
// 사용설비가 '환경안전용품'·'소모품'인 품목은 실제 자재코드가 있어 정상 출고·거래명세서·재고 관리 대상이다.

// ------------------------- 환경안전 취합 구매 유형 -------------------------
// 취합번호 하나 = 청구서 1건. 환경안전용품·소모품(사용설비, Code.gs envCollectKindOf_)을 구분하지 않고 사이트마다 한 유형:
//  - 이천: I-05 / 청주: C-04 (이천 환경안전 통합: 예전 I-04 소모품·I-06 섞임 분기는 없앴다)
const ENV_COLLECT_TYPE_CODES = {
  '이천': 'I-05',
  '청주': 'C-04'
};
const ENV_COLLECT_TYPE_REASON = '환경안전 취합';

// kinds = ['safety' | 'consumable' | 'mixed', ...] (행마다 envCollectKindOf_ 결과). 환경안전 자재가 하나라도 있으면
// 그 사이트의 취합 유형, 없거나 유형이 없는 사이트면 ''.
function envCollectTypeCode_(site, kinds) {
  const code = ENV_COLLECT_TYPE_CODES[site] || '';
  return code && (kinds || []).some(Boolean) ? code : '';
}

function isHqSafetySupplyRow_(r, ctx) {
  if (purchaseRouteOf_(r) !== SAFETY_SUPPLY_ZONE) return false;
  if (!isEnvSafetyValue_(r['자재코드'])) return false;
  return ruleList_(ctx.equipmentOf(r)).some(isEnvSafetyValue_);
}

// 대상 행에 넣는 값. 구매요청번호 '재고사용'은 입고확인 "재고사용" 버튼(updateStockUsage_)과 같은 코드 표시값.
function hqSafetySupplyRowValues_() {
  return {
    '재고사용(O,X)': 'O',
    '구매요청번호': '재고사용',
    '구매유형코드': '',
    '유형상태': '',
    '제안근거': HQ_SAFETY_SUPPLY_REASON,
    'ERP상태': ''
  };
}

// 이미 들어와 있는 미등록(ERP상태 빈값/실패) 대상 행을 재고사용으로 바꾼다. 재고확인중/구매대기 행만 바꾸고
// (취소·재고사용·구매완료 이후 행과 대기/등록중/완료 행은 그대로), 바꾼 행 수를 돌려준다. 호출부에서 락을 잡는다.
function applyHqSafetySupplyRows_(site, ctx) {
  const sheet = sheet_(poInSheetName_(site));
  const heads = headers_(sheet);
  const c = ctx || proposalContext_(site);
  const updates = {};
  let count = 0;
  readAll_(sheet).forEach(r => {
    const st = erpStatusOf_(r);
    if (st !== '' && st !== ERP_STATUS.FAILED) return;
    const status = computeInboundStatus_(r).status;
    if (status !== '재고확인중' && status !== '구매대기') return;
    if (!isHqSafetySupplyRow_(r, c)) return;
    updates[r._row] = hqSafetySupplyRowValues_();
    count++;
  });
  writeErpUpdates_(sheet, heads, updates);
  return count;
}

// 사용자재 시트에서 자재코드·사용설비가 모두 '환경안전용품'인 품목 수(확인용).
function countHqSafetySupplyItems_(site) {
  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(usedMaterialsSheetName_(site));
  if (!sheet) return -1;
  return readAll_(sheet).filter(r => isEnvSafetyValue_(r['자재코드']) && ruleList_(r['사용설비']).some(isEnvSafetyValue_)).length;
}

// "자재관리 > 환경안전팀 지급 품목 재고사용 처리" 메뉴(1회 실행용, 다시 실행해도 안전).
function applyHqSafetySupplyFromMenu() {
  const lock = scriptLock_();
  lock.waitLock(60000);
  const lines = [];
  try {
    SITES.forEach(site => {
      if (!SpreadsheetApp.getActiveSpreadsheet().getSheetByName(poInSheetName_(site))) return;
      const items = countHqSafetySupplyItems_(site);
      const changed = applyHqSafetySupplyRows_(site);
      lines.push(site + ': 사용자재 대상 품목 ' + (items < 0 ? '(사용자재 시트 없음)' : items + '개') + ' / 재고사용 처리 ' + changed + '행');
    });
  } finally {
    lock.releaseLock();
  }
  const msg = '환경안전팀 지급 품목 재고사용 처리\n\n' + lines.join('\n');
  Logger.log(msg);
  try { SpreadsheetApp.getUi().alert(msg); } catch (e) { /* 편집기 실행 */ }
  return msg;
}

// "자재관리 > 환경안전용품 재고 행 확인" 메뉴: 사이트 재고 시트에 남아 있는 자재코드 '환경안전용품' 행을
// 목록으로만 보여준다(지우거나 고치지 않음 — 정리는 사람이 판단). 이 품목은 재고 관리 제외라 새 행은 생기지 않는다.
function listEnvSafetyStockRowsFromMenu() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const lines = [];
  SITES.forEach(site => {
    const sheet = ss.getSheetByName(stockSheetName_(site));
    if (!sheet) { lines.push(site + ': (재고 시트 없음)'); return; }
    const rows = readAll_(sheet).filter(r => isEnvSafetyCode_(r['자재코드']));
    if (!rows.length) { lines.push(site + ': 없음'); return; }
    rows.forEach(r => lines.push(site + ' ' + r._row + '행: ' + r['자재코드'] + ' / ' + (r['자재명'] || '') +
      ' / 현재고 ' + (Number(r['현재고']) || 0)));
  });
  const msg = '재고 시트의 환경안전용품(자재코드) 행 — 재고 관리 제외 품목, 값은 바꾸지 않았습니다.\n\n' + lines.join('\n');
  Logger.log(msg);
  try { SpreadsheetApp.getUi().alert(msg); } catch (e) { /* 편집기 실행 */ }
  return msg;
}

// 요청이 들어온 메뉴(안전재고/안전용품/'' = 일반 라인 요청). 구매경로 열(submitPurchase_가 기록)로 판단한다.
// 구매경로 열이 빈 행(열 추가 전 요청, "구매경로 열 채우기" 전)만 예전처럼 라인 열의 안전재고/안전용품 표식으로 본다.
function purchaseRouteOf_(r) {
  const route = routeFromValue_(r[PURCHASE_ROUTE_COLUMN]);
  return route || routeFromValue_(r['라인']);
}

function routeFromValue_(v) {
  const z = ruleNorm_(v);
  if (!z) return '';
  if (z === ruleNorm_(SAFETY_STOCK_ZONE)) return SAFETY_STOCK_ZONE;
  if (z === ruleNorm_(SAFETY_SUPPLY_ZONE)) return SAFETY_SUPPLY_ZONE;
  // 하이닉스 추가 경로(Code.gs): 직접출고(요청 없는 출고 시 자동 등록, 5단계 전 값 '출고보충'도 같은 값) /
  // 재고보충([구매필요] 추가 구매 수량) / 세정 / 수리(구매 메뉴 버튼)
  if (z === ruleNorm_(ROUTE_REPLENISH) || z === ruleNorm_(LEGACY_ROUTE_REPLENISH)) return ROUTE_REPLENISH;
  if (z === ruleNorm_(ROUTE_STOCK_REFILL)) return ROUTE_STOCK_REFILL;
  if (z === ruleNorm_(ROUTE_CLEANING)) return ROUTE_CLEANING;
  if (z === ruleNorm_(ROUTE_REPAIR)) return ROUTE_REPAIR;
  // 세트 하위코드(입고 전용 행, Set.gs). 직접출고 보충분도 구분 표시는 '하위코드'이고 isReplenishRow_로 가른다.
  if (z === ruleNorm_(ROUTE_SUB_CODE) || z === ruleNorm_(ROUTE_SUB_CODE_REPLENISH)) return ROUTE_SUB_CODE;
  // 구매 후 출고(3단계, 5단계에서 기능은 없앰 — 기존 행 표시용): Code.gs ROUTE_BUY_THEN_OUT
  if (z === ruleNorm_(ROUTE_BUY_THEN_OUT)) return ROUTE_BUY_THEN_OUT;
  return '';
}

// 요청 없이 출고 화면에서 출고할 때 자동으로 만든 직접출고 구매 행인지(구매경로 = 직접출고 또는 예전 값 출고보충).
function isReplenishRow_(r) {
  return purchaseRouteOf_(r) === ROUTE_REPLENISH ||
    ruleNorm_(r[PURCHASE_ROUTE_COLUMN]) === ruleNorm_(ROUTE_SUB_CODE_REPLENISH);
}

// 특이사항 단어 일치. 영문/숫자만으로 된 값(WI, WO 등)은 단어 단위로만 본다(WIRE, TWO 제외).
// 이때 영문 사이의 '/'는 무시한다(W/O = WO). 한글 등 그 외 값은 띄어쓰기를 무시하고 포함만 되면 일치
// ('무상' ⊂ 'CS 무상', '무상요청', '영업 무상').
function noteHasWord_(text, word) {
  if (/^[A-Z0-9]+$/.test(word)) {
    const t = normalizeForSearch_(text).toUpperCase().replace(/([A-Z0-9])\/(?=[A-Z0-9])/g, '$1');
    return new RegExp('(^|[^A-Z0-9])' + word + '(?![A-Z0-9])').test(t);
  }
  return ruleNorm_(text).indexOf(word) !== -1;
}

// 자재명 포함: 쉼표 = 어느 하나라도, '+' = 모두 포함.
function nameContains_(name, value) {
  const n = ruleNorm_(name);
  return String(value || '').split(/[,，]/).some(alt => {
    const parts = alt.split('+').map(ruleNorm_).filter(Boolean);
    return parts.length > 0 && parts.every(p => n.indexOf(p) !== -1);
  });
}

// 사이트 사용자재 시트: 자재코드 → 사용설비, 세트명 → 사용설비.
function readUsedEquipmentMap_(site) {
  const byCode = {};
  const bySet = {};
  if (!SpreadsheetApp.getActiveSpreadsheet().getSheetByName(usedMaterialsSheetName_(site))) return { byCode, bySet };
  // 사용자재 목록 캐시(Code.gs loadUsedMaterialRows_, 10분·시트 편집 시 삭제)를 쓴다.
  loadUsedMaterialRows_(site).forEach(r => {
    const eq = String(r['사용설비'] || '').trim();
    const code = normalizeMaterialCode_(r['자재코드']);
    if (code && !(code in byCode)) byCode[code] = eq;
    if (isSetItemName_(r['품명'])) {
      const name = normalizeSetName_(r['품명']);
      if (!(name in bySet)) bySet[name] = eq;
    }
  });
  return { byCode, bySet };
}

// 구매발주및입고 시트: 자재코드 → 마지막(가장 아래 행) 확정 유형코드. 필요한 3개 열만 읽는다.
function readLastConfirmedTypeMap_(site) {
  const map = {};
  const sheet = sheet_(poInSheetName_(site));
  const lastRow = sheet.getLastRow();
  if (lastRow < 2) return map;
  const heads = headers_(sheet);
  const cols = ['자재코드', '구매유형코드', '유형상태'].map(h => heads.indexOf(h));
  if (cols.some(c => c === -1)) return map;
  const read = c => sheet.getRange(2, c + 1, lastRow - 1, 1).getValues();
  const codes = read(cols[0]);
  const types = read(cols[1]);
  const states = read(cols[2]);
  for (let i = 0; i < codes.length; i++) {
    const type = String(types[i][0] || '').trim();
    if (!type || String(states[i][0] || '').trim() !== TYPE_STATE.CONFIRMED) continue;
    const code = normalizeMaterialCode_(codes[i][0]);
    if (code) map[code] = type;
  }
  return map;
}

// 한 사이트의 제안 계산에 쓰는 데이터. 사용자재/이전 확정은 필요할 때 한 번만 읽는다.
function proposalContext_(site) {
  const ctx = {
    site,
    types: purchaseTypesForSite_(site).filter(t => t.enabled),
    rules: loadProposalRules_().filter(r => r.site === site || r.site === PROPOSAL_RULE_ALL_SITES),
    equip: null,
    confirmed: null
  };
  ctx.typeOk = code => ctx.types.some(t => t.code === code);
  ctx.equipmentOf = r => {
    if (!ctx.equip) ctx.equip = readUsedEquipmentMap_(site);
    const code = normalizeMaterialCode_(r['자재코드']);
    if (code && code in ctx.equip.byCode) return ctx.equip.byCode[code];
    // 세트 구성 자재는 사용자재 시트에 세트명으로만 있을 수 있다(비고 "[세트: *** 세트명]").
    const m = String(r['비고'] || '').match(/\[세트:\s*(.+?)\]/);
    if (m) {
      const name = normalizeSetName_(m[1]);
      if (name in ctx.equip.bySet) return ctx.equip.bySet[name];
    }
    return '';
  };
  ctx.lastConfirmedOf = r => {
    if (!ctx.confirmed) ctx.confirmed = readLastConfirmedTypeMap_(site);
    return ctx.confirmed[normalizeMaterialCode_(r['자재코드'])] || '';
  };
  return ctx;
}

/**
 * 구매발주및입고 행 하나의 구매유형을 제안한다. 반환 { code, state, reason }.
 * 규칙을 우선순위대로 검사해 처음 맞는 규칙의 유형(사용 중인 유형만)을 쓴다.
 * 안전용품구매 행은 구매경로/안전용품 사용설비 규칙만 보고, 맞는 것이 없으면 기본값으로 넘기지 않고
 * { code: '', state: 확인필요 }를 돌려준다.
 * trace(배열)를 넘기면 규칙마다 검사 결과 문자열을 쌓는다(진단 메뉴용).
 */
function proposeTypeForRow_(r, ctx, trace) {
  const route = purchaseRouteOf_(r);
  const isSupply = route === SAFETY_SUPPLY_ZONE;
  let equipment = null;
  // 하이닉스 4단계: 사용설비가 환경안전용품·소모품인 자재는 경로·특이사항(무상)과 관계없이 환경안전 취합 유형으로 제안한다.
  // (취합 확정 때 취합 묶음 전체 기준으로 다시 정한다 — Code.gs envCollectConfirm_)
  if (!isEnvSafetyValue_(r['자재코드'])) {
    const envKind = envCollectKindOf_(ctx.equipmentOf(r));
    const envCode = envKind ? envCollectTypeCode_(ctx.site, [envKind]) : '';
    if (trace && envKind) trace.push('[환경안전] 사용설비 "' + ctx.equipmentOf(r) + '" → ' + (envCode || '(사이트 유형 없음)'));
    if (envCode && ctx.typeOk(envCode)) {
      return { code: envCode, state: TYPE_STATE.PROPOSED, reason: '사용설비:' + String(ctx.equipmentOf(r) || '').trim() };
    }
  }
  for (let i = 0; i < ctx.rules.length; i++) {
    const rule = ctx.rules[i];
    let code = rule.code;
    let reason = '';
    let skip = '';
    switch (rule.kind) {
      case ruleNorm_(RULE_KIND.ROUTE):
        if (route && ruleList_(rule.value).indexOf(ruleNorm_(route)) !== -1) reason = route + ' 메뉴';
        break;
      case ruleNorm_(RULE_KIND.SAFETY_EQUIPMENT): {
        if (!isSupply) { skip = '안전용품 경로 아님'; break; }
        if (equipment === null) equipment = String(ctx.equipmentOf(r) || '').trim();
        const have = ruleList_(equipment);
        if (have.length && ruleList_(rule.value).some(v => have.indexOf(v) !== -1)) reason = '사용설비:' + equipment;
        break;
      }
      case ruleNorm_(RULE_KIND.NOTE_WORD): {
        if (isSupply) { skip = '안전용품 경로는 검사 안 함'; break; }
        const note = String(r['특이사항1'] || '') + ' ' + String(r['특이사항2'] || '');
        const hit = String(rule.value || '').split(/[,，]/).map(v => v.trim()).filter(Boolean)
          .find(v => noteHasWord_(note, ruleNorm_(v)));
        if (hit) reason = '특이사항:' + hit;
        break;
      }
      case ruleNorm_(RULE_KIND.NAME_CONTAINS):
        if (isSupply) { skip = '안전용품 경로는 검사 안 함'; break; }
        if (nameContains_(r['자재명'], rule.value)) reason = '자재명:' + rule.value;
        break;
      case ruleNorm_(RULE_KIND.LAST_CONFIRMED):
        if (isSupply) { skip = '안전용품 경로는 검사 안 함'; break; }
        code = ctx.lastConfirmedOf(r);
        if (code) reason = '이전 확정';
        break;
      case ruleNorm_(RULE_KIND.DEFAULT): {
        if (isSupply) { skip = '안전용품 경로는 기본값으로 넘기지 않음'; break; }
        const def = ctx.types.find(t => t.isDefault);
        code = def ? def.code : '';
        if (code) reason = '기본값';
        break;
      }
      default:
        skip = '알 수 없는 조건종류';
        break;
    }
    // 삭제됐거나 사용하지 않는 유형을 가리키는 규칙은 건너뛴다.
    const ok = !!(reason && code && ctx.typeOk(code));
    if (trace) {
      trace.push('[' + rule.priority + '] ' + rule.site + ' / ' + rule.kindLabel + ' = "' + rule.value + '" → ' +
        (rule.code || '(자동)') + ' : ' + (ok ? '일치 (' + reason + ', ' + code + ')' :
        skip ? '건너뜀 (' + skip + ')' : reason ? '유형 없음/사용 안 함 (' + (code || '빈값') + ')' : '불일치'));
    }
    if (ok) return { code, state: TYPE_STATE.PROPOSED, reason };
  }
  if (isSupply) {
    if (equipment === null) equipment = String(ctx.equipmentOf(r) || '').trim();
    if (trace) trace.push('→ 안전용품 경로인데 사용설비 규칙과 맞지 않아 확인필요');
    return { code: '', state: TYPE_STATE.NEEDS_CHECK, reason: equipment ? '사용설비:' + equipment + '(규칙 없음)' : '사용설비 없음' };
  }
  return { code: '', state: '', reason: '' };
}

// 제안 결과를 구매발주및입고 행의 ERP 열 값으로 바꾼다.
function proposalToRowValues_(p) {
  return { '구매유형코드': p.code, '유형상태': p.state, '제안근거': p.reason };
}

// 시트에 제안이 한 번도 기록되지 않은 행(구매유형코드·유형상태 모두 빈값). 기능 도입 전 요청이거나
// 요청 저장 때 제안 계산이 실패한 행이다. 화면/등록/제안 다시 계산은 이 행에도 규칙을 적용한다.
function isUnproposedRow_(r) {
  return !String(r['구매유형코드'] || '').trim() && !String(r['유형상태'] || '').trim();
}

/**
 * 미등록(ERP상태 빈값/실패, 취소 아님) 행 중 조건에 맞는 행의 제안을 다시 계산해 시트에 쓴다. 바뀐 행 수를 돌려준다.
 *  - mode 'proposed': 유형상태가 제안/확인필요인 행 + 제안이 기록되지 않은 구매대기 행 (관리자 "제안 다시 계산")
 *  - mode 'deleted' : 구매유형코드가 조건표에 없는(삭제된) 행 — 확정 행도 포함 (조건표 교체 직후)
 * 대기/등록중/완료 행은 건드리지 않는다. 호출부에서 스크립트 락을 잡는다.
 */
function reproposeRows_(site, mode) {
  const sheet = sheet_(poInSheetName_(site));
  const heads = headers_(sheet);
  const ctx = proposalContext_(site);
  const allCodes = purchaseTypesForSite_(site).map(t => t.code);
  const updates = {};
  let count = 0;
  readAll_(sheet).forEach(r => {
    const st = erpStatusOf_(r);
    if (st !== '' && st !== ERP_STATUS.FAILED) return;
    if (isCancelledRow_(r)) return;
    const code = String(r['구매유형코드'] || '').trim();
    const state = String(r['유형상태'] || '').trim();
    if (mode === 'deleted') {
      if (!code || allCodes.indexOf(code) !== -1) return;
    } else if (state !== TYPE_STATE.PROPOSED && state !== TYPE_STATE.NEEDS_CHECK &&
      !(isUnproposedRow_(r) && isErpCandidateRow_(r))) {
      return;
    }
    const u = proposalToRowValues_(proposeTypeForRow_(r, ctx));
    if (!u['유형상태']) u['유형상태'] = TYPE_STATE.PROPOSED; // 맞는 규칙이 없어도 미확정 상태로 둔다
    if (u['구매유형코드'] === code && u['유형상태'] === state && u['제안근거'] === String(r['제안근거'] || '').trim()) return;
    updates[r._row] = u;
    count++;
  });
  writeErpUpdates_(sheet, heads, updates);
  return count;
}

/**
 * 유형 제안 진단: 사이트 + (시트 행 번호 또는 자재코드)로 구매발주및입고 행을 찾아 규칙 검사 과정을 문자열로 돌려준다.
 * 시트는 바꾸지 않는다. 자재코드로 찾으면 미등록(ERP상태 빈값/실패) 행 중 아래쪽(최근) 3건까지.
 */
function diagnoseTypeProposal_(site, key) {
  assertSite_(site);
  const k = String(key || '').trim();
  if (!k) throw new Error('행 번호 또는 자재코드를 입력하세요.');
  const out = [];
  const cacheHit = CacheService.getScriptCache().get(PROPOSAL_RULE_CACHE_KEY) !== null;
  const ruleSheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(PROPOSAL_RULE_SHEET_NAME);
  const ctx = proposalContext_(site);
  out.push('[규칙] ' + PROPOSAL_RULE_SHEET_NAME + ' 시트: ' + (ruleSheet ? (ruleSheet.getLastRow() - 1) + '행' : '없음') +
    ' / 캐시: ' + (cacheHit ? '사용(10분 캐시에서 읽음)' : '없음(시트에서 새로 읽음)') + ' / ' + site + ' 적용 규칙 ' + ctx.rules.length + '개');
  out.push('[유형] ' + site + ' 사용 유형: ' + (ctx.types.map(t => t.code + (t.isDefault ? '(기본)' : '')).join(', ') || '없음'));

  const all = readAll_(sheet_(poInSheetName_(site)));
  let rows;
  if (/^\d+$/.test(k)) {
    rows = all.filter(r => r._row === Number(k));
  } else {
    const code = normalizeMaterialCode_(k);
    rows = all.filter(r => normalizeMaterialCode_(r['자재코드']) === code && !isCancelledRow_(r) &&
      (erpStatusOf_(r) === '' || erpStatusOf_(r) === ERP_STATUS.FAILED)).slice(-3).reverse();
  }
  if (!rows.length) out.push('해당 행을 찾을 수 없습니다: ' + k);

  rows.forEach(r => {
    const trace = [];
    const p = proposeTypeForRow_(r, ctx, trace);
    const code = String(r['구매유형코드'] || '').trim();
    const state = String(r['유형상태'] || '').trim();
    const st = erpStatusOf_(r);
    const equip = purchaseRouteOf_(r) === SAFETY_SUPPLY_ZONE ? String(ctx.equipmentOf(r) || '') : '(안전용품 경로 아님 - 조회 안 함)';
    const candidate = isErpCandidateRow_(r);
    const reTarget = (st === '' || st === ERP_STATUS.FAILED) && !isCancelledRow_(r) &&
      (state === TYPE_STATE.PROPOSED || state === TYPE_STATE.NEEDS_CHECK || (isUnproposedRow_(r) && candidate));
    out.push('');
    out.push('■ ' + r._row + '행 ' + r['자재코드'] + ' ' + (r['자재명'] || '') + ' (요청일자 ' + sheetDateStr_(r['요청일자']) + ')');
    out.push('  시트 값: 구매유형코드="' + code + '" 유형상태="' + state + '" 제안근거="' + String(r['제안근거'] || '') +
      '" ERP상태="' + st + '" 구매대기=' + (candidate ? 'Y' : 'N'));
    out.push('  구매경로: 구매경로 열="' + String(r[PURCHASE_ROUTE_COLUMN] || '') + '" 라인 열="' + String(r['라인'] || '') + '" → ' +
      (purchaseRouteOf_(r) || '일반(라인) 요청'));
    out.push('  사용설비(' + usedMaterialsSheetName_(site) + '): "' + equip + '"');
    out.push('  특이사항1="' + String(r['특이사항1'] || '') + '" 특이사항2="' + String(r['특이사항2'] || '') + '"');
    trace.forEach(t => out.push('    ' + t));
    out.push('  최종 제안: ' + (p.code || '(빈값)') + ' / ' + (p.state || '(빈값)') + ' / ' + (p.reason || '-'));
    out.push('  화면 표시: ' + JSON.stringify(erpRowTypeView_(r, defaultPurchaseType_(site), ctx)));
    out.push('  제안 다시 계산 대상: ' + (reTarget ? '예' : '아니오 (유형상태가 확정이거나 ERP 진행/완료/취소 행)'));
  });
  const text = out.join('\n');
  Logger.log(text);
  return text;
}

/**
 * 관리자 "제안 다시 계산": 유형상태가 제안/확인필요인 미등록 행에만 규칙을 다시 적용한다.
 * body: { site, pin }
 */
function erpRepropose_(body) {
  const lock = scriptLock_();
  lock.waitLock(30000);
  try {
    const access = erpAccess_(body.pin);
    if (access.user.role !== ERP_ADMIN_ROLE) throw new Error('제안 다시 계산은 관리자만 사용할 수 있습니다.');
    const site = resolveErpSite_(access, body.site);
    clearProposalRuleCache_();
    // 본사 환경안전팀 지급 품목을 먼저 재고사용으로 돌린 뒤(목록에서 빠짐) 나머지 행의 제안을 다시 계산한다.
    const hqCount = applyHqSafetySupplyRows_(site);
    return { site, count: reproposeRows_(site, 'proposed'), hqCount };
  } finally {
    lock.releaseLock();
  }
}

// ------------------------- 운영 보조(메뉴) -------------------------

/**
 * 등록중 행을 대기로 되돌린다(PC가 가져간 배치를 처리하지 못했을 때). key = 배치ID(앞부분만 써도 됨,
 * 예: B20261116-112814-PT) 또는 사이트명(그 사이트의 등록중 행 전부). 배치ID는 남겨 두어 늦게 온 결과도 받는다.
 * 같은 배치ID인데 이미 등록중이 아닌 행 수도 함께 알려 준다(확인용).
 */
function resetErpRunningToWaiting_(key) {
  const k = String(key || '').trim();
  if (!k) throw new Error('배치ID 또는 사이트를 입력하세요.');
  const bySite = SITES.indexOf(k) !== -1;
  const lock = scriptLock_();
  lock.waitLock(30000);
  const lines = [];
  try {
    SITES.forEach(site => {
      if (bySite && site !== k) return;
      if (!SpreadsheetApp.getActiveSpreadsheet().getSheetByName(poInSheetName_(site))) return;
      const sheet = sheet_(poInSheetName_(site));
      const heads = headers_(sheet);
      const rows = readAll_(sheet);
      const updates = {};
      const reset = {};
      const other = {};
      rows.forEach(r => {
        const batch = String(r['배치ID'] || '').trim();
        if (!bySite && batch.indexOf(k) !== 0) return;
        const st = erpStatusOf_(r);
        if (st === ERP_STATUS.RUNNING) {
          updates[r._row] = { 'ERP상태': ERP_STATUS.WAITING, 'ERP메시지': '등록중에 멈춰 수동으로 대기로 되돌림' };
          r['ERP상태'] = ERP_STATUS.WAITING;
          reset[batch] = (reset[batch] || 0) + 1;
        } else if (!bySite) {
          const label = batch + '(' + (st || '빈값') + ')';
          other[label] = (other[label] || 0) + 1;
        }
      });
      writeErpUpdates_(sheet, heads, updates);
      if (Object.keys(updates).length) refreshErpFlags_(site, rows);
      const fmt = o => Object.keys(o).map(b => b + ' ' + o[b] + '행').join(', ');
      if (Object.keys(reset).length) lines.push(site + ' 대기로 되돌림: ' + fmt(reset));
      if (Object.keys(other).length) lines.push(site + ' 등록중 아님(그대로): ' + fmt(other));
    });
  } finally {
    lock.releaseLock();
  }
  const msg = '등록중 → 대기 되돌리기 (' + k + ')\n\n' + (lines.join('\n') || '해당 행이 없습니다.');
  Logger.log(msg);
  return msg;
}

/**
 * 유형제안규칙 시트의 '특이사항 단어' 규칙을 NOTE_WORD_RULE_ROWS로 바꾼다(다른 규칙은 그대로, 백업 시트 생성).
 * 이어서 사이트별 미등록 행에 '제안 다시 계산'을 적용하고 테스트 결과를 함께 돌려준다.
 */
function applyNoteWordRules_() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const lock = scriptLock_();
  lock.waitLock(60000);
  const lines = [];
  try {
    const sheet = ss.getSheetByName(PROPOSAL_RULE_SHEET_NAME);
    if (!sheet || sheet.getLastRow() < 2) {
      lines.push(setupProposalRuleSheet_(true));
    } else {
      const backupName = uniqueSheetName_(ss, PROPOSAL_RULE_SHEET_NAME + '_백업_' + Utilities.formatDate(new Date(), 'Asia/Seoul', 'yyyyMMdd'));
      sheet.copyTo(ss).setName(backupName);
      lines.push('백업: ' + backupName);
      const width = Math.max(sheet.getLastColumn(), PROPOSAL_RULE_HEADERS.length);
      const heads = sheet.getRange(1, 1, 1, width).getValues()[0].map(h => String(h || '').trim());
      const iKind = heads.indexOf('조건종류');
      const iPri = heads.indexOf('우선순위');
      if (iKind === -1 || iPri === -1) throw new Error('유형제안규칙 시트에 우선순위/조건종류 열이 없습니다.');
      const oldCount = sheet.getLastRow() - 1;
      const data = sheet.getRange(2, 1, oldCount, width).getValues();
      const noteKind = ruleNorm_(RULE_KIND.NOTE_WORD);
      const blank = row => row.every(v => String(v).trim() === '');
      const kept = data.filter(row => !blank(row) && ruleNorm_(row[iKind]) !== noteKind);
      const removed = data.filter(row => !blank(row)).length - kept.length;
      const added = NOTE_WORD_RULE_ROWS.map(src => {
        const row = new Array(width).fill('');
        PROPOSAL_RULE_HEADERS.forEach((h, j) => {
          const i = heads.indexOf(h);
          if (i !== -1) row[i] = src[j];
        });
        return row;
      });
      // 우선순위 순, 같으면 기존 규칙 → 새 규칙 순서.
      const out = kept.concat(added)
        .map((row, i) => ({ row, i }))
        .sort((a, b) => (Number(a.row[iPri]) || 0) - (Number(b.row[iPri]) || 0) || a.i - b.i)
        .map(x => x.row);
      sheet.getRange(2, 1, oldCount, width).clearContent();
      sheet.getRange(2, 1, out.length, width).setNumberFormat('@');
      sheet.getRange(2, iPri + 1, out.length, 1).setNumberFormat('0');
      sheet.getRange(2, 1, out.length, width).setValues(out);
      lines.push('특이사항 단어 규칙: 기존 ' + removed + '개 삭제 → 새 규칙 ' + added.length + '개 입력 (전체 ' + out.length + '개)');
    }
    SpreadsheetApp.flush();
    clearProposalRuleCache_();
    SITES.forEach(site => {
      if (!ss.getSheetByName(poInSheetName_(site))) return;
      lines.push(site + ': 제안 다시 계산 ' + reproposeRows_(site, 'proposed') + '건');
    });
    SpreadsheetApp.flush();
  } finally {
    lock.releaseLock();
  }
  lines.push('');
  lines.push(testNoteWordRules_());
  const msg = lines.join('\n');
  Logger.log(msg);
  return msg;
}

// ------------------------- 세부사이트(SUB_SITES) · 구매경로 열 -------------------------

// 세부사이트별로 청구서를 나누는 안전용품 유형(SUB_SITE_SAFETY_SITES 사이트, 라인분리=Y로 바꾼다).
// 하이닉스: 세부사이트 해당 없음(적용 없음).
const SUB_SITE_SPLIT_TYPE_CODES = [];

/**
 * "자재관리 > 구매경로 열 채우기" (1회 실행용, 다시 실행해도 안전).
 *  1) 구매경로 열이 빈 행: 라인 열이 '안전용품'/'안전재고'면 그 값을 구매경로에 기록한다(일반 라인 행은 빈칸 그대로).
 *  2) SUB_SITE_SAFETY_SITES 사이트의 안전용품 행 중 아직 등록 전(ERP상태 빈값/실패, 재고확인중/구매대기, 취소 아님)이고
 *     라인이 '안전용품'인 행: 라인 값을 요청자(신청자 = Users Name)의 세부사이트로 바꾼다. 요청자에게 세부사이트가 없으면 빈칸.
 *     Users에서 요청자를 못 찾거나 같은 이름이 여러 세부사이트에 있으면 바꾸지 않고 목록으로 알려 준다.
 *  3) 구매유형 시트 SUB_SITE_SPLIT_TYPE_CODES 유형의 라인분리를 Y로 바꾼다.
 */
function fillPurchaseRouteColumn_() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const lock = scriptLock_();
  lock.waitLock(60000);
  const lines = [];
  try {
    // 요청자 이름 → 세부사이트 목록. 같은 이름이 서로 다른 세부사이트면 모호.
    const subsByName = {};
    readAll_(sheet_('Users')).forEach(u => {
      const name = String(u.Name || '').trim();
      if (!name) return;
      const us = getUserSite(u);
      if (!subsByName[name]) subsByName[name] = [];
      if (subsByName[name].indexOf(us.sub) === -1) subsByName[name].push(us.sub);
    });

    SITES.forEach(site => {
      if (!ss.getSheetByName(poInSheetName_(site))) return;
      const sheet = sheet_(poInSheetName_(site));
      const heads = headers_(sheet);
      const routeCol = heads.indexOf(PURCHASE_ROUTE_COLUMN) + 1;
      const lineCol = heads.indexOf('라인') + 1;
      if (!routeCol || !lineCol) throw new Error('"' + sheet.getName() + '" 시트에 구매경로/라인 열이 없습니다.');
      const routeUpdates = {};
      const lineUpdates = {};
      const count = { supply: 0, stock: 0 };
      const subCount = {};
      const unresolved = [];
      readAll_(sheet).forEach(r => {
        const lineRoute = routeFromValue_(r['라인']);
        if (!String(r[PURCHASE_ROUTE_COLUMN] || '').trim() && lineRoute) {
          routeUpdates[r._row] = lineRoute;
          if (lineRoute === SAFETY_SUPPLY_ZONE) count.supply++; else count.stock++;
        }
        if (SUB_SITE_SAFETY_SITES.indexOf(site) === -1 || lineRoute !== SAFETY_SUPPLY_ZONE) return;
        const st = erpStatusOf_(r);
        if (st !== '' && st !== ERP_STATUS.FAILED) return;
        if (isCancelledRow_(r)) return;
        const status = computeInboundStatus_(r).status;
        if (status !== '재고확인중' && status !== '구매대기') return;
        const name = String(r['신청자'] || '').trim();
        const subs = subsByName[name] || [];
        if (subs.length !== 1) {
          unresolved.push(r._row + '행 ' + (name || '(신청자 없음)') + (subs.length ? '(세부사이트 여러 개: ' + subs.join('/') + ')' : '(Users에 없음)'));
          return;
        }
        lineUpdates[r._row] = subs[0];
        const k = subs[0] || '빈칸';
        subCount[k] = (subCount[k] || 0) + 1;
      });
      // 열 하나씩, 연속된 행끼리 한 번에 쓴다(Out.gs writeOutCells_: 텍스트 서식).
      writeOutCells_(sheet, routeCol, routeUpdates);
      writeOutCells_(sheet, lineCol, lineUpdates);
      lines.push(site + ': 구매경로 기록 안전용품 ' + count.supply + '행 / 안전재고 ' + count.stock + '행');
      if (SUB_SITE_SAFETY_SITES.indexOf(site) !== -1) {
        const fmt = Object.keys(subCount).map(k => k + ' ' + subCount[k] + '행').join(', ');
        lines.push(site + ' 미등록 안전용품 라인 변경: ' + (fmt || '0행'));
        if (unresolved.length) lines.push(site + ' 라인 그대로(요청자 확인 필요): ' + unresolved.join(', '));
      }
    });

    lines.push(setSubSiteLineSplit_());
    SpreadsheetApp.flush();
  } finally {
    lock.releaseLock();
  }
  const msg = '구매경로 열 채우기\n\n' + lines.join('\n');
  Logger.log(msg);
  return msg;
}

// 구매유형 시트에서 SUB_SITE_SAFETY_SITES 사이트의 SUB_SITE_SPLIT_TYPE_CODES 유형 라인분리를 Y로(명칭 템플릿 등 다른 열은 그대로).
function setSubSiteLineSplit_() {
  if (!SUB_SITE_SPLIT_TYPE_CODES.length) return '구매유형 라인분리: 세부사이트 적용 유형 없음(SUB_SITE_SPLIT_TYPE_CODES)';
  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(PURCHASE_TYPE_SHEET_NAME);
  if (!sheet || sheet.getLastRow() < 2) return '구매유형 시트가 없어 라인분리를 바꾸지 못했습니다.';
  const heads = headers_(sheet).map(h => String(h || '').trim());
  const iSite = heads.indexOf('사이트');
  const iCode = heads.indexOf('유형코드');
  const iSplit = heads.indexOf('라인분리');
  if (iSite === -1 || iCode === -1 || iSplit === -1) return '구매유형 시트에 사이트/유형코드/라인분리 열이 없어 라인분리를 바꾸지 못했습니다.';
  const values = sheet.getRange(2, 1, sheet.getLastRow() - 1, heads.length).getValues();
  const changed = [];
  const already = [];
  values.forEach((row, i) => {
    const code = String(row[iCode] || '').trim();
    if (SUB_SITE_SAFETY_SITES.indexOf(String(row[iSite] || '').trim()) === -1 || SUB_SITE_SPLIT_TYPE_CODES.indexOf(code) === -1) return;
    if (String(row[iSplit] || '').trim().toUpperCase() === 'Y') { already.push(code); return; }
    sheet.getRange(i + 2, iSplit + 1).setValue('Y');
    changed.push(code);
  });
  clearPurchaseTypeCache_();
  const missing = SUB_SITE_SPLIT_TYPE_CODES.filter(c => changed.indexOf(c) === -1 && already.indexOf(c) === -1);
  return '구매유형 라인분리=Y: 변경 ' + (changed.join(', ') || '없음') + ' / 이미 Y ' + (already.join(', ') || '없음') +
    (missing.length ? ' / 시트에 없음 ' + missing.join(', ') : '');
}

/**
 * 세부사이트 · 구매경로 테스트(시트는 바꾸지 않는다). 삼성 화성 H1~H4 기준으로 만든 테스트라
 * 세부사이트 적용 사이트가 없으면(SUB_SITE_SAFETY_SITES 비어 있음) 실행하지 않는다.
 * 하이닉스: 세부사이트 해당 없음 — 이 테스트는 실행하지 않는다(삼성 기준 값 그대로 보관).
 * 실제 사용자재 시트의 안전용품 품목으로 제안을 계산하고, 배치 묶음 키·라인 값 결정을 가짜 행으로 확인한다.
 */
function testSubSiteSafetySupply_() {
  if (!SUB_SITE_SAFETY_SITES.length) return '[세부사이트 · 구매경로 테스트]\n세부사이트 적용 사이트가 없어 건너뜀(Code.gs SUB_SITE_SAFETY_SITES)';
  const out = [];
  const check = (ok, text) => out.push((ok ? 'OK ' : 'NG ') + text);

  // 1) Users 사이트 → {site, sub}
  [['H2', '화성', 'H2'], [' h3 ', '화성', 'H3'], ['화성', '화성', ''], ['평택', '평택', ''], ['전체', '전체', '']].forEach(c => {
    const us = getUserSite({ '사이트': c[0] });
    check(us.site === c[1] && us.sub === c[2], '사이트 "' + c[0] + '" → ' + us.site + ' / 세부 ' + (us.sub || '(없음)'));
  });

  // 2) 안전용품 요청의 라인 값
  const h2 = { name: '테스트', sub: 'H2' };
  const hs = { name: '테스트', sub: '' };
  check(purchaseZoneFor_('화성', SAFETY_SUPPLY_ZONE, h2, '') === 'H2', '화성 H2 사용자 안전용품 → 라인 H2');
  check(purchaseZoneFor_('화성', SAFETY_SUPPLY_ZONE, hs, '') === '', '화성(세부 없음) 사용자 안전용품 → 라인 빈칸');
  check(purchaseZoneFor_('평택', SAFETY_SUPPLY_ZONE, h2, '') === SAFETY_SUPPLY_ZONE, '평택 안전용품 → 라인 안전용품(기존과 같음)');
  check(purchaseZoneFor_('화성', SAFETY_STOCK_ZONE, h2, '') === SAFETY_STOCK_ZONE, '화성 안전재고 → 라인 안전재고');

  // 3) 유형 제안(실제 사용자재 시트 품목)
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const proposeFor = (site, line, equipNeedle) => {
    const sheet = ss.getSheetByName(usedMaterialsSheetName_(site));
    if (!sheet) return null;
    const item = readAll_(sheet).find(m => String(m['자재코드'] || '').trim() &&
      ruleNorm_(m['자재코드']) !== ruleNorm_(HQ_SAFETY_SUPPLY_VALUE) &&
      ruleList_(m['사용설비']).join(',') === ruleNorm_(equipNeedle));
    if (!item) return null;
    const row = { '구매경로': SAFETY_SUPPLY_ZONE, '라인': line, '자재코드': item['자재코드'], '자재명': item['자재명'] || item['품명'] || '',
      '특이사항1': '', '특이사항2': '', '비고': '' };
    const ctx = proposalContext_(site);
    return { item: String(item['자재코드']), p: proposeTypeForRow_(row, ctx), hq: isHqSafetySupplyRow_(row, ctx), ctx };
  };
  [['화성', '안전용품', 'H-06'], ['화성', '환경안전용품', 'H-07'], ['화성', '환경안전용품-공구', 'H-08'],
    ['평택', '안전용품', 'P-05'], ['평택', '환경안전용품-공구', 'P-06']].forEach(c => {
    const line = c[0] === '화성' ? 'H2' : SAFETY_SUPPLY_ZONE;
    const res = proposeFor(c[0], line, c[1]);
    if (!res) { out.push('-- ' + c[0] + ' 사용설비 "' + c[1] + '" 품목이 사용자재 시트에 없어 건너뜀'); return; }
    check(res.p.code === c[2], c[0] + ' 안전용품 라인 ' + line + ' / 사용설비 ' + c[1] + ' (' + res.item + ') → ' +
      (res.p.code || '(빈값)') + ' ' + res.p.state + ' (' + res.p.reason + ')' + (res.p.code === c[2] ? '' : ' / 기대 ' + c[2]));
  });
  // 본사 환경안전팀 지급 품목(자재코드 '환경안전용품')은 라인이 H2여도 구매경로로 재고사용 대상
  const hqCtx = proposalContext_('화성');
  check(isHqSafetySupplyRow_({ '구매경로': SAFETY_SUPPLY_ZONE, '라인': 'H2', '자재코드': HQ_SAFETY_SUPPLY_VALUE }, hqCtx) ===
    (countHqSafetySupplyItems_('화성') > 0), '화성 H2 환경안전팀 지급 품목 → 재고사용 판정(사용자재 대상 품목 ' + countHqSafetySupplyItems_('화성') + '개)');
  // 안전재고 메뉴
  const ss3 = proposeTypeForRow_({ '구매경로': SAFETY_STOCK_ZONE, '라인': SAFETY_STOCK_ZONE, '자재코드': '', '자재명': '' }, hqCtx);
  check(ss3.code === 'H-03', '화성 안전재고 메뉴 → ' + (ss3.code || '(빈값)') + ' (' + ss3.reason + ')');
  // 구매경로 열이 빈 예전 행도 라인 열로 같은 결과
  check(purchaseRouteOf_({ '라인': SAFETY_SUPPLY_ZONE }) === SAFETY_SUPPLY_ZONE && purchaseRouteOf_({ '라인': 'H2' }) === '' &&
    purchaseRouteOf_({ '구매경로': SAFETY_SUPPLY_ZONE, '라인': 'H2' }) === SAFETY_SUPPLY_ZONE, '구매경로 판정(열 우선, 빈 행은 라인 열)');

  // 4) 배치 묶음: H2 2건 + H3 1건, 같은 버튼 클릭 H-06 → 2묶음
  const t6 = findPurchaseType_('화성', 'H-06');
  out.push('-- 구매유형 H-06 라인분리=' + (t6 && t6.lineSplit ? 'Y' : 'N') + ', H-07=' +
    ((findPurchaseType_('화성', 'H-07') || {}).lineSplit ? 'Y' : 'N') + ', H-08=' + ((findPurchaseType_('화성', 'H-08') || {}).lineSplit ? 'Y' : 'N'));
  const fake = ['H2', 'H2', 'H3'].map(l => ({ '구매유형코드': 'H-06', '처리자': '테스트 2026-11-19 10:00:00', '라인': l, '긴급': '' }));
  const keys = fake.map(r => erpBatchGroupKey_('화성', r)).filter((k, i, a) => a.indexOf(k) === i);
  check(keys.length === 2, 'H2 2건 + H3 1건 H-06 → 청구서 ' + keys.length + '건 (' + keys.map(k => k.split('|').pop()).join(', ') + ')');
  check(isMissingSplitLine_(t6, { '라인': '' }), '라인분리 유형 + 라인 빈칸 → 등록 차단');
  return '[화성 세부사이트 · 구매경로 테스트]\n' + out.join('\n');
}

// 특이사항 단어 규칙 테스트(일반 라인 요청, 자재코드 없음 → 특이사항 규칙이 안 맞으면 '기본값').
// 하이닉스: 특이사항 단어 규칙 없음(해당 없음) — 테스트 케이스도 없음.
function testNoteWordRules_() {
  const cases = [
    ['이천', 'WIRE 교체', '기본값'],
    ['이천', '무상 교체', 'I-07'],
    ['이천', 'CS 무상', 'I-07'],
    ['청주', '무 상', 'C-05'],
    ['청주', '긴급', '기본값']
  ];
  const ctxs = {};
  const out = cases.map(c => {
    const ctx = ctxs[c[0]] || (ctxs[c[0]] = proposalContext_(c[0]));
    const p = proposeTypeForRow_({ '특이사항1': c[1], '특이사항2': '', '라인': '', '자재코드': '', '자재명': '', '비고': '' }, ctx);
    const got = String(p.reason || '').indexOf('특이사항') === 0 ? p.code : '기본값';
    const ok = got === c[2];
    return (ok ? 'OK ' : 'NG ') + c[0] + ' "' + c[1] + '" → ' + (p.code || '(빈값)') + ' (' + (p.reason || '-') + ')' + (ok ? '' : ' / 기대 ' + c[2]);
  });
  return '[테스트]\n' + out.join('\n');
}

// ------------------------- 공용 헬퍼 -------------------------

function erpStatusOf_(r) {
  return String(r['ERP상태'] || '').trim();
}

function isErpUrgentRow_(r) {
  return String(r['긴급'] || '').trim().toUpperCase() === 'Y';
}

function hasUrgentNote_(r) {
  return (String(r['특이사항1'] || '') + ' ' + String(r['특이사항2'] || '')).indexOf(ERP_URGENT_NOTE_KEYWORD) !== -1;
}

// 청구서 관리 대상: 입고확인에서 구매필요(X)로 확정됐고 아직 구매요청번호가 없는 건(=구매 다운로드 대상과 동일).
function isErpCandidateRow_(r) {
  // 세트 하위코드(입고 전용)는 ERP가 구매코드에 자동으로 붙이므로 우리가 올리지 않는다(이중 구매 방지).
  return !isReceiveOnlyRow_(r) && computeInboundStatus_(r).status === '구매대기';
}

const ERP_NO_LINE_MESSAGE = '라인 값이 없는 행(라인분리 유형) - 라인 열을 채운 뒤 다시 등록하세요';

// 라인분리=Y 유형인데 라인 열이 빈 행인지.
function isMissingSplitLine_(type, r) {
  return !!(type && type.lineSplit && !String(r['라인'] || '').trim());
}

// pending 배치 묶음 키: 같은 버튼 클릭(처리자 = 이름 + 처리 시각) + 같은 유형코드, 긴급은 일반과 따로(U/G).
// 라인분리=Y 유형은 라인 값(세부사이트 적용 사이트의 안전용품은 세부사이트)별로 더 나눈다.
// 환경안전 취합 행은 취합번호별로 따로 묶는다(취합번호 하나 = 청구서 1건).
function erpBatchGroupKey_(site, r) {
  const code = String(r['구매유형코드'] || '');
  const type = findPurchaseType_(site, code);
  const lineKey = type && type.lineSplit ? '|' + String(r['라인'] || '').trim() : '';
  const collectNo = String(r[ENV_COLLECT_NO_COLUMN] || '').trim();
  return (isErpUrgentRow_(r) ? 'U' : 'G') + '|' + String(r['처리자'] || '') + '|' + code + lineKey +
    (collectNo ? '|C:' + collectNo : '');
}

function parseErpVars_(v) {
  if (!v) return {};
  try {
    const o = JSON.parse(String(v));
    return o && typeof o === 'object' && !Array.isArray(o) ? o : {};
  } catch (e) {
    return {};
  }
}

function toTimeMs_(v) {
  if (v instanceof Date) return isNaN(v.getTime()) ? 0 : v.getTime();
  const s = String(v || '').trim();
  if (!s) return 0;
  const t = new Date(s.replace(' ', 'T')).getTime();
  return isNaN(t) ? 0 : t;
}

function fmtDateTime_(v) {
  const t = toTimeMs_(v);
  return t ? Utilities.formatDate(new Date(t), 'Asia/Seoul', 'yyyy-MM-dd HH:mm') : '';
}

// 여러 행의 ERP 열 값을 한 번의 getValues/setValues로 쓴다. updates = { 행번호: { 열이름: 값 } }.
// 범위 안에 ERP 열·스크립트 전용 열(Code.gs scriptOwnedPoColumns_)이 아닌 열이 끼어 있으면(수식 보호) 행별 쓰기로 대신한다.
function writeErpUpdates_(sheet, heads, updates) {
  const rowIdxs = Object.keys(updates).map(Number).filter(n => n >= 2);
  if (!rowIdxs.length) return;
  const colIdxs = [];
  rowIdxs.forEach(ri => Object.keys(updates[ri]).forEach(name => {
    const c = heads.indexOf(name);
    if (c === -1) throw new Error('"' + sheet.getName() + '" 시트에서 "' + name + '" 열을 찾을 수 없습니다.');
    if (colIdxs.indexOf(c) === -1) colIdxs.push(c);
  }));
  const minR = Math.min.apply(null, rowIdxs);
  const maxR = Math.max.apply(null, rowIdxs);
  const minC = Math.min.apply(null, colIdxs);
  const maxC = Math.max.apply(null, colIdxs);
  const spanHeads = heads.slice(minC, maxC + 1);
  const safe = ERP_COLUMNS.concat(scriptOwnedPoColumns_());
  if (spanHeads.some(h => safe.indexOf(h) === -1)) {
    rowIdxs.forEach(ri => updateRow_(sheet, ri, updates[ri]));
    return;
  }
  const range = sheet.getRange(minR, minC + 1, maxR - minR + 1, maxC - minC + 1);
  const values = range.getValues();
  rowIdxs.forEach(ri => {
    const u = updates[ri];
    Object.keys(u).forEach(name => { values[ri - minR][heads.indexOf(name) - minC] = u[name]; });
  });
  range.setValues(values);
}

function erpFlagKey_(scope, site) {
  return (scope === 'urgent' ? 'ERP_PENDING_URGENT_' : 'ERP_PENDING_ALL_') + site;
}

function erpInflightKey_(site) {
  return 'ERP_INFLIGHT_' + site;
}

// 시트 행 기준으로 사이트의 pending 플래그를 다시 계산해 캐시에 넣는다.
//  - URGENT: 긴급=Y 대기 건이 있으면 1 / ALL: 대기 건이 있으면 1
//  - INFLIGHT: 가장 오래된 등록중 건의 ERP처리일시(ms), 없으면 0 (20분 초과 되돌림 확인용)
function refreshErpFlags_(site, rows) {
  let urgent = false;
  let all = false;
  let oldestRunning = 0;
  rows.forEach(r => {
    const st = erpStatusOf_(r);
    if (st === ERP_STATUS.WAITING) {
      all = true;
      if (isErpUrgentRow_(r)) urgent = true;
    } else if (st === ERP_STATUS.RUNNING) {
      const t = toTimeMs_(r['ERP처리일시']) || 1;
      if (!oldestRunning || t < oldestRunning) oldestRunning = t;
    }
  });
  const flags = {};
  flags[erpFlagKey_('urgent', site)] = urgent ? '1' : '0';
  flags[erpFlagKey_('all', site)] = all ? '1' : '0';
  flags[erpInflightKey_(site)] = String(oldestRunning || 0);
  CacheService.getScriptCache().putAll(flags, ERP_FLAG_TTL_SEC);
}

function setErpPendingFlags_(site, urgent) {
  const flags = {};
  flags[erpFlagKey_('all', site)] = '1';
  if (urgent) flags[erpFlagKey_('urgent', site)] = '1';
  CacheService.getScriptCache().putAll(flags, ERP_FLAG_TTL_SEC);
}

function erpAlertEmail_(site) {
  const props = PropertiesService.getScriptProperties();
  return props.getProperty('ERP_ALERT_EMAIL_' + site) || props.getProperty('ERP_ALERT_EMAIL') || '';
}

function sendErpAlert_(site, subject, body) {
  const to = erpAlertEmail_(site);
  if (!to) {
    Logger.log('ERP 알림 수신자 미설정(' + site + '): ' + subject);
    return false;
  }
  try {
    MailApp.sendEmail(to, subject, body);
    return true;
  } catch (e) {
    Logger.log('ERP 알림 메일 실패: ' + (e && e.message || e));
    return false;
  }
}

function erpTokenOk_(token) {
  const expected = PropertiesService.getScriptProperties().getProperty('ERP_BOT_TOKEN') || '';
  return !!expected && String(token || '') === expected;
}

// pending 전용: sites가 비었거나 이천/청주/용인이 아닌 값이 하나라도 있으면 null(전체로 바꾸지 않는다).
function parseErpSitesStrict_(v) {
  const list = (Array.isArray(v) ? v : String(v == null ? '' : v).split(','))
    .map(s => String(s == null ? '' : s).trim()).filter(Boolean);
  if (!list.length || list.some(s => SITES.indexOf(s) === -1)) return null;
  return list.filter((s, i) => list.indexOf(s) === i);
}

function parseErpSites_(v) {
  const list = Array.isArray(v) ? v : String(v || '').split(',');
  const sites = list.map(s => String(s || '').trim()).filter(s => SITES.indexOf(s) !== -1);
  return sites.length ? sites.filter((s, i) => sites.indexOf(s) === i) : SITES.slice();
}

// ------------------------- PWA: 청구서 관리 -------------------------

// 청구서 관리 사용 권한과 담당 사이트. multi=true면 사이트 선택 가능(관리자 또는 사이트='전체').
function erpAccess_(pin) {
  const user = handleLogin_(pin);
  const isAdmin = user.role === ERP_ADMIN_ROLE;
  if (!isAdmin && user.role !== ERP_SITE_MANAGER_ROLE) {
    throw new Error('청구서 관리는 관리자와 자재관리자만 사용할 수 있습니다.');
  }
  if (isAdmin || user.site === ERP_SITE_ALL) return { user, multi: true, sites: ERP_SITES.slice() };
  if (!user.site) throw new Error('유저 시트에 사이트를 지정해 주세요');
  if (SITES.indexOf(user.site) === -1) throw new Error('유저 시트의 사이트 값이 올바르지 않습니다: ' + user.site);
  return { user, multi: false, sites: [user.site] };
}

// 요청한 사이트를 권한에 맞게 정한다. 자재관리자는 자기 사이트로 고정, 관리자는 선택 사이트(없으면 첫 사이트).
// lenient=true(목록 조회)면 담당이 아닌 사이트를 요청해도 오류 없이 담당 사이트를 돌려준다
// (PWA는 처음 들어올 때 상단에서 고른 사이트를 보내므로).
function resolveErpSite_(access, requested, lenient) {
  const site = String(requested || '').trim();
  if (access.sites.indexOf(site) !== -1) return site;
  if (!access.multi && site && !lenient) throw new Error('담당 사이트(' + access.sites[0] + ')만 처리할 수 있습니다.');
  return access.sites[0];
}

function erpBotStatus_(site) {
  const raw = PropertiesService.getScriptProperties().getProperty('ERP_BOT_LAST_' + site);
  let last = null;
  try { last = raw ? JSON.parse(raw) : null; } catch (e) { last = null; }
  if (!last || !last.at) return { site, at: 0, time: '', state: '', pc: '', message: '', offline: true, never: true };
  return {
    site,
    at: last.at,
    time: Utilities.formatDate(new Date(last.at), 'Asia/Seoul', 'MM-dd HH:mm'),
    state: last.state || '',
    pc: last.pc || '',
    message: last.message || '',
    offline: Date.now() - last.at > ERP_BOT_OFFLINE_MS,
    never: false
  };
}

// 화면에 보여 줄 유형/상태/제안근거.
//  - 확인필요 행: 유형 빈값 그대로(기본값으로 채우지 않음)
//  - 제안이 기록되지 않은 행(isUnproposedRow_): ctx가 있으면 규칙을 적용한 결과를 보여 준다(시트는 그대로,
//    '제안 다시 계산'이나 유형 저장 때 기록됨). ctx가 없거나 맞는 규칙이 없으면 사이트 기본 유형(근거 '기본값').
function erpRowTypeView_(r, defaultType, ctx) {
  const code = String(r['구매유형코드'] || '').trim();
  const state = String(r['유형상태'] || '').trim();
  const reason = String(r['제안근거'] || '').trim();
  if (code) return { code, state: state || TYPE_STATE.PROPOSED, reason };
  if (state === TYPE_STATE.NEEDS_CHECK) return { code: '', state, reason: reason || '확인필요' };
  if (ctx && !state) {
    const p = proposeTypeForRow_(r, ctx);
    if (p.code || p.state) return { code: p.code, state: p.state, reason: p.reason };
  }
  if (defaultType) return { code: defaultType.code, state: TYPE_STATE.PROPOSED, reason: '기본값' };
  return { code: '', state: '', reason };
}

function erpRowToView_(r, defaultType, ctx) {
  const tv = erpRowTypeView_(r, defaultType, ctx);
  return {
    rowIndex: r._row,
    requestDate: sheetDateStr_(r['요청일자']),
    dueDate: sheetDateStr_(r['필요일자']),
    requester: r['신청자'] || '',
    zone: r['라인'] || '',
    itemId: String(r['자재코드'] || ''),
    itemName: r['자재명'] || '',
    spec: r['규격'] || '',
    qty: Number(r['요청수량']) || 0,
    note1: r['특이사항1'] || '',
    note2: r['특이사항2'] || '',
    lineOrderNo: r['라인구매번호'] || '',
    typeCode: tv.code,
    typeState: tv.state,
    typeReason: tv.reason,
    vars: parseErpVars_(r['명칭변수']),
    urgent: isErpUrgentRow_(r),
    urgentNote: hasUrgentNote_(r),
    erpStatus: erpStatusOf_(r),
    erpTitle: r['ERP명칭'] || '',
    erpMessage: r['ERP메시지'] || '',
    erpAt: fmtDateTime_(r['ERP처리일시']),
    purchaseReqNo: String(r[PURCHASE_REQ_NO_COLUMN] || '').trim(),
    // 완료됐는데 구매요청번호가 비어 있는 행(화면에서 노란색 + 직접 입력).
    needsPurchaseReqNo: erpStatusOf_(r) === ERP_STATUS.DONE && !String(r[PURCHASE_REQ_NO_COLUMN] || '').trim(),
    batchId: r['배치ID'] || '',
    handler: r['처리자'] || '',
    collectNo: String(r[ENV_COLLECT_NO_COLUMN] || '').trim()
  };
}

function compareErpRows_(a, b) {
  if (a.urgentNote !== b.urgentNote) return a.urgentNote ? -1 : 1;
  if (a.requestDate !== b.requestDate) return a.requestDate < b.requestDate ? 1 : -1;
  return b.rowIndex - a.rowIndex;
}

// 청구서 관리 화면 데이터. rows = 미등록(ERP상태 빈값/실패) 구매대기 건, progress = 대기/등록중 + 최근 완료 건.
function erpRequestList_(requestedSite, pin) {
  const access = erpAccess_(pin);
  const site = resolveErpSite_(access, requestedSite, true);
  const types = purchaseTypesForSite_(site);
  const defaultType = types.find(t => t.isDefault && t.enabled) || null;
  const all = readAll_(sheet_(poInSheetName_(site)));
  const doneSince = Date.now() - ERP_DONE_VIEW_DAYS * 24 * 60 * 60 * 1000;

  const rows = [];
  const progress = [];
  const ctx = proposalContext_(site);
  all.forEach(r => {
    const st = erpStatusOf_(r);
    if (st === '' || st === ERP_STATUS.FAILED) {
      if (!isCancelledRow_(r) && isErpCandidateRow_(r)) rows.push(erpRowToView_(r, defaultType, ctx));
    } else if (st === ERP_STATUS.WAITING || st === ERP_STATUS.RUNNING ||
      (st === ERP_STATUS.DONE && toTimeMs_(r['ERP처리일시']) >= doneSince)) {
      progress.push(erpRowToView_(r, defaultType));
    }
  });
  // 명칭 미리보기용 청구서표기(구매라인 시트, 표에 없으면 라인 값 그대로).
  const lineList = loadPurchaseLines_();
  rows.concat(progress).forEach(v => { v.zoneLabel = purchaseLineInfo_(site, v.zone, lineList).label; });
  rows.sort(compareErpRows_);
  progress.sort((a, b) => (a.erpAt < b.erpAt ? 1 : a.erpAt > b.erpAt ? -1 : b.rowIndex - a.rowIndex));

  return {
    site,
    types,
    rows,
    progress,
    bot: erpBotStatus_(site),
    // 사이트 선택이 가능한 사용자(관리자)는 상단에 모든 사이트의 PC 상태를 함께 표시한다.
    bots: access.multi ? access.sites.map(erpBotStatus_) : [erpBotStatus_(site)],
    sites: access.sites,
    canSelectSite: access.multi,
    canRepropose: access.user.role === ERP_ADMIN_ROLE
  };
}

/**
 * 청구서 관리 화면의 버튼 3개.
 * body: { site, pin, mode: 'save'|'register'|'urgent'|'retry', items: [{rowIndex, itemId}], typeCode?, vars? }
 *  - typeCode가 있으면 선택한 모든 행에 그 유형을, 없으면 각 행의 현재(제안/확정) 유형을 쓴다.
 *  - vars가 있으면(객체) 그 유형의 입력 변수만 골라 명칭변수에 저장하고, 없으면 각 행의 기존 값을 유지한다.
 *  - save    : 유형상태=확정, 명칭변수 저장 (ERP상태 그대로)
 *  - register: + ERP상태=대기, 긴급=빈값
 *  - urgent  : + ERP상태=대기, 긴급=Y
 *  - retry   : ERP상태 '실패' 행만. ERP상태를 빈칸으로 되돌려 다음 청구서등록 실행(scope=auto) 때 자동 대상이 되게 한다.
 * 화면은 2026-12 자동 등록 전환 후 save / urgent / retry만 쓴다(register는 예전 화면 호환용으로 남겨 둠).
 */
function erpUpdateRequests_(body) {
  const lock = scriptLock_();
  lock.waitLock(30000);
  try {
    const access = erpAccess_(body.pin);
    const user = access.user;
    const site = resolveErpSite_(access, body.site);
    if (String(body.site || '').trim() !== site) throw new Error('사이트가 바뀌었습니다. 목록을 새로고침하세요.');
    const mode = String(body.mode || '');
    if (['save', 'register', 'urgent', 'retry'].indexOf(mode) === -1) throw new Error('올바르지 않은 처리 방식입니다.');
    const items = Array.isArray(body.items) ? body.items : [];
    if (!items.length) throw new Error('선택한 행이 없습니다.');
    if (mode === 'retry') return erpRetryFailed_(access, site, items);

    const typeCode = String(body.typeCode || '').trim();
    const forcedType = typeCode ? findPurchaseType_(site, typeCode) : null;
    if (typeCode && !forcedType) throw new Error('구매유형을 찾을 수 없습니다: ' + typeCode);
    const defaultType = defaultPurchaseType_(site);
    const hasVars = body.vars && typeof body.vars === 'object' && !Array.isArray(body.vars);

    const sheet = sheet_(poInSheetName_(site));
    const heads = headers_(sheet);
    let ctxCache = null;
    const proposalCtx = () => ctxCache || (ctxCache = proposalContext_(site));
    const byRow = {};
    readAll_(sheet).forEach(r => { byRow[r._row] = r; });

    const now = new Date();
    const handler = user.name + ' ' + Utilities.formatDate(now, 'Asia/Seoul', 'yyyy-MM-dd HH:mm:ss');
    const updates = {};
    const touched = [];
    const noLine = [];
    items.forEach(it => {
      const r = byRow[Number(it.rowIndex)];
      if (!r || normalizeMaterialCode_(r['자재코드']) !== normalizeMaterialCode_(it.itemId)) {
        throw new Error('요청을 찾을 수 없습니다(시트가 바뀌었을 수 있습니다). 목록을 새로고침하세요.');
      }
      const label = (r['자재명'] || r['자재코드']) + ' (' + r._row + '행)';
      const st = erpStatusOf_(r);
      if (ERP_LOCKED_STATUSES.indexOf(st) !== -1) throw new Error('이미 ERP ' + st + ' 상태라 수정할 수 없습니다: ' + label);
      if (isCancelledRow_(r) || !isErpCandidateRow_(r)) throw new Error('구매대기 상태가 아니라 처리할 수 없습니다: ' + label);

      // 유형을 고르지 않았으면 행의 현재 유형을 쓴다. 확인필요 행과 조건표에서 삭제된 유형의 행은
      // 기본값으로 넘기지 않는다(자재관리자가 직접 골라야 함).
      const storedCode = String(r['구매유형코드'] || '').trim();
      const storedState = String(r['유형상태'] || '').trim();
      let type = forcedType;
      if (!type && storedCode) {
        type = findPurchaseType_(site, storedCode);
        if (!type) throw new Error('구매유형 시트에 없는 유형(' + storedCode + ')입니다. 유형을 다시 선택하세요: ' + label);
      }
      if (!type && storedState === TYPE_STATE.NEEDS_CHECK) throw new Error('확인필요 행입니다. 구매유형을 선택하세요: ' + label);
      let autoReason = '기본값';
      if (!type && isUnproposedRow_(r)) {
        // 제안이 기록되지 않은 행은 화면에 보인 것과 같이 규칙으로 정한다(안전용품 미매칭은 확인필요로 막음).
        const p = proposeTypeForRow_(r, proposalCtx());
        if (p.state === TYPE_STATE.NEEDS_CHECK) throw new Error('확인필요 행입니다(' + p.reason + '). 구매유형을 선택하세요: ' + label);
        if (p.code) { type = findPurchaseType_(site, p.code); autoReason = p.reason; }
      }
      if (!type) type = defaultType;
      if (!type) throw new Error('구매유형을 선택하세요: ' + label);
      if (!type.enabled) throw new Error('사용하지 않는 구매유형입니다(' + type.code + '): ' + label);
      if (mode !== 'save' && type.incomplete) {
        throw new Error(type.code + ' ' + type.name + ': 구매유형 시트에서 조건을 채워주세요 (' + type.missing.join(', ') + ')');
      }
      // 신규 자재 구매요청(임시 자재코드 NEW-…)은 실제 자재코드로 바꾼 뒤에만 청구서 등록할 수 있다.
      if (mode !== 'save' && isTempItemCode_(r['자재코드'])) {
        throw new Error('임시 자재코드(' + r['자재코드'] + ')입니다. 구매발주및입고 시트에서 실제 자재코드로 바꾼 뒤 등록하세요: ' + label);
      }
      // 라인분리=Y 유형은 라인별로 청구서를 나누므로 라인 값이 없는 행은 등록하지 않는다
      // (예: 세부사이트 적용 사이트에서 Users 사이트에 세부사이트가 없는 요청자의 안전용품 요청).
      if (mode !== 'save' && isMissingSplitLine_(type, r)) noLine.push(label);

      let vars = parseErpVars_(r['명칭변수']);
      if (hasVars) {
        vars = {};
        type.inputVars.forEach(v => {
          const val = String(body.vars[v] == null ? '' : body.vars[v]).trim();
          if (val) vars[v] = val;
        });
      }

      const u = {
        '구매유형코드': type.code,
        '유형상태': TYPE_STATE.CONFIRMED,
        '명칭변수': Object.keys(vars).length ? JSON.stringify(vars) : '',
        '처리자': handler
      };
      // 제안과 다른 유형으로 바꿨으면 근거를 '직접 지정'으로 남긴다(같으면 원래 근거 유지).
      if (type.code !== storedCode) u['제안근거'] = forcedType ? TYPE_REASON_MANUAL : autoReason;
      if (mode !== 'save') {
        u['ERP상태'] = ERP_STATUS.WAITING;
        u['긴급'] = mode === 'urgent' ? 'Y' : '';
        u['ERP명칭'] = '';
        u['ERP메시지'] = '';
        u['ERP처리일시'] = '';
        u['배치ID'] = '';
      }
      updates[r._row] = u;
      Object.keys(u).forEach(k => { r[k] = u[k]; });
      touched.push(r);
    });
    // 환경안전 취합 건은 취합번호 하나가 청구서 1건이므로, 같은 취합번호의 미등록 행을 모두 함께 골라야 등록한다
    // (일부만 등록하면 한 취합이 청구서 여러 건으로 갈라진다).
    if (mode !== 'save') {
      const chosen = {};
      touched.forEach(r => { chosen[r._row] = true; });
      const partial = [];
      touched.forEach(r => {
        const no = String(r[ENV_COLLECT_NO_COLUMN] || '').trim();
        if (!no || partial.indexOf(no) !== -1) return;
        const missing = Object.keys(byRow).map(k => byRow[k]).filter(o =>
          String(o[ENV_COLLECT_NO_COLUMN] || '').trim() === no && !chosen[o._row] && !isCancelledRow_(o) &&
          isErpCandidateRow_(o) && ERP_LOCKED_STATUSES.indexOf(erpStatusOf_(o)) === -1);
        if (missing.length) partial.push(no + '(빠진 ' + missing.length + '건)');
      });
      if (partial.length) {
        throw new Error('환경안전 취합 건은 같은 취합번호의 요청을 모두 골라서 등록하세요: ' + partial.join(', '));
      }
    }
    if (noLine.length) {
      throw new Error('라인 값이 없는 행이 있어 등록할 수 없습니다(라인분리 유형은 라인별로 청구서를 나눕니다). ' +
        '시트의 라인 열을 채우거나(세부사이트 적용 사이트의 안전용품: 요청자 세부사이트) 유형을 바꾸세요: ' + noLine.join(', '));
    }

    writeErpUpdates_(sheet, heads, updates);
    if (mode !== 'save') setErpPendingFlags_(site, mode === 'urgent');

    const viewDefault = defaultPurchaseType_(site);
    return { count: touched.length, mode, rows: touched.map(r => erpRowToView_(r, viewDefault)), bot: erpBotStatus_(site) };
  } finally {
    lock.releaseLock();
  }
}

// [다시 등록]: 실패 행의 ERP상태를 빈칸으로 되돌린다(다음 청구서등록 실행 때 자동 대상). 잠금은 호출한 쪽(erpUpdateRequests_)이 잡는다.
function erpRetryFailed_(access, site, items) {
  const sheet = sheet_(poInSheetName_(site));
  const heads = headers_(sheet);
  const byRow = {};
  readAll_(sheet).forEach(r => { byRow[r._row] = r; });
  const handler = access.user.name + ' ' + Utilities.formatDate(new Date(), 'Asia/Seoul', 'yyyy-MM-dd HH:mm:ss');
  const updates = {};
  const touched = [];
  items.forEach(it => {
    const r = byRow[Number(it.rowIndex)];
    if (!r || normalizeMaterialCode_(r['자재코드']) !== normalizeMaterialCode_(it.itemId)) {
      throw new Error('요청을 찾을 수 없습니다(시트가 바뀌었을 수 있습니다). 목록을 새로고침하세요.');
    }
    if (erpStatusOf_(r) !== ERP_STATUS.FAILED) throw new Error('ERP 실패 행만 다시 등록할 수 있습니다: ' + erpRowLabel_(r));
    // 긴급(Y)은 그대로 둔다. ERP메시지는 지워 화면에서 실패 사유가 사라지게 한다.
    const u = { 'ERP상태': '', 'ERP명칭': '', 'ERP메시지': '', 'ERP처리일시': '', '배치ID': '', '처리자': handler };
    updates[r._row] = u;
    Object.keys(u).forEach(k => { r[k] = u[k]; });
    touched.push(r);
  });
  writeErpUpdates_(sheet, heads, updates);
  const viewDefault = defaultPurchaseType_(site);
  return { count: touched.length, mode: 'retry', rows: touched.map(r => erpRowToView_(r, viewDefault)), bot: erpBotStatus_(site) };
}

/**
 * 청구서 관리 화면: 완료됐는데 구매요청번호가 빈 행에 번호를 직접 입력한다(관리자/자재관리자).
 * body: { site, pin, rowIndex, itemId, purchaseNo }
 * 그 행과 같은 배치ID의 완료 행 전체에 함께 기록한다(이미 다른 번호가 있는 행은 건너뛰고 ERP메시지에 남김).
 */
function erpSetPurchaseNo_(body) {
  const lock = scriptLock_();
  lock.waitLock(30000);
  try {
    const access = erpAccess_(body.pin);
    const site = resolveErpSite_(access, body.site);
    if (String(body.site || '').trim() !== site) throw new Error('사이트가 바뀌었습니다. 목록을 새로고침하세요.');
    const number = String(body.purchaseNo || '').trim().toUpperCase();
    if (!PURCHASE_REQ_NO_PATTERN.test(number)) throw new Error('구매요청번호 형식이 올바르지 않습니다(예: PR26-1113-0041).');

    const sheet = sheet_(poInSheetName_(site));
    const heads = headers_(sheet);
    const rows = readAll_(sheet);
    const target = rows.find(r => r._row === Number(body.rowIndex));
    if (!target || normalizeMaterialCode_(target['자재코드']) !== normalizeMaterialCode_(body.itemId)) {
      throw new Error('요청을 찾을 수 없습니다(시트가 바뀌었을 수 있습니다). 목록을 새로고침하세요.');
    }
    if (erpStatusOf_(target) !== ERP_STATUS.DONE) throw new Error('ERP 완료 행만 구매요청번호를 입력할 수 있습니다.');
    const current = String(target[PURCHASE_REQ_NO_COLUMN] || '').trim();
    if (current) throw new Error('이미 구매요청번호가 있습니다: ' + current);

    const batchId = String(target['배치ID'] || '').trim();
    const group = batchId
      ? rows.filter(r => String(r['배치ID'] || '').trim() === batchId && erpStatusOf_(r) === ERP_STATUS.DONE)
      : [target];
    const stamp = access.user.name + ' ' + Utilities.formatDate(new Date(), 'Asia/Seoul', 'yyyy-MM-dd HH:mm');
    const updates = {};
    const numberRows = [];
    let conflicts = 0;
    group.forEach(r => {
      const existing = String(r[PURCHASE_REQ_NO_COLUMN] || '').trim();
      if (!existing) {
        numberRows.push(r._row);
        updates[r._row] = { 'ERP메시지': '구매요청번호 직접 입력: ' + stamp };
      } else if (existing.toUpperCase() !== number) {
        conflicts++;
        updates[r._row] = { 'ERP메시지': '기존 번호 있음: ' + existing + ' (입력 번호 ' + number + ')' };
      }
    });
    writeErpUpdates_(sheet, heads, updates);
    writePurchaseReqNo_(sheet, heads, numberRows, number);
    copySubCodePurchaseNosSafe_(site);
    return { site, batchId, purchaseNo: number, count: numberRows.length, conflicts };
  } finally {
    lock.releaseLock();
  }
}

// ------------------------- 필요일자 기본값 · 휴일 판정 -------------------------
// 날짜는 'yyyy-MM-dd' 문자열로 계산한다(UTC 산술이라 시간대와 무관).

function ymdAddDays_(ymd, n) {
  const p = String(ymd).split('-').map(Number);
  return new Date(Date.UTC(p[0], p[1] - 1, p[2] + n)).toISOString().slice(0, 10);
}

function ymdWeekday_(ymd) {
  const p = String(ymd).split('-').map(Number);
  return new Date(Date.UTC(p[0], p[1] - 1, p[2])).getUTCDay();
}

// 시트에 쓸 Date(스크립트 시간대 Asia/Seoul 자정).
function ymdToSheetDate_(ymd) {
  const p = String(ymd).split('-').map(Number);
  return new Date(p[0], p[1] - 1, p[2]);
}

function isBlankDueDate_(v) {
  return v === null || v === undefined || String(v).trim() === '' || (v instanceof Date && isNaN(v.getTime()));
}

// 공휴일 캘린더에서 그 해의 공휴일('yyyy-MM-dd' → 이름)을 읽는다. '기념일'(어버이날 등 쉬지 않는 날)은 뺀다.
function fetchKrPublicHolidays_(year) {
  const cal = CalendarApp.getCalendarById(KR_HOLIDAY_CALENDAR_ID);
  if (!cal) throw new Error('공휴일 캘린더를 찾을 수 없습니다(Google 캘린더에 "대한민국의 휴일" 추가 필요)');
  const days = {};
  cal.getEvents(new Date(year, 0, 1), new Date(year + 1, 0, 1)).forEach(ev => {
    const desc = String(ev.getDescription() || '');
    if (/기념일|observance/i.test(desc)) return;
    const title = ev.getTitle();
    const start = ev.isAllDayEvent() ? ev.getAllDayStartDate() : ev.getStartTime();
    const end = ev.isAllDayEvent() ? ev.getAllDayEndDate() : null;
    let ymd = Utilities.formatDate(start, 'Asia/Seoul', 'yyyy-MM-dd');
    const endYmd = end ? Utilities.formatDate(end, 'Asia/Seoul', 'yyyy-MM-dd') : ymdAddDays_(ymd, 1);
    for (let i = 0; i < 31 && ymd < endYmd; i++, ymd = ymdAddDays_(ymd, 1)) days[ymd] = title;
  });
  return days;
}

// 연도별 공휴일. 하루가 지나지 않았으면 저장값을 쓰고, 다시 읽다 실패하면 이전 저장값을 쓴다.
// 저장값도 없으면 null(호출 쪽에서 토·일·휴일 시트만으로 판정).
function krPublicHolidays_(year) {
  const props = PropertiesService.getScriptProperties();
  const key = KR_HOLIDAY_PROP_PREFIX + year;
  let saved = null;
  try { saved = JSON.parse(props.getProperty(key) || 'null'); } catch (e) { saved = null; }
  if (saved && saved.days && Date.now() - (saved.at || 0) < KR_HOLIDAY_REFRESH_MS) return saved.days;
  try {
    const days = fetchKrPublicHolidays_(year);
    props.setProperty(key, JSON.stringify({ at: Date.now(), days }));
    return days;
  } catch (err) {
    Logger.log('공휴일 캘린더 읽기 실패(' + year + '): ' + (err && err.message || err));
    return saved && saved.days ? saved.days : null;
  }
}

// 휴일 시트의 날짜 → 설명. 시트가 없으면 빈 값.
function companyHolidays_() {
  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(HOLIDAY_SHEET_NAME);
  const days = {};
  if (!sheet || sheet.getLastRow() < 2) return days;
  sheet.getRange(2, 1, sheet.getLastRow() - 1, 2).getValues().forEach(row => {
    const ymd = sheetDateStr_(row[0]).replace(/[./]/g, '-');
    if (/^\d{4}-\d{2}-\d{2}$/.test(ymd)) days[ymd] = String(row[1] || '회사 휴무');
  });
  return days;
}

// 휴일 판정 컨텍스트(배치 묶음 하나 동안 재사용). calendarFailed: 공휴일을 확인하지 못한 연도가 있었는지.
function holidayContext_() {
  const company = companyHolidays_();
  const byYear = {};
  const ctx = {
    calendarFailed: false,
    reason(ymd) {
      const wd = ymdWeekday_(ymd);
      if (wd === 0 || wd === 6) return wd === 0 ? '일요일' : '토요일';
      if (company[ymd]) return company[ymd];
      const year = Number(ymd.slice(0, 4));
      if (!(year in byYear)) byYear[year] = krPublicHolidays_(year);
      if (!byYear[year]) { ctx.calendarFailed = true; return ''; }
      return byYear[year][ymd] || '';
    },
    isHoliday(ymd) { return !!ctx.reason(ymd); }
  };
  return ctx;
}

function nextBusinessDay_(ymd, hctx) {
  let d = ymd;
  for (let i = 0; i < 60 && hctx.isHoliday(d); i++) d = ymdAddDays_(d, 1);
  return d;
}

// 필요일자 기본값: 일반 = 오늘 + 14일, 긴급 = 오늘 + 1일, 휴일이면 그다음 첫 평일.
function defaultErpDueYmd_(todayYmd, urgent, hctx) {
  return nextBusinessDay_(ymdAddDays_(todayYmd, urgent ? ERP_DUE_DAYS_URGENT : ERP_DUE_DAYS_NORMAL), hctx);
}

// 배치 행 중 필요일자가 빈 행에 기본값을 채운 복사본을 돌려준다(시트는 fillErpDueDates_가 따로 기록).
// 반환: { rows: 엑셀용 행, blankRows: 빈칸이던 원래 행, dueYmd, calendarFailed }
function applyErpDefaultDueDates_(rows, urgent, todayYmd, getHctx) {
  const blankRows = rows.filter(r => isBlankDueDate_(r['필요일자']));
  if (!blankRows.length) return { rows, blankRows, dueYmd: '', calendarFailed: false };
  const hctx = getHctx();
  const dueYmd = defaultErpDueYmd_(todayYmd, urgent, hctx);
  const dueDate = ymdToSheetDate_(dueYmd);
  return {
    rows: rows.map(r => (blankRows.indexOf(r) !== -1 ? Object.assign({}, r, { '필요일자': dueDate }) : r)),
    blankRows,
    dueYmd,
    calendarFailed: hctx.calendarFailed
  };
}

// 엑셀에 채운 필요일자를 시트의 빈 칸에도 기록한다(이미 날짜가 있는 칸은 그대로).
// 그 사이 행이 바뀌었을 수 있으므로 배치ID가 같은 행만 쓴다. 캘린더 확인 실패 시 ERP메시지에 남긴다.
function fillErpDueDates_(site, batchId, rowIdxs, dueYmd, calendarFailed) {
  if (!rowIdxs.length) return;
  const lock = scriptLock_();
  lock.waitLock(20000);
  try {
    const sheet = sheet_(poInSheetName_(site));
    const heads = headers_(sheet);
    const dueCol = heads.indexOf('필요일자') + 1;
    const batchCol = heads.indexOf('배치ID') + 1;
    const msgCol = heads.indexOf('ERP메시지') + 1;
    if (!dueCol || !batchCol || !msgCol) throw new Error('필요일자/배치ID/ERP메시지 열을 찾을 수 없습니다.');
    rowIdxs.forEach(ri => {
      if (String(sheet.getRange(ri, batchCol).getValue() || '').trim() !== batchId) return;
      const dueCell = sheet.getRange(ri, dueCol);
      if (isBlankDueDate_(dueCell.getValue())) dueCell.setValue(ymdToSheetDate_(dueYmd));
      if (calendarFailed) {
        const msgCell = sheet.getRange(ri, msgCol);
        const cur = String(msgCell.getValue() || '');
        if (cur.indexOf(ERP_HOLIDAY_FAIL_MESSAGE) === -1) msgCell.setValue(cur ? ERP_HOLIDAY_FAIL_MESSAGE + ' / ' + cur : ERP_HOLIDAY_FAIL_MESSAGE);
      }
    });
  } finally {
    lock.releaseLock();
  }
}

/**
 * 휴일 시트를 만들고(없을 때만, 빈 시트) 공휴일 캘린더를 읽어 본다.
 * 편집기에서 한 번 실행하면 캘린더 읽기 권한 승인 창이 뜬다(배포 전에 필요).
 */
function setupHolidaySheet() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const lines = [];
  if (ss.getSheetByName(HOLIDAY_SHEET_NAME)) {
    lines.push('휴일 시트가 이미 있어 그대로 두었습니다.');
  } else {
    const sheet = ss.insertSheet(HOLIDAY_SHEET_NAME);
    writeSheetHeader_(sheet, HOLIDAY_SHEET_HEADERS, [1]);
    lines.push('휴일 시트 생성(날짜 | 설명) — 회사 휴무일을 적어 주세요.');
  }
  const year = Number(Utilities.formatDate(new Date(), 'Asia/Seoul', 'yyyy'));
  [year, year + 1].forEach(y => {
    try {
      const days = fetchKrPublicHolidays_(y);
      PropertiesService.getScriptProperties().setProperty(KR_HOLIDAY_PROP_PREFIX + y, JSON.stringify({ at: Date.now(), days }));
      const keys = Object.keys(days).sort();
      lines.push(y + '년 공휴일 ' + keys.length + '일: ' + keys.map(k => k.slice(5) + ' ' + days[k]).join(', '));
    } catch (err) {
      lines.push(y + '년 공휴일 캘린더 읽기 실패: ' + (err && err.message || err));
    }
  });
  const msg = lines.join('\n');
  Logger.log(msg);
  return msg;
}

function setupHolidaySheetFromMenu() {
  SpreadsheetApp.getUi().alert(setupHolidaySheet());
}

// ------------------------- ERP 자동등록 PC API -------------------------

/**
 * pending 공통: 시트 행(rows, 제자리 변경)으로 이번에 가져갈 묶음을 계산한다. 시트 쓰기는 하지 않고 updates로 돌려준다.
 *  1) 등록중인데 20분 넘게 결과가 없는 행 → 대기
 *  2) scope=auto면 판정된 구매 건(빈칸)을 대기로 올림(erpAutoPromote_) / 준비가 안 된 행은 실패
 *  3) 대기 행을 erpBatchGroupKey_로 묶음(긴급 먼저)
 * 반환 { updates: {행번호: {열: 값}}, groups: {key: [행]}, order: [key], failed: [{row, label, message}], skipped: {사유: 건수} }
 */
function erpCollectPendingGroups_(site, rows, scope, now) {
  const updates = {};
  const failed = [];
  const skipped = {};
  // 등록중인데 20분 넘게 결과가 없는 행은 대기로 되돌린다. 배치ID는 남겨 두어, 늦게 도착한
  // 결과도 다시 가져가기 전까지는 받아들인다(중복 등록 방지).
  rows.forEach(r => {
    if (erpStatusOf_(r) !== ERP_STATUS.RUNNING) return;
    const t = toTimeMs_(r['ERP처리일시']);
    if (t && now - t <= ERP_STALE_MS) return;
    updates[r._row] = { 'ERP상태': ERP_STATUS.WAITING, 'ERP메시지': '20분 동안 결과가 없어 대기로 되돌림' };
    r['ERP상태'] = ERP_STATUS.WAITING;
  });

  if (scope === 'auto') erpAutoPromote_(site, rows, now, updates, failed, skipped);

  const waiting = rows.filter(r => erpStatusOf_(r) === ERP_STATUS.WAITING && (scope !== 'urgent' || isErpUrgentRow_(r)));
  // 같은 버튼 클릭(처리자 = 이름 + 처리 시각) + 같은 유형코드끼리 한 배치. 긴급은 일반과 섞지 않는다.
  // 라인분리=Y 유형은 라인별로 배치를 더 나눈다. 자동 대상 행은 처리자가 같은 '자동등록 …'이라 유형별로 묶인다.
  // 라인분리 유형인데 라인 값이 없는 대기 행(등록 차단 전에 대기가 된 행)은 가져가지 않고 실패로 돌린다.
  const groups = {};
  const order = [];
  waiting.forEach(r => {
    if (isMissingSplitLine_(findPurchaseType_(site, String(r['구매유형코드'] || '')), r)) {
      updates[r._row] = Object.assign(updates[r._row] || {}, { 'ERP상태': ERP_STATUS.FAILED, 'ERP메시지': ERP_NO_LINE_MESSAGE });
      r['ERP상태'] = ERP_STATUS.FAILED;
      failed.push({ row: r._row, label: erpRowLabel_(r), message: ERP_NO_LINE_MESSAGE });
      return;
    }
    const key = erpBatchGroupKey_(site, r);
    if (!groups[key]) { groups[key] = []; order.push(key); }
    groups[key].push(r);
  });
  order.sort((a, b) => {
    if (a[0] !== b[0]) return a[0] === 'U' ? -1 : 1;
    return a < b ? -1 : a > b ? 1 : 0;
  });
  return { updates, groups, order, failed, skipped };
}

function erpRowLabel_(r) {
  return (r['자재명'] || r['자재코드'] || '') + ' (' + r._row + '행)';
}

// 자동 대상 처리자 표시(같은 pending 호출에서 올린 행은 같은 값 → 유형별로 한 배치).
const ERP_AUTO_HANDLER_PREFIX = '자동등록 ';

/**
 * scope=auto: 청구서 관리에서 버튼을 누르지 않아도 판정된 구매 건을 바로 '대기'로 올린다(rows 제자리 변경, updates에 기록).
 * 대상: ERP상태 빈칸 + 구매대기(재고사용 X = [구매필요], 또는 [출고+보충]) + 구매요청번호 공란 + 구매유형코드 있음.
 *   (computeInboundStatus_ '구매대기'라 [출고만](재고사용 O), 판정 전, 환경안전 취합대기, 취소는 빠진다.)
 *   유형상태 '확인필요' 행은 자재관리자가 유형을 고르기 전이라 건너뛴다.
 * 준비가 안 된 행(유형 없음·미사용·조건 미완성, 임시 자재코드, 라인분리 유형인데 라인 없음)은 '실패' + 사유로 남긴다
 *   → 청구서 관리에서 원인을 고친 뒤 [다시 등록].
 * 환경안전 취합 건은 같은 취합번호의 행이 모두 준비됐을 때만 함께 올린다(취합번호 하나 = 청구서 1건).
 * 긴급: 긴급=Y(긴급 등록 버튼) 또는 특이사항에 '긴급'이 있는 행(청구서 관리 화면의 긴급 표시와 같음) → 긴급 배치.
 */
function erpAutoPromote_(site, rows, now, updates, failed, skipped) {
  const skip = reason => { skipped[reason] = (skipped[reason] || 0) + 1; };
  const handler = ERP_AUTO_HANDLER_PREFIX + Utilities.formatDate(new Date(now), 'Asia/Seoul', 'yyyy-MM-dd HH:mm:ss');
  const ready = [];
  const blockedCollect = {};
  const fail = (r, message) => {
    updates[r._row] = Object.assign(updates[r._row] || {}, {
      'ERP상태': ERP_STATUS.FAILED, 'ERP메시지': message, 'ERP처리일시': new Date(now), '처리자': handler
    });
    r['ERP상태'] = ERP_STATUS.FAILED;
    failed.push({ row: r._row, label: erpRowLabel_(r), message });
  };
  rows.forEach(r => {
    if (erpStatusOf_(r) !== '') return;
    if (isCancelledRow_(r) || !isErpCandidateRow_(r)) return;
    if (String(r[PURCHASE_REQ_NO_COLUMN] || '').trim()) return;
    const collectNo = String(r[ENV_COLLECT_NO_COLUMN] || '').trim();
    const code = String(r['구매유형코드'] || '').trim();
    if (!code || String(r['유형상태'] || '').trim() === TYPE_STATE.NEEDS_CHECK) {
      skip(code ? '확인필요(유형 선택 필요)' : '구매유형 미지정(청구서 관리에서 유형 저장 필요)');
      if (collectNo) blockedCollect[collectNo] = true;
      return;
    }
    const type = findPurchaseType_(site, code);
    let message = '';
    if (!type) message = '구매유형 시트에 없는 유형(' + code + ') - 유형을 다시 고른 뒤 [다시 등록]';
    else if (!type.enabled) message = '사용하지 않는 구매유형(' + code + ') - 유형을 바꾼 뒤 [다시 등록]';
    else if (type.incomplete) message = type.code + ' 구매유형 조건 미완성(' + type.missing.join(', ') + ') - 구매유형 시트를 채운 뒤 [다시 등록]';
    else if (isTempItemCode_(r['자재코드'])) message = '임시 자재코드(' + r['자재코드'] + ') - 실제 자재코드로 바꾼 뒤 [다시 등록]';
    else if (isMissingSplitLine_(type, r)) message = ERP_NO_LINE_MESSAGE;
    if (message) {
      fail(r, message);
      if (collectNo) blockedCollect[collectNo] = true;
      return;
    }
    ready.push(r);
  });
  ready.forEach(r => {
    const collectNo = String(r[ENV_COLLECT_NO_COLUMN] || '').trim();
    if (collectNo && blockedCollect[collectNo]) {           // 취합의 다른 행이 준비될 때까지 기다린다
      skip('환경안전 취합(' + collectNo + ')의 다른 행이 준비 안 됨');
      return;
    }
    const u = {
      'ERP상태': ERP_STATUS.WAITING,
      '긴급': isErpUrgentRow_(r) || hasUrgentNote_(r) ? 'Y' : '',
      'ERP명칭': '',
      'ERP메시지': '',
      'ERP처리일시': '',
      '배치ID': '',
      '처리자': handler
    };
    updates[r._row] = Object.assign(updates[r._row] || {}, u);
    Object.keys(u).forEach(k => { r[k] = u[k]; });
  });
}

// preview=1: 시트를 바꾸지 않고 이번에 올라갈 청구서(묶음)와 실패 처리될 행을 돌려준다(PC가 목록을 보여 주고 Enter로 진행).
function erpPendingPreview_(sites, scope, now) {
  const preview = [];
  const failed = [];
  const skipped = [];
  sites.forEach(site => {
    const rows = readAll_(sheet_(poInSheetName_(site)));
    const res = erpCollectPendingGroups_(site, rows, scope, now);
    res.failed.forEach(f => failed.push(Object.assign({ site }, f)));
    Object.keys(res.skipped).forEach(reason => skipped.push({ site, reason, count: res.skipped[reason] }));
    res.order.forEach(key => {
      const groupRows = res.groups[key];
      const code = String(groupRows[0]['구매유형코드'] || '').trim();
      const type = findPurchaseType_(site, code);
      let title = '';
      try {
        const vars = {};
        groupRows.forEach(r => {
          const v = parseErpVars_(r['명칭변수']);
          Object.keys(v).forEach(k => { if (!vars[k] && v[k]) vars[k] = v[k]; });
        });
        title = type ? buildErpTitle(type, groupRows, vars, new Date(now), site) : '';
      } catch (e) {
        title = '(명칭 계산 실패: ' + (e && e.message || e) + ')';
      }
      preview.push({
        site, type_code: code, type_name: type ? type.name : '', title,
        row_count: groupRows.length, urgent: key[0] === 'U'
      });
    });
  });
  return { ok: true, scope, preview, failed, skipped, batches: [] };
}

/**
 * GET ?action=pending&token=...&scope=auto|urgent|all&sites=이천,청주&pc=이천PC[&preview=1]
 * sites는 이천/청주/용인만(쉼표로 여러 개). 비었거나 그 밖의 값이면 {ok:false,error:'sites 설정 오류'}.
 *  - urgent: ERP상태 '대기' + 긴급=Y 행만(부재중 대기모드). all: '대기' 행 전체.
 *  - auto  : all + 청구서 관리에서 버튼을 누르지 않은 행도 자동 대상(erpAutoPromote_: 판정된 구매 건을 바로 '대기'로 올림).
 * urgent/all은 처리할 건이 없으면 캐시 플래그만 보고 바로 {ok:true,batches:[]}를 돌려준다(시트 읽기 없음).
 * auto는 빈칸 행을 봐야 하므로 늘 시트를 읽는다(청구서등록.bat 실행 때만 부른다).
 * preview=1: 시트를 바꾸지 않고 올라갈 청구서 목록만 돌려준다
 *   { ok, preview:[{site,type_code,type_name,title,row_count,urgent}], failed:[{site,row,label,message}], skipped:[{site,reason,count}] }.
 */
function erpPending_(p) {
  if (!erpTokenOk_(p.token)) return { ok: false, error: 'unauthorized' };
  const scope = p.scope === 'urgent' ? 'urgent' : (p.scope === 'auto' ? 'auto' : 'all');
  const preview = String(p.preview || '') === '1';
  const pc = String(p.pc || '').trim();
  // 요청한 사이트의 배치만 내려준다. sites가 비었거나 잘못되면(예: '전체') 아무 것도 가져가지 않는다.
  const sites = parseErpSitesStrict_(p.sites);
  if (!sites) {
    Logger.log('ERP pending 거부 [' + (pc || '?') + ']: sites="' + String(p.sites == null ? '' : p.sites) + '"');
    return { ok: false, error: 'sites 설정 오류' };
  }
  const now = Date.now();
  if (preview) return erpPendingPreview_(sites, scope, now);

  // 1) 빠른 경로(urgent/all): 요청한 사이트의 플래그가 모두 0이고, 20분 넘은 등록중 건도 없으면 즉시 응답.
  if (scope !== 'auto') {
    const cache = CacheService.getScriptCache();
    const keys = [];
    sites.forEach(s => { keys.push(erpFlagKey_(scope, s), erpInflightKey_(s)); });
    const flags = cache.getAll(keys);
    const idle = sites.every(s => {
      const flag = flags[erpFlagKey_(scope, s)];
      const inflight = flags[erpInflightKey_(s)];
      if (flag !== '0' || inflight === undefined || inflight === null) return false;
      const t = Number(inflight) || 0;
      return !t || now - t < ERP_STALE_MS;
    });
    if (idle) return { ok: true, batches: [] };
  }

  // 2) 느린 경로: 잠그고 대기 건을 배치로 묶어 등록중으로 바꾼다.
  const claimed = [];
  const stamp = Utilities.formatDate(new Date(now), 'Asia/Seoul', 'yyyyMMdd-HHmmss');
  const lock = scriptLock_();
  lock.waitLock(20000);
  try {
    sites.forEach(site => {
      const sheet = sheet_(poInSheetName_(site));
      const heads = headers_(sheet);
      const rows = readAll_(sheet);
      const { updates, groups, order } = erpCollectPendingGroups_(site, rows, scope, now);

      order.forEach(key => {
        // 한 번에 최대 ERP_PENDING_MAX_BATCHES개. 나머지는 대기로 남아(플래그 1) 다음 요청에서 가져간다.
        if (claimed.length >= ERP_PENDING_MAX_BATCHES) return;
        const groupRows = groups[key];
        const batchId = 'B' + stamp + '-' + SITE_CODES[site] + ('0' + (claimed.length + 1)).slice(-2);
        groupRows.forEach(r => {
          updates[r._row] = Object.assign(updates[r._row] || {}, {
            'ERP상태': ERP_STATUS.RUNNING, '배치ID': batchId, 'ERP처리일시': new Date(now), 'ERP메시지': ''
          });
          r['ERP상태'] = ERP_STATUS.RUNNING;
          r['ERP처리일시'] = new Date(now);
        });
        claimed.push({ site, batchId, urgent: key[0] === 'U', rows: groupRows });
      });

      writeErpUpdates_(sheet, heads, updates);
      refreshErpFlags_(site, rows);
    });
  } finally {
    lock.releaseLock();
  }
  if (claimed.length) Logger.log('ERP pending [' + (pc || '?') + ' / ' + scope + ']: ' + claimed.map(c => c.batchId).join(', '));

  // 3) 배치마다 구매 다운로드와 같은 형식의 xlsx를 만든다(잠금 밖). 실패한 배치는 실패로 기록하고 빼낸다.
  const batches = [];
  const unitMap = claimed.length ? buildItemUnitMap_() : {};
  // 필요일자 기본값의 "오늘" = 배치를 만든 날(Asia/Seoul). 휴일 판정은 필요할 때 한 번만 준비한다.
  const todayYmd = Utilities.formatDate(new Date(now), 'Asia/Seoul', 'yyyy-MM-dd');
  let hctxCache = null;
  const getHctx = () => hctxCache || (hctxCache = holidayContext_());
  claimed.forEach(c => {
    try {
      const typeCode = String(c.rows[0]['구매유형코드'] || '').trim();
      const type = findPurchaseType_(c.site, typeCode);
      if (!type) throw new Error('구매유형을 찾을 수 없습니다: ' + (typeCode || '(빈값)'));
      if (type.incomplete) throw new Error(type.code + ' 조건 미완성 (' + type.missing.join(', ') + ')');
      const vars = {};
      c.rows.forEach(r => {
        const v = parseErpVars_(r['명칭변수']);
        Object.keys(v).forEach(k => { if (!vars[k] && v[k]) vars[k] = v[k]; });
      });
      const fileName = c.batchId + '.xlsx';
      // 같은 자재코드 여러 행은 한 줄로 합친다(수량 합계·가장 빠른 필요일자·첫 행 값 — 구매 다운로드와 같은 함수).
      // row_count는 합친 뒤 줄 수(PC가 업로드된 줄 수와 비교). 시트의 원래 행은 모두 같은 배치ID를 받는다.
      // 빈 필요일자는 먼저 기본값(일반 +14일 / 긴급 +1일, 휴일이면 다음 평일)으로 채운 뒤 합친다.
      const due = applyErpDefaultDueDates_(c.rows, c.urgent, todayYmd, getHctx);
      const downloadRows = buildPurchaseDownloadRows_(due.rows, unitMap);
      const title = buildErpTitle(type, c.rows, vars, new Date(now), c.site);
      // line: QR 라인값(배치 묶음 기준), line_label: 명칭에 넣은 청구서표기(구매라인 시트).
      // 여러 라인이 섞인 배치(라인분리 아닌 유형)는 ', '로 잇는다.
      const lineInfo = batchLineInfo_(c.site, c.rows);
      // fields: 조건표 값 + 원인부서 + 완성된 기타요청사유(긴급 배치는 끝에 " 긴급요망")
      //       + 요청자(구매라인 시트, 정할 수 없으면 빈칸 → PC가 등록자 그대로 둠).
      const fields = Object.assign({}, type.fields, {
        '기타요청사유': buildErpReason(type, c.rows, vars, new Date(now), title, c.urgent, c.site),
        '요청자': lineInfo.requester
      });
      batches.push({
        batch_id: c.batchId,
        site: c.site,
        line: lineInfo.lines.join(', '),
        line_label: lineInfo.labels.join(', '),
        type_code: type.code,
        type_name: type.name,
        urgent: c.urgent,
        fields,
        title,
        row_count: downloadRows.length,
        file_name: fileName,
        file_b64: buildPurchaseXlsxBase64_(c.batchId, downloadRows)
      });
      if (due.blankRows.length) {
        try {
          fillErpDueDates_(c.site, c.batchId, due.blankRows.map(r => r._row), due.dueYmd, due.calendarFailed);
        } catch (e) {
          Logger.log(c.batchId + ' 필요일자 시트 기록 실패: ' + (e && e.message || e));
        }
      }
    } catch (err) {
      const message = '배치 준비 실패: ' + (err && err.message || err);
      Logger.log(c.batchId + ' ' + message);
      try {
        markErpBatch_(c.site, c.batchId, ERP_STATUS.FAILED, '', message, '');
        sendErpAlert_(c.site, '[QR 재고] ERP 등록 실패 ' + c.site + ' ' + c.batchId,
          '배치ID: ' + c.batchId + '\n사이트: ' + c.site + '\n유형: ' + (c.rows[0]['구매유형코드'] || '') + '\n메시지: ' + message);
      } catch (e) {
        Logger.log('배치 실패 기록 오류: ' + (e && e.message || e));
      }
    }
  });
  return { ok: true, batches };
}

// 구매 다운로드와 같은 열/시트명('구매')으로 임시 스프레드시트를 만들어 xlsx로 내보낸 뒤 base64로 돌려준다.
function buildPurchaseXlsxBase64_(name, downloadRows) {
  const columns = ['자재코드', '자재명', '규격', '단위', '필요일자', '요청수량', '라인'];
  const aoa = [columns].concat(downloadRows.map(r => [r.itemId, r.itemName, r.spec, r.unit, r.dueDate, r.qty, r.zone]));
  const ss = SpreadsheetApp.create('ERP_' + name);
  const fileId = ss.getId();
  try {
    const sh = ss.getSheets()[0];
    sh.setName('구매');
    // 브라우저 다운로드(SheetJS)처럼 자재코드/날짜는 문자 그대로, 요청수량만 숫자로 둔다.
    sh.getRange(1, 1, aoa.length, columns.length).setNumberFormat('@');
    if (aoa.length > 1) sh.getRange(2, 6, aoa.length - 1, 1).setNumberFormat('General');
    sh.getRange(1, 1, aoa.length, columns.length).setValues(aoa);
    SpreadsheetApp.flush();
    const resp = UrlFetchApp.fetch('https://docs.google.com/spreadsheets/d/' + fileId + '/export?format=xlsx', {
      headers: { Authorization: 'Bearer ' + ScriptApp.getOAuthToken() },
      muteHttpExceptions: true
    });
    if (resp.getResponseCode() !== 200) throw new Error('xlsx 내보내기 실패 (HTTP ' + resp.getResponseCode() + ')');
    return Utilities.base64Encode(resp.getBlob().getBytes());
  } finally {
    try {
      DriveApp.getFileById(fileId).setTrashed(true);
    } catch (e) {
      Logger.log('임시 파일 삭제 실패(' + fileId + '): ' + (e && e.message || e));
    }
  }
}

// 배치ID로 행을 찾아 결과를 기록한다. 등록중/대기 행만 바꾼다(되돌린 뒤 다른 배치로 다시 가져간 행은 배치ID가 달라 제외됨).
// erpNumber(완료 + 'PR'로 시작)가 있으면 그 배치ID의 모든 행(합쳐 올린 품목의 원래 행 포함)의 구매요청번호에 기록한다.
//  - 이미 완료로 기록된 같은 배치 행(결과 재전송)도 번호가 비어 있으면 기록한다.
//  - 이미 다른 값이 있는 행은 덮어쓰지 않고 ERP메시지에 "기존 번호 있음: …"을 남긴다.
// 반환: { matched: 상태를 바꾼 행, numbered: 번호를 기록한 행 수, conflicts: 기존 번호가 있던 행 수 }
function markErpBatch_(site, batchId, status, erpTitle, message, erpNumber) {
  const lock = scriptLock_();
  lock.waitLock(20000);
  try {
    const sheet = sheet_(poInSheetName_(site));
    const heads = headers_(sheet);
    const rows = readAll_(sheet);
    const updates = {};
    const numberRows = [];
    const matched = [];
    let conflicts = 0;
    const number = status === ERP_STATUS.DONE ? String(erpNumber || '').trim().toUpperCase() : '';
    rows.forEach(r => {
      if (String(r['배치ID'] || '').trim() !== batchId) return;
      const st = erpStatusOf_(r);
      const changing = st === ERP_STATUS.RUNNING || st === ERP_STATUS.WAITING;
      if (changing) {
        // 배치 준비 때 남긴 "공휴일 캘린더 확인 실패"는 결과 메시지 앞에 유지한다.
        const keepNote = String(r['ERP메시지'] || '').indexOf(ERP_HOLIDAY_FAIL_MESSAGE) !== -1 ? ERP_HOLIDAY_FAIL_MESSAGE : '';
        const msg = keepNote && message ? keepNote + ' / ' + message : (keepNote || message || '');
        updates[r._row] = { 'ERP상태': status, 'ERP명칭': erpTitle || '', 'ERP메시지': msg, 'ERP처리일시': new Date() };
        r['ERP상태'] = status;
        matched.push(r);
      }
      if (!number || (!changing && st !== ERP_STATUS.DONE)) return;
      const existing = String(r[PURCHASE_REQ_NO_COLUMN] || '').trim();
      if (!existing) {
        numberRows.push(r._row);
        r[PURCHASE_REQ_NO_COLUMN] = number;
      } else if (existing.toUpperCase() !== number) {
        conflicts++;
        const note = '기존 번호 있음: ' + existing + ' (ERP 번호 ' + number + ')';
        updates[r._row] = Object.assign(updates[r._row] || {}, { 'ERP메시지': message ? note + ' / ' + message : note });
      }
    });
    writeErpUpdates_(sheet, heads, updates);
    writePurchaseReqNo_(sheet, heads, numberRows, number);
    if (numberRows.length) copySubCodePurchaseNosSafe_(site);
    refreshErpFlags_(site, rows);
    return { matched, numbered: numberRows.length, conflicts };
  } finally {
    lock.releaseLock();
  }
}

// 구매요청번호 열(ERP 열 묶음 밖의 기존 열)은 행별로 그 칸만 쓴다.
function writePurchaseReqNo_(sheet, heads, rowIdxs, number) {
  if (!rowIdxs.length) return;
  const col = heads.indexOf(PURCHASE_REQ_NO_COLUMN);
  if (col === -1) throw new Error('"' + sheet.getName() + '" 시트에서 "' + PURCHASE_REQ_NO_COLUMN + '" 열을 찾을 수 없습니다.');
  rowIdxs.forEach(ri => sheet.getRange(ri, col + 1).setValue(number));
}

// 배치ID가 어느 사이트 시트에 있는지 배치ID 열만 읽어 찾는다.
function findErpBatchSite_(batchId) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  for (let i = 0; i < SITES.length; i++) {
    const sheet = ss.getSheetByName(poInSheetName_(SITES[i]));
    if (!sheet || sheet.getLastRow() < 2) continue;
    const col = headers_(sheet).indexOf('배치ID');
    if (col === -1) continue;
    const values = sheet.getRange(2, col + 1, sheet.getLastRow() - 1, 1).getValues();
    if (values.some(v => String(v[0] || '').trim() === batchId)) return SITES[i];
  }
  return '';
}

/**
 * POST { token, action:"result", batch_id, status:"완료"|"실패", erp_title, erp_number, message }
 *  - 완료 + erp_number가 'PR'로 시작 → 그 배치ID의 모든 행 구매요청번호에 기록(markErpBatch_)
 *  - 완료 + erp_number 빈값 → 번호는 비워 두고 ERP메시지에 PC 메시지 그대로(비어 있으면 "구매요청번호 확인 필요")
 *  - 완료 + 'PR'로 시작하지 않는 값 → 기록하지 않고 ERP메시지에 형식 확인 필요를 남긴다
 */
function erpResult_(body) {
  if (!erpTokenOk_(body.token)) return { ok: false, error: 'unauthorized' };
  const batchId = String(body.batch_id || '').trim();
  const status = String(body.status || '').trim();
  if (!batchId) return { ok: false, error: 'batch_id가 없습니다.' };
  if (status !== ERP_STATUS.DONE && status !== ERP_STATUS.FAILED) return { ok: false, error: 'status는 완료 또는 실패여야 합니다.' };

  const site = findErpBatchSite_(batchId);
  if (!site) return { ok: false, error: '배치를 찾을 수 없습니다: ' + batchId };
  let message = String(body.message || '').trim();
  const rawNumber = String(body.erp_number || '').trim();
  let erpNumber = '';
  if (status === ERP_STATUS.DONE) {
    if (/^PR/i.test(rawNumber)) {
      erpNumber = rawNumber.toUpperCase();
    } else if (rawNumber) {
      const note = PURCHASE_REQ_NO_CHECK_MESSAGE + ' (PR로 시작하지 않는 번호: ' + rawNumber + ')';
      message = message ? note + ' / ' + message : note;
    } else if (!message) {
      message = PURCHASE_REQ_NO_CHECK_MESSAGE;
    }
  }
  const res = markErpBatch_(site, batchId, status, String(body.erp_title || '').trim(), message, erpNumber);
  const matched = res.matched;

  if (status === ERP_STATUS.FAILED && matched.length) {
    const handler = String(matched[0]['처리자'] || '');
    sendErpAlert_(site, '[QR 재고] ERP 등록 실패 ' + site + ' ' + batchId,
      '배치ID: ' + batchId + '\n사이트: ' + site + '\n유형: ' + (matched[0]['구매유형코드'] || '') +
      '\n품목 수: ' + matched.length + '\n처리자: ' + handler + '\n메시지: ' + (message || '(없음)') +
      '\n\nPWA 청구서 관리 화면에서 수정 후 다시 등록할 수 있습니다.');
  }
  return { ok: true, updated: matched.length, numbered: res.numbered, conflicts: res.conflicts };
}

/**
 * POST { token, action:"heartbeat", pc, sites:["이천"], state:"정상"|"로그인필요", message }
 * 사이트별 스크립트 속성 ERP_BOT_LAST_<사이트>에만 기록한다(시트 쓰기 없음).
 */
function erpHeartbeat_(body) {
  if (!erpTokenOk_(body.token)) return { ok: false, error: 'unauthorized' };
  const sites = parseErpSites_(body.sites);
  const state = String(body.state || '정상').trim();
  const pc = String(body.pc || '').trim();
  const message = String(body.message || '').trim();
  const now = Date.now();
  const props = PropertiesService.getScriptProperties();
  const toSet = {};

  sites.forEach(site => {
    toSet['ERP_BOT_LAST_' + site] = JSON.stringify({ at: now, state, pc, message });
    const alertKey = 'ERP_BOT_ALERT_' + site;
    if (state === '로그인필요') {
      let prev = null;
      try { prev = JSON.parse(props.getProperty(alertKey) || 'null'); } catch (e) { prev = null; }
      if (!prev || prev.state !== state || now - (prev.at || 0) >= ERP_ALERT_INTERVAL_MS) {
        sendErpAlert_(site, '[QR 재고] ERP 자동등록 PC 로그인 필요 (' + site + ')',
          '사이트: ' + site + '\nPC: ' + (pc || '(미상)') + '\n시각: ' +
          Utilities.formatDate(new Date(now), 'Asia/Seoul', 'yyyy-MM-dd HH:mm') + '\n메시지: ' + (message || '(없음)'));
        toSet[alertKey] = JSON.stringify({ state, at: now });
      }
    } else if (props.getProperty(alertKey)) {
      props.deleteProperty(alertKey);
    }
  });
  props.setProperties(toSet);
  return { ok: true };
}
