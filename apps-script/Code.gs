/**
 * Code.gs — QR 자재 입출고 관리 시스템 백엔드 API
 *
 * 배포 방법: 배포 > 새 배포 > 유형: 웹 앱
 *   - 실행 계정: 나
 *   - 액세스 권한: 모든 사용자 (익명 포함)
 * 배포 후 발급되는 웹 앱 URL을 pwa/js/api.js 의 API_BASE_URL 에 붙여넣으세요.
 *
 * 프런트엔드(PWA)에서의 CORS 프리플라이트를 피하기 위해
 * 모든 쓰기 요청(POST)은 Content-Type: text/plain 으로 전송되고,
 * 본문(body)은 JSON 문자열입니다. (Apps Script는 doOptions를 지원하지 않음)
 *
 * 재고/입출고는 사이트(이천/청주/용인) 단위로 완전히 분리되어 있으며,
 * 각 사이트는 자신만의 재고/구매발주및입고/출고 시트를 가집니다. (Setup.gs 참고)
 */

// SK하이닉스 사이트. js/app.js의 SITES와 같아야 한다.
const SITES = ['이천', '청주', '용인'];
// 자재 사진 폴더(하이닉스용 Drive 폴더). 삼성용 폴더와 분리되어 있다.
const MATERIAL_PHOTO_FOLDER_ID = '1Fk6AYj4lcMvlyoOq8DLfZs6B7-Fp3zZf';
// 하이닉스 라인. 라인 목록이 빈 사이트(이천·용인)는 라인 구분이 없어 시트의 '라인' 열에 빈칸을 저장한다.
// 하이닉스 6단계: 청주만 구매 라인(M11/M15)을 다시 쓴다 — 일반 구매(입고 요청) 행에만 라인을 넣고(purchaseZoneFor_),
// 세정·수리·안전용품·재고보충·직접출고 구매 행은 빈칸. 출고는 비고(특이사항) 라인 버튼으로 구분한다(outboundLineFor_).
// js/app.js ZONES와 같게.
const ZONES = {
  '이천': [],
  '청주': ['M11', 'M15'],
  '용인': []
};
// 구매발주및입고 '구매경로' 열 값(안전재고/안전용품 외 하이닉스에서 추가한 값).
//  - 직접출고: 요청 없이 출고 화면(QR/검색)에서 출고할 때 출고 수량만큼 자동으로 만든 구매 행(자재담당자 O/X 판정 대기).
//    5단계 전에는 '출고보충'으로 저장했다 — 읽을 때 같은 값으로 본다(Erp.gs routeFromValue_, LEGACY_ROUTE_REPLENISH).
//  - 재고보충: [구매필요] 판정 때 '추가 구매 수량'으로 만든 재고용 구매 행(요청자 출고 대상 아님, 입고되면 재고로만)
//  - 세정/수리: 구매 메뉴의 [세정]/[수리] 화면에서 담은 구매 행(유형제안규칙 '구매경로'로 유상 세정/수리 제안)
const ROUTE_REPLENISH = '직접출고';
const LEGACY_ROUTE_REPLENISH = '출고보충';
const ROUTE_STOCK_REFILL = '재고보충';
const ROUTE_CLEANING = '세정';
const ROUTE_REPAIR = '수리';
// 하이닉스 5단계(요청 기반 흐름): [출고+보충] 판정 행 표시. 재고사용(O,X) = X(구매 진행)와 함께 이 열에 Y를 넣는다.
// 이 행은 요청자에게 재고로 먼저 출고하고(요청수량까지), 같은 수량을 구매해 입고되면 재고로만 귀속한다.
const REFILL_COLUMN = '보충';
// 출고 시트 '출고구분' 열: 요청출고(구매 행에 연결된 출고) / 직접출고(요청 없이 출고 화면에서 출고).
const OUT_KIND_COLUMN = '출고구분';
const OUT_KIND_REQUEST = '요청출고';
const OUT_KIND_DIRECT = '직접출고';
// 직접출고 구매 행에 원래 출고 건(출고 시트 거래코드, 여러 줄이면 쉼표)을 남기는 열. 시트 맨 오른쪽에 자동 추가된다.
const REPLENISH_TX_COLUMN = '출고거래코드';
// 하이닉스는 BQMS 대신 'F CODE'라는 명칭을 쓴다(열 위치·역할은 같음). renameBqmsToFCode()로 기존 시트 헤더를
// 바꾸기 전에도 동작하도록, 읽을 때는 'F CODE'가 없으면 'BQMS'를 읽고(fcodeOf_), 쓸 때는 두 이름에 같은 값을 넣는다
// (appendRow_는 시트에 있는 헤더만 쓴다).
const FCODE_HEADER = 'F CODE';
const LEGACY_FCODE_HEADER = 'BQMS';
// 세정/수리 버튼 항목 시트(Setup.gs가 만든다). 코드에 품목을 박지 않고 이 시트에서 읽는다.
const QUICK_ITEM_SHEET_NAME = '세정수리항목';
const QUICK_ITEM_HEADERS = ['사이트', '구분', '버튼명', '자재코드', '순서', '사용'];
const QUICK_ITEM_KINDS = [ROUTE_CLEANING, ROUTE_REPAIR];

// 구매 후 출고(3단계): 하이닉스 5단계에서 없앴다(출고 대기·예약 재고·재고 전환·입고 후 바로 출고).
// 기존 '구매후출고' 행은 일반 [구매필요] 행과 같게 취급한다(입고 후 입고확인 [출고]로 요청자에게 출고).
// 값과 재고전환 열은 기존 데이터를 읽기 위해 남겨 둔다(재고 전환된 행은 요청출고 대상이 아니다).
const ROUTE_BUY_THEN_OUT = '구매후출고';
const KEY_FOUNDRY_COLUMN = '키파운드리';
const CONVERT_DATE_COLUMN = '재고전환일시';
const CONVERT_USER_COLUMN = '재고전환자';
const CONVERT_REASON_COLUMN = '재고전환사유';
// 키파운드리 출고는 출고 시트 비고에 이 값을 넣고, ERP 출고 자동등록에서 별도 청구서 + 명칭 끝 '(KEY-FOUNDRY)'.
const KEY_FOUNDRY_OUT_NOTE = 'KEY-FOUNDRY';
// 신규 자재(자재코드 모름) 구매요청에 붙였던 임시 자재코드 접두어(3단계, 5단계에서 요청 기능은 없앰).
// 이미 들어와 있는 행은 실제 코드로 바꾸기 전에는 청구서 등록을 막는다(Erp.gs).
const TEMP_ITEM_CODE_PREFIX = 'NEW-';
// 출고 화면 특이사항 아래 빠른 버튼(라인 등). 열: 사이트 | 버튼명 | 순서 | 사용(Y/N)
const OUT_NOTE_BUTTON_SHEET_NAME = '출고특이사항버튼';
const OUT_NOTE_BUTTON_HEADERS = ['사이트', '버튼명', '순서', '사용'];
const OUT_NOTE_BUTTON_SEED_ROWS = [
  ['이천', 'M14', 1, 'Y'],
  ['이천', 'M16', 2, 'Y'],
  ['청주', 'M11', 1, 'Y'],
  ['청주', 'M15', 2, 'Y']
];
// 라인구매번호(예: IC26-0728-0001) 접두사로 쓰는 사이트 코드.
const SITE_CODES = { '이천': 'IC', '청주': 'CJ', '용인': 'YI' };
// 구매요청 시 라인 대신 지정할 수 있는 "안전재고구매" 표식. 이 값이 라인으로 들어오면
// assertZone_ 검증을 건너뛰고(관리자/자재담당자만), 재고사용(O,X)에 기본값 'X'를 넣어
// 등록 즉시 "구매대기" 상태가 되게 한다.
const SAFETY_STOCK_ZONE = '안전재고';
// 구매요청 시 라인 대신 지정하는 "안전용품구매" 표식. 안전재고와 달리 라인담당자도 사용할 수 있고,
// 일반 라인 구매와 같은 절차(재고확인중 → 재고사용/구매필요 → ... → 출고)를 따른다.
// 사용자재 시트의 사용설비에 SAFETY_SUPPLY_KEYWORD가 포함된 자재만 이 표식으로 요청할 수 있고,
// 그 자재들은 라인/안전재고 구매 검색에서는 제외된다(isSafetySupplyMaterial_ 참고).
const SAFETY_SUPPLY_ZONE = '안전용품';
const SAFETY_SUPPLY_KEYWORD = '안전용품';
// 하이닉스 4단계: 사용설비에 이 단어 중 하나가 들어간 자재(띄어쓰기 무시)는 [안전용품구매] 화면에서만 검색되고,
// 환경안전 취합 구매 대상이며, 출고는 무상이다. '안전용품'은 '환경안전용품'도 포함한다.
const ENV_COLLECT_EQUIPMENT_KEYWORDS = [SAFETY_SUPPLY_KEYWORD, '소모품'];
// 환경안전 취합 구매(구매발주및입고 맨 오른쪽 열). 매일 ERP에 올리지 않고 모았다가 [환경안전 취합] 화면에서 한 번에 확정한다.
//  - 취합상태 '취합대기': 화면 상태 '취합대기'(청구서 관리·구매 다운로드·입고 대상 아님)
//  - 취합상태 '취합확정' + 취합번호(예: 취합-이천-261217-1): 화면 상태 구매대기 → 청구서 관리에서 취합번호 하나 = 청구서 1건
const ENV_COLLECT_STATE_COLUMN = '취합상태';
const ENV_COLLECT_NO_COLUMN = '취합번호';
const ENV_COLLECT_WAITING = '취합대기';
const ENV_COLLECT_CONFIRMED = '취합확정';
// 출고/구매 특이사항의 무상 표시(띄어쓰기 무시). Out.gs OUT_FREE_NOTE_WORD와 같은 값.
const FREE_NOTE_WORD = '무상';
// 구매발주및입고 시트 '구매경로' 열: 어느 메뉴로 들어온 요청인지(안전용품 / 안전재고 / 빈칸 = 일반 라인).
// 유형 제안·환경안전팀 지급·입고확인/다운로드의 안전용품 필터 등은 라인 열 대신 이 열로 판단한다(Erp.gs purchaseRouteOf_).
const PURCHASE_ROUTE_COLUMN = '구매경로';
// 세부사이트(삼성용 화성 H1~H4 규칙에서 가져온 기능). Users 시트 '사이트'에 세부사이트 코드를 적으면
// 사이트는 SUB_SITES[코드], 세부사이트는 그 코드가 된다(getUserSite). 예: { 'H1': '화성' }
// SUB_SITE_SAFETY_SITES에 든 사이트는 안전용품구매의 라인 열에 '안전용품' 대신 요청자의 세부사이트가 들어가,
// 라인분리 유형이 세부사이트별로 나뉜다(Erp.gs SUB_SITE_SPLIT_TYPE_CODES).
// 하이닉스: 세부사이트 구분 없음(해당 없음, 적용 사이트 없음).
const SUB_SITES = {};
const SUB_SITE_SAFETY_SITES = [];
// 입고확인 화면의 재고사용/구매필요/입고/출고완료 버튼을 사용할 수 있는 Role (Users 시트 Role 컬럼 값).
// 자재관리자는 자재담당자 권한 전부 + 청구서 관리(Erp.gs, Users 시트 '사이트' 열로 담당 사이트 지정)를 쓴다.
const MANAGER_ROLES = ['자재담당자', '관리자', '자재관리자'];
// 구매요청번호가 등록되어(구매완료 계열) 이후로 넘어간 상태에서는 판정 버튼(출고+보충/출고만/구매필요)
// 3개 버튼을 모두 잠근다 — 입고확인 화면 버튼 활성화 조건과 동일한 목록(js/app.js의
// STOCK_USAGE_LOCKED_STATUSES와 대응).
// '구매만완료' = 세트의 '구매만' 행(구매 Y·입고 N)이 ERP에 등록되어 닫힌 상태(Set.gs STATUS_BUY_ONLY_DONE).
const STOCK_USAGE_LOCKED_STATUSES = ['구매완료', '부분입고', '입고완료', '부분출고', '출고완료', '구매만완료'];
// 입고확인 화면 검색 결과가 (필터링 후) 요청일자 최신순으로 한 번에 돌려주는 최대 건수.
// 상태별 강제 배분은 하지 않는다 — 이 건수 안에서 상태가 자연스럽게 섞여 들어간다.
const INBOUND_CHECK_MAX_ROWS = 300;
// 입출고 화면의 "자재코드 직접 입력" 부분 일치 검색이 한 번에 돌려주는 최대 건수.
const SCAN_CODE_SEARCH_MAX = 30;
// 사이트간 이관 원장 시트명 (Setup.gs에서 생성). 사이트별로 나누지 않고 한 시트에서 관리한다.
const TRANSFER_SHEET_NAME = '사이트이관';
// 사이트이관 시트 '상태' 컬럼 값. 요청 → 승인/거절, 승인 → 반납.
const TRANSFER_STATUS = { REQUESTED: '요청', APPROVED: '승인', REJECTED: '거절', RETURNED: '반납' };
// 장기보관자재 시트(사이트별 "[사이트]_장기보관자재"). 외부 재고 파일을 CSV로 통째로 교체해 쓰므로
// 코드는 이 시트를 읽기만 한다. 열 순서는 외부 파일과 동일하며, 실제 열 위치는 헤더 이름으로 찾는다.
const LONG_TERM_SHEET_SUFFIX = '_장기보관자재';
const LONG_TERM_HEADERS = [
  'NO', '선입선출 순위', '발행번호', '부품계약코드', 'SN', '단위', '공급일자', '반입일자',
  '작성자', '반입 사업부', 'ID', 'ERP CODE', '수량(재고)', '사이트'
];
const LONG_TERM_CODE_HEADER = 'ERP CODE';
const LONG_TERM_LINE_HEADER = '사이트';
// 장기보관 표시 전용 배경색. 새로고침 시 이 색인 셀만 원래대로 되돌리므로 다른 용도로 쓰지 않는다.
// (getBackground()는 소문자 hex를 돌려주므로 소문자로 둔다.)
const LONG_TERM_MARK_COLOR = '#ff6b6b';
// sheet_()가 실행 중 같은 시트에 대해 매번 컬럼 마이그레이션을 반복하지 않도록 하는 캐시 (실행마다 초기화됨).
const ensuredColumnsCache_ = {};

// ------------------------- 라우터 -------------------------

function doGet(e) {
  // ERP 자동등록 PC 전용(Erp.gs): 응답 형식이 {ok, ...}로 PWA용 {success, data}와 다르다.
  const erpAction = e.parameter.action || '';
  if (erpAction === 'pending' || erpAction === 'out_pending') {
    try {
      return jsonResponse_(erpAction === 'pending' ? erpPending_(e.parameter) : outPending_(e.parameter));
    } catch (err) {
      return jsonResponse_({ ok: false, error: String(err.message || err) });
    }
  }
  try {
    const action = e.parameter.action || 'ping';
    let result;
    switch (action) {
      case 'ping':
        result = pingDiagnostics_();
        break;
      case 'login':
        result = handleLogin_(e.parameter.pin);
        break;
      case 'items':
        result = listItems_(e.parameter.q || '');
        break;
      case 'item':
        result = getItemDetail_(e.parameter.id);
        break;
      case 'itemByCode':
        result = getItemByCode_(e.parameter.code);
        break;
      case 'poMatch':
        result = listOpenPurchaseOrders_(e.parameter.site || '', e.parameter.itemId || '');
        break;
      case 'scanLookup':
        result = scanLookupForStockIn_(e.parameter.site || '', e.parameter.code || '');
        break;
      case 'scanLookupOut':
        result = scanLookupForStockOut_(e.parameter.site || '', e.parameter.code || '');
        break;
      case 'searchItemCodes':
        result = searchItemCodesByPrefix_(e.parameter.code || '');
        break;
      case 'checkInbound':
        result = checkInbound_(e.parameter.site || '', e.parameter.name || '', e.parameter.startDate || '', e.parameter.endDate || '', e.parameter.zone || '', e.parameter.materialQuery || '');
        break;
      case 'searchMaterials':
        result = searchMaterials_(e.parameter.site || '', e.parameter.query || '', e.parameter.specQuery || '', e.parameter.scope || '');
        break;
      case 'searchOutMaterials':
        result = searchOutMaterials_(e.parameter.site || '', e.parameter.query || '', e.parameter.specQuery || '');
        break;
      case 'quickItems':
        result = listQuickItems_(e.parameter.site || '', e.parameter.kind || '');
        break;
      case 'quickItemsAll':
        // 구매 메뉴 진입 때 [세정]/[수리] 항목을 한 번에 미리 받는다: { 세정: [...], 수리: [...] }
        result = listQuickItemsAll_(e.parameter.site || '');
        break;
      case 'outNoteButtons':
        result = listOutNoteButtons_(e.parameter.site || '');
        break;
      case 'getPhotoUrl':
        result = getPhotoUrl_(e.parameter.itemId || '');
        break;
      case 'sites':
        result = SITES;
        break;
      case 'stock':
        result = listStock_(e.parameter.site || '', e.parameter.q || '');
        break;
      case 'transactions':
        result = listTransactions_({
          site: e.parameter.site || '',
          itemId: e.parameter.itemId || '',
          type: e.parameter.type || '',
          limit: Number(e.parameter.limit || 50)
        });
        break;
      case 'getByLineOrderNo':
        result = getPurchaseByLineOrderNo_(e.parameter.site || '', e.parameter.orderNo || '');
        break;
      case 'getPurchaseDownload':
        result = getPurchaseDownload_(e.parameter.site || '', e.parameter.startDate || '', e.parameter.endDate || '', e.parameter.zone || '', e.parameter.byZone === '1');
        break;
      case 'getOutboundDownload':
        result = getOutboundDownload_(e.parameter.site || '', e.parameter.startDate || '', e.parameter.endDate || '', e.parameter.zone || '', e.parameter.byZone === '1');
        break;
      case 'getTransactionDownload':
        result = getTransactionDownload_(e.parameter.site || '', e.parameter.startDate || '', e.parameter.endDate || '', e.parameter.zone || '', e.parameter.byZone === '1');
        // withExcluded=1: { rows, safetyExcluded, equipmentCheck } (뺀 안전용품 건수·사용설비 확인 필요 자재코드 안내용).
        // 없으면 지금처럼 행 배열.
        if (e.parameter.withExcluded === '1') {
          result = { rows: result, safetyExcluded: result.safetyExcluded || 0, equipmentCheck: result.equipmentCheck || [] };
        }
        break;
      case 'transferList':
        result = getTransferList_(e.parameter.site || '');
        break;
      case 'getSupplySiteStock':
        result = getSupplySiteStock_(e.parameter.site || '', e.parameter.query || '');
        break;
      case 'getTransferDownload':
        result = getTransferDownload_(e.parameter.startDate || '', e.parameter.endDate || '', e.parameter.supplySite || '');
        break;
      case 'erpBotStatus':
        result = erpBotStatus_(assertSite_(e.parameter.site || ''));
        break;
      default:
        throw new Error('알 수 없는 action: ' + action);
    }
    return jsonResponse_({ success: true, data: result });
  } catch (err) {
    return jsonResponse_({ success: false, error: String(err.message || err) });
  }
}

// 재고/시트를 바꾸는 POST 액션. 클라이언트가 보낸 requestId로 중복 전송(네트워크 오류 후 오프라인 큐
// 재전송, 같은 항목 재시도 등)을 걸러내 같은 요청이 두 번 반영되지 않게 한다(runIdempotent_ 참고).
const IDEMPOTENT_ACTIONS = [
  'stockIn', 'stockOut', 'submitPurchase', 'stockReturn', 'cancelPurchase', 'updateRequestedQty',
  'stockOutByOrder', 'updateStockUsage', 'inboundByManager', 'outboundComplete', 'editInboundQty',
  'requestTransfer', 'approveTransfer', 'rejectTransfer', 'returnTransfer', 'erpUpdateRequests', 'erpSetPurchaseNo',
  'envCollectConfirm', 'setJudge', 'setCancel', 'setShip'
];
// 처리 완료된 requestId의 응답을 보관하는 시간(초). CacheService 최대값(6시간).
const IDEMPOTENCY_TTL_SEC = 21600;

function doPost(e) {
  try {
    const body = JSON.parse(e.postData.contents || '{}');
    const action = body.action;
    // ERP 자동등록 PC 전용(Erp.gs): 응답 형식 {ok, ...}
    const erpPost = { result: erpResult_, heartbeat: erpHeartbeat_, out_start: outStart_, out_result: outResult_ };
    if (Object.prototype.hasOwnProperty.call(erpPost, action)) {
      try {
        return jsonResponse_(erpPost[action](body));
      } catch (err) {
        return jsonResponse_({ ok: false, error: String(err.message || err) });
      }
    }
    const requestId = String(body.requestId || '').trim();
    if (requestId && IDEMPOTENT_ACTIONS.indexOf(action) !== -1) {
      return jsonResponse_({ success: true, data: runIdempotent_(action, requestId, () => dispatchPost_(action, body)) });
    }
    return jsonResponse_({ success: true, data: dispatchPost_(action, body) });
  } catch (err) {
    return jsonResponse_({ success: false, error: String(err.message || err) });
  }
}

// 같은 requestId가 이미 성공 처리됐으면 다시 실행하지 않고 그때의 응답을 그대로 돌려준다.
// 확인 → 실행 → 응답 저장 전체를 스크립트 락 안에서 수행하므로, 원본과 중복 요청이 동시에 들어와도
// 하나만 실행된다(각 핸들러 내부의 scriptLock_()은 재진입이라 여기서 이미 잡은 락을 그대로 쓴다).
// 실행이 오류로 끝나면 아무것도 저장하지 않아, 같은 requestId로 재시도할 수 있다.
function runIdempotent_(action, requestId, fn) {
  const cache = CacheService.getScriptCache();
  const key = 'req:' + action + ':' + requestId;
  const lock = scriptLock_();
  lock.waitLock(30000);
  try {
    const cached = cache.get(key);
    if (cached !== null) {
      Logger.log('중복 요청 무시: ' + key);
      return JSON.parse(cached);
    }
    const result = fn();
    const serialized = JSON.stringify(result === undefined ? null : result);
    // CacheService 값 한도(100KB)를 넘는 응답은 원본 대신 처리 완료 표식만 남긴다(재반영 방지가 목적).
    cache.put(key, serialized.length < 90000 ? serialized : JSON.stringify({ duplicate: true }), IDEMPOTENCY_TTL_SEC);
    return result;
  } finally {
    lock.releaseLock();
  }
}

// 재진입 가능한 스크립트 락. runIdempotent_가 락을 잡은 상태에서 핸들러가 다시 waitLock을 호출해도
// 바로 통과하고, 가장 바깥쪽 releaseLock에서만 실제 락을 푼다. 한 실행(요청) 안에서만 유효하다.
let heldScriptLock_ = null;
let scriptLockDepth_ = 0;
function scriptLock_() {
  return {
    waitLock(timeoutMs) {
      if (scriptLockDepth_ === 0) {
        const lock = LockService.getScriptLock();
        lock.waitLock(timeoutMs);
        heldScriptLock_ = lock;
      }
      scriptLockDepth_++;
    },
    releaseLock() {
      if (scriptLockDepth_ === 0) return;
      scriptLockDepth_--;
      if (scriptLockDepth_ === 0) {
        heldScriptLock_.releaseLock();
        heldScriptLock_ = null;
      }
    }
  };
}

function dispatchPost_(action, body) {
  let result;
  switch (action) {
    case 'verifyPin':
      result = handleLogin_(body.pin);
      break;
    case 'addItem':
      result = addItem_(body);
      break;
    case 'stockIn':
      result = stockIn_(body);
      break;
    case 'stockOut':
      result = stockOut_(body);
      break;
    case 'submitPurchase':
      result = submitPurchase_(body);
      break;
    case 'stockReturn':
      result = stockReturn_(body);
      break;
    case 'cancelPurchase':
      result = cancelPurchase_(body);
      break;
    case 'updateRequestedQty':
      result = updateRequestedQty_(body);
      break;
    case 'stockOutByOrder':
      result = stockOutByOrder_(body);
      break;
    case 'updateStockUsage':
      result = updateStockUsage_(body);
      break;
    case 'setJudge':
      result = judgeSet_(body);
      break;
    case 'setCancel':
      result = cancelSet_(body);
      break;
    case 'setShip':
      result = shipSet_(body);
      break;
    case 'checkInboundQty':
      result = checkInboundQty_(body);
      break;
    case 'inboundByManager':
      result = inboundByManager_(body);
      break;
    case 'checkOutboundQty':
      result = checkOutboundQty_(body);
      break;
    case 'outboundComplete':
      result = outboundComplete_(body);
      break;
    case 'editInboundQty':
      result = editInboundQty_(body);
      break;
    case 'requestTransfer':
      result = requestTransfer_(body);
      break;
    case 'approveTransfer':
      result = approveTransfer_(body);
      break;
    case 'rejectTransfer':
      result = rejectTransfer_(body);
      break;
    case 'returnTransfer':
      result = returnTransfer_(body);
      break;
    case 'erpRequestList':
      // 사번(pin)이 URL에 남지 않도록 조회지만 POST로 받는다(재고를 바꾸지 않으므로 중복 방지 대상 아님).
      result = erpRequestList_(body.site || '', body.pin || '');
      break;
    case 'erpUpdateRequests':
      result = erpUpdateRequests_(body);
      break;
    case 'erpRepropose':
      result = erpRepropose_(body);
      break;
    case 'erpSetPurchaseNo':
      result = erpSetPurchaseNo_(body);
      break;
    case 'envCollectList':
      // 사번(pin)이 URL에 남지 않도록 조회지만 POST로 받는다.
      result = envCollectList_(body);
      break;
    case 'envCollectConfirm':
      result = envCollectConfirm_(body);
      break;
    default:
      throw new Error('알 수 없는 action: ' + action);
  }
  return result;
}

// action=ping 진단: Apps Script 배포가 살아있는지 + Items 시트에 실제 데이터가 있는지 함께 확인
function pingDiagnostics_() {
  const result = { ok: true, time: new Date().toISOString() };
  try {
    const items = readAll_(sheet_('Items'));
    result.itemsSheetOk = true;
    result.itemCount = items.length;
  } catch (err) {
    result.itemsSheetOk = false;
    result.itemCount = 0;
    result.itemsError = String(err.message || err);
  }
  return result;
}

function jsonResponse_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

// ------------------------- 시트 유틸 -------------------------

function sheet_(name) {
  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(name);
  if (!sheet) throw new Error('시트를 찾을 수 없습니다: ' + name + ' (Setup.gs의 setupSpreadsheet()를 먼저 실행하세요)');
  // 기존 스프레드시트에 이미 데이터가 있어 Setup.gs가 헤더를 새로 쓰지 못하는 경우를 위해,
  // 입고확인 화면 개편(재고사용/입고/출고완료 버튼)에 필요한 컬럼이 없으면 여기서 안전하게 추가한다.
  if (name.slice(-8) === '_구매발주및입고') {
    // 구매유형/ERP 등록 열(Erp.gs ERP_COLUMNS)은 기존 열 뒤 맨 오른쪽에 붙는다.
    ensureColumnsOnce_(sheet, name, ['누적출고수량', '출고여부', '최종출고일', '비고', '특이사항1', '특이사항2'].concat(ERP_COLUMNS,
      [REPLENISH_TX_COLUMN, KEY_FOUNDRY_COLUMN, CONVERT_DATE_COLUMN, CONVERT_USER_COLUMN, CONVERT_REASON_COLUMN,
        ENV_COLLECT_STATE_COLUMN, ENV_COLLECT_NO_COLUMN, REFILL_COLUMN], SET_PO_COLUMNS));
  } else if (name.slice(-3) === '_출고') {
    // 비고 = 출고 특이사항(출고 화면 입력 + 키파운드리 자동 표기). Out.gs는 비고의 '무상'으로 무상 출고를 판단한다.
    // 출고구분(5단계) = 요청출고 / 직접출고. 기존 행은 빈칸.
    ensureColumnsOnce_(sheet, name, ['라인구매번호', '비고', OUT_KIND_COLUMN, SET_KEY_COLUMN, OUT_NO_STOCK_COLUMN]);
  } else if (name.slice(-5) === '_사용자재') {
    // 거래명세서 다운로드: 'S/N 관리' 값이 Y인 자재코드는 수량만큼 1개씩 줄을 나눠 쓴다(맨 끝 열, 기존 행은 빈칸).
    ensureColumnsOnce_(sheet, name, [SN_MANAGED_HEADER]);
  } else if (name === 'Users') {
    // 청구서 관리 담당 사이트(이천/청주/용인/전체, 세부사이트 코드는 SUB_SITES로 사이트 변환). getUserSite로 읽는다.
    ensureColumnsOnce_(sheet, name, ['사이트']);
  }
  return sheet;
}

// 같은 시트에 대해 한 번의 doGet/doPost 실행 중 컬럼 존재 여부를 반복해서 확인하지 않도록 캐시한다.
function ensureColumnsOnce_(sheet, cacheKey, columnNames) {
  if (ensuredColumnsCache_[cacheKey]) return;
  ensureColumns_(sheet, columnNames);
  ensuredColumnsCache_[cacheKey] = true;
}

// 시트에 없는 컬럼만 마지막 열 뒤에 추가한다. 기존 데이터/컬럼 순서는 건드리지 않는다.
function ensureColumns_(sheet, columnNames) {
  const lastCol = sheet.getLastColumn();
  const header = lastCol ? sheet.getRange(1, 1, 1, lastCol).getValues()[0] : [];
  columnNames.forEach((name) => {
    if (header.indexOf(name) === -1) {
      const newCol = sheet.getLastColumn() + 1;
      sheet.getRange(1, newCol, 1, 1).setValue(name).setFontWeight('bold').setBackground('#f1f3f4');
      header.push(name);
    }
  });
}

// 입고확인 화면의 재고사용/구매필요/입고/출고완료 버튼은 Users 시트 Role이 MANAGER_ROLES에
// 포함된 사용자만 실행할 수 있다 (프런트엔드는 버튼 자체를 숨기고, 여기서 한 번 더 검증한다).
function assertManagerRole_(pin) {
  const user = handleLogin_(pin);
  if (MANAGER_ROLES.indexOf(user.role) === -1) {
    throw new Error('이 작업을 수행할 권한이 없습니다.');
  }
  return user;
}

function assertSite_(site) {
  if (!SITES.includes(site)) throw new Error('올바르지 않은 사이트입니다: ' + site);
  return site;
}

// 라인 목록이 빈 사이트(하이닉스 전체)는 라인 구분이 없으므로 어떤 값이 와도 통과시키고 빈칸을 돌려준다.
function assertZone_(site, zone) {
  const zones = ZONES[site] || [];
  if (!zones.length) return '';
  if (!zones.includes(zone)) throw new Error('올바르지 않은 라인입니다: ' + zone);
  return zone;
}

// 구매요청 행의 라인 열 값. route = 구매경로(안전재고/안전용품/세정/수리/빈값=일반).
//  - 라인 목록이 빈 사이트(이천·용인): 경로와 상관없이 빈칸 (경로는 구매경로 열로만 판단한다)
//  - 라인 목록이 있는 사이트(하이닉스 6단계: 청주 M11/M15):
//      일반 구매(입고 요청, route 빈값) = 선택한 라인 필수(ZONES 검증)
//      세정·수리·안전용품·안전재고 등 다른 경로 = 빈칸 (하이닉스는 경로를 구매경로 열로만 판단한다)
//    (삼성용의 '안전재고'/'안전용품'/세부사이트 라인 표식은 하이닉스에서 쓰지 않는다.)
function purchaseZoneFor_(site, route, worker, requestedZone) {
  const zones = ZONES[site] || [];
  if (!zones.length) return '';
  if (route) return '';
  const z = String(requestedZone == null ? '' : requestedZone).trim();
  if (!z) throw new Error(site + ' 일반 구매는 라인(' + zones.join('/') + ')을 골라 요청하세요. 앱을 완전히 닫았다 다시 연 뒤 구매 메뉴에서 라인 버튼으로 들어가세요.');
  return assertZone_(site, z);
}

// 출고 시트 '라인' 열 값(직접출고). 하이닉스 6단계: 청주는 출고 특이사항(비고)의 라인 버튼(M11/M15)으로 구분한다.
//  - 라인 목록이 빈 사이트: 빈칸
//  - zone(앱이 보낸 값)이 라인 목록에 있으면 그 값
//  - 아니면 특이사항에 라인 이름이 한 단어로 들어 있고 한 가지뿐이면 그 값(M11과 M15가 함께 있으면 빈칸)
//  요청 건에 연결된 출고(shipPoRow_)는 요청 행의 라인을 그대로 쓴다.
function outboundLineFor_(site, zone, note) {
  const zones = ZONES[site] || [];
  if (!zones.length) return '';
  const z = String(zone == null ? '' : zone).trim();
  if (z && zones.indexOf(z) !== -1) return z;
  const words = String(note || '').toUpperCase().split(/[\s,\/·()\[\]]+/)
    .map(w => w.replace(/(라인|LINE)$/, ''))
    .filter(Boolean);
  const hits = zones.filter(x => words.indexOf(x.toUpperCase()) !== -1);
  return hits.length === 1 ? hits[0] : '';
}

// 구매발주및입고 행이 화면의 라인 필터(입고확인·구매 다운로드)에 맞는지. 안전용품/안전재고 필터는 구매경로 열로 본다
// (세부사이트 적용 사이트의 안전용품 행은 라인 열이 세부사이트 코드 또는 빈칸이므로).
// 하이닉스 입고확인 화면의 '구분' 필터(직접출고/재고보충/세정/수리/안전용품)도 구매경로 열로 본다.
function poRowMatchesZone_(r, zoneQ) {
  if ([SAFETY_SUPPLY_ZONE, SAFETY_STOCK_ZONE, ROUTE_CLEANING, ROUTE_REPAIR, ROUTE_BUY_THEN_OUT, ROUTE_STOCK_REFILL, ROUTE_SUB_CODE].indexOf(zoneQ) !== -1) {
    return purchaseRouteOf_(r) === zoneQ;
  }
  // 직접출고 필터: 예전 값 '출고보충'도 같은 구분(purchaseRouteOf_가 직접출고로 돌려준다).
  if (zoneQ === ROUTE_REPLENISH || zoneQ === LEGACY_ROUTE_REPLENISH) return isReplenishRow_(r);
  return String(r['라인'] || '').trim() === zoneQ;
}

// 출고 시트 행이 라인 필터에 맞는지. 출고 시트에는 구매경로 열이 없어, 안전용품 필터는 라인 값
// '안전용품' 또는 세부사이트 코드(SUB_SITES, 라인 목록에는 없는 값)로 본다.
function txRowMatchesZone_(r, zoneQ) {
  const line = String(r['라인'] || '').trim();
  if (zoneQ === SAFETY_SUPPLY_ZONE) return line === SAFETY_SUPPLY_ZONE || Object.prototype.hasOwnProperty.call(SUB_SITES, line);
  return line === zoneQ;
}

function stockSheetName_(site) {
  return site + '_재고';
}

// 출고 이력 시트 (입고는 구매발주및입고 시트로 통합되어 여기서 다루지 않는다)
function txSheetName_(site) {
  return site + '_출고';
}

// 구매발주 + 입고 통합 시트 (발주 1건 = 1행, FIFO 입고 시 그 자리에서 갱신)
function poInSheetName_(site) {
  return site + '_구매발주및입고';
}

// 사용자재 시트 (자재담당자가 수동으로 채워 넣는 참고용 마스터 - 구매요청 화면의 자재 검색 대상)
function usedMaterialsSheetName_(site) {
  return site + '_사용자재';
}

// 반납 시트 (출고되었던 자재를 재고로 되돌릴 때 한 줄씩 기록)
function returnSheetName_(site) {
  return site + '_반납';
}

// 묶음자재(세트) 구성표 시트 (구매요청에서 "*** 세트명"을 선택하면 여기서 구성 자재를 찾는다)
function bundledMaterialsSheetName_(site) {
  return site + '_묶음자재';
}

// 품명이 "***"로 시작하면 세트(묶음자재)로 인식한다.
function isSetItemName_(itemName) {
  return String(itemName || '').trim().indexOf('***') === 0;
}

// 세트명 비교용 정규화: 맨 앞의 "***"를 떼고 모든 공백 제거 + 대문자로 맞춘다.
// 사용자재 시트의 품명("*** 세트명")과 묶음자재 시트의 세트명은 둘 다 "***"를 붙여 두는 것이
// 원칙이지만, 엑셀 업로드 과정에서 한쪽만 "***"가 빠지거나 공백/대소문자가
// 달라지는 경우가 있어 매칭이 깨지지 않도록 양쪽 다 이 함수를 거쳐 비교한다.
function normalizeSetName_(s) {
  return stripSpaces_(String(s == null ? '' : s).trim().replace(/^\*+/, '')).toUpperCase();
}

// 묶음자재 시트에서 읽는 열. 시트를 엑셀로 다시 올리면서 헤더에 공백이 섞여도("세트명 ", "수 량")
// 찾을 수 있도록 normalizeHeader_로 비교한다. 필수 열이 없으면 원인을 알 수 있게 오류를 낸다.
// F CODE 열은 renameBqmsToFCode() 실행 전이면 'BQMS' 헤더로 찾는다.
// 구별~출고관리(하이닉스 7단계): 구성 자재별 처리 플래그. 열이 없거나 빈칸이면 Y(Set.gs 참고).
const BUNDLE_HEADERS = ['세트명', '자재코드', FCODE_HEADER, '품명', '규격', '수량', '구별', '구매리스트', '입고확인', '재고관리', '출고관리'];
const BUNDLE_REQUIRED_HEADERS = ['세트명', '자재코드', '수량'];
// 세트 구성은 [사이트]_묶음자재 시트, 검색용 세트 줄(품명 "*** 세트명", 자재코드 = 고객사 F코드)은 [사이트]_사용자재
// 시트에 올린다. 세트 줄 자체는 재고·QR 대상이 아니고, 구매·출고 모두 구성 자재별로 풀어 처리한다.

// 그 사이트 묶음자재 시트 전체를 한 번 읽어 { 정규화 세트명: [구성 행] }으로 돌려준다.
// 반환 행은 BUNDLE_HEADERS 이름을 키로 갖는다(시트 헤더 표기와 무관).
function loadBundleComponentsMap_(site) {
  const sheetName = bundledMaterialsSheetName_(site);
  const sheet = sheet_(sheetName);
  const lastCol = sheet.getLastColumn();
  const heads = lastCol ? headers_(sheet).map(normalizeHeader_) : [];
  const idx = {};
  BUNDLE_HEADERS.forEach(h => { idx[h] = heads.indexOf(normalizeHeader_(h)); });
  if (idx[FCODE_HEADER] === -1) idx[FCODE_HEADER] = heads.indexOf(normalizeHeader_(LEGACY_FCODE_HEADER));
  const missing = BUNDLE_REQUIRED_HEADERS.filter(h => idx[h] === -1);
  if (missing.length) {
    throw new Error('"' + sheetName + '" 시트 1행에서 ' + missing.map(h => '"' + h + '"').join(', ') +
      ' 열을 찾을 수 없습니다. 헤더를 확인하세요.');
  }

  const map = {};
  const lastRow = sheet.getLastRow();
  if (lastRow < 2) return map;
  sheet.getRange(2, 1, lastRow - 1, lastCol).getValues().forEach((row, i) => {
    const obj = { _row: i + 2 };
    BUNDLE_HEADERS.forEach(h => { obj[h] = idx[h] === -1 ? '' : row[idx[h]]; });
    const key = normalizeSetName_(obj['세트명']);
    if (!key) return;
    (map[key] = map[key] || []).push(obj);
  });
  return map;
}

// 세트명으로 그 사이트의 묶음자재 시트에서 구성 자재 행들을 모두 찾는다.
// "***" 접두사/공백/대소문자와 무관하게 매칭되도록 normalizeSetName_로 정규화해 비교한다.
function findBundleComponents_(site, setName, bundleMap) {
  return (bundleMap || loadBundleComponentsMap_(site))[normalizeSetName_(setName)] || [];
}

// 구성 자재를 찾고, 없거나 자재코드/수량이 올바르지 않은 행이 있으면 오류를 낸다
// (일부 구성품만 빠진 채 세트가 구매·출고되는 것을 막는다). 구매요청과 출고가 함께 쓴다.
function bundleComponentsOrThrow_(site, setName, bundleMap) {
  const components = findBundleComponents_(site, setName, bundleMap);
  if (!components.length) {
    throw new Error('세트 구성을 찾을 수 없습니다: ' + setName +
      ' ("' + bundledMaterialsSheetName_(site) + '" 시트의 세트명을 확인하세요)');
  }
  const invalid = components.filter(c =>
    !String(c['자재코드'] || '').trim() || !(Number(c['수량']) > 0));
  if (invalid.length) {
    throw new Error('세트 구성 행의 자재코드/수량이 올바르지 않습니다: ' + setName + ' (' +
      bundledMaterialsSheetName_(site) + ' ' + invalid.map(c => c._row + '행').join(', ') + ')');
  }
  const badFlags = components.filter(c => invalidBundleFlags_(c).length);
  if (badFlags.length) {
    throw new Error('세트 플래그는 Y 또는 N이어야 합니다: ' + setName + ' (' + bundledMaterialsSheetName_(site) + ' ' +
      badFlags.map(c => c._row + '행 ' + invalidBundleFlags_(c).join(', ')).join(' / ') + ')');
  }
  const linkError = linkBundleComponents_(components);
  if (linkError) throw new Error('세트 구성 오류: ' + setName + ' — ' + linkError + ' (' + bundledMaterialsSheetName_(site) + ' 시트)');
  const missing = missingUsedMaterialCodes_(site, components.map(c => String(c['자재코드']).trim()));
  if (missing.length) {
    throw new Error('세트 구성 자재가 "' + usedMaterialsSheetName_(site) + '" 시트에 없습니다: ' + setName + ' — ' +
      components.filter(c => missing.indexOf(String(c['자재코드']).trim()) !== -1)
        .map(c => (c['품명'] || '') + '(' + String(c['자재코드']).trim() + ')').join(', ') + '. 사용자재에 추가한 뒤 다시 하세요.');
  }
  return components;
}

// F CODE 값 읽기: 'F CODE' 열이 없으면(헤더 이름 바꾸기 전) 'BQMS' 열 값.
function fcodeOf_(r) {
  if (!r) return '';
  const v = r[FCODE_HEADER];
  if (v !== undefined && v !== null && String(v) !== '') return v;
  return r[LEGACY_FCODE_HEADER] || '';
}

// 행 객체에 F CODE를 쓸 때: 두 헤더 이름에 같은 값을 넣는다(시트에 있는 쪽만 실제로 기록된다).
function fcodeFields_(v) {
  const o = {};
  o[FCODE_HEADER] = v || '';
  o[LEGACY_FCODE_HEADER] = v || '';
  return o;
}

function headers_(sheet) {
  const lastCol = sheet.getLastColumn();
  return sheet.getRange(1, 1, 1, lastCol).getValues()[0];
}

function readAll_(sheet) {
  const lastRow = sheet.getLastRow();
  if (lastRow < 2) return [];
  const lastCol = sheet.getLastColumn();
  const heads = headers_(sheet);
  const values = sheet.getRange(2, 1, lastRow - 1, lastCol).getValues();
  return values.map((row, idx) => {
    const obj = { _row: idx + 2 };
    heads.forEach((h, i) => (obj[h] = row[i]));
    return obj;
  });
}

function appendRow_(sheet, obj) {
  const heads = headers_(sheet);
  const row = heads.map(h => (obj[h] !== undefined ? obj[h] : ''));
  sheet.appendRow(row);
}

function updateRow_(sheet, rowIndex, obj) {
  const heads = headers_(sheet);
  heads.forEach((h, i) => {
    if (obj[h] !== undefined) {
      sheet.getRange(rowIndex, i + 1).setValue(obj[h]);
    }
  });
}

function nextSequentialId_(sheet, idColumn, prefix) {
  const rows = readAll_(sheet);
  let max = 0;
  rows.forEach(r => {
    const val = String(r[idColumn] || '');
    const m = val.match(/(\d+)$/);
    if (m) max = Math.max(max, parseInt(m[1], 10));
  });
  const next = max + 1;
  return prefix + '-' + ('000000' + next).slice(-6);
}

// 구매 요청 1건(=제출 1회)마다 부여하는 라인구매번호를 생성한다.
// 형식: {사이트코드}{연도 끝 두자리}-{월일 4자리}-{당일 순번 4자리} (예: GH26-0728-0001)
// 순번은 같은 사이트의 구매발주및입고 시트에서 오늘 날짜 접두사를 가진 값 중 최댓값 + 1이다.
function generateLineOrderNo_(site) {
  const siteCode = SITE_CODES[site];
  if (!siteCode) throw new Error('올바르지 않은 사이트입니다: ' + site);
  const now = new Date();
  const prefix = siteCode + Utilities.formatDate(now, 'Asia/Seoul', 'yy') +
    '-' + Utilities.formatDate(now, 'Asia/Seoul', 'MMdd') + '-';

  const rows = readAll_(sheet_(poInSheetName_(site)));
  let max = 0;
  rows.forEach(r => {
    const val = String(r['라인구매번호'] || '');
    if (val.indexOf(prefix) === 0) {
      const seq = parseInt(val.slice(prefix.length), 10);
      if (!isNaN(seq)) max = Math.max(max, seq);
    }
  });
  const next = max + 1;
  return prefix + ('0000' + next).slice(-4);
}

// ------------------------- 사용자 / 로그인 -------------------------

function handleLogin_(pin) {
  if (!pin) throw new Error('사번을 입력하세요.');
  const users = readAll_(sheet_('Users'));
  const user = users.find(u => String(u.PIN) === String(pin));
  if (!user) throw new Error('사번이 올바르지 않습니다.');
  const us = getUserSite(user);
  // site는 이천/청주/용인/전체(세부사이트 코드는 SUB_SITES로 변환), sub는 세부사이트(없으면 빈값).
  return { name: user.Name, role: user.Role, pin: String(user.PIN), site: us.site, sub: us.sub };
}

/**
 * Users 시트 '사이트' 값 → { site, sub }. 사이트를 읽는 곳은 모두 이 함수(또는 이 함수를 쓰는 handleLogin_)를 쓴다.
 *  - SUB_SITES의 코드(대소문자·띄어쓰기 무시) → { site: SUB_SITES[코드], sub: 코드 }
 *  - 이천/청주/용인/전체/빈값 등 그 밖의 값 → { site: 그 값, sub: '' }
 * user는 Users 행 객체(user['사이트']) 또는 사이트 문자열.
 */
function getUserSite(user) {
  const raw = String((user && typeof user === 'object' ? user['사이트'] : user) || '').trim();
  const key = raw.replace(/\s/g, '').toUpperCase();
  if (Object.prototype.hasOwnProperty.call(SUB_SITES, key)) return { site: SUB_SITES[key], sub: key };
  return { site: raw, sub: '' };
}

// ------------------------- 자재(Items) -------------------------

function listItems_(query) {
  const items = readAll_(sheet_('Items'));
  const q = (query || '').toString().trim().toLowerCase();
  const filtered = q
    ? items.filter(it =>
        String(it.ItemName).toLowerCase().includes(q) ||
        String(it.ItemID).toLowerCase().includes(q) ||
        String(it.Spec).toLowerCase().includes(q) ||
        String(it.Category).toLowerCase().includes(q))
    : items;
  return filtered.map(stripRow_);
}

function getItemByCode_(code) {
  if (!code) throw new Error('QR 코드 값이 없습니다.');
  const items = readAll_(sheet_('Items'));
  if (!items.length) {
    throw new Error('Items 시트에 등록된 자재가 없습니다. 자재 데이터를 먼저 업로드하세요.');
  }
  const normalized = String(code).trim();
  const item = items.find(it => String(it.ItemID).trim() === normalized);
  if (!item) throw new Error('코드 불일치: "' + normalized + '"는 Items 시트의 ItemID와 일치하지 않습니다.');
  return getItemDetail_(item.ItemID);
}

function getItemDetail_(itemId) {
  if (!itemId) throw new Error('ItemID가 필요합니다.');
  const items = readAll_(sheet_('Items'));
  const item = items.find(it => String(it.ItemID) === String(itemId));
  if (!item) throw new Error('자재를 찾을 수 없습니다: ' + itemId);

  const stockBySite = SITES.map(site => {
    const stockRows = readAll_(sheet_(stockSheetName_(site)));
    const row = stockRows.find(s => String(s['자재코드']) === String(itemId));
    return { Site: site, Quantity: row ? Number(row['현재고']) || 0 : 0 };
  });
  const total = stockBySite.reduce((sum, s) => sum + s.Quantity, 0);

  return Object.assign(stripRow_(item), { stockBySite, totalQuantity: total });
}

function addItem_(body) {
  // 하이닉스 5단계: 자재 신규 등록은 자재담당자·관리자만(라인담당자는 자재 탭 보기 전용).
  assertManagerRole_(body.pin);
  const sheet = sheet_('Items');
  const itemId = (body.itemId && String(body.itemId).trim()) || nextSequentialId_(sheet, 'ItemID', 'IT');
  const existing = readAll_(sheet).find(it => String(it.ItemID) === String(itemId));
  if (existing) throw new Error('이미 존재하는 자재코드입니다: ' + itemId);

  appendRow_(sheet, {
    ItemID: itemId,
    ItemName: body.itemName || '',
    Spec: body.spec || '',
    Unit: body.unit || '',
    Category: body.category || '',
    CreatedAt: new Date()
  });
  clearItemUnitCache_();
  return { itemId };
}

function stripRow_(obj) {
  const clone = Object.assign({}, obj);
  delete clone._row;
  return clone;
}

// ------------------------- 재고(Stock) -------------------------

function listStock_(site, query) {
  assertSite_(site);
  const items = readAll_(sheet_('Items'));
  const stockRows = readAll_(sheet_(stockSheetName_(site)));
  const q = (query || '').toString().trim().toLowerCase();

  const itemMap = {};
  items.forEach(it => (itemMap[String(it.ItemID)] = it));

  let rows = stockRows
    .filter(s => Number(s['현재고']) !== 0)
    .filter(s => !isEnvSafetyCode_(s['자재코드'])) // 자재코드 '환경안전용품'은 재고 관리 제외(이미 있는 행도 목록에 안 보임)
    .filter(s => !!itemMap[String(s['자재코드'])]) // Items 시트에 없는(삭제된) 자재는 목록에서 제외. 재고 시트 데이터 자체는 건드리지 않음.
    .map(s => {
      const item = itemMap[String(s['자재코드'])];
      return {
        ItemID: s['자재코드'],
        ItemName: item.ItemName || '',
        Spec: item.Spec || '',
        Unit: item.Unit || '',
        Quantity: Number(s['현재고']) || 0,
        UpdatedAt: s['최종업데이트']
      };
    });

  if (q) {
    rows = rows.filter(r =>
      String(r.ItemName).toLowerCase().includes(q) ||
      String(r.ItemID).toLowerCase().includes(q));
  }

  rows.sort((a, b) => String(a.ItemName).localeCompare(String(b.ItemName)));
  return rows;
}

// 현재고를 쓰는 유일한 지점. 현재고는 "누적 실제값"이며 입고/출고/반납/이관 이벤트마다
// decrementStockQuantity_/incrementStockQuantity_가 그 자리에서 직접 증감한다(이력 재합산으로 덮어쓰지 않음).
// 읽고-더해서-쓰기 사이에 다른 요청이 끼어들면 수량이 유실되므로 반드시 스크립트 락 안에서만 호출한다.
// item을 넘기면 재고 시트에 자재명/규격도 함께 저장한다. 월초재고/스냅샷("YY-MM-DD 재고") 열은 건드리지 않는다.
function setStockQuantity_(site, itemId, newQuantity, item) {
  if (scriptLockDepth_ === 0) throw new Error('현재고는 스크립트 락 안에서만 변경할 수 있습니다.');
  // 자재코드 '환경안전용품'은 재고 관리 제외: 재고 시트에 행을 만들지 않고 현재고도 바꾸지 않는다.
  if (isEnvSafetyCode_(itemId)) return;
  const sheet = sheet_(stockSheetName_(site));
  const rows = readAll_(sheet);
  const existing = rows.find(s => String(s['자재코드']) === String(itemId));
  const payload = { '현재고': newQuantity, '최종업데이트': Utilities.formatDate(new Date(), 'Asia/Seoul', 'yyyy-MM-dd') };
  if (item) {
    payload['자재명'] = item.ItemName || '';
    payload['규격'] = item.Spec || '';
  }
  if (existing) {
    updateRow_(sheet, existing._row, payload);
  } else {
    payload['자재코드'] = itemId;
    appendRow_(sheet, payload);
  }
}

// [검증/대사 전용 — 현재고에 절대 쓰지 않는다]
// 원본 이력으로부터 계산한 "이론 재고"를 사이트의 자재코드별 맵으로 돌려준다.
//   이론 재고 = 월초재고(기준값, 수동 관리 열) + 누적입고수량(구매발주및입고 전체 행)
//             - 출고수량(출고 시트 전체 행) + 반납수량(반납 시트 전체 행)
//             - 이관 승인으로 공급한 수량 + 이관 승인으로 받은 수량 (반납 완료 건은 서로 상쇄돼 제외)
// 입고확인 화면의 출고완료 "수정"처럼 출고 시트에 행을 남기지 않는 조정은 반영되지 않으므로,
// 현재고와 차이가 나면 경고로만 남기고 사람이 확인한다(reconcileStock_ 참고).
function calculateExpectedStockMap_(site) {
  const map = {};
  const add = (itemId, qty) => {
    const key = String(itemId || '').trim();
    if (!key || isEnvSafetyCode_(key)) return; // 재고 관리 제외 품목은 대사하지 않는다
    map[key] = (map[key] || 0) + qty;
  };

  readAll_(sheet_(stockSheetName_(site))).forEach(r => add(r['자재코드'], Number(r['월초재고']) || 0));
  // 세트의 재고관리 N 자재는 그 세트에서의 입출고로 재고가 움직이지 않는다(Set.gs).
  readAll_(sheet_(poInSheetName_(site))).forEach(r => { if (isStockManagedRow_(r)) add(r['자재코드'], Number(r['누적입고수량']) || 0); });
  readAll_(sheet_(txSheetName_(site))).forEach(r => {
    if (String(r[OUT_NO_STOCK_COLUMN] || '').trim().toUpperCase() !== 'Y') add(r['자재코드'], -(Number(r['출고수량']) || 0));
  });
  readAll_(sheet_(returnSheetName_(site))).forEach(r => add(r['자재코드'], Number(r['반납수량']) || 0));

  const transferSheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(TRANSFER_SHEET_NAME);
  if (transferSheet) {
    readAll_(transferSheet).forEach(r => {
      if (String(r['상태'] || '').trim() !== TRANSFER_STATUS.APPROVED) return;
      const qty = Number(r['출고수량']) || 0;
      if (String(r['공급사이트']).trim() === site) add(r['자재코드'], -qty);
      if (String(r['요청사이트']).trim() === site) add(r['자재코드'], qty);
    });
  }
  return map;
}

// [검증/대사 전용] 자재 하나의 이론 재고. 현재고 계산에는 쓰지 않는다.
function calculateCurrentStock_(site, itemId) {
  return calculateExpectedStockMap_(site)[String(itemId)] || 0;
}

// 사이트 재고 시트의 현재고와 이론 재고(calculateExpectedStockMap_)를 비교해, 차이 나는 자재 목록을
// 돌려주고 각 건을 경고 로그로 남긴다. 값은 아무것도 고치지 않는다.
function reconcileStock_(site) {
  const expected = calculateExpectedStockMap_(site);
  const actual = buildStockMap_(site);
  const codes = Object.keys(Object.assign({}, expected, actual));
  const mismatches = [];
  codes.forEach(code => {
    const exp = expected[code] || 0;
    const act = actual[code] || 0;
    if (exp !== act) mismatches.push({ itemId: code, actual: act, expected: exp, diff: act - exp });
  });
  mismatches.forEach(m => Logger.log('[재고 대사 경고] ' + site + ' ' + m.itemId +
    ': 현재고 ' + m.actual + ' / 이력 기준 ' + m.expected + ' (차이 ' + m.diff + ')'));
  return mismatches;
}

// 출고 시 재고 시트의 현재고에서 출고수량만큼 직접 차감한다(현재고 = 현재고 - 출고수량).
// 이력 전체를 다시 합산하지 않으므로(calculateExpectedStockMap_는 검증 전용), 과거 이력
// 데이터의 누락/중복 등으로 인한 드리프트가 현재고에 반영되지 않는다. 락(scriptLock_)으로 감싼
// 함수 안에서만 호출해 동시 요청에 의한 중복 차감을 막는다.
function decrementStockQuantity_(site, itemId, qty, item) {
  if (isEnvSafetyCode_(itemId)) return 0; // 재고 관리 제외 품목(setStockQuantity_ 참고)
  const current = getStockQty_(site, itemId);
  const newQty = current - qty;
  setStockQuantity_(site, itemId, newQty, item);
  return newQty;
}

// decrementStockQuantity_의 반대: 현재고에 qty만큼 직접 더한다(현재고 = 현재고 + qty).
// 사이트간 이관 승인/반납에서 상대 사이트 재고를 늘릴 때 사용한다. 재고 시트에 그 자재 행이
// 없으면 setStockQuantity_가 새 행을 추가한다. 락 안에서만 호출한다.
function incrementStockQuantity_(site, itemId, qty, item) {
  if (isEnvSafetyCode_(itemId)) return 0; // 재고 관리 제외 품목(setStockQuantity_ 참고)
  const current = getStockQty_(site, itemId);
  const newQty = current + qty;
  setStockQuantity_(site, itemId, newQty, item);
  return newQty;
}

function assertItemExists_(itemId) {
  const item = readAll_(sheet_('Items')).find(it => String(it.ItemID) === String(itemId));
  if (!item) throw new Error('자재를 찾을 수 없습니다: ' + itemId);
  return item;
}

// ------------------------- 구매발주 FIFO 매칭 -------------------------

// 자재코드로, 아직 완료되지 않은 발주만 필요일자 오름차순(오래된 것 먼저)으로 정렬해 반환한다.
// 입고여부가 비어있는 행(수동 입력 직후 등)도 미입고로 간주해 포함시킨다.
// 필요일자가 같으면 시트에 적힌 순서(_row)로 안정 정렬한다.
function poSortComparator_(a, b) {
  const da = a['필요일자'] ? new Date(a['필요일자']).getTime() : Infinity;
  const db = b['필요일자'] ? new Date(b['필요일자']).getTime() : Infinity;
  if (da !== db) return da - db;
  return (a._row || 0) - (b._row || 0);
}

// 재고사용(O,X)이 'O'로 표시된 행(자재담당자가 기존 재고로 충당하기로 확정한 요청)은
// 실제 입고를 받을 일이 없으므로 FIFO 매칭/입고 화면 표시 대상에서 제외한다.
// '취소'로 표시된 행(구매 취소 처리된 요청) 역시 같은 이유로 제외한다.
function isStockCoveredRow_(r) {
  return String(r['재고사용(O,X)'] || '').trim().toUpperCase() === 'O';
}

function isCancelledRow_(r) {
  return String(r['재고사용(O,X)'] || '').trim() === '취소';
}

// 구매요청번호 칸에 실제 번호 대신 자동으로 넣는 표시값: 재고사용(O) 확정 시 "재고사용",
// 구매 취소 시 "취소". 실제 구매요청번호가 아니므로 상태 계산/구매 다운로드에서는 번호가 없는 것으로
// 본다 — 시트에서 재고사용(O,X) 값만 지워져도 표시값 때문에 구매완료로 잘못 바뀌지 않게 한다.
const PURCHASE_REQ_NO_MARKERS = ['재고사용', '취소'];

function hasRealPurchaseReqNo_(r) {
  const no = String(r['구매요청번호'] || '').trim();
  return !!no && PURCHASE_REQ_NO_MARKERS.indexOf(no) === -1;
}

// 구매경로가 "안전재고"인 행(안전재고구매로 등록된 구매요청, 구매경로 열이 비었으면 라인 열 '안전재고'). 입고확인 화면에서
// 판정/출고 버튼은 막고, 입고/수량변경/취소만 허용한다.
function isSafetyStockRow_(r) {
  return purchaseRouteOf_(r) === SAFETY_STOCK_ZONE;
}

// 안전재고 건 중 입고완료 상태가 된 행. 안전재고는 입고완료되어도 시트 데이터는 그대로 두되,
// 입고확인 화면 조회 결과에서만 제외한다(재고확인중/구매대기/구매완료/부분입고 상태는 계속 표시).
function isSafetyStockInboundDoneRow_(r) {
  return isSafetyStockRow_(r) && computeInboundStatus_(r).status === '입고완료';
}

// ------------------------- 요청 행 구분 (하이닉스 5단계) -------------------------

// [출고+보충]으로 판정한 요청 행(보충 = Y). 재고사용(O,X)은 X(구매 진행)로 저장된다.
function isRefillRow_(r) {
  return String(r[REFILL_COLUMN] || '').trim().toUpperCase() === 'Y';
}

// [구매필요] 판정 때 '추가 구매 수량'으로 만든 재고용 구매 행(구매경로 재고보충).
function isStockRefillRow_(r) {
  return purchaseRouteOf_(r) === ROUTE_STOCK_REFILL;
}

// 입고되면 재고로만 잡히고 요청자에게 출고하지 않는 구매 행: 직접출고(예전 출고보충) 행, 재고보충 행.
// 입고확인 [출고] 버튼·요청출고 대상이 아니다. 세트의 출고관리 N 자재('구매만' 행 포함)도 같다.
function isStockOnlyPurchaseRow_(r) {
  return isReplenishRow_(r) || isStockRefillRow_(r) || !isShipManagedRow_(r) || isBuyOnlyRow_(r);
}

// 요청자에게 아직 내보내지 않은 요청 수량(출고 화면 "OOO님 요청 건으로 출고할까요?" 대상).
//  - 입고 요청(판정 전)·출고 가능(O)·출고+보충: 요청수량 - 누적출고수량
//  - 구매필요(X): 입고된 수량 - 누적출고수량(입고됐지만 미출고분)
// 직접출고·재고보충·안전재고·취소·재고 전환 행, 환경안전 취합대기(입고 전) 행은 0.
function openRequestQtyOf_(r) {
  if (isCancelledRow_(r) || isStockOnlyPurchaseRow_(r) || isSafetyStockRow_(r) || isConvertedRow_(r)) return 0;
  if (isEnvSafetyCode_(r['자재코드']) || !isStockManagedRow_(r)) return 0;
  // 세트의 구매코드·하위코드는 함께 판정해야 하므로, 판정 전에는 낱개 출고에 연결하지 않는다(입고확인에서 세트로 판정).
  if (setLinkOf_(r) && computeInboundStatus_(r).status === '재고확인중') return 0;
  const requested = Number(r['요청수량']) || 0;
  const shipped = Number(r['누적출고수량']) || 0;
  if (shipped >= requested) return 0;
  const stockUse = String(r['재고사용(O,X)'] || '').trim().toUpperCase();
  if (stockUse === 'O' || isRefillRow_(r)) return requested - shipped;
  if (stockUse !== 'X' && !hasRealPurchaseReqNo_(r)) {
    // 판정 전(입고 요청). 예전 '보류' 값도 판정 전으로 본다.
    return computeInboundStatus_(r).status === '재고확인중' ? requested - shipped : 0;
  }
  const received = Math.min(Number(r['누적입고수량']) || 0, requested);
  return Math.max(0, received - shipped);
}

// 자재코드 → 아직 출고하지 않은 요청 행 목록(요청일자 오래된 순). 출고 화면 검색·QR 조회가 함께 보낸다.
function buildOpenRequestMap_(poRows) {
  const map = {};
  poRows.forEach(r => {
    const qty = openRequestQtyOf_(r);
    if (qty <= 0) return;
    const code = String(r['자재코드'] || '').trim();
    if (!code) return;
    (map[code] = map[code] || []).push({
      rowIndex: r._row,
      requester: r['신청자'] || '',
      qty,
      requestDate: sheetDateStr_(r['요청일자']),
      lineOrderNo: r['라인구매번호'] || '',
      judged: computeInboundStatus_(r).status !== '재고확인중',
      keyFoundry: isKeyFoundryRow_(r)
    });
  });
  Object.keys(map).forEach(k => {
    map[k].sort((a, b) => (a.requestDate || '9999') < (b.requestDate || '9999') ? -1
      : (a.requestDate || '9999') > (b.requestDate || '9999') ? 1 : a.rowIndex - b.rowIndex);
  });
  return map;
}

function loadOpenRequestMap_(site) {
  return buildOpenRequestMap_(readAll_(sheet_(poInSheetName_(site))));
}

// ------------------------- 환경안전 취합 / 무상 표시 -------------------------

// 환경안전 취합 대상 행(취합대기 또는 취합확정).
function isEnvCollectRow_(r) {
  return !!String(r[ENV_COLLECT_STATE_COLUMN] || '').trim();
}

// 아직 취합 확정 전인 행(화면 상태 '취합대기').
function isEnvCollectWaitingRow_(r) {
  return String(r[ENV_COLLECT_STATE_COLUMN] || '').trim() === ENV_COLLECT_WAITING;
}

// 사용설비가 환경안전용품·소모품 계열인지(쉼표로 여러 값이어도 어딘가에 포함되면 해당).
function isEnvCollectEquipment_(equipment) {
  const eq = normalizeForSearch_(stripSpaces_(equipment));
  return ENV_COLLECT_EQUIPMENT_KEYWORDS.some(k => eq.indexOf(k) !== -1);
}

// 취합 유형 판정용 분류: 'safety'(사용설비에 안전용품) / 'consumable'(소모품만) / 'mixed'(둘 다) / ''(해당 없음).
function envCollectKindOf_(equipment) {
  const eq = normalizeForSearch_(stripSpaces_(equipment));
  const safety = eq.indexOf(SAFETY_SUPPLY_KEYWORD) !== -1;
  const consumable = eq.indexOf('소모품') !== -1;
  if (safety && consumable) return 'mixed';
  return safety ? 'safety' : consumable ? 'consumable' : '';
}

// 특이사항/비고에 '무상'이 있는지(띄어쓰기 무시).
function hasFreeWord_(text) {
  return stripSpaces_(normalizeForSearch_(text)).indexOf(FREE_NOTE_WORD) !== -1;
}

// 구매 행의 특이사항1/2에 '무상'이 있는지.
function isFreeNoteRow_(r) {
  return hasFreeWord_(String(r['특이사항1'] || '') + ' ' + String(r['특이사항2'] || ''));
}

// 사용자재 시트의 사용설비(자재코드 기준, 캐시된 목록). 없으면 ''.
function usedEquipmentOf_(site, itemId) {
  const code = normalizeMaterialCode_(itemId);
  if (!code) return '';
  const row = loadUsedMaterialRows_(site).find(r => normalizeMaterialCode_(r['자재코드']) === code);
  return row ? String(row['사용설비'] || '').trim() : '';
}

// 스크립트만 쓰는 구매발주및입고 열(수식이 없는 값 열). Erp.gs writeErpUpdates_가 ERP 열과 함께 한 번에 쓴다.
function scriptOwnedPoColumns_() {
  return [REPLENISH_TX_COLUMN, KEY_FOUNDRY_COLUMN, CONVERT_DATE_COLUMN, CONVERT_USER_COLUMN, CONVERT_REASON_COLUMN,
    ENV_COLLECT_STATE_COLUMN, ENV_COLLECT_NO_COLUMN];
}

// ------------------------- [환경안전 취합] 화면 API -------------------------

// 취합대기 목록(사이트별, 자재담당자·관리자·자재관리자). 화면이 자재별로 묶어 보여 준다.
// body: { site, pin }
function envCollectList_(body) {
  const site = assertSite_(String(body.site || '').trim());
  assertManagerRole_(body.pin);
  const ctx = proposalContext_(site);
  const rows = readAll_(sheet_(poInSheetName_(site)))
    .filter(r => isEnvCollectWaitingRow_(r) && computeInboundStatus_(r).status === ENV_COLLECT_WAITING)
    .map(r => {
      const equipment = String(ctx.equipmentOf(r) || '').trim();
      return {
        rowIndex: r._row,
        itemId: String(r['자재코드'] || '').trim(),
        itemName: r['자재명'] || '',
        spec: r['규격'] || '',
        bqms: fcodeOf_(r),
        qty: Number(r['요청수량']) || 0,
        requester: r['신청자'] || '',
        requestDate: sheetDateStr_(r['요청일자']),
        dueDate: sheetDateStr_(r['필요일자']),
        note1: r['특이사항1'] || '',
        note2: r['특이사항2'] || '',
        route: purchaseRouteOf_(r),
        // 입고되면 요청자에게 [출고]할 건인지(아니면 재고 채우기: 직접출고·재고보충·출고+보충 행).
        forRequester: !isStockOnlyPurchaseRow_(r) && !isRefillRow_(r),
        lineOrderNo: r['라인구매번호'] || '',
        equipment,
        kind: envCollectKindOf_(equipment)
      };
    });
  // 사이트 취합 유형 하나(이천 I-05 / 청주 C-04). typeCodes는 예전 앱 화면 호환용(세 값 모두 같은 코드).
  const typeCode = ENV_COLLECT_TYPE_CODES[site] || '';
  const types = purchaseTypesForSite_(site)
    .filter(t => typeCode && t.code === typeCode)
    .map(t => ({ code: t.code, name: t.name, enabled: t.enabled, incomplete: t.incomplete }));
  const typeCodes = typeCode ? { safety: typeCode, consumable: typeCode, mixed: typeCode } : null;
  return { site, rows, typeCode, typeCodes, types };
}

// 취합번호: 취합-이천-261217-1 (사이트별 당일 순번).
function nextEnvCollectNo_(site, rows) {
  const prefix = '취합-' + site + '-' + Utilities.formatDate(new Date(), 'Asia/Seoul', 'yyMMdd') + '-';
  let max = 0;
  rows.forEach(r => {
    const v = String(r[ENV_COLLECT_NO_COLUMN] || '').trim();
    if (v.indexOf(prefix) !== 0) return;
    const n = parseInt(v.slice(prefix.length), 10);
    if (!isNaN(n)) max = Math.max(max, n);
  });
  return prefix + (max + 1);
}

/**
 * [취합 구매 확정]: 고른 취합대기 행에 같은 취합번호를 넣고 구매대기로 바꾼다(재고사용 X 유지).
 * 구매유형은 고른 행 전체의 사용설비로 정해 확정한다(Erp.gs envCollectTypeCode_). 수량을 바꾼 행은 요청수량도 고친다.
 * 청구서 관리에서는 취합번호 하나 = 청구서 1건으로 묶인다(Erp.gs erpBatchGroupKey_).
 * body: { site, pin, items: [{ rowIndex, itemId, qty }] }
 */
function envCollectConfirm_(body) {
  const lock = scriptLock_();
  lock.waitLock(30000);
  try {
    const site = assertSite_(String(body.site || '').trim());
    const user = assertManagerRole_(body.pin);
    const items = Array.isArray(body.items) ? body.items : [];
    if (!items.length) throw new Error('확정할 요청을 고르세요.');
    const sheet = sheet_(poInSheetName_(site));
    const heads = headers_(sheet);
    const all = readAll_(sheet);
    const byRow = {};
    all.forEach(r => { byRow[r._row] = r; });
    const ctx = proposalContext_(site);

    const picked = [];
    const seen = {};
    items.forEach(it => {
      const idx = Number(it.rowIndex);
      if (seen[idx]) return;
      seen[idx] = true;
      const r = byRow[idx];
      if (!r || normalizeMaterialCode_(r['자재코드']) !== normalizeMaterialCode_(it.itemId)) {
        throw new Error('요청을 찾을 수 없습니다(시트가 바뀌었을 수 있습니다). 새로고침하세요.');
      }
      const label = (r['자재명'] || r['자재코드']) + ' (' + r._row + '행)';
      if (!isEnvCollectWaitingRow_(r) || computeInboundStatus_(r).status !== ENV_COLLECT_WAITING) {
        throw new Error('취합대기 상태가 아닙니다(이미 확정·취소됐을 수 있습니다). 새로고침하세요: ' + label);
      }
      const qty = it.qty == null || it.qty === '' ? Number(r['요청수량']) || 0 : Number(it.qty);
      if (!isFinite(qty) || qty <= 0) throw new Error('수량을 확인하세요: ' + label);
      if (setLinkOf_(r) && qty !== (Number(r['요청수량']) || 0)) {
        throw new Error('하위코드가 딸린 세트 구매코드는 수량을 바꿀 수 없습니다: ' + label);
      }
      picked.push({ r, qty, kind: envCollectKindOf_(ctx.equipmentOf(r)) });
    });

    const typeCode = envCollectTypeCode_(site, picked.map(p => p.kind));
    const type = typeCode ? findPurchaseType_(site, typeCode) : null;
    if (!type) {
      throw new Error('구매유형을 정할 수 없습니다(' + site + ', 사용설비: ' +
        picked.map(p => String(ctx.equipmentOf(p.r) || '없음')).filter((v, i, a) => a.indexOf(v) === i).join(', ') +
        '). 사용자재 시트의 사용설비(환경안전용품/소모품)와 구매유형 시트를 확인하세요.');
    }
    if (!type.enabled) throw new Error('사용하지 않는 구매유형입니다: ' + type.code);

    const collectNo = nextEnvCollectNo_(site, all);
    const updates = {};
    picked.forEach(p => {
      updates[p.r._row] = {
        [ENV_COLLECT_STATE_COLUMN]: ENV_COLLECT_CONFIRMED,
        [ENV_COLLECT_NO_COLUMN]: collectNo,
        '구매유형코드': type.code,
        '유형상태': TYPE_STATE.CONFIRMED,
        '제안근거': ENV_COLLECT_TYPE_REASON
      };
    });
    writeErpUpdates_(sheet, heads, updates);
    // 재고사용 X(구매대기 조건)와 바뀐 수량은 행별로 쓴다(수식 열을 통째로 덮지 않도록).
    let qtyChanged = 0;
    picked.forEach(p => {
      const u = {};
      if (String(p.r['재고사용(O,X)'] || '').trim().toUpperCase() !== 'X') u['재고사용(O,X)'] = 'X';
      if (p.qty !== (Number(p.r['요청수량']) || 0)) {
        u['요청수량'] = p.qty;
        u['잔여수량'] = Math.max(0, p.qty - (Number(p.r['누적입고수량']) || 0));
        qtyChanged++;
      }
      if (Object.keys(u).length) updateRow_(sheet, p.r._row, u);
    });
    Logger.log('환경안전 취합 확정 [' + site + '] ' + collectNo + ' ' + type.code + ' ' + picked.length + '건 (' + user.name + ')');
    return {
      site, collectNo, typeCode: type.code, typeName: type.name, typeIncomplete: type.incomplete,
      count: picked.length, qtyChanged,
      itemCount: picked.map(p => normalizeMaterialCode_(p.r['자재코드'])).filter((v, i, a) => a.indexOf(v) === i).length
    };
  } finally {
    lock.releaseLock();
  }
}

function isKeyFoundryRow_(r) {
  return String(r[KEY_FOUNDRY_COLUMN] || '').trim().toUpperCase() === 'Y';
}

function isConvertedRow_(r) {
  return !!String(r[CONVERT_DATE_COLUMN] || '').trim();
}

// 특이사항에 키파운드리가 있는지(대소문자·띄어쓰기·하이픈·밑줄 무시): '키파운드리' 또는 'KEY-FOUNDRY'.
function hasKeyFoundryWord_(text) {
  const t = String(text || '').replace(/[\s\-_]/g, '').toUpperCase();
  return t.indexOf('키파운드리') !== -1 || t.indexOf('KEYFOUNDRY') !== -1;
}

function isTempItemCode_(code) {
  return String(code || '').trim().toUpperCase().indexOf(TEMP_ITEM_CODE_PREFIX) === 0;
}

// 출고 비고 합치기: 출고 화면 특이사항 + (키파운드리 건이면) KEY-FOUNDRY + (구매 특이사항에 무상이 있으면) 무상.
// 비고에 '무상'이 있으면 ERP 출고 자동등록이 무상 출고로 묶는다(Out.gs).
function outboundNoteFor_(userNote, keyFoundry, free) {
  const parts = [];
  const n = String(userNote || '').trim();
  if (n) parts.push(n);
  if (keyFoundry && !hasKeyFoundryWord_(n)) parts.push(KEY_FOUNDRY_OUT_NOTE);
  if (free && !hasFreeWord_(n)) parts.push(FREE_NOTE_WORD);
  return parts.join(' ');
}

// 누적출고수량이 요청수량 이상이면(=출고여부가 "출고완료"가 되는 조건) 이미 마감된 행으로 보고
// 더 이상 입고/재출고 대상이 아니므로 제외한다. 별도 플래그 없이 수량 비교만으로 판단한다.
function isOutboundDoneRow_(r) {
  const requested = Number(r['요청수량']) || 0;
  const shipped = Number(r['누적출고수량']) || 0;
  return requested > 0 && shipped >= requested;
}

// 누적출고수량이 0보다 크고 요청수량보다 적으면 부분출고 상태다.
function isOutboundPartialRow_(r) {
  const requested = Number(r['요청수량']) || 0;
  const shipped = Number(r['누적출고수량']) || 0;
  return shipped > 0 && shipped < requested;
}

// 입고확인 화면에서 이 행이 누적으로 출고할 수 있는 상한(출고 가능 수량 = 상한 - 누적출고수량).
// 일반 구매 건은 실제로 입고된 누적입고수량까지만, 재고사용(O) 건은 입고 없이 기존 재고로 충당하므로
// 요청수량까지 출고할 수 있다. 어느 쪽이든 요청수량은 넘지 않는다(요청수량만큼 출고되면 출고완료로 마감).
// 안전재고 건은 이 화면에서 출고하지 않으므로 호출부에서 먼저 막는다.
function outboundLimitQty_(r) {
  const requested = Number(r['요청수량']) || 0;
  // [출고+보충] 행도 재고로 먼저 주므로 요청수량까지(입고분은 재고로 귀속).
  if (isStockCoveredRow_(r) || isRefillRow_(r)) return requested;
  return Math.max(0, Math.min(Number(r['누적입고수량']) || 0, requested));
}

// 상한 설명 문구(오류 메시지/점검 시트 공용).
function outboundLimitBasis_(r) {
  return isStockCoveredRow_(r) || isRefillRow_(r) ? '출고 가능: 요청수량 기준' : '누적입고수량 기준';
}

// 출고 수량 입력값 검증: 빈 값/숫자가 아닌 값/0 이하를 막는다.
function parseOutboundQty_(value) {
  if (value === '' || value == null || String(value).trim() === '') throw new Error('출고 수량을 입력하세요.');
  const qty = Number(value);
  if (!isFinite(qty)) throw new Error('출고 수량은 숫자로 입력하세요.');
  if (qty <= 0) throw new Error('출고 수량은 0보다 커야 합니다.');
  return qty;
}

// 이 행의 누적출고수량을 newShipped로 만들었을 때 상한을 넘으면 거부한다. 출고(기존 누적 + 이번 수량)와
// 수정(새 누적값) 모두 이 함수로 검증하므로, 다른 날 출고분/QR 선입선출 출고분까지 포함해 비교된다.
function assertWithinOutboundLimit_(r, newShipped) {
  const limit = outboundLimitQty_(r);
  if (newShipped <= limit) return;
  const shipped = Number(r['누적출고수량']) || 0;
  const available = Math.max(0, limit - shipped);
  throw new Error(`출고 가능 수량 초과: 출고 가능 수량 ${available} (${outboundLimitBasis_(r)} ${limit} − 기출고 ${shipped}), ` +
    `요청 후 누적출고 ${newShipped}`);
}

// 시트 날짜 셀 값을 'yyyy-MM-dd' 문자열로 맞춘다. 스크립트가 'yyyy-MM-dd' 문자열로 써도 시트가 자동으로
// Date로 바꿔 저장하므로(서식이 일반 텍스트가 아닌 열), 읽을 때 Date 객체가 돌아온다 — 그대로 String()하면
// "Mon Nov 02 2026 ..."이 되어 당일 비교가 항상 실패한다. 시트의 날짜는 스프레드시트 시간대 자정이므로
// 그 시간대로 포맷해야 날짜가 밀리지 않는다.
let spreadsheetTimeZoneCache_ = null;
function sheetDateStr_(v) {
  if (v instanceof Date) {
    if (isNaN(v.getTime())) return '';
    if (!spreadsheetTimeZoneCache_) {
      spreadsheetTimeZoneCache_ = SpreadsheetApp.getActiveSpreadsheet().getSpreadsheetTimeZone() || 'Asia/Seoul';
    }
    return Utilities.formatDate(v, spreadsheetTimeZoneCache_, 'yyyy-MM-dd');
  }
  return String(v == null ? '' : v).trim();
}

// 입고 처리 대상 행인지: 입고확인 화면과 똑같이 computeInboundStatus_의 상태로 판단한다.
// 구매완료/부분입고 건(안전재고 건은 구매요청번호 없이 등록되므로 구매대기 포함)이면서 아직 잔여수량이
// 남은 행만 대상이다. 스캔 입고(stockIn_, QR/OCR 공통)와 입고확인 화면의 "입고" 버튼(inboundByManager_)이
// 이 함수 하나를 함께 쓴다 — 예전에는 스캔 입고가 시트의 입고여부 컬럼만 보고 후보를 골라, 구매요청번호가
// 없는(재고확인중/구매대기) 행에 입고수량이 먼저 채워지는 바람에 화면에서는 입고완료로 보이지 않았다.
function isReceivableRow_(r) {
  if (isBuyOnlyRow_(r)) return false; // 세트 '구매만' 행은 입고하지 않는다
  const status = computeInboundStatus_(r).status;
  const allowed = status === '구매완료' || status === '부분입고' || (isSafetyStockRow_(r) && status === '구매대기');
  if (!allowed) return false;
  return (Number(r['요청수량']) || 0) > (Number(r['누적입고수량']) || 0);
}

function findOpenPurchaseOrders_(site, itemId) {
  const code = normalizeMaterialCode_(itemId);
  const rows = readPoRowsSynced_(site);
  return rows
    .filter(r => normalizeMaterialCode_(r['자재코드']) === code && !isEnvSafetyCode_(r['자재코드']) && isReceivableRow_(r))
    .sort(poSortComparator_);
}

// 스캔(QR/OCR 공통)으로 들어온 자재코드로 Items 시트의 자재를 찾는다. 공백/대소문자 차이는 무시한다.
function findItemByScanCode_(items, code) {
  const normalized = normalizeMaterialCode_(code);
  const item = items.find(it => normalizeMaterialCode_(it.ItemID) === normalized);
  if (!item) throw new Error('코드 불일치: "' + String(code).trim() + '"는 Items 시트의 ItemID와 일치하지 않습니다.');
  assertNotSetItem_(item);
  return item;
}

// 세트 줄(자재코드 = 고객사 F코드)은 재고·QR 대상이 아니다. Items에 들어와 있어도 낱개 자재로 입출고하지 못하게 막는다.
function assertNotSetItem_(item) {
  if (isSetItemName_(item.ItemName)) {
    throw new Error('세트 코드(' + item.ItemID + ')는 재고·QR 대상이 아닙니다. 자재 검색에서 세트를 골라 담으세요.');
  }
}

function poRowToView_(po) {
  const requested = Number(po['요청수량']) || 0;
  const cumulative = Number(po['누적입고수량']) || 0;
  return {
    requester: po['신청자'] || '',
    requestedQty: requested,
    cumulativeQty: cumulative,
    remainingQty: requested - cumulative,
    dueDate: po['필요일자'] || '',
    status: po['입고여부'] || (cumulative <= 0 ? '미입고' : (cumulative < requested ? '부분입고' : '입고완료'))
  };
}

// 입출고 화면의 "자재코드 직접 입력" 부분 일치 검색. 입력값이 ItemID의 앞부분과
// 일치하는(대소문자 무시) 자재를 Items 시트에서 찾아 최대 SCAN_CODE_SEARCH_MAX건 반환한다.
// 정확히 일치하는 자재가 있으면 그 한 건만 반환해(프런트가 바로 자재 정보를 띄우도록),
// 앞자리가 같은 다른 자재가 더 있어도 목록으로 흩어지지 않게 한다.
function searchItemCodesByPrefix_(code) {
  const q = String(code || '').trim().toLowerCase();
  if (!q) throw new Error('자재코드를 입력하세요.');
  const items = readAll_(sheet_('Items')).filter(it => !isSetItemName_(it.ItemName));
  if (!items.length) {
    throw new Error('Items 시트에 등록된 자재가 없습니다. 자재 데이터를 먼저 업로드하세요.');
  }

  const exact = items.find(it => String(it.ItemID).trim().toLowerCase() === q);
  if (exact) return [scanCodeMatchView_(exact)];

  return items
    .filter(it => String(it.ItemID).trim().toLowerCase().indexOf(q) === 0)
    .slice(0, SCAN_CODE_SEARCH_MAX)
    .map(scanCodeMatchView_);
}

function scanCodeMatchView_(it) {
  return { ItemID: it.ItemID, ItemName: it.ItemName || '', Spec: it.Spec || '', Unit: it.Unit || '' };
}

// 조회만 하고 시트는 변경하지 않음 (QR 스캔 직후 화면 표시용). 필요일자 오름차순 목록을 그대로 반환하며,
// 프런트엔드는 첫 번째 항목을 "현재 입고 대상"으로 강조 표시한다.
function listOpenPurchaseOrders_(site, itemId) {
  assertSite_(site);
  if (!itemId) throw new Error('ItemID가 필요합니다.');
  return findOpenPurchaseOrders_(site, itemId).map(poRowToView_);
}

// 입고 화면 전용 QR 스캔 조회. Items 시트에서 자재코드로 찾고, 그 사이트의 미완료 발주만 함께 반환한다.
// 재고 시트는 전혀 읽지 않는다 (입고 화면은 더 이상 재고 현황을 보여주지 않으므로 itemByCode보다 훨씬 가볍다).
function scanLookupForStockIn_(site, code) {
  assertSite_(site);
  if (!code) throw new Error('QR 코드 값이 없습니다.');
  const items = readAll_(sheet_('Items'));
  if (!items.length) {
    throw new Error('Items 시트에 등록된 자재가 없습니다. 자재 데이터를 먼저 업로드하세요.');
  }
  const item = findItemByScanCode_(items, code);

  const openPos = findOpenPurchaseOrders_(site, item.ItemID).map(poRowToView_);
  return { item: stripRow_(item), openPos };
}

// 출고 화면 전용 QR 스캔 조회. Items 시트에서 자재코드로 찾고, 현재 선택된 사이트의 재고 시트만 읽는다.
// itemByCode(getItemDetail_)는 SITES 전체(이천/청주/용인)의 재고 시트를 다 읽어 느리므로,
// 출고 화면은 어차피 로그인한 사이트 재고만 보여주면 되기 때문에 이 경량 버전을 사용한다.
function scanLookupForStockOut_(site, code) {
  assertSite_(site);
  if (!code) throw new Error('QR 코드 값이 없습니다.');
  const items = readAll_(sheet_('Items'));
  if (!items.length) {
    throw new Error('Items 시트에 등록된 자재가 없습니다. 자재 데이터를 먼저 업로드하세요.');
  }
  const item = findItemByScanCode_(items, code);

  const stockRows = readAll_(sheet_(stockSheetName_(site)));
  const stockRow = stockRows.find(s => String(s['자재코드']) === String(item.ItemID));
  const stockExempt = isEnvSafetyCode_(item.ItemID);
  const quantity = (!stockExempt && stockRow) ? Number(stockRow['현재고']) || 0 : 0;
  // 아직 출고하지 않은 요청 행. 있으면 앱이 출고할 때 "OOO님 요청(N개) 건으로 출고할까요?"를 묻는다(5단계).
  const requestRows = stockExempt ? [] : (loadOpenRequestMap_(site)[String(item.ItemID).trim()] || []);

  return { item: stripRow_(item), quantity, stockExempt, requestRows };
}

// 날짜만 비교할 수 있게 시/분/초를 제거한 Date를 반환한다. 값이 비어있거나 날짜로
// 해석할 수 없으면 null (요청일자가 비어있는 행, 혹은 검색창에 날짜를 입력하지 않은 경우).
function toDateOnly_(value) {
  if (!value) return null;
  const d = value instanceof Date ? value : new Date(value);
  if (isNaN(d.getTime())) return null;
  return new Date(d.getFullYear(), d.getMonth(), d.getDate());
}

// 입고확인 화면 전용: 신청자 이름(부분 일치) + 요청일자 범위 + 라인으로 그 사이트의 모든 발주(모든 자재)를 찾는다.
// listOpenPurchaseOrders_와 달리 자재별이 아니라 신청자/날짜/라인 기준 조회이고, 입고완료 건도 포함한다.
// 이름/시작일/종료일/라인은 모두 선택사항이며, 전부 비어 있으면(=전체 라인 + 조건 없음) 그 사이트의
// 전체 데이터를 대상으로 한다.
//  - 이름만: 이름으로만 필터
//  - 이름 + 날짜 + 라인: 모두 AND 조건으로 필터
//  - 라인만: 라인(정확히 일치)으로만 필터
//  - 자재명: 두 방법을 병행해 OR로 합친다(중복 제거) —
//      1) 구매발주및입고 시트 자체의 자재코드/BQMS/자재명(+한글검색 컬럼이 있으면 그것도) 부분 일치
//      2) 사용자재 시트의 한글검색 컬럼에서 부분 일치하는 자재코드를 먼저 찾고, 그 자재코드로
//         구매발주및입고 시트를 조회 (구매발주및입고 시트 자체에는 한글 자재명이 없는 경우가
//         많아, 한글 검색어는 사용자재 시트의 한글 별칭 목록을 거쳐야 매칭되기 때문)
//    대소문자 구분 없음.
//  - 모두 없음: 필터 없이 전체 데이터
// 위 조건으로 필터링한 결과를 요청일자 최신순으로 정렬해 상위 INBOUND_CHECK_MAX_ROWS건만
// 한 번에 반환한다. 상태(재고확인중/구매대기/구매완료/부분입고/입고완료/재고사용/
// 부분출고/출고완료)별로 따로 배분하거나 상태마다 별도 건수를 보장하지 않는다 — 상태별 건수
// 표시와 상태 클릭 필터링은 이 결과를 그대로 받은 화면(js/app.js)에서 추가 조회 없이 계산한다.
// 재고사용(O,X)이 '취소'인 행과, 라인="안전재고"이면서 입고완료 상태가 된 행은 시트 데이터는
// 그대로 두고 이 조회 결과(요약/상세 모두, 따라서 화면 상단 건수 표시도)에서만 제외한다.
// 반환값은 { summary, detail } 객체다. detail은 관리 버튼(재고사용/입고/출고완료/취소)이
// 필요로 하는 필드를 모두 담은 기존 행 목록이고, summary는 입고확인 화면 "요약 보기"
// 표에 필요한 필드(rowIndex + 라인구매번호/구매요청번호/라인/자재코드/품명/규격/요청수량/특이사항1/2)만
// 추려 자재 1건 = 1행으로 만든 가벼운 목록이다 — 둘 다 같은 조회 결과에서 파생되므로
// 행 순서/건수는 항상 같다.
function checkInbound_(site, name, startDate, endDate, zone, materialQuery) {
  assertSite_(site);
  const q = (name || '').toString().trim();
  const start = toDateOnly_(startDate);
  const end = toDateOnly_(endDate);
  const zoneQ = (zone || '').toString().trim();
  const materialQ = normalizeForSearch_((materialQuery || '').toString().trim().toLowerCase());

  const allRows = readPoRowsSynced_(site);
  // 취소된 요청(재고사용(O,X)=취소)과, 안전재고 건 중 이미 입고완료된 건은 시트 데이터는
  // 그대로 두고 이 화면의 조회 결과(요약/상세 모두)에서만 제외한다 — 안전재고는 재고확인중/
  // 구매대기/구매완료/부분입고 상태일 때는 계속 보여야 하므로 입고완료된 건만 걸러낸다.
  // pendingMap 등 다른 계산에 쓰이는 allRows는 건드리지 않는다.
  // 세트의 '구매만' 행도 ERP에 등록되면(구매만완료) 할 일이 없으므로 뺀다.
  let rows = allRows.filter(r => !isCancelledRow_(r) && !isSafetyStockInboundDoneRow_(r) &&
    computeInboundStatus_(r).status !== STATUS_BUY_ONLY_DONE);
  if (q) rows = rows.filter(r => String(r['신청자'] || '').includes(q));
  if (zoneQ) rows = rows.filter(r => poRowMatchesZone_(r, zoneQ));
  if (start || end) {
    rows = rows.filter(r => {
      const d = toDateOnly_(r['요청일자']);
      if (!d) return false;
      if (start && d < start) return false;
      if (end && d > end) return false;
      return true;
    });
  }
  if (materialQ) {
    const hangulItemIds = findItemIdsByHangulAlias_(site, materialQ);
    // 세트명 또는 세트 F코드로 찾으면 그 세트의 구성 행을 모두 보여 준다.
    const setNames = new Set(loadUsedMaterialRows_(site)
      .filter(r => isSetItemName_(r['품명']) && matchesSearchQuery_(site, r, materialQ))
      .map(r => normalizeSetName_(r['품명'])));
    rows = rows.filter(r => materialMatchesQuery_(r, materialQ) || hangulItemIds.has(String(r['자재코드'] || '').trim()) ||
      (setKeyOf_(r) && setNames.has(normalizeSetName_(r[SET_NAME_COLUMN]))));
  }

  // 요청일자 최신순으로 정렬한 뒤 상위 INBOUND_CHECK_MAX_ROWS건만 남긴다(상태별 강제 배분 없음).
  rows = rows.slice().sort((a, b) => {
    const da = a['요청일자'] ? new Date(a['요청일자']).getTime() : 0;
    const db = b['요청일자'] ? new Date(b['요청일자']).getTime() : 0;
    return db - da;
  });
  if (rows.length > INBOUND_CHECK_MAX_ROWS) rows = rows.slice(0, INBOUND_CHECK_MAX_ROWS);

  const stockMap = buildStockMap_(site);
  const pendingMap = buildPendingInboundMap_(allRows);
  const detail = rows.map(r => poRowToInboundView_(site, r, stockMap, pendingMap));
  const summary = detail.map(r => ({
    rowIndex: r.rowIndex,
    lineOrderNo: r.lineOrderNo,
    purchaseReqNo: r.purchaseReqNo,
    zone: r.zone,
    route: r.route,
    requester: r.requester,
    itemId: r.itemId,
    itemName: r.itemName,
    spec: r.spec,
    requestedQty: r.requestedQty,
    note1: r.note1,
    note2: r.note2,
    setTag: r.setTag
  }));
  return { summary, detail, setGroups: buildSetGroups_(site, allRows, rows, stockMap) };
}

// 문자열을 완성형 한글(NFC)로 정규화한다. 엑셀/CSV로 가져온 데이터나 일부 IME 입력은
// 한글이 자모가 분리된 형태(NFD)로 저장되는 경우가 있는데, 이 상태에서는 화면에서는 같은
// 글자로 보여도 includes()가 매칭에 실패한다(영문/숫자는 애초에 정규화 형태가 없어 이 문제가
// 없으므로 "영문만 검색되고 한글은 안 되는" 증상으로 나타난다). 비교 전 양쪽 다 이 함수로
// 정규화하면 저장/입력 형태가 달라도 같은 글자로 인식된다.
function normalizeForSearch_(s) {
  const str = String(s == null ? '' : s);
  try {
    return str.normalize('NFC');
  } catch (e) {
    return str;
  }
}

// 자재코드/BQMS/자재명(품명) 중 하나라도 검색어를 부분 포함하면(대소문자 무시, 한글 정규화
// 포함) 일치로 본다. 구매발주및입고 시트에 "한글검색" 컬럼이 있으면(사용자재 시트처럼 쉼표로
// 구분된 여러 별칭을 담아둔 컬럼) 그 값들도 공백을 제거한 뒤 부분 일치로 함께 검색한다.
// lowerQuery는 호출부(checkInbound_)에서 이미 trim + toLowerCase + normalizeForSearch_ 처리된 값이다.
function materialMatchesQuery_(r, lowerQuery) {
  const code = normalizeForSearch_(String(r['자재코드'] || '').toLowerCase());
  const bqms = normalizeForSearch_(String(fcodeOf_(r) || '').toLowerCase());
  const itemName = normalizeForSearch_(String(r['자재명'] || '').toLowerCase());
  if (code.includes(lowerQuery) || bqms.includes(lowerQuery) || itemName.includes(lowerQuery)) return true;

  const hangul = String(r['한글검색'] || '');
  if (!hangul) return false;
  const qNoSpace = stripSpaces_(lowerQuery);
  if (!qNoSpace) return false;
  return hangul.split(',').some(token => {
    const t = normalizeForSearch_(stripSpaces_(token).toLowerCase());
    return t && t.includes(qNoSpace);
  });
}

// 구매발주및입고 시트에는 한글 자재명이 없는 경우가 많아, 자재명 검색어가 한글이면
// materialMatchesQuery_만으로는 매칭되지 않는다. 이 함수는 그 사이트의 "사용자재" 시트에서
// 한글검색 컬럼(쉼표로 구분된 여러 한글 별칭)이 검색어와 부분 일치하는 행을 찾아 그 자재코드
// 집합을 돌려준다 — checkInbound_가 이 자재코드들을 구매발주및입고 시트 조회 조건에 OR로
// 합쳐서(중복 제거는 Set + 행 필터가 자동으로 처리) 두 방법의 결과를 하나로 합친다.
// lowerQuery는 호출부에서 이미 trim + toLowerCase + normalizeForSearch_ 처리된 값이다.
function findItemIdsByHangulAlias_(site, lowerQuery) {
  const ids = new Set();
  const qNoSpace = stripSpaces_(lowerQuery);
  if (!qNoSpace) return ids;

  const rows = loadUsedMaterialRows_(site);
  rows.forEach(r => {
    const itemId = String(r['자재코드'] || '').trim();
    if (!itemId) return;
    const hangul = String(r['한글검색'] || '');
    if (!hangul) return;
    const matched = hangul.split(',').some(token => {
      const t = normalizeForSearch_(stripSpaces_(token).toLowerCase());
      return t && t.includes(qNoSpace);
    });
    if (matched) ids.add(itemId);
  });
  return ids;
}

// 입고확인 화면 전용 상태 계산. 우선순위(위에서부터 먼저 매칭되는 것이 최종 상태):
//   1) 누적출고수량 >= 요청수량  → 출고완료 (한 번이라도 출고가 시작되면 재고사용/입고 상태보다 우선)
//   2) 0 < 누적출고수량 < 요청수량 → 부분출고
//   3) 재고사용(O,X) = 취소    → 취소 (기존 구매요청 취소 기능, 건수 집계에는 포함하지 않음)
//   4) 취합상태 = 취합대기      → 취합대기 (환경안전 취합 구매 확정 전 — 청구서·구매 다운로드·입고 대상 아님)
//   5) 재고사용(O,X) = O       → 재고사용 (화면 표시 '출고 가능')
//   6) 구매요청번호 등록됨     → 구매완료/부분입고/입고완료 (누적입고수량 vs 요청수량으로 세분화;
//                                아직 입고 전(누적입고수량 <= 0)이면 구매완료로 표시.
//                                "재고사용"/"취소" 표시값은 번호로 보지 않음 — hasRealPurchaseReqNo_)
//   7) 재고사용(O,X) = X       → 구매대기 (자재담당자가 "구매필요"를 눌렀지만 아직 구매요청번호 미등록)
//   8) 그 외(공란)             → 재고확인중 (화면 표시 '입고 요청')
// 하이닉스 5단계:
//  - 구매보류는 없앴다. 예전 '보류' 값은 공란(재고확인중 = 입고 요청)으로 본다.
//  - [출고+보충] 행(보충 = Y)은 출고와 구매가 따로 진행된다(computeRefillStatus_). status는 구매 단계
//    (구매대기/취합대기/구매완료/부분입고/입고완료 — 청구서·입고·잠금 판단은 지금처럼 status로 한다),
//    outStatus는 출고 단계(재고사용 = 출고 가능 / 부분출고 / 출고완료)다.
//  - 직접출고·재고보충 행을 재고사용(O = 구매 안 함)으로 판정하면 category는 '보충안함'(화면 '보충 안 함').
// category는 상단 건수 필터가 사용하는 그룹 키다(건마다 정확히 하나의 집계 칸에만 속한다).
// 상태 이름('재고확인중', '재고사용')은 내부 값이고, 화면 표시 이름은 js/app.js INBOUND_STATUS_LABELS가 바꾼다.
function computeInboundStatus_(po) {
  const stockUse = String(po['재고사용(O,X)'] || '').trim();
  const stockUseUpper = stockUse.toUpperCase();
  const requested = Number(po['요청수량']) || 0;
  const cumulative = Number(po['누적입고수량']) || 0;

  // 세트 '구매만' 행(구매 Y·입고 N): 입고·출고 단계 없이 구매요청번호가 붙으면 닫힌다.
  if (isBuyOnlyRow_(po) && stockUse !== '취소' && stockUseUpper !== 'O' && hasRealPurchaseReqNo_(po)) {
    return { status: STATUS_BUY_ONLY_DONE, category: STATUS_BUY_ONLY_DONE };
  }
  if (isRefillRow_(po) && stockUse !== '취소') return computeRefillStatus_(po);
  if (isOutboundDoneRow_(po)) return { status: '출고완료', category: '출고완료' };
  if (isOutboundPartialRow_(po)) return { status: '부분출고', category: '부분출고' };
  if (stockUse === '취소') return { status: '취소', category: '취소' };
  if (isEnvCollectWaitingRow_(po) && !hasRealPurchaseReqNo_(po) && stockUseUpper !== 'O') {
    return { status: ENV_COLLECT_WAITING, category: ENV_COLLECT_WAITING };
  }
  if (stockUseUpper === 'O') {
    return { status: '재고사용', category: isStockOnlyPurchaseRow_(po) ? '보충안함' : '재고사용' };
  }
  if (hasRealPurchaseReqNo_(po)) {
    const status = cumulative <= 0 ? '구매완료' : (cumulative < requested ? '부분입고' : '입고완료');
    return { status, category: status };
  }
  if (stockUseUpper === 'X') return { status: '구매대기', category: '구매대기' };
  return { status: '재고확인중', category: '재고확인중' };
}

// [출고+보충] 행 상태. 구매 단계(status)와 출고 단계(outStatus)를 함께 돌려준다.
// category(상단 집계): 아직 요청자에게 다 내보내지 않았으면 출고 단계(재고사용 = 출고 가능 / 부분출고) —
// 요청자에게 주는 일이 먼저라서. 다 내보냈으면 구매 단계, 구매까지 입고완료면 출고완료(끝난 건).
function computeRefillStatus_(po) {
  const requested = Number(po['요청수량']) || 0;
  const cumulative = Number(po['누적입고수량']) || 0;
  const shipped = Number(po['누적출고수량']) || 0;
  let status;
  if (hasRealPurchaseReqNo_(po)) {
    status = cumulative <= 0 ? '구매완료' : (cumulative < requested ? '부분입고' : '입고완료');
  } else if (isEnvCollectWaitingRow_(po)) {
    status = ENV_COLLECT_WAITING;
  } else {
    status = '구매대기';
  }
  const outStatus = requested > 0 && shipped >= requested ? '출고완료' : (shipped > 0 ? '부분출고' : '재고사용');
  let category;
  if (outStatus !== '출고완료') category = outStatus;
  else category = status === '입고완료' ? '출고완료' : status;
  return { status, category, outStatus, refill: true };
}

// stockMap/pendingMap을 넘기면(여러 행을 한 번에 변환하는 checkInbound_) 그 맵에서 값을 찾고,
// 넘기지 않으면(관리 버튼 처리 후 행 하나만 반환하는 경우) 시트를 직접 조회해 계산한다.
function poRowToInboundView_(site, po, stockMap, pendingMap) {
  const requested = Number(po['요청수량']) || 0;
  const cumulative = Number(po['누적입고수량']) || 0;
  const shipped = Number(po['누적출고수량']) || 0;
  const info = computeInboundStatus_(po);
  const itemId = po['자재코드'] || '';
  const setFlags = rowSetFlags_(po);
  const stockExempt = isEnvSafetyCode_(itemId) || !setFlags.stock;
  const stockQty = stockExempt ? 0 : (stockMap ? (stockMap[String(itemId)] || 0) : getStockQty_(site, itemId));
  const pendingQty = pendingMap ? (pendingMap[String(itemId)] || 0) : getPendingInboundQty_(site, itemId);
  return {
    rowIndex: po._row,
    requestDate: po['요청일자'] || '',
    requester: po['신청자'] || '',
    zone: po['라인'] || '',
    // 구매경로(직접출고/재고보충/세정/수리/안전용품/안전재고, 빈값 = 일반). 하이닉스 화면은 라인 대신 이 값을 '구분'으로 보여 준다.
    route: purchaseRouteOf_(po),
    // replenish: 직접출고(예전 출고보충) 또는 재고보충 행 — 입고되면 재고로만, [출고] 대상 아님. stockRefill: 재고보충 행.
    replenish: isStockOnlyPurchaseRow_(po),
    stockRefill: isStockRefillRow_(po),
    // [출고+보충] 판정 행. outStatus = 출고 단계(재고사용 = 출고 가능 / 부분출고 / 출고완료).
    refill: !!info.refill,
    outStatus: info.outStatus || '',
    keyFoundry: isKeyFoundryRow_(po),
    collectNo: String(po[ENV_COLLECT_NO_COLUMN] || '').trim(),
    // [안전용품구매]로 들어온 환경안전 취합 건: 판정은 [환경안전 취합] 화면에서 한다.
    envSupplyRequest: purchaseRouteOf_(po) === SAFETY_SUPPLY_ZONE && isEnvCollectRow_(po),
    erpStatus: erpStatusOf_(po),
    converted: isConvertedRow_(po),
    convertInfo: isConvertedRow_(po)
      ? [sheetDateStr_(po[CONVERT_DATE_COLUMN]) || String(po[CONVERT_DATE_COLUMN]), po[CONVERT_USER_COLUMN] || '', po[CONVERT_REASON_COLUMN] || ''].filter(Boolean).join(' · ')
      : '',
    outTxIds: po[REPLENISH_TX_COLUMN] || '',
    // 세트(7단계): 묶음 키·세트명·세트수량, 구별(구매코드/하위코드/개별), 처리 표시(ERP 자동/구매만/…), 딸린 구매코드.
    setKey: setKeyOf_(po),
    setName: po[SET_NAME_COLUMN] || '',
    setQty: Number(po[SET_QTY_COLUMN]) || 0,
    setKind: po[SET_KIND_COLUMN] || '',
    setTag: setKeyOf_(po) ? setTagOf_(setFlags) : '',
    setLink: String(po[SET_LINK_COLUMN] || '').trim(),
    receiveOnly: isReceiveOnlyRow_(po),
    buyOnly: isBuyOnlyRow_(po),
    shipManaged: setFlags.ship,
    itemId: itemId,
    itemName: po['자재명'] || '',
    spec: po['규격'] || '',
    requestedQty: requested,
    stockQty: stockQty,
    stockExempt: stockExempt,
    pendingQty: pendingQty,
    cumulativeQty: cumulative,
    remainingQty: requested - cumulative,
    shippedQty: shipped,
    remainingShipQty: requested - shipped,
    shipLimitQty: outboundLimitQty_(po),
    shippableQty: Math.max(0, outboundLimitQty_(po) - shipped),
    dueDate: po['필요일자'] || '',
    status: info.status,
    category: info.category,
    stockUse: po['재고사용(O,X)'] || '',
    outboundDone: isOutboundDoneRow_(po),
    outboundPartial: isOutboundPartialRow_(po),
    note: po['비고'] || '',
    note1: po['특이사항1'] || '',
    note2: po['특이사항2'] || '',
    lineOrderNo: po['라인구매번호'] || '',
    purchaseReqNo: po['구매요청번호'] || '',
    lastInboundDate: sheetDateStr_(po['최종입고일']),
    lastOutboundDate: sheetDateStr_(po['최종출고일'])
  };
}

// 입고대기 합산 대상 여부: 구매요청번호가 등록되어(=실제로 구매가 진행되어) 구매완료로
// 넘어간 건 중에서도 아직 입고가 끝나지 않은(구매완료/부분입고) 건만 대상으로 한다.
// 재고확인중/구매대기(구매요청번호 미등록)·재고사용·취소·출고완료 건은 제외된다 —
// computeInboundStatus_()가 화면에 보여주는 status와 정확히 같은 정의를 그대로 사용한다.
function isPendingInboundRow_(r) {
  if (isEnvSafetyCode_(r['자재코드']) || !isStockManagedRow_(r)) return false; // 재고 관리 제외 품목은 입고대기 재고로 세지 않는다
  const info = computeInboundStatus_(r);
  return info.status === '구매완료' || info.status === '부분입고';
}

// 같은 자재코드의 구매완료/부분입고 건들의 (요청수량 - 누적입고수량)을 모두 합산해,
// 자재코드별 "입고대기 수량" 맵을 만든다 (입고확인 화면 카드에 재고수량과 함께 표시).
function buildPendingInboundMap_(rows) {
  const map = {};
  rows.forEach(r => {
    if (!isPendingInboundRow_(r)) return;
    const itemId = String(r['자재코드'] || '');
    if (!itemId) return;
    const requested = Number(r['요청수량']) || 0;
    const cumulative = Number(r['누적입고수량']) || 0;
    map[itemId] = (map[itemId] || 0) + Math.max(0, requested - cumulative);
  });
  return map;
}

// buildPendingInboundMap_을 행 하나짜리 조회(관리 버튼 처리 직후 등)에서 재사용하기 위한 헬퍼.
function getPendingInboundQty_(site, itemId) {
  const rows = readAll_(sheet_(poInSheetName_(site)));
  return buildPendingInboundMap_(rows)[String(itemId)] || 0;
}

// 사이트 재고 시트에서 자재 하나의 현재고를 조회한다 (입고확인 화면의 "재고수량" 표시용).
function getStockQty_(site, itemId) {
  const row = readAll_(sheet_(stockSheetName_(site))).find(s => String(s['자재코드']) === String(itemId));
  return row ? Number(row['현재고']) || 0 : 0;
}

// 사이트 재고 시트를 한 번만 읽어 자재코드 → 현재고 맵을 만든다 (checkInbound_처럼 여러 행을
// 한꺼번에 변환할 때 행마다 재고 시트를 다시 읽지 않도록 하기 위함).
function buildStockMap_(site) {
  const map = {};
  readAll_(sheet_(stockSheetName_(site))).forEach(s => {
    map[String(s['자재코드'])] = Number(s['현재고']) || 0;
  });
  return map;
}

// FIFO 입고 처리: 필요일자가 이른 발주부터 순서대로 입고수량을 채워나간다.
// 한 발주의 잔여수량을 채우고도 수량이 남으면 다음 발주로 넘어간다.
// 모든 미완료 발주를 다 채우고도 남는 수량은 unmatchedQty로 반환한다.
// candidates는 호출부에서 미리 조회해 전달한다 (발주 존재 여부를 먼저 검사해야 하므로 중복 조회를 피하기 위함).
function applyFifoReceipt_(site, candidates, qty) {
  const sheet = sheet_(poInSheetName_(site));
  const allocations = [];
  let remaining = qty;

  for (let i = 0; i < candidates.length && remaining > 0; i++) {
    const po = candidates[i];
    const requested = Number(po['요청수량']) || 0;
    const before = Number(po['누적입고수량']) || 0;
    const openQty = requested - before;
    if (openQty <= 0) continue;

    const applied = Math.min(openQty, remaining);
    const cumulative = before + applied;
    const remainingQty = requested - cumulative;
    const status = cumulative <= 0 ? '미입고' : (cumulative < requested ? '부분입고' : '입고완료');

    updateRow_(sheet, po._row, {
      '누적입고수량': cumulative,
      '잔여수량': remainingQty,
      '입고여부': status,
      '최종입고일': Utilities.formatDate(new Date(), 'Asia/Seoul', 'yyyy-MM-dd')
    });

    allocations.push({
      stockManaged: isStockManagedRow_(po),
      dueDate: po['필요일자'] || '',
      appliedQty: applied,
      cumulativeQty: cumulative,
      requestedQty: requested,
      remainingQty: remainingQty,
      status
    });

    remaining -= applied;
  }

  return { allocations, unmatchedQty: remaining };
}

// 발주와 매칭되지 않은(또는 모든 발주를 채우고 남은) 입고수량은 별도 행으로 기록한다.
function appendAdhocReceiptRow_(site, item, qty) {
  appendRow_(sheet_(poInSheetName_(site)), {
    '요청일자': '',
    '신청자': '',
    '라인': '',
    '자재코드': item.ItemID,
    '자재명': item.ItemName,
    '규격': item.Spec || '',
    '필요일자': '',
    '요청수량': qty,
    '현재고수량': '',
    '재고사용(O,X)': '',
    '누적입고수량': qty,
    '잔여수량': 0,
    '입고여부': '입고완료',
    '최종입고일': Utilities.formatDate(new Date(), 'Asia/Seoul', 'yyyy-MM-dd')
  });
}

// ------------------------- 구매요청(Purchase) -------------------------

// true로 두면 searchMaterials_가 검색어와 일치한 행마다 "어느 필드에서 매칭됐는지"를
// Apps Script 실행 로그(보기 > 실행 기록/로그, 또는 Logger.log 출력)에 남긴다.
// 원인 파악이 끝나면 false로 되돌려 로그를 끄면 된다.
// 하이닉스 4단계(속도): 매칭 행마다 로그를 남기면 검색이 느려져 기본은 끈다. 원인 파악이 필요할 때만 true.
const SEARCH_MATERIALS_DEBUG = false;

// 품명 검색창(query)이 부분 문자열로 비교하는 일반 필드는 이 4개뿐이다 — 비고는
// 검색 대상에서 제외한다. 한글검색 컬럼은
// 쉼표로 여러 값을 담을 수 있고 공백 제거 후 비교해야 해서 별도 로직(matchesHangulField_)으로
// 처리한다. 이 배열을 SSOT로 두고 matchesSearchQuery_/디버그 로그가 함께 사용해, 필드 목록이
// 여러 곳에서 따로 흩어져 실수로 어긋나는 일을 막는다.
const SEARCH_MATERIALS_QUERY_FIELDS_ = ['자재코드', FCODE_HEADER, LEGACY_FCODE_HEADER, '품명', '사용설비'];
const SEARCH_MATERIALS_HANGUL_FIELD_ = '한글검색';

// 문자열에서 모든 공백(스페이스/탭 등)을 제거한다. 한글검색 컬럼 비교에서
// "타워램프"와 "타워 램프"를 동일하게 취급하기 위해 사용한다.
function stripSpaces_(s) {
  return String(s == null ? '' : s).replace(/\s+/g, '');
}

// 사용자재 시트 행이 안전용품인지: 사용설비 값 전체에서 공백을 모두 지운 뒤 "안전용품"이 들어있는지 본다
// ("안전 용품"도 같은 것으로 인식). 쉼표 등으로 여러 설비가 섞여 있어도(예: "11LINE, 안전용품")
// 문자열 어딘가에 포함되기만 하면 안전용품으로 판정한다 — 즉 라인 구매에서는 제외되고
// 안전용품구매에서만 보인다.
// 하이닉스 4단계: '안전용품'뿐 아니라 '소모품'이 들어간 자재도 안전용품구매 전용이다(isEnvCollectEquipment_).
function isSafetySupplyMaterial_(r) {
  return isEnvCollectEquipment_(r['사용설비']);
}

// 한글검색 컬럼(쉼표로 여러 값 구분)이 검색어 qNoSpace(이미 공백 제거+소문자 처리됨)와
// 부분 일치하는지 검사한다. 각 값도 공백을 제거한 뒤 비교한다.
function matchesHangulField_(r, qNoSpace) {
  const raw = String(r[SEARCH_MATERIALS_HANGUL_FIELD_] || '');
  if (!raw || !qNoSpace) return { matched: false, matchedValue: '' };
  const tokens = raw.split(',').map(t => stripSpaces_(t)).filter(t => t);
  const matchedToken = tokens.find(t => t.toLowerCase().includes(qNoSpace));
  return { matched: !!matchedToken, matchedValue: matchedToken || '' };
}

// 행 하나가 검색어 q(이미 trim+소문자 처리됨)와 일치하는지 검사한다.
// SEARCH_MATERIALS_QUERY_FIELDS_(자재코드/BQMS/품명/사용설비)는 부분 문자열로 비교하고,
// 한글검색 컬럼은 쉼표로 분리한 각 값을 공백 제거 후 부분 일치로 비교한다 — 규격은
// specQuery로 별도 검색(searchMaterials_ 참고)하고, 비고는 어떤 검색창에서도
// 매칭 대상이 아니다.
// SEARCH_MATERIALS_DEBUG가 켜져 있으면 매칭된 행마다 실행 로그(Apps Script 편집기 >
// 실행 기록)에 다음을 남긴다:
//   - 어느 필드(자재코드/BQMS/품명/사용설비/한글검색)에서, 어떤 값으로 매칭됐는지
//   - (참고용) 매칭에 전혀 관여하지 않는 비고 값도 함께 표시해, "매칭 대상이
//     아닌 필드에 우연히 검색어가 들어있어서 헷갈리는 것뿐인지" 눈으로 바로 구분할 수 있게 한다.
function matchesSearchQuery_(site, r, q) {
  const fields = {};
  SEARCH_MATERIALS_QUERY_FIELDS_.forEach(k => { fields[k] = String(r[k] || ''); });
  const matchedFields = SEARCH_MATERIALS_QUERY_FIELDS_.filter(k => fields[k].toLowerCase().includes(q));

  const qNoSpace = stripSpaces_(q).toLowerCase();
  const hangul = matchesHangulField_(r, qNoSpace);
  const matchedFieldNames = hangul.matched ? matchedFields.concat([SEARCH_MATERIALS_HANGUL_FIELD_]) : matchedFields;

  if (matchedFieldNames.length && SEARCH_MATERIALS_DEBUG) {
    const detail = matchedFields.map(k => k + '="' + fields[k] + '"')
      .concat(hangul.matched ? [SEARCH_MATERIALS_HANGUL_FIELD_ + '="' + hangul.matchedValue + '"'] : [])
      .join(', ');
    const note = String(r['비고'] || '');
    Logger.log(
      '[searchMaterials_] site=%s q="%s" row=%s 자재코드=%s → 매칭필드=[%s] %s (참고, 검색대상 아님: 비고="%s")',
      site, q, r._row, fields['자재코드'], matchedFieldNames.join(', '), detail, note
    );
  }

  return matchedFieldNames.length > 0;
}

// 구매요청 화면의 자재 검색. query는 자재코드/BQMS/품명/사용설비/한글검색 중 어디든 부분 문자열로
// 포함되면 매칭되고(대소문자 구분 없음), 한글검색은 쉼표로 구분된 값마다 공백을 제거한 뒤
// 검색어도 공백을 제거해 비교한다(예: "타워램프" = "타워 램프"). specQuery는 규격에서만
// 별도로 부분 문자열 매칭한다.
// 두 검색어를 모두 입력하면 AND 조건으로 둘 다 만족하는 행만 반환한다(예: query="O-RING" +
// specQuery="NW50" → 품명에 O-RING이 있으면서 규격에 NW50이 있는 자재만). 둘 다 비어있으면
// (리스트 진입 직후 등) 대상 범위 전체를 반환한다.
// scope='safetySupply'(안전용품구매 화면)이면 사용설비에 "안전용품"이 포함된 자재만, 그 외(라인 구매/
// 안전재고구매)는 안전용품 자재를 뺀 나머지만 검색 대상으로 삼는다 — 검색어 매칭보다 먼저 거른다.
function searchMaterials_(site, query, specQuery, scope) {
  assertSite_(site);
  const q = (query || '').toString().trim().toLowerCase();
  const specQ = (specQuery || '').toString().trim().toLowerCase();
  const safetySupplyOnly = scope === 'safetySupply';
  // 사용자재 목록은 서버 캐시(loadUsedMaterialRows_, 10분·시트 편집 시 삭제)에서 읽는다. 재고는 이 검색에 쓰지 않는다.
  const rows = loadUsedMaterialRows_(site)
    .filter(r => isSafetySupplyMaterial_(r) === safetySupplyOnly);
  const filtered = (q || specQ)
    ? rows.filter(r => {
        const mainOk = !q || matchesSearchQuery_(site, r, q);
        const spec = String(r['규격'] || '');
        const specOk = !specQ || spec.toLowerCase().includes(specQ);
        if (specQ && specOk && SEARCH_MATERIALS_DEBUG) {
          Logger.log(
            '[searchMaterials_] site=%s specQuery="%s" row=%s 자재코드=%s → 규격 매칭 규격="%s"',
            site, specQ, r._row, r['자재코드'] || '', spec
          );
        }
        return mainOk && specOk;
      })
    : rows;
  let bundleMap = null;
  return filtered.map(r => {
    const view = {
      itemId: r['자재코드'] || '',
      bqms: fcodeOf_(r),
      itemName: r['품명'] || '',
      spec: r['규격'] || '',
      equipment: r['사용설비'] || '',
      note: r['비고'] || ''
    };
    if (isSetItemName_(view.itemName)) {
      // 세트: 담기 전에 구성 자재와 처리(구매 / ERP 자동 / 구매만 / 재고에서만)를 보여 준다.
      view.isSet = true;
      view.components = [];
      try {
        if (!bundleMap) bundleMap = loadBundleComponentsMap_(site);
        view.components = bundleComponentsOrThrow_(site, view.itemName, bundleMap).map(bundleComponentView_);
      } catch (err) {
        view.error = String(err && err.message || err);
      }
    }
    return view;
  });
}

// 출고 화면의 자재 검색 목록(하이닉스). 사용자재 시트 기준(안전용품·소모품 포함 전체)으로 searchMaterials_와 같은 규칙으로
// 찾고, 현재고를 함께 돌려준다. 현재고 0 이하인 자재는 화면에서 "재고 없음"으로 선택할 수 없다.
// 세트("*** 세트명")는 묶음자재 시트의 구성 자재별 현재고와, 지금 재고로 출고할 수 있는 최대 세트 수(maxSets),
// 부족한 구성 자재(shortage: 세트 1개 기준)를 함께 준다. 검색어가 둘 다 비면 빈 목록.
const OUT_SEARCH_MAX_ROWS = 200;
function searchOutMaterials_(site, query, specQuery) {
  assertSite_(site);
  const q = (query || '').toString().trim().toLowerCase();
  const specQ = (specQuery || '').toString().trim().toLowerCase();
  if (!q && !specQ) return [];
  // 자재 목록(사용자재·Items 단위)만 캐시에서 읽고, 재고·요청 행은 정확해야 하므로 매번 시트에서 읽는다.
  const rows = loadUsedMaterialRows_(site).filter(r => {
    const mainOk = !q || matchesSearchQuery_(site, r, q);
    const specOk = !specQ || String(r['규격'] || '').toLowerCase().includes(specQ);
    return mainOk && specOk;
  }).slice(0, OUT_SEARCH_MAX_ROWS);
  if (!rows.length) return [];

  // 하이닉스 5단계: 예약 재고(출고 대기)는 없앴다 — 현재고만 보여 준다. 아직 출고하지 않은 요청 행(requestRows)을 함께 줘서
  // 앱이 출고할 때 "OOO님 요청(N개) 건으로 출고할까요?"를 묻게 한다(세트는 묻지 않는다).
  const stockMap = buildStockMap_(site);
  const requestMap = loadOpenRequestMap_(site);
  const unitMap = buildItemUnitMap_();
  let bundleMap = null;
  const stockOf = code => stockMap[String(code || '').trim()] || 0;

  return rows.map(r => {
    const base = {
      itemId: String(r['자재코드'] || '').trim(),
      bqms: fcodeOf_(r),
      itemName: r['품명'] || '',
      spec: r['규격'] || '',
      equipment: r['사용설비'] || ''
    };
    if (isSetItemName_(base.itemName)) {
      base.isSet = true;
      base.setName = String(base.itemName).trim();
      try {
        if (!bundleMap) bundleMap = loadBundleComponentsMap_(site);
        const comps = bundleComponentsOrThrow_(site, base.setName, bundleMap);
        base.components = comps.map(c => {
          const code = String(c['자재코드']).trim();
          // 재고 검사·차감은 출고 Y이면서 재고 Y인 구성 자재만.
          const exempt = isEnvSafetyCode_(code) || !c._f.stock || !c._f.ship;
          return Object.assign(bundleComponentView_(c), { ship: c._f.ship, stock: exempt ? null : stockOf(code), stockExempt: exempt });
        });
        // 세트 출고 가능 수는 구성 자재의 현재고 기준.
        const limits = base.components.filter(c => !c.stockExempt).map(c => Math.floor(c.stock / c.perSet));
        base.maxSets = limits.length ? Math.max(0, Math.min.apply(null, limits)) : Infinity;
        base.shortage = base.components.filter(c => !c.stockExempt && c.stock < c.perSet)
          .map(c => c.itemName + '(' + c.itemId + ') 현재고 ' + c.stock + ' / 세트당 ' + c.perSet);
      } catch (err) {
        base.components = [];
        base.maxSets = 0;
        base.shortage = [];
        base.error = String(err && err.message || err);
      }
      if (base.maxSets === Infinity) base.maxSets = null; // 모두 재고 관리 제외 품목
      return base;
    }
    base.stockExempt = isEnvSafetyCode_(base.itemId);
    base.stock = base.stockExempt ? null : stockOf(base.itemId);
    base.requestRows = base.stockExempt ? [] : (requestMap[base.itemId] || []);
    base.unit = unitMap[base.itemId] || '';
    return base;
  });
}

// [세정]/[수리] 화면의 항목 버튼 목록. 세정수리항목 시트에서 그 사이트·구분의 사용(Y) 행을 순서대로 읽고,
// 자재코드가 그 사이트 사용자재 시트에 있는지(valid) + 품명/규격/F CODE를 붙여 돌려준다.
// 시트가 없거나 항목이 없으면 빈 배열(화면이 "등록된 항목이 없습니다"를 보여 준다).
// 하이닉스 4단계(속도): 두 구분을 한 번에 만들어 사이트별로 10분 캐시한다(listQuickItemsAll_).
// 세정수리항목·사용자재 시트를 고치면 onEdit(Setup.gs)가 캐시를 지운다.
function listQuickItems_(site, kind) {
  assertSite_(site);
  const k = String(kind || '').trim();
  if (QUICK_ITEM_KINDS.indexOf(k) === -1) throw new Error('올바르지 않은 구분입니다: ' + k);
  return listQuickItemsAll_(site)[k] || [];
}

// { 세정: [...], 수리: [...] } — 구매 메뉴에 들어갈 때 화면이 한 번에 미리 받아 둔다.
function listQuickItemsAll_(site) {
  assertSite_(site);
  const cache = CacheService.getScriptCache();
  const key = QUICK_ITEM_CACHE_PREFIX + site;
  const hit = cache.get(key);
  if (hit) {
    try { return JSON.parse(hit); } catch (e) { /* 다시 만든다 */ }
  }
  const out = {};
  QUICK_ITEM_KINDS.forEach(k => { out[k] = []; });
  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(QUICK_ITEM_SHEET_NAME);
  const items = sheet ? readAll_(sheet)
    .filter(r => String(r['사이트'] || '').trim() === site &&
      QUICK_ITEM_KINDS.indexOf(stripSpaces_(r['구분'])) !== -1 &&
      String(r['사용'] || 'Y').trim().toUpperCase() !== 'N' &&
      String(r['자재코드'] || '').trim())
    .sort((a, b) => ((Number(a['순서']) || 9999) - (Number(b['순서']) || 9999)) || (a._row - b._row)) : [];
  if (items.length) {
    const used = {};
    loadUsedMaterialRows_(site).forEach(r => {
      const code = normalizeMaterialCode_(r['자재코드']);
      if (code && !used[code]) used[code] = r;
    });
    items.forEach(r => {
      const itemId = String(r['자재코드']).trim();
      const u = used[normalizeMaterialCode_(itemId)];
      out[stripSpaces_(r['구분'])].push({
        label: String(r['버튼명'] || '').trim() || itemId,
        itemId: u ? String(u['자재코드']).trim() : itemId,
        valid: !!u,
        reason: u ? '' : '사용자재 시트에 없는 자재코드입니다 (' + usedMaterialsSheetName_(site) + ' 시트에 추가하세요)',
        itemName: u ? (u['품명'] || '') : '',
        spec: u ? (u['규격'] || '') : '',
        bqms: u ? fcodeOf_(u) : '',
        equipment: u ? (u['사용설비'] || '') : ''
      });
    });
  }
  try {
    cache.put(key, JSON.stringify(out), MATERIAL_CACHE_SEC);
  } catch (e) {
    Logger.log('세정수리항목 캐시 저장 실패: ' + (e && e.message || e));
  }
  return out;
}

// ------------------------- 자재 목록 캐시 (하이닉스 4단계 속도 개선) -------------------------
// 검색할 때마다 사용자재/Items 시트 전체를 읽지 않도록 CacheService에 10분 보관한다. 재고·구매 행은 캐시하지 않는다.
// 값 하나 100KB 한도를 넘지 않게 JSON을 잘라(CACHE_CHUNK_CHARS) 여러 키에 나눠 넣고, 메타 키에 조각 수를 둔다.
// 시트 편집(onEdit) · "캐시 비우기" 메뉴 · 자재 동기화 · 구매요청의 Items 자동 등록 때 지운다.
const MATERIAL_CACHE_SEC = 600;
const QUICK_ITEM_CACHE_PREFIX = 'quickItems:v1:';
const USED_MATERIAL_CACHE_PREFIX = 'usedMat:v1:';
const ITEM_UNIT_CACHE_KEY = 'itemUnits:v1';
// 한글은 UTF-8로 3바이트라 조각당 글자 수를 넉넉히 낮춘다(30000자 × 3 = 90KB).
const CACHE_CHUNK_CHARS = 30000;
const CACHE_CHUNK_MAX = 200;
// 검색·유형 제안·세정수리 항목에 쓰는 사용자재 열만 캐시한다.
const USED_MATERIAL_CACHE_FIELDS = ['자재코드', FCODE_HEADER, LEGACY_FCODE_HEADER, '품명', '규격', '사용설비', '비고', '한글검색'];

function putChunkedCache_(key, value, ttl) {
  try {
    const json = JSON.stringify(value);
    const n = Math.max(1, Math.ceil(json.length / CACHE_CHUNK_CHARS));
    if (n > CACHE_CHUNK_MAX) return false;
    const parts = {};
    for (let i = 0; i < n; i++) parts[key + ':' + i] = json.slice(i * CACHE_CHUNK_CHARS, (i + 1) * CACHE_CHUNK_CHARS);
    const cache = CacheService.getScriptCache();
    cache.putAll(parts, ttl);
    cache.put(key, String(n), ttl);
    return true;
  } catch (e) {
    Logger.log('캐시 저장 실패(' + key + '): ' + (e && e.message || e));
    return false;
  }
}

function getChunkedCache_(key) {
  try {
    const cache = CacheService.getScriptCache();
    const n = Number(cache.get(key));
    if (!n) return null;
    const keys = [];
    for (let i = 0; i < n; i++) keys.push(key + ':' + i);
    const got = cache.getAll(keys);
    let json = '';
    for (let i = 0; i < keys.length; i++) {
      if (got[keys[i]] == null) return null;
      json += got[keys[i]];
    }
    return JSON.parse(json);
  } catch (e) {
    return null;
  }
}

// 사용자재 시트 행(검색용 열만, _row 포함). 캐시가 없으면 시트를 읽어 캐시에 넣는다.
function loadUsedMaterialRows_(site) {
  const key = USED_MATERIAL_CACHE_PREFIX + site;
  const cached = getChunkedCache_(key);
  if (cached) return cached;
  const rows = readAll_(sheet_(usedMaterialsSheetName_(site))).map(r => {
    const o = { _row: r._row };
    USED_MATERIAL_CACHE_FIELDS.forEach(h => {
      const v = r[h];
      if (v === undefined || v === null || v === '') return;
      o[h] = v instanceof Date ? sheetDateStr_(v) : v;
    });
    return o;
  });
  putChunkedCache_(key, rows, MATERIAL_CACHE_SEC);
  return rows;
}

function clearQuickItemCache_(site) {
  CacheService.getScriptCache().removeAll((site ? [site] : SITES).map(s => QUICK_ITEM_CACHE_PREFIX + s));
}

function clearUsedMaterialCache_(site) {
  CacheService.getScriptCache().removeAll((site ? [site] : SITES).map(s => USED_MATERIAL_CACHE_PREFIX + s));
}

function clearItemUnitCache_() {
  CacheService.getScriptCache().remove(ITEM_UNIT_CACHE_KEY);
}

function clearMaterialCaches_() {
  clearQuickItemCache_();
  clearUsedMaterialCache_();
  clearItemUnitCache_();
}

// 출고 화면 특이사항 빠른 버튼(출고특이사항버튼 시트, 사용 Y, 순서대로). 시트가 없으면 초기값으로 만든다.
function listOutNoteButtons_(site) {
  assertSite_(site);
  const sheet = ensureOutNoteButtonSheet_();
  return readAll_(sheet)
    .filter(r => String(r['사이트'] || '').trim() === site &&
      String(r['사용'] || 'Y').trim().toUpperCase() !== 'N' && String(r['버튼명'] || '').trim())
    .sort((a, b) => ((Number(a['순서']) || 9999) - (Number(b['순서']) || 9999)) || (a._row - b._row))
    .map(r => String(r['버튼명']).trim());
}

function ensureOutNoteButtonSheet_() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sheet = ss.getSheetByName(OUT_NOTE_BUTTON_SHEET_NAME);
  if (sheet) return sheet;
  sheet = ss.insertSheet(OUT_NOTE_BUTTON_SHEET_NAME);
  const aoa = [OUT_NOTE_BUTTON_HEADERS].concat(OUT_NOTE_BUTTON_SEED_ROWS);
  sheet.getRange(1, 1, aoa.length, OUT_NOTE_BUTTON_HEADERS.length).setValues(aoa);
  sheet.getRange(1, 1, 1, OUT_NOTE_BUTTON_HEADERS.length).setFontWeight('bold').setBackground('#f1f3f4');
  sheet.setFrozenRows(1);
  return sheet;
}

// 구매 화면 사진보기용: 지정된 Drive 폴더에서 "자재코드.jpg" → "자재코드.jpeg" → "자재코드.png"
// 순서로 파일을 찾아, 썸네일 URL(thumbnail?id=...&sz=w400)을 반환한다. 파일이 없으면 null(오류 아님).
// DriveApp.getFolderById()/getFilesByName() 호출 자체가 실패하면(권한 문제, 잘못된 폴더 ID 등)
// 원인을 구분할 수 있는 메시지로 다시 던진다.
function getPhotoUrl_(itemId) {
  if (!itemId) throw new Error('자재코드가 필요합니다.');
  const normalized = String(itemId).trim();

  let folder;
  try {
    folder = DriveApp.getFolderById(MATERIAL_PHOTO_FOLDER_ID);
  } catch (err) {
    throw new Error('사진 폴더에 접근할 수 없습니다 (권한 오류). Drive 폴더 공유 설정을 확인하세요: ' + String(err.message || err));
  }

  const extensions = ['jpg', 'jpeg', 'png'];
  for (let i = 0; i < extensions.length; i++) {
    const fileName = normalized + '.' + extensions[i];
    let files;
    try {
      files = folder.getFilesByName(fileName);
    } catch (err) {
      throw new Error('사진 파일 조회 중 오류가 발생했습니다: ' + String(err.message || err));
    }
    if (files.hasNext()) {
      const file = files.next();
      return 'https://drive.google.com/thumbnail?id=' + file.getId() + '&sz=w400';
    }
  }
  return null; // jpg/jpeg/png 모두 없음 = 등록된 사진 없음 (오류 아님)
}

// 구매요청 완료: 장바구니에 담긴 자재마다 "_구매발주및입고" 시트에 새 행을 하나씩 등록한다.
// 요청일자는 오늘 날짜, 신청자는 로그인한 사용자, 현재고수량은 그 시점 재고 시트 스냅샷으로
// 자동 채워지고, 재고사용(O,X)/누적입고수량은 비워둔 채(입고여부는 '미입고') 등록해
// 자재담당자가 이후 재고사용(O,X) 여부를 확인하고 실제 입고를 FIFO로 매칭하게 한다.
function submitPurchase_(body) {
  const lock = scriptLock_();
  lock.waitLock(30000);
  try {
    const site = assertSite_(body.site);
    // "안전재고구매": 라인 대신 SAFETY_STOCK_ZONE이 들어오면 라인 검증을 건너뛰고
    // (관리자/자재담당자만 사용 가능), 아래에서 재고사용(O,X)에 'X'를 기본값으로 넣는다.
    const isSafetyStock = String(body.zone || '').trim() === SAFETY_STOCK_ZONE || body.safetyStock === true;
    // "안전용품구매": 라인 대신 SAFETY_SUPPLY_ZONE이 들어오면 라인 검증을 건너뛴다. 라인담당자도
    // 사용할 수 있으므로 역할 검증은 하지 않고(로그인만 확인), 대신 아래에서 담긴 자재가 모두
    // 이 사이트 사용자재 시트의 안전용품 자재인지 검증한다.
    const isSafetySupply = !isSafetyStock &&
      (String(body.zone || '').trim() === SAFETY_SUPPLY_ZONE || body.safetySupply === true);
    // 하이닉스 [세정]/[수리] 화면: 구매경로 열에 세정/수리를 남겨 유형제안규칙('구매경로')이 유상 세정/수리를 제안하게 한다.
    const kind = String(body.purchaseKind || '').trim();
    const quickKind = !isSafetyStock && !isSafetySupply && QUICK_ITEM_KINDS.indexOf(kind) !== -1 ? kind : '';
    // 하이닉스 5단계: 출고 화면 [구매요청]/[신규 자재 구매요청](구매후출고)은 없앴다. 예전 앱·오프라인 대기 요청이 오면 거부한다.
    if (!isSafetyStock && !isSafetySupply && kind === ROUTE_BUY_THEN_OUT) {
      throw new Error('출고 화면의 구매요청(구매 후 출고)은 없어졌습니다. 구매 메뉴의 [일반 구매]로 입고 요청하세요.');
    }
    // 안전재고·세정·수리 구매는 자재담당자·관리자만(라인담당자는 일반 구매(입고 요청)·안전용품구매만).
    if (isSafetyStock || quickKind) assertManagerRole_(body.pin);
    const worker = handleLogin_(body.pin);
    const route = isSafetyStock ? SAFETY_STOCK_ZONE : isSafetySupply ? SAFETY_SUPPLY_ZONE : quickKind;
    const zone = purchaseZoneFor_(site, route, worker, body.zone);
    const items = Array.isArray(body.items) ? body.items : [];
    if (!items.length) throw new Error('담긴 자재가 없습니다.');
    if (isSafetySupply) assertSafetySupplyItems_(site, items);

    const requiredDate = body.requiredDate || '';
    const note1 = String(body.note1 || '').trim();
    const note2 = String(body.note2 || '').trim();
    const today = Utilities.formatDate(new Date(), 'Asia/Seoul', 'yyyy-MM-dd');
    // 키파운드리: 특이사항에 키파운드리/KEY-FOUNDRY가 있으면 키파운드리 열에 Y를 남긴다(안전용품/안전재고 구매 제외).
    // 5단계: 구매후출고 자동 지정은 뺐다 — 다른 요청처럼 입고확인에서 판정한다. 그 행을 [출고]하면 출고 비고 KEY-FOUNDRY,
    // ERP 출고 청구서 분리, 출고명칭 (KEY-FOUNDRY)는 그대로다(shipPoRow_ / Out.gs).
    const keyFoundry = !isSafetyStock && !isSafetySupply && (hasKeyFoundryWord_(note1) || hasKeyFoundryWord_(note2));
    const stockUsageDefault = isSafetyStock ? 'X' : '';

    const stockRows = readAll_(sheet_(stockSheetName_(site)));
    const stockMap = {};
    stockRows.forEach(s => { stockMap[String(s['자재코드'])] = Number(s['현재고']) || 0; });

    const sheet = sheet_(poInSheetName_(site));
    const lineOrderNo = generateLineOrderNo_(site);
    const firstNewRow = sheet.getLastRow() + 1;
    // 먼저 모든 자재(세트는 구성 자재까지)를 검증해 등록할 행을 모은 뒤 한꺼번에 쓴다.
    // 중간에 오류가 나면 아무 행도 쓰지 않으므로, 장바구니 일부만 저장된 채 오류가 나고
    // 재시도 시 앞 자재가 중복 등록되는 일이 없다.
    const pending = [];
    let setSeq = 0;
    items.forEach(it => {
      const qty = Number(it.quantity);
      if (!qty || qty <= 0) return;
      const itemName = it.itemName || '';

      // 세트(품명이 "***"로 시작): 묶음자재 시트에서 구성 자재를 찾아, 세트 수량 × 구성 수량으로
      // 계산한 요청수량을 각 구성 자재마다 한 행씩 등록한다. 비고에 세트명을 남겨 입고확인
      // 화면에서 같은 세트 주문임을 알아볼 수 있게 한다.
      if (isSetItemName_(itemName)) {
        // 하이닉스 7단계: 구매 Y 자재는 구매 행, 하위코드(구매 N·입고 Y)는 입고 전용 행, 구매 N·입고 N은 행 없음(Set.gs).
        const components = bundleComponentsOrThrow_(site, itemName).filter(c => c._f.buy || c._f.inbound);
        if (!components.length) throw new Error('구매하거나 입고할 구성 자재가 없는 세트입니다: ' + itemName);
        if ((isSafetyStock || isSafetySupply) && components.some(c => !c._f.buy)) {
          throw new Error('하위코드가 있는 세트는 [일반 구매]로 요청하세요: ' + itemName);
        }
        setSeq++;
        const setKey = lineOrderNo + '-S' + setSeq;

        components.forEach(comp => {
          const compItemId = String(comp['자재코드']).trim();
          const compQty = qty * Number(comp['수량']);
          pending.push({
            itemId: compItemId, itemName: comp['품명'] || '', spec: comp['규격'] || '',
            row: {
              '요청일자': today,
              '신청자': worker.name,
              '라인': zone,
              '구매경로': comp._f.buy ? route : ROUTE_SUB_CODE,
              ...setRowFields_(setKey, String(itemName).trim(), qty, comp),
              ...fcodeFields_(comp[FCODE_HEADER]),
              '자재코드': compItemId,
              '자재명': comp['품명'] || '',
              '규격': comp['규격'] || '',
              '필요일자': requiredDate,
              '요청수량': compQty,
              '현재고수량': stockMap[compItemId] !== undefined ? stockMap[compItemId] : 0,
              '재고사용(O,X)': stockUsageDefault,
              '누적입고수량': '',
              '잔여수량': compQty,
              '입고여부': '미입고',
              '최종입고일': '',
              '라인구매번호': lineOrderNo,
              '비고': '[세트: ' + itemName + ']',
              '특이사항1': note1,
              '특이사항2': note2
            }
          });
        });
        return;
      }

      // 신규 자재 구매요청(출고 화면, 임시 자재코드 NEW-…)은 5단계에서 없앴다.
      if (it.newItem === true) throw new Error('신규 자재 구매요청(출고 화면)은 없어졌습니다. 자재를 사용자재 시트에 등록한 뒤 구매 메뉴에서 요청하세요.');
      const newItemMemo = '';

      const itemId = String(it.itemId || '').trim();
      if (!itemId) return;

      pending.push({
        itemId, itemName, spec: it.spec || '',
        row: {
          '요청일자': today,
          '신청자': worker.name,
          '라인': zone,
          '구매경로': route,
          ...fcodeFields_(it.bqms),
          '자재코드': itemId,
          '자재명': itemName,
          '규격': it.spec || '',
          '필요일자': requiredDate,
          '요청수량': qty,
          '현재고수량': stockMap[itemId] !== undefined ? stockMap[itemId] : 0,
          '재고사용(O,X)': stockUsageDefault,
          '누적입고수량': '',
          '잔여수량': qty,
          '입고여부': '미입고',
          '최종입고일': '',
          '라인구매번호': lineOrderNo,
          '비고': newItemMemo,
          '특이사항1': note1,
          '특이사항2': note2
        }
      });
    });

    const count = pending.length;
    if (!count) throw new Error('등록할 수 있는 자재가 없습니다 (자재코드/수량을 확인하세요).');

    // 구매유형 제안값(Erp.gs proposeTypeForRow_): 유형제안규칙 시트의 규칙을 행마다 적용한다. 요청자 화면에는
    // 보이지 않는 열이고, 조건표/규칙이 없거나 읽기에 실패해도 구매요청 저장은 그대로 진행한다.
    // 제안 계산이 실패해도 행을 빈값으로 두지 않는다: 안전용품은 확인필요, 그 외는 제안(유형 빈값 → 화면/제안 다시 계산에서 다시 계산).
    let ctx = null;
    try {
      ctx = proposalContext_(site);
    } catch (err) {
      Logger.log('구매유형 제안 준비 실패 [' + site + ']: ' + (err && err.message || err));
    }
    pending.forEach(p => {
      if (isReceiveOnlyRow_(p.row)) return; // 하위코드는 우리가 구매하지 않으므로 구매유형이 없다
      try {
        if (!ctx) throw new Error('제안 데이터를 읽지 못함');
        // 본사 환경안전팀 지급 품목(Erp.gs isHqSafetySupplyRow_): 구매하지 않으므로 저장 시 바로 재고사용(O).
        if (isSafetySupply && isHqSafetySupplyRow_(p.row, ctx)) {
          Object.assign(p.row, hqSafetySupplyRowValues_());
          return;
        }
        const v = proposalToRowValues_(proposeTypeForRow_(p.row, ctx));
        if (v['구매유형코드'] || v['유형상태']) Object.assign(p.row, v);
      } catch (err) {
        Logger.log('구매유형 제안 실패 [' + site + ' ' + p.itemId + ']: ' + (err && err.message || err));
        if (isSafetySupply) Object.assign(p.row, { '구매유형코드': '', '유형상태': TYPE_STATE.NEEDS_CHECK, '제안근거': '제안 오류' });
      }
    });
    if (keyFoundry) pending.forEach(p => { p.row[KEY_FOUNDRY_COLUMN] = 'Y'; });
    // 하이닉스 4단계 환경안전 취합: [안전용품구매] 요청은 매일 ERP에 올리지 않고 취합대기로 저장한다(재고사용 X,
    // 청구서 관리 대상 아님). [환경안전 취합] 화면에서 확정하면 취합번호가 붙고 구매대기가 된다. 입고되면 다른 구매필요
    // 행처럼 입고확인 [출고]로 요청자에게 출고한다(5단계: 입고 후 "바로 출고" 창은 없앴다).
    // 본사 지급 품목(자재코드 '환경안전용품', 재고사용 O)은 제외.
    let collected = 0;
    pending.forEach(p => {
      if (String(p.row['재고사용(O,X)'] || '').trim().toUpperCase() === 'O') return;
      if (isEnvSafetyValue_(p.itemId)) return;
      if (!isSafetySupply) return;
      p.row['재고사용(O,X)'] = 'X';
      p.row[ENV_COLLECT_STATE_COLUMN] = ENV_COLLECT_WAITING;
      collected++;
    });

    registerNewItemsIfMissing_(pending);
    appendRows_(sheet, pending.map(p => p.row));

    // 장기보관 표시는 부가 기능이라, 실패해도 이미 저장된 구매요청은 그대로 성공 처리한다.
    try {
      markLongTermRows_(site, sheet, firstNewRow, sheet.getLastRow());
    } catch (err) {
      Logger.log('장기보관 표시 실패 [' + site + ']: ' + (err && err.message || err));
    }
    return { count, lineOrderNo, keyFoundry, collected,
      free: hasFreeWord_(note1 + ' ' + note2),
      items: pending.map(p => ({ itemId: p.itemId, itemName: p.itemName, qty: p.row['요청수량'],
        collect: p.row[ENV_COLLECT_STATE_COLUMN] === ENV_COLLECT_WAITING })) };
  } finally {
    lock.releaseLock();
  }
}

// ------------------------- 장기보관자재 표시 -------------------------
// 구매발주및입고 행의 자재코드가 [사이트]_장기보관자재 시트의 ERP CODE에 있으면 자재코드 셀을,
// 그 코드를 가진 장기보관 행 중 하나라도 "사이트"(라인) 값이 구매 행의 라인과 같으면 라인 셀도
// LONG_TERM_MARK_COLOR로 칠한다. 장기보관자재 시트는 읽기만 한다.

function longTermSheetName_(site) {
  return site + LONG_TERM_SHEET_SUFFIX;
}

// 헤더 비교용: 모든 공백 제거 + 대문자 ("작성자 ", "ERP  CODE" 등도 같은 헤더로 본다).
function normalizeHeader_(s) {
  return stripSpaces_(s).toUpperCase();
}

// 자재코드 비교용: 공백 제거 + 대문자.
function normalizeMaterialCode_(s) {
  return stripSpaces_(s).toUpperCase();
}

// 라인 비교용: 공백 제거 + 대문자 + "라인" → "LINE". 예) "15LINE", "15 line", "15라인" → "15LINE".
// 구매발주및입고 시트의 라인 값은 ZONES 그대로("15LINE")이고, 안전재고/안전용품 행은 어떤 라인과도
// 같아지지 않으므로 자재코드 셀만 칠해진다.
function normalizeLine_(s) {
  return stripSpaces_(s).toUpperCase().replace(/라인/g, 'LINE');
}

// [사이트]_장기보관자재 시트를 읽어 { codes: Map(정규화 코드 → Set(정규화 라인)) }을 돌려준다.
// 시트가 없거나 ERP CODE/사이트 헤더를 못 찾으면 { error } 를 돌려주고, 호출부는 칠하지 않는다.
// 같은 ERP CODE가 여러 행이어도 합치지 않고 라인만 모아 비교에 쓴다.
function loadLongTermMap_(site) {
  const name = longTermSheetName_(site);
  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(name);
  if (!sheet) return { error: '"' + name + '" 시트가 없습니다.' };
  const lastCol = sheet.getLastColumn();
  if (!lastCol) return { error: '"' + name + '" 시트에 헤더가 없습니다.' };

  const heads = sheet.getRange(1, 1, 1, lastCol).getValues()[0].map(normalizeHeader_);
  const codeIdx = heads.indexOf(normalizeHeader_(LONG_TERM_CODE_HEADER));
  const lineIdx = heads.indexOf(normalizeHeader_(LONG_TERM_LINE_HEADER));
  const missing = [];
  if (codeIdx === -1) missing.push('"' + LONG_TERM_CODE_HEADER + '"');
  if (lineIdx === -1) missing.push('"' + LONG_TERM_LINE_HEADER + '"');
  if (missing.length) return { error: '"' + name + '" 시트 1행에서 ' + missing.join(', ') + ' 열을 찾을 수 없습니다.' };

  const codes = new Map();
  const lastRow = sheet.getLastRow();
  if (lastRow >= 2) {
    sheet.getRange(2, 1, lastRow - 1, lastCol).getValues().forEach(row => {
      const code = normalizeMaterialCode_(row[codeIdx]);
      if (!code) return;
      if (!codes.has(code)) codes.set(code, new Set());
      const line = normalizeLine_(row[lineIdx]);
      if (line) codes.get(code).add(line);
    });
  }
  return { codes };
}

// 구매발주및입고 시트 startRow~endRow 구간의 자재코드/라인 셀 표시를 장기보관자재와 맞춘다.
// 칠할 셀은 LONG_TERM_MARK_COLOR로 칠하고, 해당하지 않는데 그 색으로 칠해진 셀만 배경을 지운다
// (다른 색 서식은 건드리지 않는다). 결과 { painted, cleared } 또는 { error }.
function markLongTermRows_(site, poSheet, startRow, endRow, longTerm) {
  if (endRow < startRow) return { painted: 0, cleared: 0 };
  const lt = longTerm || loadLongTermMap_(site);
  if (lt.error) {
    Logger.log('장기보관 표시 건너뜀 [' + site + ']: ' + lt.error);
    return { error: lt.error };
  }

  const heads = headers_(poSheet);
  const codeCol = heads.indexOf('자재코드') + 1;
  const lineCol = heads.indexOf('라인') + 1;
  if (!codeCol || !lineCol) {
    return { error: '"' + poSheet.getName() + '" 시트에서 자재코드/라인 열을 찾을 수 없습니다.' };
  }

  const numRows = endRow - startRow + 1;
  const codes = poSheet.getRange(startRow, codeCol, numRows, 1).getValues();
  const lines = poSheet.getRange(startRow, lineCol, numRows, 1).getValues();
  const codeBgs = poSheet.getRange(startRow, codeCol, numRows, 1).getBackgrounds();
  const lineBgs = poSheet.getRange(startRow, lineCol, numRows, 1).getBackgrounds();

  const toPaint = [];
  const toClear = [];
  const apply = (want, bg, a1) => {
    const isMarked = String(bg).toLowerCase() === LONG_TERM_MARK_COLOR;
    if (want && !isMarked) toPaint.push(a1);
    else if (!want && isMarked) toClear.push(a1);
  };

  const codeLetter = columnLetter_(codeCol);
  const lineLetter = columnLetter_(lineCol);
  for (let i = 0; i < numRows; i++) {
    const row = startRow + i;
    const ltLines = lt.codes.get(normalizeMaterialCode_(codes[i][0]));
    const codeMatch = !!ltLines;
    const lineMatch = codeMatch && ltLines.has(normalizeLine_(lines[i][0]));
    apply(codeMatch, codeBgs[i][0], codeLetter + row);
    apply(lineMatch, lineBgs[i][0], lineLetter + row);
  }

  setBackgroundInChunks_(poSheet, toPaint, LONG_TERM_MARK_COLOR);
  setBackgroundInChunks_(poSheet, toClear, null);
  return { painted: toPaint.length, cleared: toClear.length };
}

// 1-based 열 번호 → A1 열 문자 (1 → A, 27 → AA).
function columnLetter_(col) {
  let s = '';
  while (col > 0) {
    const m = (col - 1) % 26;
    s = String.fromCharCode(65 + m) + s;
    col = Math.floor((col - 1) / 26);
  }
  return s;
}

// A1 표기 목록을 RangeList로 묶어 한 번에 배경색을 바꾼다 (null이면 배경 없음으로 되돌림).
function setBackgroundInChunks_(sheet, a1List, color) {
  const CHUNK = 500;
  for (let i = 0; i < a1List.length; i += CHUNK) {
    sheet.getRangeList(a1List.slice(i, i + CHUNK)).setBackground(color);
  }
}

// 안전용품구매로 들어온 자재가 모두 그 사이트 사용자재 시트의 안전용품 자재인지 확인한다.
// 일반 자재는 자재코드로, 세트("***" 품명)는 세트명으로 대조한다 — 화면을 거치지 않은 요청으로
// 라인담당자가 안전용품이 아닌 자재를 "안전용품" 라인으로 등록하는 것을 막는다.
function assertSafetySupplyItems_(site, items) {
  const supplyRows = loadUsedMaterialRows_(site).filter(isSafetySupplyMaterial_);
  const itemIds = new Set(supplyRows.map(r => String(r['자재코드'] || '').trim()).filter(Boolean));
  const setNames = new Set(supplyRows
    .filter(r => isSetItemName_(r['품명']))
    .map(r => normalizeSetName_(r['품명'])));
  items.forEach(it => {
    const ok = isSetItemName_(it.itemName)
      ? setNames.has(normalizeSetName_(it.itemName))
      : itemIds.has(String(it.itemId || '').trim());
    if (!ok) {
      throw new Error('안전용품이 아닌 자재는 안전용품구매로 요청할 수 없습니다: ' + (it.itemName || it.itemId || ''));
    }
  });
}

// 건별 출고 화면: 라인구매번호로 구매발주및입고 시트에서 해당 건에 속한 자재 목록을 조회한다.
function getPurchaseByLineOrderNo_(site, orderNo) {
  assertSite_(site);
  const no = String(orderNo || '').trim();
  if (!no) throw new Error('라인구매번호를 입력하세요.');

  const rows = readAll_(sheet_(poInSheetName_(site)));
  const matched = rows.filter(r => String(r['라인구매번호'] || '').trim() === no);
  if (!matched.length) throw new Error('해당 라인구매번호의 구매 내역을 찾을 수 없습니다: ' + no);

  return matched.filter(isShipManagedRow_).map(r => ({
    itemId: r['자재코드'] || '',
    bqms: fcodeOf_(r),
    itemName: r['자재명'] || '',
    spec: r['규격'] || '',
    zone: r['라인'] || '',
    requestedQty: Number(r['요청수량']) || 0,
    receivedQty: Number(r['누적입고수량']) || 0,
    remainingQty: Number(r['잔여수량']) || 0,
    inboundStatus: r['입고여부'] || ''
  }));
}

// 입고확인 화면에서 아직 확정되지 않은 구매 요청을 취소한다. 취소 가능 범위는 역할에 따라 다르다:
//  - 신청자 본인(라인담당자/작업자 등 비관리자): 재고확인중 상태의 본인 신청 건만 취소 가능.
//    재고사용/구매필요(구매대기)/구매완료로 넘어간 건은 이미 절차가 진행된 것으로 보고 막는다.
//  - Role이 자재담당자/관리자인 사용자: 재고확인중/재고사용/구매필요(구매대기) 건까지 취소 가능.
//    구매완료(구매요청번호 등록, 구매완료/부분입고/입고완료)·출고완료로 넘어간 건은 취소를 막는다.
// 취소되면 재고사용(O,X)에 "취소"를 넣고, 구매요청번호 칸에도 "취소"를 표시한다(재고사용 확정 시
// "재고사용"을 넣는 것과 같은 방식). 구매요청번호 칸이 비어 있거나 자동 표시값("재고사용")일 때만
// 바꾸고, 시트에서 직접 입력한 실제 번호가 있으면 덮어쓰지 않는다.
// 세트의 구매코드 행을 취소하면 딸린 하위코드 행도 함께 취소한다(하위코드만 따로 취소할 수는 없다, Set.gs).
function cancelPurchase_(body) {
  const lock = scriptLock_();
  lock.waitLock(30000);
  try {
    const site = assertSite_(body.site);
    const row = findPoRowByIndex_(site, body.rowIndex);
    const user = handleLogin_(body.pin);
    assertNotSubCodeRow_(row, '취소');
    const sheet = sheet_(poInSheetName_(site));
    const rows = isLinkedPurchaseRow_(row) ? withLinkedRows_(readAll_(sheet), row) : [row];
    cancelPoRows_(sheet, rows, user);
    const view = poRowToInboundView_(site, findPoRowByIndex_(site, body.rowIndex));
    view.linkedCount = rows.length - 1;
    return view;
  } finally {
    lock.releaseLock();
  }
}

// 이 사용자가 이 행을 취소할 수 있는지 검사한다(cancelPurchase_ / 세트 취소 공용).
function assertCancellableRow_(row, user) {
  const isOwner = String(row['신청자'] || '').trim() === String(user.name || '').trim();
  const isManager = MANAGER_ROLES.indexOf(user.role) !== -1;
  const info = computeInboundStatus_(row);
  // [출고+보충] 행은 출고가 시작돼도 status가 구매 단계(구매대기)로 남는다 — 이미 요청자에게 내보낸 건은 취소하지 않는다.
  if ((Number(row['누적출고수량']) || 0) > 0) throw new Error('이미 출고된 요청은 취소할 수 없습니다.');

  // 취합대기(환경안전 취합 확정 전)는 아직 구매가 진행되지 않았으므로 신청자 본인도 취소할 수 있다.
  if (isManager) {
    if (info.status !== '재고확인중' && info.status !== '구매대기' && info.status !== '재고사용' && info.status !== ENV_COLLECT_WAITING) {
      throw new Error('입고 요청, 취합대기, 구매대기 또는 출고 가능 상태에서만 취소할 수 있습니다.');
    }
  } else if (isOwner) {
    if (info.status !== '재고확인중' && info.status !== ENV_COLLECT_WAITING) {
      throw new Error('입고 요청 또는 취합대기 상태의 본인 신청 건만 취소할 수 있습니다.');
    }
  } else {
    throw new Error('취소 권한이 없습니다. 신청자 본인 또는 자재담당자/관리자만 취소할 수 있습니다.');
  }
  // 청구서 등록(ERP 대기/등록중/완료)된 건은 취소하면 ERP와 어긋나므로 막는다(실패 건은 취소 가능).
  const erpStatus = String(row['ERP상태'] || '').trim();
  if (ERP_LOCKED_STATUSES.indexOf(erpStatus) !== -1) {
    throw new Error('ERP 청구서 ' + erpStatus + ' 상태라 취소할 수 없습니다.');
  }
}

// 입고확인 화면의 "수량 변경" 버튼: 구매요청번호가 아직 등록되지 않아 실제 구매/입고가
// 시작되지 않은(재고확인중/구매대기) 요청에 한해 요청수량 자체를 고친다. 신청자 본인 또는
// 자재담당자/관리자만 바꿀 수 있다(cancelPurchase_와 동일한 권한 패턴).
function updateRequestedQty_(body) {
  const lock = scriptLock_();
  lock.waitLock(30000);
  try {
    const site = assertSite_(body.site);
    const row = findPoRowByIndex_(site, body.rowIndex);
    const user = handleLogin_(body.pin);

    const isOwner = String(row['신청자'] || '').trim() === String(user.name || '').trim();
    const isManager = MANAGER_ROLES.indexOf(user.role) !== -1;
    if (!isOwner && !isManager) {
      throw new Error('수량 변경 권한이 없습니다. 신청자 본인 또는 자재담당자/관리자만 변경할 수 있습니다.');
    }

    // 구매코드 수량만 바꾸면 ERP가 붙이는 하위코드 수량과 입고 전용 행이 어긋난다.
    if (setLinkOf_(row)) throw new Error('세트의 구매코드·하위코드는 수량을 따로 바꿀 수 없습니다. 세트를 취소하고 다시 요청하세요.');

    const info = computeInboundStatus_(row);
    if (info.status !== '재고확인중' && info.status !== '구매대기' && info.status !== ENV_COLLECT_WAITING) {
      throw new Error('입고 요청, 취합대기 또는 구매대기 상태에서만 수량을 변경할 수 있습니다.');
    }
    if ((Number(row['누적출고수량']) || 0) > 0) throw new Error('이미 출고가 시작된 요청은 수량을 변경할 수 없습니다.');
    // 청구서 등록(ERP 대기/등록중/완료)된 건은 수량을 잠근다(실패 건은 수정 후 재처리 가능).
    const erpStatus = String(row['ERP상태'] || '').trim();
    if (ERP_LOCKED_STATUSES.indexOf(erpStatus) !== -1) {
      throw new Error('ERP 청구서 ' + erpStatus + ' 상태라 수량을 변경할 수 없습니다.');
    }

    const qty = Number(body.quantity);
    if (!qty || qty <= 0) throw new Error('올바른 수량을 입력하세요.');

    updateRow_(sheet_(poInSheetName_(site)), row._row, { '요청수량': qty });
    return poRowToInboundView_(site, findPoRowByIndex_(site, body.rowIndex));
  } finally {
    lock.releaseLock();
  }
}

// rowIndex(시트 행 번호)로 구매발주및입고 시트의 행 하나를 찾는다. 입고확인 화면의 관리 버튼들이 공통으로 사용한다.
function findPoRowByIndex_(site, rowIndex) {
  const sheet = sheet_(poInSheetName_(site));
  const idx = Number(rowIndex);
  if (!idx || idx < 2) throw new Error('요청을 찾을 수 없습니다.');
  if (idx > sheet.getLastRow()) throw new Error('요청을 찾을 수 없습니다.');
  const row = readAll_(sheet).find(r => r._row === idx);
  if (!row) throw new Error('요청을 찾을 수 없습니다.');
  return row;
}

// 입고확인 화면 판정 버튼(하이닉스 5단계, 자재담당자·관리자). body: { site, pin, rowIndex, value, extraQty }
//  - value 'O'      = [출고만]  : 재고사용 O(화면 '출고 가능'), 구매요청번호 칸에 '재고사용' 표시. 구매 없음.
//  - value 'REFILL' = [출고+보충]: 재고사용 X + 보충 Y. 재고로 출고하고(요청출고), 같은 행이 구매대기(청구서 대상)가 되어
//                     입고되면 재고로만 귀속한다.
//  - value 'X'      = [구매필요]: 재고사용 X. 구매 → 입고 → [출고]로 요청자에게. extraQty(선택, 기본 0) > 0이면 같은 자재의
//                     재고보충 행(신청자 = 판정한 담당자, 라인구매번호 = 요청 행과 같음)을 따로 만든다(요청 행 수량은 그대로).
//  직접출고(예전 출고보충) 행은 지금처럼 O(구매 안 함) / X(구매필요)만 받는다. 재고보충 행은 판정하지 않는다.
//  판정 바꾸기(되돌리기): 출고 전(누적출고수량 0)이고 구매완료 전(STOCK_USAGE_LOCKED_STATUSES)·ERP 청구서 등록 전이면 다시 누를 수 있다.
//    다시 판정하면 이 요청 행에서 만든 재고보충 행 중 아직 구매 전인 행은 취소한다(같은 추가 구매가 두 번 걸리지 않게).
//  재고 부족: [출고만]/[출고+보충]은 현재고가 요청수량 이상일 때만(자재코드 '환경안전용품'은 재고 관리 제외라 검사 안 함).
//  TODO(부분출고): 재고가 요청수량보다 적을 때 있는 만큼만 [출고만]/[출고+보충]으로 줄지 현장 확인 중 — 지금은 막는다.
function updateStockUsage_(body) {
  const lock = scriptLock_();
  lock.waitLock(30000);
  try {
    const site = assertSite_(body.site);
    const user = assertManagerRole_(body.pin);
    const raw = String(body.value || '').trim().toUpperCase();
    if (raw === '보류') throw new Error('구매보류는 없어졌습니다. 앱을 새로고침하세요.');
    if (raw !== 'O' && raw !== 'X' && raw !== 'REFILL') throw new Error('올바르지 않은 값입니다.');
    const extraQty = raw === 'X' ? Math.max(0, Math.floor(Number(body.extraQty) || 0)) : 0;

    const sheet = sheet_(poInSheetName_(site));
    const row = findPoRowByIndex_(site, body.rowIndex);
    const replenish = isStockOnlyPurchaseRow_(row);
    assertNotSubCodeRow_(row, '판정');
    // 하위코드가 딸린 구매코드는 하위코드도 같은 판정으로 함께 바꾼다(Set.gs applyJudgement_).
    const all = readAll_(sheet);
    const targets = withLinkedRows_(all, row);
    if (extraQty > 0 && (setLinkOf_(row) || isBuyOnlyRow_(row))) {
      throw new Error('세트 구매코드에는 추가 구매 수량을 넣을 수 없습니다(하위코드까지 더 들어옵니다). 세트를 따로 요청하세요.');
    }
    if (extraQty > 0 && replenish) throw new Error('재고를 채우는 구매 행에는 추가 구매 수량을 넣을 수 없습니다.');
    applyJudgement_(site, sheet, targets, raw, []);

    // 다시 판정: 이 요청 행에서 만든 재고보충 행 중 아직 구매 전인 행은 취소한다.
    const refillResult = replenish ? { cancelled: 0, kept: 0 } : cancelOpenStockRefillRows_(site, sheet, row, all);
    let extraCreated = 0;
    if (extraQty > 0) {
      appendStockRefillRow_(site, sheet, row, extraQty, user);
      extraCreated = extraQty;
    }
    const view = poRowToInboundView_(site, findPoRowByIndex_(site, body.rowIndex));
    view.extraCreated = extraCreated;
    view.extraCancelled = refillResult.cancelled;
    view.extraKept = refillResult.kept;
    view.linkedCount = targets.length - 1;
    return view;
  } finally {
    lock.releaseLock();
  }
}

// 요청 행(row)에서 만든 재고보충 행: 같은 라인구매번호 + 같은 자재코드 + 구매경로 재고보충.
// 아직 구매 전(구매대기·취합대기, ERP 청구서 등록 전)인 행은 취소하고, 이미 진행된 행은 그대로 둔다. 락 안에서 호출한다.
// all: 판정 전에 읽어 둔 구매 행 전체(세트 판정은 행마다 시트를 다시 읽지 않는다).
function cancelOpenStockRefillRows_(site, sheet, row, all) {
  const no = String(row['라인구매번호'] || '').trim();
  if (!no) return { cancelled: 0, kept: 0 };
  const code = normalizeMaterialCode_(row['자재코드']);
  let cancelled = 0;
  let kept = 0;
  all.forEach(r => {
    if (!isStockRefillRow_(r) || String(r['라인구매번호'] || '').trim() !== no ||
      normalizeMaterialCode_(r['자재코드']) !== code || isCancelledRow_(r)) return;
    const status = computeInboundStatus_(r).status;
    const open = (status === '구매대기' || status === ENV_COLLECT_WAITING) && ERP_LOCKED_STATUSES.indexOf(erpStatusOf_(r)) === -1 &&
      !String(r[ENV_COLLECT_NO_COLUMN] || '').trim();
    if (!open) { kept++; return; }
    const u = { '재고사용(O,X)': '취소' };
    if (!hasRealPurchaseReqNo_(r)) u['구매요청번호'] = '취소';
    updateRow_(sheet, r._row, u);
    cancelled++;
  });
  return { cancelled, kept };
}

// [구매필요] 추가 구매 수량 → 재고보충 행 1개. 요청 행의 자재·라인구매번호를 따르고, 신청자는 판정한 담당자.
// 재고사용 X(구매대기), 출고 대상 아님(입고되면 재고로만). 구매유형은 기존 제안 규칙, 환경안전 자재는 취합대기.
function appendStockRefillRow_(site, sheet, row, qty, user) {
  const itemId = String(row['자재코드'] || '').trim();
  const today = Utilities.formatDate(new Date(), 'Asia/Seoul', 'yyyy-MM-dd');
  const newRow = Object.assign({
    '요청일자': today,
    '신청자': user.name,
    '라인': '',
    '구매경로': ROUTE_STOCK_REFILL,
    '자재코드': itemId,
    '자재명': row['자재명'] || '',
    '규격': row['규격'] || '',
    '필요일자': '',
    '요청수량': qty,
    '현재고수량': getStockQty_(site, itemId),
    '재고사용(O,X)': 'X',
    '누적입고수량': '',
    '잔여수량': qty,
    '입고여부': '미입고',
    '최종입고일': '',
    '라인구매번호': row['라인구매번호'] || '',
    '비고': '[' + ROUTE_STOCK_REFILL + '] ' + (row['신청자'] || '') + ' 요청(' + row._row + '행) 구매필요 판정 때 추가 구매'
  }, fcodeFields_(fcodeOf_(row)));
  try {
    const ctx = proposalContext_(site);
    const v = proposalToRowValues_(proposeTypeForRow_(newRow, ctx));
    if (v['구매유형코드'] || v['유형상태']) Object.assign(newRow, v);
    if (!isEnvSafetyValue_(itemId) && isEnvCollectEquipment_(ctx.equipmentOf(newRow))) {
      newRow[ENV_COLLECT_STATE_COLUMN] = ENV_COLLECT_WAITING;
    }
  } catch (err) {
    Logger.log('재고보충 구매유형 제안 실패 [' + site + ' ' + itemId + ']: ' + (err && err.message || err));
  }
  appendRow_(sheet, newRow);
}

// 입고확인 화면의 "입고" 버튼 1단계: 실제로 반영하지 않고 요청수량/누적입고수량만 빠르게 읽어,
// 입력 수량이 잔여수량(요청수량-누적입고수량)을 넘는지만 먼저 확인한다. 잠금 없이 읽기만 하므로
// 실제 반영(입고수량 갱신 + 재고 증가)을 처리하는 inboundByManager_(2단계)보다 훨씬 빨리 끝난다.
// 화면은 이 결과로 입고완료/부분입고 상태를 먼저 낙관적으로 보여주고, inboundByManager_는
// 화면이 이미 갱신된 뒤 백그라운드로 호출해 실제 시트에 반영한다(실패 시 화면에서 원래 상태로 복구).
function checkInboundQty_(body) {
  const site = assertSite_(body.site);
  assertManagerRole_(body.pin);
  const row = findPoRowByIndex_(site, body.rowIndex);
  const qty = Number(body.quantity);
  if (!qty || qty <= 0) throw new Error('입고 수량은 0보다 커야 합니다.');

  const requestedQty = Number(row['요청수량']) || 0;
  const cumulativeQty = Number(row['누적입고수량']) || 0;
  const remainingQty = Math.max(0, requestedQty - cumulativeQty);
  if (qty > remainingQty) {
    throw new Error(`입고 가능한 수량(${remainingQty})을 초과했습니다.`);
  }

  const cumulativeAfter = cumulativeQty + qty;
  const status = cumulativeAfter < requestedQty ? '부분입고' : '입고완료';
  return { requestedQty, cumulativeQty, remainingQty, cumulativeAfter, status };
}

// 입고확인 화면의 "입고" 버튼: 팝업으로 입력받은 수량을 그 구매요청 행 하나에 직접 누적한다.
// (QR 스캔 입고(stockIn_)와 달리 여러 발주에 FIFO로 나눠 채우지 않고, 화면에 보이는 그 요청 건에만 반영한다.)
// 구매완료(구매요청번호 등록) 상태 중 구매완료/부분입고 건에서만 처리할 수 있다 — 재고확인중/구매대기/
// 재고사용/입고완료/부분출고/출고완료는 모두 막는다(입고 버튼 활성화 조건과 동일하게 서버에서도 검증).
// 예외: 안전재고 건(라인="안전재고")은 구매요청번호 없이 등록돼 계속 구매대기 상태이므로,
// 구매대기 상태에서도 입고 처리를 허용한다.
function inboundByManager_(body) {
  const lock = scriptLock_();
  lock.waitLock(30000);
  try {
    const site = assertSite_(body.site);
    assertManagerRole_(body.pin);
    let qty = Number(body.quantity);
    if (!qty || qty <= 0) throw new Error('입고 수량은 0보다 커야 합니다.');

    const row = findPoRowByIndex_(site, body.rowIndex);
    const isSafety = isSafetyStockRow_(row);
    if (!isReceivableRow_(row)) {
      if (isReceiveOnlyRow_(row) && !hasRealPurchaseReqNo_(row)) {
        throw new Error('구매코드(' + row[SET_LINK_COLUMN] + ')가 ERP에 등록되어 구매요청번호가 붙은 뒤에 입고할 수 있습니다.');
      }
      throw new Error(isSafety
        ? '안전재고 건은 구매대기/구매완료/부분입고 상태에서만 입고 처리할 수 있습니다.'
        : '구매완료(구매완료/부분입고) 상태에서만 입고 처리할 수 있습니다.');
    }

    const requested = Number(row['요청수량']) || 0;
    const before = Number(row['누적입고수량']) || 0;
    const maxQty = Math.max(0, requested - before);
    if (qty > maxQty) qty = maxQty;
    if (qty <= 0) throw new Error('입고 가능한 수량이 없습니다.');

    // 재고를 건드리기 전에 자재 존재 여부를 먼저 확인한다 — 이 순서가 바뀌면(발주 행 업데이트
    // 후 존재 확인) 존재하지 않는 자재에서 예외가 났을 때 구매발주및입고 시트는 이미 갱신됐는데
    // 재고 시트만 반영되지 않는 상태가 남는다.
    const item = assertItemExists_(row['자재코드']);

    const cumulative = before + qty;
    const remaining = Math.max(0, requested - cumulative);
    const status = cumulative <= 0 ? '미입고' : (cumulative < requested ? '부분입고' : '입고완료');

    updateRow_(sheet_(poInSheetName_(site)), row._row, {
      '누적입고수량': cumulative,
      '잔여수량': remaining,
      '입고여부': status,
      '최종입고일': Utilities.formatDate(new Date(), 'Asia/Seoul', 'yyyy-MM-dd')
    });

    // 재고 시트 현재고 += 입고수량 (최종업데이트일도 함께 갱신됨, setStockQuantity_ 참고).
    // 현재고는 이벤트 기반 누적값이라 모든 경로가 이번에 바뀐 수량만큼만 직접 증감한다.
    // 하이닉스 5단계: 입고 후 "바로 출고" 창은 없앴다. 구매필요 행은 입고 후 [출고]로 요청자에게 내보내고,
    // [출고+보충]·직접출고·재고보충 행의 입고분은 재고로만 귀속한다.
    // 세트의 재고관리 N 자재는 입고해도 재고에 더하지 않는다.
    if (isStockManagedRow_(row)) incrementStockQuantity_(site, row['자재코드'], qty, item);

    return poRowToInboundView_(site, findPoRowByIndex_(site, body.rowIndex));
  } finally {
    lock.releaseLock();
  }
}

// 입고확인 화면의 "출고완료" 버튼 1단계: 실제로 반영하지 않고 재고 시트 현재고만 빠르게 읽어,
// 출고 수량이 출고 가능 수량(outboundLimitQty_ - 누적출고수량)과 현재고를 넘는지만 먼저 확인한다.
// 출고 이력 기록/재고 차감/구매발주및입고 시트 출고수량 갱신을 모두 처리하는 outboundComplete_(2단계)
// 보다 훨씬 빨리 끝난다. 화면은 이 결과로 출고완료/부분출고 상태를 먼저 낙관적으로 보여주고,
// outboundComplete_는 화면이 이미 갱신된 뒤 백그라운드로 호출해 실제 시트에 반영한다(실패 시 화면에서
// 원래 상태로 복구). 락 밖의 사전 확인이므로 최종 검증은 outboundComplete_가 락 안에서 다시 한다.
function checkOutboundQty_(body) {
  const site = assertSite_(body.site);
  assertManagerRole_(body.pin);
  const row = findPoRowByIndex_(site, body.rowIndex);
  assertRequestOutboundRow_(row);
  const qty = parseOutboundQty_(body.quantity);
  assertWithinOutboundLimit_(row, (Number(row['누적출고수량']) || 0) + qty);

  const itemId = row['자재코드'];
  const stockExempt = isEnvSafetyCode_(itemId) || !isStockManagedRow_(row);
  const stockQty = stockExempt ? 0 : getStockQty_(site, itemId);
  if (!stockExempt) assertLinkedOutboundStock_(site, row, qty, stockQty);

  const requestedQty = Number(row['요청수량']) || 0;
  const shippedBefore = Number(row['누적출고수량']) || 0;
  const shippedCumulative = shippedBefore + qty;
  const status = shippedCumulative < requestedQty ? '부분출고' : '출고완료';
  const shipLimitQty = outboundLimitQty_(row);
  return { stockQty, stockExempt, requestedQty, shippedBefore, shippedCumulative, status,
    shipLimitQty, shippableQty: Math.max(0, shipLimitQty - shippedCumulative) };
}

// 직접출고(예전 출고보충)·재고보충 행은 재고를 채우는 구매라서, 입고확인 화면의 [출고] 버튼 대상이 아니다.
const REPLENISH_NO_OUTBOUND_MESSAGE = '직접출고·재고보충 건은 재고를 채우는 구매라 요청자에게 출고하지 않습니다.';
const CONVERTED_NO_LINKED_OUTBOUND_MESSAGE = '재고 전환된 구매후출고 건입니다. 출고 화면에서 출고하세요.';

// 요청출고(구매 행에 연결된 출고) 대상 행인지 검사(입고확인 [출고], 출고 화면 요청 건 출고 공용).
function assertRequestOutboundRow_(row) {
  if (isSafetyStockRow_(row)) throw new Error('안전재고 건은 이 화면에서 출고할 수 없습니다.');
  if (!isShipManagedRow_(row) || isBuyOnlyRow_(row)) throw new Error('세트 구성에서 출고 대상이 아닌 자재입니다(출고관리 N 또는 구매만).');
  if (isStockOnlyPurchaseRow_(row)) throw new Error(REPLENISH_NO_OUTBOUND_MESSAGE);
  if (isConvertedRow_(row)) throw new Error(CONVERTED_NO_LINKED_OUTBOUND_MESSAGE);
  if (isCancelledRow_(row)) throw new Error('취소된 요청입니다.');
  if (isOutboundDoneRow_(row)) throw new Error('이미 출고완료 처리된 요청입니다.');
}

// 구매 행에 연결된 출고의 재고 검증(락 안/밖 공용): 현재고 이하. 5단계에서 예약 재고(출고 대기)는 없앴다.
function assertLinkedOutboundStock_(site, row, qty, stockQty) {
  const current = stockQty == null ? getStockQty_(site, row['자재코드']) : stockQty;
  if (qty > current) throw new Error(`재고 부족: 현재고 ${current}, 출고 요청 ${qty}`);
}

// 요청출고 한 줄의 출고 시트 값(shipPoRow_ / 세트 출고 Set.gs shipSet_ 공용).
function requestOutTx_(site, row, qty, worker, userNote, item) {
  // 하이닉스 6단계: 출고 시트 라인 = 요청 행의 라인(청주 M11/M15). 청주는 라인으로 ERP 출고 청구서를 나누고
  // 명칭 끝에 (라인)을 붙인다(Out.gs buildOutGroups_). 출고 특이사항이 비어 있으면 예전처럼 라인 값을 비고에 넣는다(라인 목록에 있는 값일 때만).
  const line = String(row['라인'] || '').trim();
  const isSiteLine = (ZONES[site] || []).indexOf(line) !== -1;
  const baseNote = String(userNote || '').trim() || (isSiteLine ? line : '');
  return {
    itemId: row['자재코드'], itemName: item.ItemName, spec: item.Spec, unit: item.Unit,
    zone: line, quantity: qty, worker: worker.name,
    lineOrderNo: row['라인구매번호'] || '', outKind: OUT_KIND_REQUEST,
    // 구매 행 특이사항에 '무상'이 있으면(출고 화면 [구매요청] 무상 등) 출고 비고에도 '무상'을 넣어 무상 출고로 등록한다.
    note: outboundNoteFor_(baseNote, isKeyFoundryRow_(row), isFreeNoteRow_(row))
  };
}

// 구매 행 하나에 연결된 출고 = 요청출고(입고확인 [출고], 출고 화면 "요청 건으로 출고" 공용). 락 안에서 호출한다.
// 출고 시트 한 줄(라인구매번호 포함, 출고구분 요청출고, 비고 = 출고 특이사항 + 키파운드리면 KEY-FOUNDRY) → 현재고 차감
// → 누적출고수량 갱신. 직접출고 보충 행은 만들지 않는다(출고+보충 행은 그 행 자체가 구매). 재고 검증은 호출부가 먼저 한다.
function shipPoRow_(site, row, qty, worker, userNote) {
  const itemId = row['자재코드'];
  let item;
  try {
    item = assertItemExists_(itemId);
  } catch (err) {
    // Items 시트에서 삭제된 자재라도, 구매발주및입고 행에 남아있는 자재명/규격으로 출고 기록은 남긴다.
    item = { ItemID: itemId, ItemName: row['자재명'] || '', Spec: row['규격'] || '', Unit: '' };
  }
  const stockManaged = isStockManagedRow_(row);
  const txId = logTransaction_(site, Object.assign(requestOutTx_(site, row, qty, worker, userNote, item), { noStock: !stockManaged }));
  if (stockManaged) decrementStockQuantity_(site, itemId, qty, item);
  const requested = Number(row['요청수량']) || 0;
  const shippedCumulative = (Number(row['누적출고수량']) || 0) + qty;
  const outboundStatus = shippedCumulative <= 0 ? '' : (shippedCumulative < requested ? '부분출고' : '출고완료');
  updateRow_(sheet_(poInSheetName_(site)), row._row, {
    '누적출고수량': shippedCumulative,
    '출고여부': outboundStatus,
    '최종출고일': Utilities.formatDate(new Date(), 'Asia/Seoul', 'yyyy-MM-dd')
  });
  row['누적출고수량'] = shippedCumulative;
  return txId;
}

// 입고확인 화면의 "출고" 버튼(요청출고): 출고 가능(O)·출고+보충 또는 입고(부분입고 포함)된 구매필요 요청을 출고 처리한다.
// 하이닉스: 이 버튼은 직접출고 보충 구매 행을 만들지 않는다(보충은 요청 없는 출고 화면 출고만).
// 입력받은 수량만큼만 그 행의 누적출고수량에 더하고(선입선출로 다른 행을 건드리지 않음),
// 누적출고수량과 요청수량을 비교해 출고여부를 부분출고/출고완료로 자동 판정한다.
// 출고 시트에도 이번에 출고한 수량만큼 한 줄을 기록한다(라인구매번호 포함, 추후 QR 출고 연동용).
function outboundComplete_(body) {
  const lock = scriptLock_();
  lock.waitLock(30000);
  try {
    const site = assertSite_(body.site);
    const worker = assertManagerRole_(body.pin);
    const row = findPoRowByIndex_(site, body.rowIndex);
    assertRequestOutboundRow_(row);

    const stockUse = String(row['재고사용(O,X)'] || '').trim().toUpperCase();
    const cumulativeIn = Number(row['누적입고수량']) || 0;
    if (stockUse !== 'O' && !isRefillRow_(row) && cumulativeIn <= 0) {
      throw new Error('출고 가능·출고+보충 또는 입고(부분입고 포함) 상태에서만 출고할 수 있습니다.');
    }

    // 락 안에서 방금 읽은 최신 행 기준으로, 이번 수량을 더한 누적출고수량이 상한(일반 건: 누적입고수량,
    // 재고사용 건: 요청수량)을 넘으면 거부한다. 부분출고 건은 이미 출고된 수량만큼 출고 가능 수량이 줄어든다.
    const qty = parseOutboundQty_(body.quantity);
    assertWithinOutboundLimit_(row, (Number(row['누적출고수량']) || 0) + qty);

    // 출고수량은 현재 재고수량을 초과할 수 없다.
    // 자재코드 '환경안전용품'은 재고 관리 제외라 재고 0이어도 출고한다(차감도 하지 않음).
    if (!isEnvSafetyCode_(row['자재코드']) && isStockManagedRow_(row)) assertLinkedOutboundStock_(site, row, qty);

    shipPoRow_(site, row, qty, worker, body.note || '');

    const updatedView = poRowToInboundView_(site, findPoRowByIndex_(site, body.rowIndex));
    updatedView.shippedNow = qty;
    updatedView.requestedNow = qty;
    return updatedView;
  } finally {
    lock.releaseLock();
  }
}

// 입고확인 화면의 "수정" 버튼: 입고완료/부분출고/출고완료로 이미 확정된 건의 수량을 당일에 한해 고친다.
// 대상 컬럼은 현재 상태(computeInboundStatus_)로 판단한다 — 입고완료면 누적입고수량, 부분출고/출고완료면
// 누적출고수량. 출고 상태가 입고 상태보다 우선 판정되므로 카드에 뜬 상태와 항상 일치하고, 화면이 보낸
// target(inbound/outbound)이 시트의 최신 상태와 다르면(예: 백그라운드 저장 전 화면) 거부한다.
// 입고 수량은 요청수량을 넘지 않게 자르고(잔여수량이 마이너스가 되지 않도록), 출고 수량은 출고 상한
// (assertWithinOutboundLimit_)을 넘으면 거부한다. 저장 후 입고여부/출고여부를 새 수량 기준으로 다시
// 계산한다. 재고 시트 현재고 반영 방식은 입고/출고가 서로 다르다(각 분기 주석 참고).
function editInboundQty_(body) {
  const lock = scriptLock_();
  lock.waitLock(30000);
  try {
    const site = assertSite_(body.site);
    assertManagerRole_(body.pin);
    const row = findPoRowByIndex_(site, body.rowIndex);
    const info = computeInboundStatus_(row);
    const today = Utilities.formatDate(new Date(), 'Asia/Seoul', 'yyyy-MM-dd');
    const requested = Number(row['요청수량']) || 0;
    let target;
    if (info.refill) {
      // [출고+보충] 행은 출고와 입고가 따로 진행된다: 화면이 보낸 target으로 고르고, 그 단계가 맞는지 확인한다.
      const canOut = (Number(row['누적출고수량']) || 0) > 0;
      const canIn = info.status === '입고완료';
      target = body.target === 'inbound' ? (canIn ? 'inbound' : '')
        : body.target === 'outbound' ? (canOut ? 'outbound' : '')
        : (canOut ? 'outbound' : (canIn ? 'inbound' : ''));
      if (body.target && !target) throw new Error('화면 상태와 시트 상태가 다릅니다. 새로고침 후 다시 시도하세요.');
    } else {
      target = (info.status === '출고완료' || info.status === '부분출고') ? 'outbound' : (info.status === '입고완료' ? 'inbound' : '');
      if (body.target && target && body.target !== target) {
        throw new Error('화면 상태와 시트 상태가 다릅니다(현재 ' + info.status + '). 새로고침 후 다시 시도하세요.');
      }
    }
    const isOutboundEdit = target === 'outbound';

    let qty = Number(body.quantity);
    if (body.quantity === '' || body.quantity == null || String(body.quantity).trim() === '' ||
        !isFinite(qty) || qty < 0) {
      throw new Error('올바른 수량을 입력하세요.');
    }
    const stockExempt = isEnvSafetyCode_(row['자재코드']);
    const checkStock = !stockExempt && isStockManagedRow_(row);
    // 재고 관리 제외 품목(자재코드 '환경안전용품')은 Items 시트에 없을 수 있어 행 값으로 대신한다.
    const item = stockExempt
      ? { ItemID: row['자재코드'], ItemName: row['자재명'] || '', Spec: row['규격'] || '', Unit: '' }
      : assertItemExists_(row['자재코드']);

    if (target === 'inbound') {
      if (qty > requested) qty = requested;
      const lastDate = sheetDateStr_(row['최종입고일']);
      if (lastDate !== today) throw new Error('당일 건만 수정 가능합니다.');
      const receivedBefore = Number(row['누적입고수량']) || 0;
      const remaining = Math.max(0, requested - qty);
      const status = qty <= 0 ? '미입고' : (qty < requested ? '부분입고' : '입고완료');
      updateRow_(sheet_(poInSheetName_(site)), row._row, {
        '누적입고수량': qty,
        '잔여수량': remaining,
        '입고여부': status
      });
      // 입고 현재고는 (입고 처리 때와 마찬가지로) 이력을 다시 합산하지 않고 수정 전후 수량
      // 차이(delta)만큼만 현재고에 추가로 더하거나 뺀다.
      const delta = qty - receivedBefore;
      if (isStockManagedRow_(row)) incrementStockQuantity_(site, row['자재코드'], delta, item);
    } else if (isOutboundEdit) {
      const lastDate = sheetDateStr_(row['최종출고일']);
      if (lastDate !== today) throw new Error('당일 건만 수정 가능합니다.');
      // 수정 후 누적출고수량(다른 날/QR 출고분 포함 전체)이 출고 상한을 넘으면 거부한다.
      assertWithinOutboundLimit_(row, qty);
      const shippedBefore = Number(row['누적출고수량']) || 0;
      // 출고를 늘리는 수정은 늘어난 만큼 재고가 있어야 한다(출고 처리와 동일한 재고 검증).
      const increase = qty - shippedBefore;
      if (increase > 0 && checkStock) assertLinkedOutboundStock_(site, row, increase);
      const outboundStatus = qty <= 0 ? '' : (qty < requested ? '부분출고' : '출고완료');
      updateRow_(sheet_(poInSheetName_(site)), row._row, {
        '누적출고수량': qty,
        '출고여부': outboundStatus
      });
      // 출고 현재고는 (출고완료 처리 때와 마찬가지로) 출고 이력 전체를 다시 합산하지 않고 직접
      // 증감한다 — 출고 이력은 별도 출고 시트에 개별 거래로 남아 있어 이 행 하나의 수정으로
      // 되돌릴 수 없으므로, 수정 전후 수량 차이(delta)만큼만 현재고에서 추가로 빼거나 되돌린다.
      const delta = qty - shippedBefore;
      if (isStockManagedRow_(row)) decrementStockQuantity_(site, row['자재코드'], delta, item);
    } else {
      throw new Error('입고완료, 부분출고 또는 출고완료 상태에서만 수정할 수 있습니다.');
    }

    return poRowToInboundView_(site, findPoRowByIndex_(site, body.rowIndex));
  } finally {
    lock.releaseLock();
  }
}

// ------------------------- 입고 / 출고 -------------------------

function stockIn_(body) {
  const lock = scriptLock_();
  lock.waitLock(30000);
  try {
    const site = assertSite_(body.site);
    const { itemId, quantity, pin } = body;
    const qty = Number(quantity);
    if (!qty || qty <= 0) throw new Error('입고 수량은 0보다 커야 합니다.');
    if (isEnvSafetyCode_(itemId)) throw new Error('환경안전용품은 재고 관리 제외 품목이라 입고하지 않습니다.');
    // 하이닉스 5단계: 입고(QR·OCR 스캔 입고)는 자재담당자·관리자만. 라인담당자는 요청만 한다.
    assertManagerRole_(pin);
    const item = assertItemExists_(itemId);
    assertNotSetItem_(item);

    // 발주 이력이 전혀 없는 자재는 입고를 막는다 (프런트엔드에서도 막지만, 서버에서도 한 번 더 검증).
    const openPos = findOpenPurchaseOrders_(site, itemId);
    if (!openPos.length) {
      throw new Error('발주 이력이 없습니다. 입고할 수 없습니다.');
    }

    // 필요일자가 이른 발주부터 FIFO로 입고수량을 채운다. 모든 미완료 발주를 채우고도
    // 남는 수량(예: 발주 수량보다 많이 입고)은 별도 행으로 기록한다.
    const fifoResult = applyFifoReceipt_(site, openPos, qty);
    if (fifoResult.unmatchedQty > 0) {
      appendAdhocReceiptRow_(site, item, fifoResult.unmatchedQty);
    }

    // 재고 시트 현재고 += 입고수량 (입고확인 화면의 "입고"/"수정" 버튼과 동일한 방식).
    // 세트의 재고관리 N 행에 채워진 수량은 재고에 더하지 않는다.
    const noStockQty = fifoResult.allocations.reduce((sum, a) => sum + (a.stockManaged ? 0 : a.appliedQty), 0);
    const newQty = incrementStockQuantity_(site, itemId, qty - noStockQty, item);

    return {
      newQuantity: newQty,
      allocations: fifoResult.allocations,
      unmatchedQty: fifoResult.unmatchedQty
    };
  } finally {
    lock.releaseLock();
  }
}

// 출고 화면 출고(QR 스캔 / 검색, 하이닉스 5단계). 자재담당자·관리자만.
//  body: { site, pin, quantity, itemId, note, requestRowIndex } 또는 세트 { site, pin, quantity, setName("*** 세트명"), note }
//  1) 출고할 자재 목록을 만든다. 세트는 묶음자재 시트 기준으로 구성 자재별(구성수량 × 세트수량)로 푼다.
//     세트 자체는 재고·출고·구매 행에 남지 않는다.
//  2) 모든 자재의 현재고를 먼저 검사해, 하나라도 부족하면 아무것도 바꾸지 않고 부족한 자재를 모두 적어 거부한다.
//  3) requestRowIndex(앱의 "OOO님 요청(N개) 건으로 출고할까요?"에서 예): 그 요청 행에 연결된 요청출고로 처리한다
//     (요청 행에 남은 수량까지, 보충 행 생성 없음). 판정 전(입고 요청) 행이었다면 [출고+보충]으로 판정한 것으로 본다.
//     단품만 해당(세트는 묻지 않는다).
//  4) 나머지 수량은 직접출고: 출고 시트(출고구분 직접출고) 기록 → 현재고 차감 → 같은 수량의 직접출고 구매 행
//     (appendReplenishRows_, 재고사용 빈칸 = 자재담당자 O/X 판정 대기).
//     5단계: 직접출고는 다른 요청 행을 선입선출로 "출고됨" 처리하지 않는다(요청 행은 요청출고로만 닫힌다).
//  body.note: 출고 특이사항(출고 시트 비고). 담은 목록 전체에 같은 값.
function stockOut_(body) {
  const lock = scriptLock_();
  lock.waitLock(30000);
  try {
    const site = assertSite_(body.site);
    const qty = Number(body.quantity);
    if (!qty || qty <= 0) throw new Error('출고 수량은 0보다 커야 합니다.');
    const worker = assertManagerRole_(body.pin);
    const note = String(body.note || '').trim();
    // 직접출고분의 출고 시트 라인(청주: 특이사항 라인 버튼 M11/M15). 요청 건 출고분은 shipPoRow_가 요청 행 라인을 쓴다.
    const zone = outboundLineFor_(site, body.zone, note);

    const setName = String(body.setName || '').trim() ||
      (isSetItemName_(body.itemName) && !String(body.itemId || '').trim() ? String(body.itemName).trim() : '');
    const lines = resolveOutboundLines_(site, body.itemId, setName, qty);

    // 요청 건으로 출고(단품만).
    let link = null;
    const reqIdx = Number(body.requestRowIndex) || 0;
    if (reqIdx && !setName && lines.length === 1) {
      const row = findPoRowByIndex_(site, reqIdx);
      if (normalizeMaterialCode_(row['자재코드']) !== normalizeMaterialCode_(lines[0].itemId)) {
        throw new Error('요청 행의 자재가 다릅니다(시트가 바뀌었을 수 있습니다). 새로고침 후 다시 시도하세요.');
      }
      const open = openRequestQtyOf_(row);
      if (open <= 0) throw new Error('이미 출고됐거나 출고할 수 없는 요청입니다. 새로고침 후 다시 시도하세요.');
      link = { row, qty: Math.min(open, qty) };
    }
    lines.forEach(l => { l.generalQty = l.qty - (link ? link.qty : 0); });
    assertOutboundStock_(site, lines, setName);

    let judgedRefill = false;
    let linkedQty = 0;
    if (link) {
      let row = link.row;
      if (computeInboundStatus_(row).status === '재고확인중') {
        // 판정 전 요청 → [출고+보충]으로 판정(재고사용 X + 보충 Y, 환경안전 자재는 취합대기).
        const u = { '재고사용(O,X)': 'X', [REFILL_COLUMN]: 'Y' };
        if (!isEnvSafetyValue_(row['자재코드']) && isEnvCollectEquipment_(usedEquipmentOf_(site, row['자재코드']))) {
          u[ENV_COLLECT_STATE_COLUMN] = ENV_COLLECT_WAITING;
        }
        if (String(row['구매요청번호'] || '').trim() === '재고사용') u['구매요청번호'] = '';
        updateRow_(sheet_(poInSheetName_(site)), row._row, u);
        row = findPoRowByIndex_(site, row._row);
        judgedRefill = true;
      }
      assertRequestOutboundRow_(row);
      assertWithinOutboundLimit_(row, (Number(row['누적출고수량']) || 0) + link.qty);
      shipPoRow_(site, row, link.qty, worker, note);
      linkedQty = link.qty;
    }

    recordOutboundLines_(site, lines, zone, worker, note);

    // 직접출고 구매 행은 직접출고분만큼만 만든다(요청 건에 연결된 출고는 보충 행을 만들지 않음).
    // 부가 처리라 실패해도 이미 끝난 출고는 그대로 성공 처리하고, 결과에 알린다.
    let replenished = 0;
    let replenishError = '';
    try {
      const targets = setName
        ? setReplenishLines_(lines, qty)
        : lines.filter(l => l.generalQty > 0).map(l => Object.assign({}, l, { qty: l.generalQty }));
      replenished = appendReplenishRows_(site, worker, targets, setName, note, qty);
    } catch (err) {
      replenishError = String(err && err.message || err);
      Logger.log('직접출고 구매 행 등록 실패 [' + site + ']: ' + replenishError);
    }

    return {
      newQuantity: lines.length === 1 ? lines[0].stockAfter : null,
      components: lines.map(l => ({ itemId: l.itemId, itemName: l.item.ItemName, qty: l.qty, stockAfter: l.stockAfter })),
      linkedQty,
      judgedRefill,
      requester: link ? (link.row['신청자'] || '') : '',
      replenished,
      replenishError
    };
  } finally {
    lock.releaseLock();
  }
}

// 출고할 자재 목록 [{ itemId, qty, item, stockManaged }]. 세트는 출고관리 Y인 구성 자재별로 풀고, 같은 자재코드가 여러 구성 행에
// 있으면 합친다. 구성 자재가 Items 시트에 없으면 묶음자재 시트 값(품명/규격)으로 출고 기록을 남긴다.
function resolveOutboundLines_(site, itemId, setName, qty) {
  if (setName) {
    const comps = bundleComponentsOrThrow_(site, setName);
    const itemMap = {};
    readAll_(sheet_('Items')).forEach(it => { itemMap[normalizeMaterialCode_(it.ItemID)] = it; });
    const byCode = {};
    const lines = [];
    comps.forEach(c => {
      if (!c._f.ship) return;
      const code = String(c['자재코드']).trim();
      const key = normalizeMaterialCode_(code) + (c._f.stock ? '' : '|재고제외');
      const add = qty * Number(c['수량']);
      if (byCode[key]) { byCode[key].qty += add; return; }
      const item = itemMap[normalizeMaterialCode_(code)] || { ItemID: code, ItemName: c['품명'] || '', Spec: c['규격'] || '', Unit: '' };
      byCode[key] = { itemId: code, qty: add, item, stockManaged: c._f.stock };
      lines.push(byCode[key]);
    });
    if (!lines.length) throw new Error('출고관리가 Y인 구성 자재가 없는 세트입니다: ' + setName);
    lines.comps = comps;
    return lines;
  }
  const id = String(itemId || '').trim();
  if (!id) throw new Error('출고할 자재가 없습니다.');
  const item = assertItemExists_(id);
  assertNotSetItem_(item);
  return [{ itemId: id, qty, item, stockManaged: true }];
}

// 현재고보다 많은 수량은 출고할 수 없다(앱에서도 막지만 서버에서 다시 검증). 세트는 구성 자재 중 하나라도
// 부족하면 세트 전체를 막고, 부족한 자재를 모두 메시지에 적는다. 자재코드 '환경안전용품'은 재고 관리 제외라 검사하지 않는다.
function assertOutboundStock_(site, lines, setName) {
  const short = stockShortages_(site, lines.filter(l => l.stockManaged));
  if (!short.length) return;
  const desc = s => `현재고 ${s.current}${s.unit}, 출고 요청 ${s.need}${s.unit}`;
  if (!setName && short.length === 1) throw new Error('재고 부족: ' + desc(short[0]));
  throw new Error('재고 부족' + (setName ? ' (세트 ' + setName + ' 출고 불가)' : '') + ': ' +
    short.map(x => `${x.name}(${x.itemId}) ` + desc(x)).join(' / '));
}

// 직접출고 기록: 자재마다 출고 시트에 한 줄(출고구분 직접출고, 라인구매번호 없음)을 쓰고 현재고를 차감한다(재고관리 N은 차감 안 함).
// 각 줄에 txIds(직접출고 구매 행의 출고거래코드 열에 남김)와 stockAfter(출고 후 현재고)를 채운다. 락 안에서만 호출한다.
function recordOutboundLines_(site, lines, zone, worker, note) {
  const out = lines.filter(l => l.generalQty > 0);
  const ids = logTransactions_(site, out.map(l => ({
    itemId: l.item.ItemID, itemName: l.item.ItemName, spec: l.item.Spec, unit: l.item.Unit, zone,
    quantity: l.generalQty, worker: worker.name, note, outKind: OUT_KIND_DIRECT, noStock: !l.stockManaged
  })));
  out.forEach((l, i) => { l.txIds = [ids[i]]; });
  applyStockDeltas_(site, out.filter(l => l.stockManaged).map(l => ({ itemId: l.item.ItemID, delta: -l.generalQty, item: l.item })));
  const stockMap = buildStockMap_(site);
  lines.forEach(l => {
    if (!l.txIds) l.txIds = [];
    l.stockAfter = isEnvSafetyCode_(l.itemId) || !l.stockManaged ? '' : stockMap[String(l.item.ItemID)] || 0;
  });
}

// 세트 직접출고의 보충 대상(Set.gs 구매 규칙): 구매 Y는 구매 행, 하위코드는 입고 전용 행, 구매 N·입고 N은 없음(따로 일반 구매로 채움).
// 출고하지 않은(출고 N) 일반 구매 자재는 줄어든 것이 없으므로 보충하지 않는다 — '구매만'·하위코드가 딸린 구매코드는 제외.
function setReplenishLines_(lines, setQty) {
  const byCode = {};
  lines.forEach(l => { byCode[normalizeMaterialCode_(l.itemId)] = l; });
  return lines.comps
    .filter(c => (c._f.buy || c._f.inbound) && (c._f.ship || c._link || !c._f.inbound))
    .map(c => {
      const code = String(c['자재코드']).trim();
      const l = c._f.ship ? byCode[normalizeMaterialCode_(code)] : null;
      return {
        itemId: code, qty: setQty * Number(c['수량']), comp: c,
        item: l ? l.item : { ItemID: code, ItemName: c['품명'] || '', Spec: c['규격'] || '' },
        txIds: l ? l.txIds : [], stockAfter: l ? l.stockAfter : ''
      };
    });
}

// 직접출고한 자재·수량만큼 구매발주및입고 시트에 직접출고 구매 행을 만든다(출고 1회 = 라인구매번호 1개).
//  요청일자 = 출고일, 신청자 = 출고한 사람, 요청수량 = 출고수량, 현재고수량 = 출고 후 재고,
//  재고사용(O,X) = 빈칸(자재담당자가 구매 안 함(O)/구매필요(X)로 판정), 구매경로 = 직접출고(5단계 전 '출고보충'),
//  비고 = [직접출고](세트면 [세트: 세트명]도), 출고거래코드 = 출고 시트 거래코드(쉼표 구분).
// 자재코드 '환경안전용품'은 본사 지급 품목이라 보충하지 않는다. 구매유형은 기존 제안 규칙으로 정한다.
// 하이닉스 4단계: 출고 특이사항(outNote)에 '무상'이 있으면 그 특이사항 전체를 직접출고 행 특이사항1에 넣는다
// (무상으로 출고한 만큼 무상으로 구매해 채운다 — 유형 제안 특이사항 '무상' 규칙 → I-07 / C-05).
// 반환: 만든 행 수.
// setName/setQty: 세트 출고면 세트명·세트 수량. 줄마다 comp(구성 행)의 플래그로 구매/입고 전용 행을 나눈다.
function appendReplenishRows_(site, worker, lines, setName, outNote, setQty) {
  const targets = lines.filter(l => !isEnvSafetyCode_(l.itemId) && l.qty > 0);
  if (!targets.length) return 0;
  const sheet = sheet_(poInSheetName_(site));
  const today = Utilities.formatDate(new Date(), 'Asia/Seoul', 'yyyy-MM-dd');
  const lineOrderNo = generateLineOrderNo_(site);
  const note = '[' + ROUTE_REPLENISH + ']' + (setName ? ' [세트: ' + setName + ']' : '');
  const rows = targets.map(l => {
    const fcode = l.comp ? fcodeOf_(l.comp) : lookupBqmsForItem_(site, l.itemId);
    const row = Object.assign({
      '요청일자': today,
      '신청자': worker.name,
      '라인': '',
      '구매경로': l.comp && !l.comp._f.buy ? ROUTE_SUB_CODE_REPLENISH : ROUTE_REPLENISH,
      '자재코드': l.itemId,
      '자재명': l.item.ItemName || '',
      '규격': l.item.Spec || '',
      '필요일자': '',
      '요청수량': l.qty,
      '현재고수량': l.stockAfter === '' ? 0 : l.stockAfter,
      '재고사용(O,X)': '',
      '누적입고수량': '',
      '잔여수량': l.qty,
      '입고여부': '미입고',
      '최종입고일': '',
      '라인구매번호': lineOrderNo,
      '비고': note,
      '특이사항1': hasFreeWord_(outNote) ? String(outNote).trim() : ''
    }, fcodeFields_(fcode), l.comp ? setRowFields_(lineOrderNo + '-S1', setName, setQty, l.comp) : {});
    row[REPLENISH_TX_COLUMN] = (l.txIds || []).join(',');
    return { l, row };
  });

  let ctx = null;
  try {
    ctx = proposalContext_(site);
  } catch (err) {
    Logger.log('직접출고 구매유형 제안 준비 실패 [' + site + ']: ' + (err && err.message || err));
  }
  rows.forEach(p => {
    if (!ctx || isReceiveOnlyRow_(p.row)) return;
    try {
      const v = proposalToRowValues_(proposeTypeForRow_(p.row, ctx));
      if (v['구매유형코드'] || v['유형상태']) Object.assign(p.row, v);
    } catch (err) {
      Logger.log('직접출고 구매유형 제안 실패 [' + site + ' ' + p.l.itemId + ']: ' + (err && err.message || err));
    }
  });
  registerNewItemsIfMissing_(rows.map(p => ({ itemId: p.l.itemId, itemName: p.l.item.ItemName || '', spec: p.l.item.Spec || '' })));
  appendRows_(sheet, rows.map(p => p.row));
  return rows.length;
}

// 건별 출고: 라인구매번호로 조회한 여러 자재를 한 번에 출고 처리한다 (건 하나당 락 1회).
function stockOutByOrder_(body) {
  const lock = scriptLock_();
  lock.waitLock(30000);
  try {
    const site = assertSite_(body.site);
    const zone = outboundLineFor_(site, body.zone, '');
    const worker = assertManagerRole_(body.pin);
    const orderNo = String(body.orderNo || '').trim();
    if (!orderNo) throw new Error('라인구매번호가 없습니다.');
    const items = Array.isArray(body.items) ? body.items : [];
    if (!items.length) throw new Error('출고할 자재가 없습니다.');

    let count = 0;
    items.forEach(it => {
      const itemId = String(it.itemId || '').trim();
      const qty = Number(it.quantity);
      if (!itemId || !qty || qty <= 0) return;
      const item = assertItemExists_(itemId);

      const current = isEnvSafetyCode_(itemId) ? Infinity : getStockQty_(site, itemId); // 환경안전용품은 재고 확인 안 함
      if (current < qty) {
        throw new Error(`재고 부족: ${item.ItemName}(${itemId}) 현재고 ${current}${item.Unit || ''}, 출고 요청 ${qty}${item.Unit || ''}`);
      }

      logTransaction_(site, {
        itemId, itemName: item.ItemName, spec: item.Spec, unit: item.Unit, zone,
        quantity: qty, worker: worker.name, outKind: OUT_KIND_DIRECT
      });
      decrementStockQuantity_(site, itemId, qty, item);
      count++;
    });

    if (!count) throw new Error('올바른 출고 항목이 없습니다.');
    return { count, orderNo };
  } finally {
    lock.releaseLock();
  }
}

// ------------------------- 반납 -------------------------

// 이미 출고되었던 자재를 재고로 되돌린다. 발주/라인 개념이 없어 장바구니에 담긴 자재마다
// 반납 시트에 한 줄씩 기록하고, 입고/출고와 동일하게 현재고에 반납수량만큼 직접 더한다.
function stockReturn_(body) {
  const lock = scriptLock_();
  lock.waitLock(30000);
  try {
    const site = assertSite_(body.site);
    // 하이닉스 5단계: 반납은 자재담당자·관리자만.
    const worker = assertManagerRole_(body.pin);
    const items = Array.isArray(body.items) ? body.items : [];
    if (!items.length) throw new Error('반납할 자재가 없습니다.');

    const sheet = sheet_(returnSheetName_(site));
    const today = Utilities.formatDate(new Date(), 'Asia/Seoul', 'yyyy-MM-dd');
    let count = 0;
    const messages = [];

    items.forEach(it => {
      const itemId = String(it.itemId || '').trim();
      const qty = Number(it.quantity);
      if (!itemId || !qty || qty <= 0) return;
      const item = assertItemExists_(itemId);

      appendRow_(sheet, {
        '반납일자': today,
        '자재코드': itemId,
        '자재명': item.ItemName,
        '규격': item.Spec || '',
        '반납수량': qty,
        '담당자': worker.name,
        '비고': it.note || ''
      });

      incrementStockQuantity_(site, itemId, qty, item);
      count++;

      // 반납한 만큼 직접출고 구매도 줄인다(판정 전 행만). 부가 처리라 실패해도 반납은 그대로 성공.
      try {
        const res = reduceReplenishOnReturn_(site, itemId, qty);
        if (res.message) messages.push((item.ItemName || itemId) + ': ' + res.message);
      } catch (err) {
        Logger.log('반납 직접출고 차감 실패 [' + site + ' ' + itemId + ']: ' + (err && err.message || err));
        messages.push((item.ItemName || itemId) + ': 직접출고 구매 행 차감 실패 - 시트에서 확인하세요');
      }
    });

    if (!count) throw new Error('올바른 반납 항목이 없습니다.');
    return { count, messages };
  } finally {
    lock.releaseLock();
  }
}

// 반납 시 직접출고 구매 행 차감(출고 취소 버튼은 따로 없다).
// 같은 자재의 직접출고 행 중 아직 판정 전(화면 상태 재고확인중 = 재고사용(O,X) 빈칸, ERP상태 빈칸)인 행을
// 최근 것부터(요청일자 내림차순, 같으면 아래 행부터) 찾아 반납 수량만큼 요청수량/잔여수량을 줄이고,
// 0이 되면 그 행을 취소(재고사용(O,X)=취소, 구매요청번호=취소)한다. 비고에 [반납차감 N]을 덧붙인다.
// 이미 판정(O/X)됐거나 ERP 등록된 분량은 바꾸지 않고, 남은 수량을 안내 문구로 돌려준다.
// 반환 { reduced: 줄인 수량, cancelled: 취소한 행 수, leftover: 줄이지 못한 수량, message }. 락 안에서 호출한다.
function reduceReplenishOnReturn_(site, itemId, qty) {
  const sheet = sheet_(poInSheetName_(site));
  const code = normalizeMaterialCode_(itemId);
  // 세트의 구매코드·하위코드 행은 줄이지 않는다: 하나만 줄이면 ERP로 들어오는 수량과 입고 행이 어긋난다.
  const all = readAll_(sheet).filter(r => normalizeMaterialCode_(r['자재코드']) === code && isReplenishRow_(r));
  const open = all
    .filter(r => !setLinkOf_(r) && computeInboundStatus_(r).status === '재고확인중' && !erpStatusOf_(r) && (Number(r['요청수량']) || 0) > 0)
    .sort((a, b) => {
      const da = a['요청일자'] ? new Date(a['요청일자']).getTime() : 0;
      const db = b['요청일자'] ? new Date(b['요청일자']).getTime() : 0;
      if (da !== db) return db - da;
      return (b._row || 0) - (a._row || 0);
    });

  let remaining = qty;
  let reduced = 0;
  let cancelled = 0;
  open.forEach(r => {
    if (remaining <= 0) return;
    const requested = Number(r['요청수량']) || 0;
    const cut = Math.min(requested, remaining);
    const left = requested - cut;
    const note = String(r['비고'] || '').trim();
    const updates = { '비고': (note ? note + ' ' : '') + '[반납차감 ' + cut + ']' };
    if (left > 0) {
      updates['요청수량'] = left;
      updates['잔여수량'] = Math.max(0, left - (Number(r['누적입고수량']) || 0));
    } else {
      updates['재고사용(O,X)'] = '취소';
      if (!hasRealPurchaseReqNo_(r)) updates['구매요청번호'] = '취소';
      cancelled++;
    }
    updateRow_(sheet, r._row, updates);
    remaining -= cut;
    reduced += cut;
  });

  const parts = [];
  if (reduced) parts.push('직접출고 구매 ' + reduced + '개 차감' + (cancelled ? '(' + cancelled + '건 취소)' : ''));
  if (remaining > 0 && all.length) {
    parts.push('나머지 ' + remaining + '개는 직접출고 구매가 이미 판정/ERP 등록됐거나 세트 구매코드·하위코드라 그대로 두었습니다 (입고확인 화면에서 확인)');
  }
  return { reduced, cancelled, leftover: remaining, message: parts.join(', ') };
}

// 자재코드로 해당 사이트 사용자재 시트에서 BQMS 값을 조회한다. 못 찾으면 빈 문자열.
function lookupBqmsForItem_(site, itemId) {
  const row = loadUsedMaterialRows_(site).find(r => String(r['자재코드']) === String(itemId));
  return row ? fcodeOf_(row) : '';
}

// 출고 이력 한 줄을 기록한다 (Setup.gs 헤더와 반드시 일치해야 함).
function logTransaction_(site, t) {
  return logTransactions_(site, [t])[0];
}

// 여러 줄을 한 번에 기록하고 거래코드 목록을 돌려준다. t.noStock = 재고관리 N(재고 차감 없음, 재고 대사 제외 표시).
function logTransactions_(site, list) {
  if (!list.length) return [];
  const now = new Date();
  const prefix = 'TX-' + Utilities.formatDate(now, 'Asia/Seoul', 'yyyyMMddHHmmss') + '-';
  // 같은 초에 여러 줄을 써도 거래코드가 겹치지 않도록 무작위 시작값에서 이어 붙인다.
  const base = Math.floor(Math.random() * 900);
  const fcodes = {};
  loadUsedMaterialRows_(site).forEach(r => {
    const code = String(r['자재코드']);
    if (!(code in fcodes)) fcodes[code] = fcodeOf_(r);
  });
  const ids = list.map((t, i) => prefix + (100 + (base + i) % 900));
  appendRows_(sheet_(txSheetName_(site)), list.map((t, i) => Object.assign({
    '출고일자': Utilities.formatDate(now, 'Asia/Seoul', 'yyyy-MM-dd'),
    '라인': t.zone || '',
    '자재코드': t.itemId,
    '자재명': t.itemName,
    '규격': t.spec || '',
    '단위': t.unit || '',
    '출고수량': t.quantity,
    '담당자': t.worker,
    '거래코드': ids[i],
    '시간': Utilities.formatDate(now, 'Asia/Seoul', 'HH:mm:ss'),
    'S/N관리여부': '',
    'S/N': '',
    '수량': t.quantity,
    '층': '1층',
    '라인구매번호': t.lineOrderNo || '',
    '비고': t.note || '',
    [OUT_KIND_COLUMN]: t.outKind || '',
    [SET_KEY_COLUMN]: t.setKey || '',
    [OUT_NO_STOCK_COLUMN]: t.noStock ? 'Y' : ''
  }, fcodeFields_(fcodes[String(t.itemId)]))));
  return ids;
}

// 출고 시트도 컬럼명이 한글이라, 이력 화면이 공통으로 쓰는 영문 필드명으로 맞춰준다.
function normalizeOutRow_(r) {
  const dateStr = r['출고일자'] || '';
  const timeStr = r['시간'] || '';
  return {
    _row: r._row,
    Type: 'OUT',
    Timestamp: dateStr ? `${dateStr}T${timeStr || '00:00:00'}` : (timeStr || ''),
    TransactionID: r['거래코드'] || '',
    ItemID: r['자재코드'],
    ItemName: r['자재명'],
    Spec: r['규격'] || '',
    Unit: r['단위'] || '',
    Zone: r['라인'] || '',
    Quantity: r['출고수량'],
    Worker: r['담당자'],
    Note: ''
  };
}

// 입고 시트는 이제 "발주 1건 = 1행"의 누적 상태 시트라 컬럼명이 한글이다.
// 실제 입고가 발생한 적 있는 행(최종입고일이 있는 행)만 이력으로 취급하고,
// 이력 화면이 공통으로 쓰는 영문 필드명으로 맞춰준다. Quantity는 이번 이벤트 수량이 아니라
// 해당 발주의 "누적입고수량" 스냅샷이다 (발주별로 통합 갱신되는 구조라서 개별 이벤트 로그는 없음).
function normalizeInRow_(r) {
  return {
    _row: r._row,
    Type: 'IN',
    Timestamp: r['최종입고일'],
    ItemID: r['자재코드'],
    ItemName: r['자재명'],
    Spec: r['규격'] || '',
    Quantity: r['누적입고수량'],
    Requester: r['신청자'] || '',
    Worker: '',
    Note: '',
    Zone: r['라인'] || '',
    Status: r['입고여부'] || ''
  };
}

function listTransactions_(filter) {
  const site = assertSite_(filter.site);
  let rows;
  if (filter.type === 'IN') {
    rows = readAll_(sheet_(poInSheetName_(site))).filter(r => r['최종입고일']).map(normalizeInRow_);
  } else if (filter.type === 'OUT') {
    rows = readAll_(sheet_(txSheetName_(site))).map(normalizeOutRow_);
  } else {
    const inRows = readAll_(sheet_(poInSheetName_(site))).filter(r => r['최종입고일']).map(normalizeInRow_);
    const outRows = readAll_(sheet_(txSheetName_(site))).map(normalizeOutRow_);
    rows = inRows.concat(outRows);
  }

  if (filter.itemId) rows = rows.filter(r => String(r.ItemID) === String(filter.itemId));

  rows.sort((a, b) => new Date(b.Timestamp) - new Date(a.Timestamp));
  const limit = filter.limit || 50;
  return rows.slice(0, limit).map(stripRow_);
}

// ------------------------- 엑셀 다운로드 -------------------------

// 자재코드 → 단위(Unit) 맵 (Items 시트는 사이트 공통, 구매발주및입고 시트에는 단위 컬럼이 없어 여기서 보충한다).
// 자재코드 → 단위(Items). 자재 목록이라 10분 캐시(ITEM_UNIT_CACHE_KEY, Items 편집·자재 등록 시 삭제).
function buildItemUnitMap_() {
  const cached = getChunkedCache_(ITEM_UNIT_CACHE_KEY);
  if (cached) return cached;
  const map = {};
  readAll_(sheet_('Items')).forEach(it => { if (it.Unit) map[String(it.ItemID)] = it.Unit; });
  putChunkedCache_(ITEM_UNIT_CACHE_KEY, map, MATERIAL_CACHE_SEC);
  return map;
}

// 다운로드 화면 공용: dateField(예: 필요일자/출고일자) 기준으로 시작일~종료일 범위에 드는 행만 남긴다.
// 시작일/종료일이 모두 비어있으면(=기간 조건 없음) 그대로 반환한다.
function filterByDateRange_(rows, dateField, startDate, endDate) {
  const start = toDateOnly_(startDate);
  const end = toDateOnly_(endDate);
  if (!start && !end) return rows;
  return rows.filter(r => {
    const d = toDateOnly_(r[dateField]);
    if (!d) return false;
    if (start && d < start) return false;
    if (end && d > end) return false;
    return true;
  });
}

// 구매 다운로드: 구매발주및입고 시트에서 재고사용(O,X)이 정확히 'X'(=구매필요, 자재담당자가
// 실제로 구매를 넣어야 한다고 확정한 요청)로 표시된 행만 대상으로 한다. 재고사용(O,X)이 공란인
// (아직 재고확인중) 행, 'O'(재고사용), '취소' 행은 모두 제외하고, 구매요청번호가 이미 등록된
// (실제 구매발주로 넘어간) 행도 제외한다.
// 같은 자재코드가 여러 행(다른 신청자/필요일자/라인)에 걸쳐 있으면 요청수량을 합산해 1행으로 합친다.
// 필요일자는 합쳐진 행 중 가장 이른 날짜, 라인은 서로 다른 값이 섞여 있으면 콤마로 나열한다.
// byZone(라인 '전체' + 라인별 파일): 라인별로 따로 합산하고 각 행에 fileZone(파일 라인 이름)을 붙인다.
function getPurchaseDownload_(site, startDate, endDate, zone, byZone) {
  assertSite_(site);
  const zoneQ = (zone || '').toString().trim();
  const unitMap = buildItemUnitMap_();

  let rows = readAll_(sheet_(poInSheetName_(site)));
  // 환경안전 취합대기 행(재고사용 X지만 아직 취합 확정 전)은 구매 대상이 아니다.
  rows = rows.filter(r => String(r['재고사용(O,X)'] || '').trim().toUpperCase() === 'X' && !hasRealPurchaseReqNo_(r) &&
    !isEnvCollectWaitingRow_(r) && !isReceiveOnlyRow_(r)); // 하위코드는 ERP가 자동으로 붙인다
  if (zoneQ) rows = rows.filter(r => poRowMatchesZone_(r, zoneQ));
  rows = filterByDateRange_(rows, '필요일자', startDate, endDate);
  if (byZone && !zoneQ) {
    return mapByDownloadZone_(rows, r => poDownloadZoneOf_(site, r), g => buildPurchaseDownloadRows_(g, unitMap));
  }
  return buildPurchaseDownloadRows_(rows, unitMap);
}

// 구매 다운로드 행 생성(자재코드별 합산). 구매 다운로드 화면과 ERP 배치 xlsx(Erp.gs)가 함께 쓴다.
function buildPurchaseDownloadRows_(rows, unitMap) {
  const merged = {};
  rows.forEach(r => {
    const itemId = String(r['자재코드'] || '').trim();
    if (!itemId) return;
    const qty = Number(r['요청수량']) || 0;
    const dueDate = r['필요일자'] || '';
    const lineZone = String(r['라인'] || '').trim();

    if (!merged[itemId]) {
      merged[itemId] = {
        itemId, itemName: r['자재명'] || '', spec: r['규격'] || '',
        unit: unitMap[itemId] || '', dueDate: dueDate, qty: 0, zones: []
      };
    }
    const m = merged[itemId];
    m.qty += qty;
    if (dueDate && (!m.dueDate || new Date(dueDate) < new Date(m.dueDate))) m.dueDate = dueDate;
    if (lineZone && m.zones.indexOf(lineZone) === -1) m.zones.push(lineZone);
  });

  return Object.keys(merged).map(itemId => {
    const m = merged[itemId];
    return {
      itemId: m.itemId,
      itemName: m.itemName,
      spec: m.spec,
      unit: m.unit,
      dueDate: m.dueDate ? Utilities.formatDate(new Date(m.dueDate), 'Asia/Seoul', 'yyyy-MM-dd') : '',
      qty: m.qty,
      zone: m.zones.join(', ')
    };
  });
}

// 출고 다운로드: 출고 시트에서 날짜/라인 조건에 맞는 행을 자재코드별로 합산해 1행으로 만든다.
function getOutboundDownload_(site, startDate, endDate, zone, byZone) {
  assertSite_(site);
  const zoneQ = (zone || '').toString().trim();

  let rows = readAll_(sheet_(txSheetName_(site)));
  if (zoneQ) rows = rows.filter(r => txRowMatchesZone_(r, zoneQ));
  rows = filterByDateRange_(rows, '출고일자', startDate, endDate);
  if (byZone && !zoneQ) {
    return mapByDownloadZone_(rows, r => txDownloadZoneOf_(site, r), buildOutboundDownloadRows_);
  }
  return buildOutboundDownloadRows_(rows);
}

// 출고 다운로드 행 생성(자재코드별 합산).
function buildOutboundDownloadRows_(rows) {
  const merged = {};
  rows.forEach(r => {
    const itemId = String(r['자재코드'] || '').trim();
    if (!itemId) return;
    const qty = Number(r['출고수량']) || 0;
    const lineZone = String(r['라인'] || '').trim();

    if (!merged[itemId]) {
      merged[itemId] = {
        itemId, itemName: r['자재명'] || '', spec: r['규격'] || '',
        unit: r['단위'] || '', qty: 0, zones: []
      };
    }
    const m = merged[itemId];
    m.qty += qty;
    if (lineZone && m.zones.indexOf(lineZone) === -1) m.zones.push(lineZone);
  });

  return Object.keys(merged).map(itemId => {
    const m = merged[itemId];
    return { itemId: m.itemId, itemName: m.itemName, spec: m.spec, unit: m.unit, qty: m.qty, zone: m.zones.join(', ') };
  });
}

// 거래명세서 다운로드: 출고 시트 원본 그대로(자재코드 중복 합산 없이) BQMS/S-N/수량/라인/층 +
// 자재코드/품명/규격/단위를 뽑는다. snManaged는 사용자재 시트 'S/N 관리' 값이 Y인 자재코드인지
// (띄어쓰기·대소문자 무시). S/N 줄 나누기와 10줄 단위 파일 나누기는 PWA(app.js)에서 한다.
const SN_MANAGED_HEADER = 'S/N 관리';

function getTransactionDownload_(site, startDate, endDate, zone, byZone) {
  assertSite_(site);
  const zoneQ = (zone || '').toString().trim();

  let rows = readAll_(sheet_(txSheetName_(site)));
  if (zoneQ) rows = rows.filter(r => txRowMatchesZone_(r, zoneQ));
  rows = filterByDateRange_(rows, '출고일자', startDate, endDate);

  // 자재코드 '환경안전용품'인 품목만 거래명세서에서 뺀다(isTxExcludedSafetyItem_, 하이닉스 4단계).
  // 출고 라인이 안전용품·H1~H4인데 위 기준에 안 걸린 행은 빼지 않고 자재코드만 경고 목록에 모은다.
  // 뺀 건수·경고 목록은 반환 배열의 속성(JSON에는 안 실림 → 라우트에서 withExcluded로 감쌈).
  const before = rows.length;
  const equipmentCheck = [];
  if (rows.length) {
    const equip = readUsedEquipmentMap_(site).byCode;
    rows = rows.filter(r => {
      const code = r['자재코드'];
      if (isTxExcludedSafetyItem_(code, equip[normalizeMaterialCode_(code)] || '')) return false;
      const line = String(r['라인'] || '').trim().toUpperCase();
      const isSafetyLine = line === SAFETY_SUPPLY_ZONE || Object.prototype.hasOwnProperty.call(SUB_SITES, line);
      const c = String(code || '').trim();
      if (isSafetyLine && c && equipmentCheck.indexOf(c) === -1) equipmentCheck.push(c);
      return true;
    });
  }
  const excluded = before - rows.length;

  const snCodes = rows.length ? snManagedItemCodes_(site) : {};
  const toView = g => g.map(r => transactionDownloadRow_(r, snCodes));
  const out = (byZone && !zoneQ) ? mapByDownloadZone_(rows, r => txDownloadZoneOf_(site, r), toView) : toView(rows);
  out.safetyExcluded = excluded;
  out.equipmentCheck = equipmentCheck;
  return out;
}

// 거래명세서에서 뺄 품목. 하이닉스 4단계: 자재코드가 '환경안전용품'인 품목(재고 관리 제외 품목)만 뺀다.
// 사용설비가 환경안전용품·소모품인 품목은 실제 자재코드가 있고 정상 출고되므로 거래명세서에 포함한다.
// (삼성은 사용설비 안전용품/환경안전용품/환경안전용품-공구도 뺐다. equipment 인자는 호출부 호환용으로 남겨 둔다.)
function isTxExcludedSafetyItem_(code, equipment) {
  return isEnvSafetyValue_(code);
}

function transactionDownloadRow_(r, snCodes) {
  return {
    bqms: fcodeOf_(r),
    sn: r['S/N'] || '',
    qty: Number(r['수량']) || 0,
    zone: r['라인'] || '',
    floor: r['층'] || '',
    itemId: r['자재코드'] || '',
    itemName: r['자재명'] || '',
    spec: r['규격'] || '',
    unit: r['단위'] || '',
    snManaged: !!snCodes[normalizeMaterialCode_(r['자재코드'])]
  };
}

// ---- 라인 '전체' 다운로드를 라인별 파일로 나눌 때의 파일 라인 이름 ----
// 각 파일 내용이 라인 선택 목록에서 그 값을 골랐을 때와 같도록, 라인 필터(poRowMatchesZone_/txRowMatchesZone_)와
// 같은 기준으로 묶는다: 안전용품/안전재고는 그 이름 하나로, 일반 라인은 앞뒤 공백 제거·대소문자 무시로 비교해
// 사이트 라인 목록의 이름을 쓰고(목록에 없으면 시트 값 그대로), 라인이 빈 행은 '라인없음'.
const DOWNLOAD_NO_ZONE = '라인없음';

function downloadZoneName_(site, line) {
  const v = String(line == null ? '' : line).trim();
  if (!v) return DOWNLOAD_NO_ZONE;
  const key = v.toUpperCase();
  const known = (ZONES[site] || []).concat([SAFETY_SUPPLY_ZONE, SAFETY_STOCK_ZONE]);
  const hit = known.find(z => z.toUpperCase() === key);
  return hit || v;
}

function poDownloadZoneOf_(site, r) {
  const route = purchaseRouteOf_(r);
  if (route === SAFETY_SUPPLY_ZONE || route === SAFETY_STOCK_ZONE) return route;
  return downloadZoneName_(site, r['라인']);
}

function txDownloadZoneOf_(site, r) {
  const line = String(r['라인'] || '').trim();
  if (Object.prototype.hasOwnProperty.call(SUB_SITES, line.toUpperCase())) return SAFETY_SUPPLY_ZONE;
  return downloadZoneName_(site, line);
}

// 행을 파일 라인 이름별로 묶어(처음 나온 순서, 묶음 안 행 순서 유지) build로 만든 행마다 fileZone을 붙인다.
// 비교 키는 앞뒤 공백 제거 + 대문자(목록에 없는 '16line '과 '16LINE'도 한 파일).
function mapByDownloadZone_(rows, zoneOf, build) {
  const groups = {};
  const order = [];
  rows.forEach(r => {
    const name = zoneOf(r);
    const key = name.toUpperCase();
    if (!groups[key]) { groups[key] = { name: name, rows: [] }; order.push(key); }
    groups[key].rows.push(r);
  });
  const out = [];
  order.forEach(key => {
    const g = groups[key];
    build(g.rows).forEach(v => { v.fileZone = g.name; out.push(v); });
  });
  return out;
}

// 사이트 사용자재 시트에서 'S/N 관리' = Y(띄어쓰기·대소문자 무시)인 자재코드 집합(정규화 코드 → true).
// 헤더도 띄어쓰기·대소문자 무시로 찾는다("S/N관리"도 인정).
function snManagedItemCodes_(site) {
  const sheet = sheet_(usedMaterialsSheetName_(site));
  const lastRow = sheet.getLastRow();
  const lastCol = sheet.getLastColumn();
  if (lastRow < 2 || !lastCol) return {};
  const heads = headers_(sheet).map(normalizeHeader_);
  const codeIdx = heads.indexOf(normalizeHeader_('자재코드'));
  const snIdx = heads.indexOf(normalizeHeader_(SN_MANAGED_HEADER));
  if (codeIdx === -1 || snIdx === -1) return {};
  const out = {};
  sheet.getRange(2, 1, lastRow - 1, lastCol).getValues().forEach(row => {
    if (normalizeHeader_(row[snIdx]) !== 'Y') return;
    const code = normalizeMaterialCode_(row[codeIdx]);
    if (code) out[code] = true;
  });
  return out;
}

// ------------------------- 사이트간 이관(Transfer) -------------------------

// 이관번호 생성: TR{연도 끝 두자리}-{월일 4자리}-{당일 순번 4자리} (예: TR26-0901-0001).
// 순번은 사이트이관 시트에서 오늘 날짜 접두사를 가진 이관번호 중 최댓값 + 1이다.
function generateTransferNo_() {
  const now = new Date();
  const prefix = 'TR' + Utilities.formatDate(now, 'Asia/Seoul', 'yy') +
    '-' + Utilities.formatDate(now, 'Asia/Seoul', 'MMdd') + '-';
  const rows = readAll_(sheet_(TRANSFER_SHEET_NAME));
  let max = 0;
  rows.forEach(r => {
    const val = String(r['이관번호'] || '');
    if (val.indexOf(prefix) === 0) {
      const seq = parseInt(val.slice(prefix.length), 10);
      if (!isNaN(seq)) max = Math.max(max, seq);
    }
  });
  return prefix + ('0000' + (max + 1)).slice(-4);
}

// 사이트이관 시트의 날짜 컬럼을 화면 표시용 'yyyy-MM-dd' 문자열로 정규화한다.
// 값이 비어있으면 빈 문자열, 날짜로 해석 불가하면 원본 문자열을 그대로 돌려준다.
function fmtTransferDate_(v) {
  if (!v) return '';
  const d = v instanceof Date ? v : new Date(v);
  if (isNaN(d.getTime())) return String(v);
  return Utilities.formatDate(d, 'Asia/Seoul', 'yyyy-MM-dd');
}

// rowIndex(시트 행 번호)로 사이트이관 시트의 행 하나를 찾는다. 승인/거절/반납 버튼이 공통으로 사용한다.
function findTransferRowByIndex_(rowIndex) {
  const sheet = sheet_(TRANSFER_SHEET_NAME);
  const idx = Number(rowIndex);
  if (!idx || idx < 2 || idx > sheet.getLastRow()) throw new Error('이관 요청을 찾을 수 없습니다.');
  const row = readAll_(sheet).find(r => r._row === idx);
  if (!row) throw new Error('이관 요청을 찾을 수 없습니다.');
  return row;
}

function transferRowToView_(r) {
  return {
    rowIndex: r._row,
    transferNo: r['이관번호'] || '',
    requestDate: fmtTransferDate_(r['요청일']),
    reqSite: String(r['요청사이트'] || '').trim(),
    supplySite: String(r['공급사이트'] || '').trim(),
    itemId: r['자재코드'] || '',
    itemName: r['자재명'] || '',
    spec: r['규격'] || '',
    unit: r['단위'] || '',
    quantity: Number(r['출고수량']) || 0,
    returnDate: fmtTransferDate_(r['반납예정일']),
    status: String(r['상태'] || '').trim(),
    approvedDate: fmtTransferDate_(r['승인일']),
    returnedDate: fmtTransferDate_(r['반납일'])
  };
}

// 이관 요청(빌리는 사이트): 장바구니에 담긴 자재마다 사이트이관 시트에 '요청' 상태로 새 행을 등록한다.
// 한 번의 제출은 하나의 이관번호를 공유하고, 승인/거절/반납은 행 단위로 개별 처리된다.
function requestTransfer_(body) {
  const lock = scriptLock_();
  lock.waitLock(30000);
  try {
    const reqSite = assertSite_(body.site);
    const supplySite = assertSite_(body.supplySite);
    if (reqSite === supplySite) throw new Error('요청사이트와 공급사이트가 같을 수 없습니다.');
    handleLogin_(body.pin);

    const items = Array.isArray(body.items) ? body.items : [];
    if (!items.length) throw new Error('이관 요청할 자재가 없습니다.');

    const returnDate = body.returnDate || '';
    const today = Utilities.formatDate(new Date(), 'Asia/Seoul', 'yyyy-MM-dd');
    const sheet = sheet_(TRANSFER_SHEET_NAME);
    const transferNo = generateTransferNo_();
    let count = 0;

    items.forEach(it => {
      const itemId = String(it.itemId || '').trim();
      const qty = Number(it.quantity);
      if (!itemId || !qty || qty <= 0) return;

      let item;
      try {
        item = assertItemExists_(itemId);
      } catch (err) {
        item = { ItemID: itemId, ItemName: it.itemName || '', Spec: it.spec || '', Unit: '' };
      }

      appendRow_(sheet, {
        '이관번호': transferNo,
        '요청일': today,
        '요청사이트': reqSite,
        '공급사이트': supplySite,
        '자재코드': itemId,
        '자재명': item.ItemName || it.itemName || '',
        '규격': item.Spec || it.spec || '',
        '단위': item.Unit || '',
        '출고수량': qty,
        '반납예정일': returnDate,
        '상태': TRANSFER_STATUS.REQUESTED,
        '승인일': '',
        '반납일': ''
      });
      count++;
    });

    if (!count) throw new Error('등록할 수 있는 자재가 없습니다 (자재코드/수량을 확인하세요).');
    return { count, transferNo };
  } finally {
    lock.releaseLock();
  }
}

// 이관 요청 화면 전용: 공급사이트 재고 시트에서 현재고 > 0 인 항목만 반환한다.
// query가 있으면 자재코드/자재명(품명)에 부분 일치하는 항목만 남긴다(대소문자 무시).
// 자재명/규격/단위는 Items 시트에서 보충하되, Items에 없는(삭제된) 자재는 재고 시트에 적힌 값으로 표시한다.
function getSupplySiteStock_(site, query) {
  assertSite_(site);
  const items = readAll_(sheet_('Items'));
  const itemMap = {};
  items.forEach(it => (itemMap[String(it.ItemID)] = it));

  const stockRows = readAll_(sheet_(stockSheetName_(site)));
  const q = (query || '').toString().trim().toLowerCase();

  let rows = stockRows
    .filter(s => (Number(s['현재고']) || 0) > 0 && !isEnvSafetyCode_(s['자재코드']))
    .map(s => {
      const item = itemMap[String(s['자재코드'])];
      return {
        itemId: s['자재코드'],
        itemName: (item && item.ItemName) || s['자재명'] || '',
        spec: (item && item.Spec) || s['규격'] || '',
        unit: (item && item.Unit) || '',
        quantity: Number(s['현재고']) || 0
      };
    });

  if (q) {
    rows = rows.filter(r =>
      String(r.itemName).toLowerCase().includes(q) ||
      String(r.itemId).toLowerCase().includes(q));
  }

  rows.sort((a, b) => String(a.itemName).localeCompare(String(b.itemName)));
  return rows;
}

// 이관 목록 조회. 현재 사이트 기준으로 세 갈래로 나눠 돌려준다:
//  - incoming: 현재 사이트가 공급사이트이고 상태가 '요청'인 건 (승인/거절 대상)
//  - approvedOutgoing: 현재 사이트가 공급사이트이고 상태가 '승인' 또는 '반납'인 건 (승인된 건 목록)
//  - returnable: 현재 사이트가 요청사이트이고 상태가 '승인'인 건 (반납 대상)
function getTransferList_(site) {
  assertSite_(site);
  const rows = readAll_(sheet_(TRANSFER_SHEET_NAME));
  const asSupply = rows.filter(r => String(r['공급사이트'] || '').trim() === site);
  const asRequest = rows.filter(r => String(r['요청사이트'] || '').trim() === site);
  return {
    incoming: asSupply
      .filter(r => String(r['상태'] || '').trim() === TRANSFER_STATUS.REQUESTED)
      .map(transferRowToView_),
    approvedOutgoing: asSupply
      .filter(r => {
        const s = String(r['상태'] || '').trim();
        return s === TRANSFER_STATUS.APPROVED || s === TRANSFER_STATUS.RETURNED;
      })
      .map(transferRowToView_),
    returnable: asRequest
      .filter(r => String(r['상태'] || '').trim() === TRANSFER_STATUS.APPROVED)
      .map(transferRowToView_)
  };
}

// 이관 승인(공급사이트 담당자, 관리자/자재담당자만): 공급사이트 재고를 출고수량만큼 줄이고
// 요청사이트 재고를 그만큼 늘린 뒤, 상태를 '승인'으로 바꾸고 승인일을 오늘로 기록한다.
// 재고 증감은 다른 입출고 경로와 동일하게 decrement/incrementStockQuantity_로 직접 반영한다.
function approveTransfer_(body) {
  const lock = scriptLock_();
  lock.waitLock(30000);
  try {
    const site = assertSite_(body.site);
    assertManagerRole_(body.pin);
    const sheet = sheet_(TRANSFER_SHEET_NAME);
    const row = findTransferRowByIndex_(body.rowIndex);

    if (String(row['공급사이트'] || '').trim() !== site) {
      throw new Error('이 사이트로 들어온 이관 요청이 아닙니다.');
    }
    if (String(row['상태'] || '').trim() !== TRANSFER_STATUS.REQUESTED) {
      throw new Error('요청 상태의 건만 승인할 수 있습니다.');
    }

    const supplySite = site;
    const reqSite = assertSite_(String(row['요청사이트'] || '').trim());
    const itemId = String(row['자재코드'] || '').trim();
    const qty = Number(row['출고수량']) || 0;
    if (!itemId || qty <= 0) throw new Error('자재코드/출고수량이 올바르지 않습니다.');

    let item;
    try {
      item = assertItemExists_(itemId);
    } catch (err) {
      item = { ItemID: itemId, ItemName: row['자재명'] || '', Spec: row['규격'] || '', Unit: row['단위'] || '' };
    }

    const supplyStock = getStockQty_(supplySite, itemId);
    if (supplyStock < qty) {
      throw new Error(`공급사이트 재고가 부족합니다. (현재고 ${supplyStock}, 이관수량 ${qty})`);
    }

    decrementStockQuantity_(supplySite, itemId, qty, item);
    incrementStockQuantity_(reqSite, itemId, qty, item);

    updateRow_(sheet, row._row, {
      '상태': TRANSFER_STATUS.APPROVED,
      '승인일': Utilities.formatDate(new Date(), 'Asia/Seoul', 'yyyy-MM-dd')
    });
    return getTransferList_(site);
  } finally {
    lock.releaseLock();
  }
}

// 이관 거절(공급사이트 담당자, 관리자/자재담당자만): 재고 변화 없이 상태만 '거절'로 바꾼다.
function rejectTransfer_(body) {
  const lock = scriptLock_();
  lock.waitLock(30000);
  try {
    const site = assertSite_(body.site);
    assertManagerRole_(body.pin);
    const sheet = sheet_(TRANSFER_SHEET_NAME);
    const row = findTransferRowByIndex_(body.rowIndex);

    if (String(row['공급사이트'] || '').trim() !== site) {
      throw new Error('이 사이트로 들어온 이관 요청이 아닙니다.');
    }
    if (String(row['상태'] || '').trim() !== TRANSFER_STATUS.REQUESTED) {
      throw new Error('요청 상태의 건만 거절할 수 있습니다.');
    }

    updateRow_(sheet, row._row, { '상태': TRANSFER_STATUS.REJECTED });
    return getTransferList_(site);
  } finally {
    lock.releaseLock();
  }
}

// 반납(빌린 사이트): 승인된 이관 건을 반납 처리한다. 입력한 반납수량만큼
// 요청사이트(빌린 곳) 재고를 줄이고 공급사이트(빌려준 곳) 재고를 늘린 뒤,
// 상태를 '반납'으로 바꾸고 반납일을 오늘로 기록한다. 반납수량이 비어있으면 이관수량 전체로 본다.
function returnTransfer_(body) {
  const lock = scriptLock_();
  lock.waitLock(30000);
  try {
    const site = assertSite_(body.site);
    handleLogin_(body.pin);
    const sheet = sheet_(TRANSFER_SHEET_NAME);
    const row = findTransferRowByIndex_(body.rowIndex);

    if (String(row['요청사이트'] || '').trim() !== site) {
      throw new Error('이 사이트에서 빌린 이관 건이 아닙니다.');
    }
    if (String(row['상태'] || '').trim() !== TRANSFER_STATUS.APPROVED) {
      throw new Error('승인된 건만 반납할 수 있습니다.');
    }

    const reqSite = site;
    const supplySite = assertSite_(String(row['공급사이트'] || '').trim());
    const itemId = String(row['자재코드'] || '').trim();
    const approvedQty = Number(row['출고수량']) || 0;
    let qty = Number(body.quantity);
    if (!qty || qty <= 0) qty = approvedQty;
    if (qty > approvedQty) qty = approvedQty;
    if (!itemId || qty <= 0) throw new Error('자재코드/반납수량이 올바르지 않습니다.');

    let item;
    try {
      item = assertItemExists_(itemId);
    } catch (err) {
      item = { ItemID: itemId, ItemName: row['자재명'] || '', Spec: row['규격'] || '', Unit: row['단위'] || '' };
    }

    const borrowerStock = getStockQty_(reqSite, itemId);
    if (borrowerStock < qty) {
      throw new Error(`반납할 재고가 부족합니다. (현재고 ${borrowerStock}, 반납수량 ${qty})`);
    }

    decrementStockQuantity_(reqSite, itemId, qty, item);
    incrementStockQuantity_(supplySite, itemId, qty, item);

    updateRow_(sheet, row._row, {
      '상태': TRANSFER_STATUS.RETURNED,
      '반납일': Utilities.formatDate(new Date(), 'Asia/Seoul', 'yyyy-MM-dd')
    });
    return getTransferList_(site);
  } finally {
    lock.releaseLock();
  }
}

// 이관 다운로드: 승인된 건(상태='승인')만 대상으로, 공급사이트/승인일 범위 조건에 맞는 행을
// 자재코드별로 합산해 1행으로 만든다. 반환 필드는 엑셀 컬럼(자재코드/자재명/규격/단위/출고수량)에 대응한다.
function getTransferDownload_(startDate, endDate, supplySite) {
  const supply = (supplySite || '').toString().trim();
  let rows = readAll_(sheet_(TRANSFER_SHEET_NAME));
  rows = rows.filter(r => String(r['상태'] || '').trim() === TRANSFER_STATUS.APPROVED);
  if (supply) rows = rows.filter(r => String(r['공급사이트'] || '').trim() === supply);
  rows = filterByDateRange_(rows, '승인일', startDate, endDate);

  const merged = {};
  rows.forEach(r => {
    const itemId = String(r['자재코드'] || '').trim();
    if (!itemId) return;
    if (!merged[itemId]) {
      merged[itemId] = {
        itemId, itemName: r['자재명'] || '', spec: r['규격'] || '',
        unit: r['단위'] || '', qty: 0
      };
    }
    merged[itemId].qty += Number(r['출고수량']) || 0;
  });

  return Object.keys(merged).map(itemId => merged[itemId]);
}

// ------------------------- 유지보수(Keep-alive) -------------------------

// 5분마다 실행되는 트리거(Setup.gs의 setupTrigger() 참고)가 호출하는 핑 함수.
// 월초 재고 스냅샷 트리거가 실행되지 않은 경우를 대비한 안전망도 겸한다
// (ensureMonthlySnapshot_: 평소에는 스크립트 속성 하나만 읽고 끝난다).
function keepAlive() {
  Logger.log('ping: ' + new Date().toISOString());
  try {
    ensureMonthlySnapshot_();
  } catch (err) {
    Logger.log('월초 재고 스냅샷 안전망 확인 실패: ' + (err && err.message || err));
  }
}
