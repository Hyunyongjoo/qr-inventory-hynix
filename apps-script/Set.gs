/**
 * Set.gs — 세트(묶음자재) 구성 자재별 구매·입고·재고·출고 플래그 (하이닉스 7단계)
 *
 * [사이트]_묶음자재 시트의 구매리스트/입고확인/재고관리/출고관리(Y/N, 빈칸 = Y)로 구성 자재마다 처리를 나눈다.
 *  - 구매 Y · 입고 Y : 일반 구매 행
 *  - 구매 Y · 입고 N : '구매만' 행. ERP에 올리고 구매요청번호가 붙으면 닫힌다(입고·재고·출고 없음)
 *  - 구매 N · 입고 Y : '입고 전용' 행(구매경로 하위코드). ERP에는 우리가 올리지 않고(ERP가 구매코드에 자동으로 붙임),
 *                      연결된 구매코드 행의 구매요청번호를 복사받아 입고한다
 *  - 구매 N · 입고 N : 구매 행 없음. 출고 Y면 세트 출고 때 재고에서만 나간다(예: PTFE TUBE)
 *
 * 구매발주및입고 행에는 만들 때의 플래그를 저장한다(나중에 묶음자재 시트를 고쳐도 진행 중인 행의 처리는 바뀌지 않음).
 * 하위코드는 구매코드와 늘 함께 판정·취소한다: 따로 바뀌면 "ERP로는 들어오는데 입고 행이 없는" 재고 오차가 생긴다.
 */

// 묶음자재 시트 추가 열(Code.gs BUNDLE_HEADERS에도 같은 이름이 있다).
const BUNDLE_FLAG_HEADERS = ['구별', '구매리스트', '입고확인', '재고관리', '출고관리'];
const BUNDLE_KIND_PURCHASE = '구매코드';
const BUNDLE_KIND_SUB = '하위코드';

// 구매발주및입고 시트 맨 오른쪽 열. 세트에서 만든 행에만 값이 있다.
const SET_KEY_COLUMN = '세트묶음키';        // 예: IC26-1229-0001-S1 (라인구매번호 + 요청 안의 세트 순번)
const SET_NAME_COLUMN = '세트명';
const SET_QTY_COLUMN = '세트수량';
const SET_KIND_COLUMN = '세트구별';
const SET_FLAGS_COLUMN = '세트플래그';      // 예: 구매N 입고Y 재고Y 출고Y
const SET_LINK_COLUMN = '세트구매코드';     // 하위코드 행 = 딸린 구매코드, 하위코드가 있는 구매코드 행 = 자기 자재코드
const SET_PO_COLUMNS = [SET_KEY_COLUMN, SET_NAME_COLUMN, SET_QTY_COLUMN, SET_KIND_COLUMN, SET_FLAGS_COLUMN, SET_LINK_COLUMN];

// 출고 시트: 재고관리 N 자재의 출고 줄은 Y(재고 대사에서 뺀다). 세트묶음키는 구매 행 없이 나간 자재 줄에만 남긴다.
const OUT_NO_STOCK_COLUMN = '재고제외';

// 입고 전용 행의 구매경로. 직접출고 보충으로 만든 것은 입고되면 재고로만 잡히므로 따로 적는다.
const ROUTE_SUB_CODE = '하위코드';
const ROUTE_SUB_CODE_REPLENISH = '하위코드(직접출고)';
// '구매만' 행이 ERP에 등록되어 닫힌 상태(입고확인 목록에서 뺀다).
const STATUS_BUY_ONLY_DONE = '구매만완료';

// ------------------------- 플래그 -------------------------

// 플래그 칸 값 → 'Y' / 'N' / ''(잘못된 값). 빈칸은 Y(플래그 열이 없던 세트와 호환).
function bundleFlag_(v) {
  const s = String(v == null ? '' : v).trim().toUpperCase();
  return s === '' ? 'Y' : (s === 'Y' || s === 'N' ? s : '');
}

function bundleFlagsOf_(comp) {
  return {
    buy: bundleFlag_(comp['구매리스트']) === 'Y',
    inbound: bundleFlag_(comp['입고확인']) === 'Y',
    stock: bundleFlag_(comp['재고관리']) === 'Y',
    ship: bundleFlag_(comp['출고관리']) === 'Y'
  };
}

function invalidBundleFlags_(comp) {
  return BUNDLE_FLAG_HEADERS.slice(1).filter(h => !bundleFlag_(comp[h])).map(h => h + '="' + comp[h] + '"');
}

function formatSetFlags_(f) {
  const yn = b => (b ? 'Y' : 'N');
  return '구매' + yn(f.buy) + ' 입고' + yn(f.inbound) + ' 재고' + yn(f.stock) + ' 출고' + yn(f.ship);
}

// 구매 행의 플래그. 세트가 아닌 행·7단계 전 세트 행은 모두 Y.
function rowSetFlags_(r) {
  const m = String((r && r[SET_FLAGS_COLUMN]) || '').match(/구매([YN]).*입고([YN]).*재고([YN]).*출고([YN])/);
  if (!m) return { buy: true, inbound: true, stock: true, ship: true };
  return { buy: m[1] === 'Y', inbound: m[2] === 'Y', stock: m[3] === 'Y', ship: m[4] === 'Y' };
}

function isBuyOnlyRow_(r) {
  const f = rowSetFlags_(r);
  return f.buy && !f.inbound;
}

function isReceiveOnlyRow_(r) {
  const f = rowSetFlags_(r);
  return !f.buy && f.inbound;
}

function isStockManagedRow_(r) {
  return rowSetFlags_(r).stock;
}

function isShipManagedRow_(r) {
  return rowSetFlags_(r).ship;
}

function setKeyOf_(r) {
  return String(r[SET_KEY_COLUMN] || '').trim();
}

function setLinkOf_(r) {
  return normalizeMaterialCode_(r[SET_LINK_COLUMN]);
}

// 하위코드가 딸린 구매코드 행인지.
function isLinkedPurchaseRow_(r) {
  return !!setLinkOf_(r) && rowSetFlags_(r).buy;
}

// 화면에 보일 처리 표시. 모두 Y면 빈값.
function setTagOf_(f) {
  if (f.buy && !f.inbound) return '구매만';
  const parts = [];
  if (!f.buy) parts.push(f.inbound ? 'ERP 자동' : '재고에서만(구매 없음)');
  if (!f.stock) parts.push('재고 제외');
  if (!f.ship) parts.push('출고 안 함');
  return parts.join(' · ');
}

/**
 * 구성 행에 _f(플래그)와 _link(하위코드 → 딸린 구매코드, 하위코드가 있는 구매코드 → 자기 코드)를 붙인다.
 * 구매코드가 여러 개면 하위코드는 시트에서 바로 위에 있는 구매코드에 딸린 것으로 본다.
 * 하위코드가 있는데 구매코드를 정할 수 없으면 오류 문구를 돌려준다(구매요청번호를 받을 곳이 없어 입고할 수 없다).
 */
function linkBundleComponents_(comps) {
  comps.forEach(c => { c._f = bundleFlagsOf_(c); c._link = ''; });
  const children = comps.filter(c => !c._f.buy && c._f.inbound);
  if (!children.length) return '';
  let parents = comps.filter(c => c._f.buy && String(c['구별'] || '').trim() === BUNDLE_KIND_PURCHASE);
  if (!parents.length) {
    const buys = comps.filter(c => c._f.buy);
    if (buys.length === 1) parents = buys;
  }
  if (!parents.length) {
    return '하위코드(구매 N·입고 Y)가 있는데 구별이 "' + BUNDLE_KIND_PURCHASE + '"이고 구매리스트가 Y인 행이 없습니다';
  }
  let current = parents[0];
  comps.forEach(c => {
    if (parents.indexOf(c) !== -1) { current = c; return; }
    if (children.indexOf(c) === -1) return;
    const code = String(current['자재코드']).trim();
    c._link = code;
    current._link = code;
  });
  return '';
}

// 구매 행에 넣는 세트 열 값.
function setRowFields_(setKey, setName, setQty, comp) {
  return {
    [SET_KEY_COLUMN]: setKey,
    [SET_NAME_COLUMN]: setName,
    [SET_QTY_COLUMN]: setQty,
    [SET_KIND_COLUMN]: String(comp['구별'] || '').trim(),
    [SET_FLAGS_COLUMN]: formatSetFlags_(comp._f),
    [SET_LINK_COLUMN]: comp._link || ''
  };
}

// 자재코드 중 그 사이트 사용자재 시트에 없는 것. 캐시(10분)가 오래됐을 수 있어, 없으면 시트를 한 번 다시 읽는다.
const usedCodeSets_ = {};
function missingUsedMaterialCodes_(site, codes) {
  const load = fresh => {
    if (fresh) clearUsedMaterialCache_(site);
    usedCodeSets_[site] = { fresh, set: new Set(loadUsedMaterialRows_(site).map(r => normalizeMaterialCode_(r['자재코드']))) };
  };
  const find = () => codes.filter(c => !usedCodeSets_[site].set.has(normalizeMaterialCode_(c)));
  if (!usedCodeSets_[site]) load(false);
  let missing = find();
  if (missing.length && !usedCodeSets_[site].fresh) {
    load(true);
    missing = find();
  }
  return missing;
}

// 화면용 구성 자재 정보(구매 세트 담기).
function bundleComponentView_(c) {
  return { itemId: String(c['자재코드']).trim(), itemName: c['품명'] || '', spec: c['규격'] || '', perSet: Number(c['수량']),
    kind: String(c['구별'] || '').trim(), tag: setTagOf_(c._f) };
}

// ------------------------- 여러 행 한 번에 쓰기 (세트는 30행이 넘어 행마다 시트를 다시 읽으면 느리다) -------------------------

function appendRows_(sheet, objs) {
  if (!objs.length) return;
  const heads = headers_(sheet);
  const start = sheet.getLastRow() + 1;
  const lack = start + objs.length - 1 - sheet.getMaxRows();
  if (lack > 0) sheet.insertRowsAfter(sheet.getMaxRows(), lack);
  sheet.getRange(start, 1, objs.length, heads.length)
    .setValues(objs.map(o => heads.map(h => (o[h] !== undefined ? o[h] : ''))));
}

function writeRowCells_(sheet, heads, rowIndex, obj) {
  heads.forEach((h, i) => {
    if (obj[h] !== undefined) sheet.getRange(rowIndex, i + 1).setValue(obj[h]);
  });
}

// 여러 자재의 현재고를 한 번에 증감한다. list = [{ itemId, delta, item }]. 반환 { 자재코드: 바뀐 현재고 }. 락 안에서만 호출한다.
function applyStockDeltas_(site, list) {
  if (scriptLockDepth_ === 0) throw new Error('현재고는 스크립트 락 안에서만 변경할 수 있습니다.');
  const byCode = {};
  list.forEach(d => {
    if (isEnvSafetyCode_(d.itemId) || !d.delta) return;
    const code = String(d.itemId).trim();
    if (!byCode[code]) byCode[code] = { delta: 0, item: d.item };
    byCode[code].delta += d.delta;
  });
  const codes = Object.keys(byCode);
  const after = {};
  if (!codes.length) return after;
  const sheet = sheet_(stockSheetName_(site));
  const heads = headers_(sheet);
  const existing = {};
  readAll_(sheet).forEach(s => {
    const code = String(s['자재코드']).trim();
    if (!existing[code]) existing[code] = s;
  });
  const today = Utilities.formatDate(new Date(), 'Asia/Seoul', 'yyyy-MM-dd');
  const added = [];
  codes.forEach(code => {
    const d = byCode[code];
    const row = existing[code];
    after[code] = (row ? Number(row['현재고']) || 0 : 0) + d.delta;
    const payload = { '현재고': after[code], '최종업데이트': today, '자재명': d.item.ItemName || '', '규격': d.item.Spec || '' };
    if (row) writeRowCells_(sheet, heads, row._row, payload);
    else added.push(Object.assign({ '자재코드': code }, payload));
  });
  appendRows_(sheet, added);
  return after;
}

// Items 시트에 없는 자재를 한 번에 등록하고 신규여부에 '★신규'를 남긴다(이미 있는 자재는 그대로). list = [{ itemId, itemName, spec }]
function registerNewItemsIfMissing_(list) {
  const sheet = sheet_('Items');
  const have = new Set(readAll_(sheet).map(it => String(it.ItemID)));
  const added = [];
  list.forEach(p => {
    if (have.has(String(p.itemId))) return;
    have.add(String(p.itemId));
    added.push({ ItemID: p.itemId, ItemName: p.itemName, Spec: p.spec, Unit: '', Category: '', CreatedAt: new Date(), '신규여부': '★신규' });
  });
  if (!added.length) return;
  appendRows_(sheet, added);
  clearItemUnitCache_();
}

// ------------------------- 구매요청번호 복사 (구매코드 → 하위코드) -------------------------

// 구매요청번호가 붙은 구매코드 행의 번호를, 같은 세트 묶음에서 그 구매코드에 딸린 하위코드 행(번호 빈칸)에 넣을 목록.
function subCodeNumberCopies_(rows) {
  const numbers = {};
  rows.forEach(r => {
    if (setKeyOf_(r) && isLinkedPurchaseRow_(r) && !isCancelledRow_(r) && hasRealPurchaseReqNo_(r)) {
      numbers[setKeyOf_(r) + '|' + setLinkOf_(r)] = String(r['구매요청번호']).trim();
    }
  });
  const out = [];
  if (!Object.keys(numbers).length) return out;
  rows.forEach(r => {
    if (!setKeyOf_(r) || !isReceiveOnlyRow_(r) || isCancelledRow_(r) || isStockCoveredRow_(r)) return;
    if (String(r['구매요청번호'] || '').trim()) return;
    const no = numbers[setKeyOf_(r) + '|' + setLinkOf_(r)];
    if (no) out.push({ row: r, number: no });
  });
  return out;
}

// 번호 복사를 시트에 쓴다. ERP 등록 결과·번호 직접 입력 직후에 부른다.
function copySubCodePurchaseNos_(site) {
  const lock = scriptLock_();
  lock.waitLock(20000);
  try {
    const sheet = sheet_(poInSheetName_(site));
    const copies = subCodeNumberCopies_(readAll_(sheet));
    if (!copies.length) return 0;
    const col = headers_(sheet).indexOf('구매요청번호') + 1;
    copies.forEach(c => sheet.getRange(c.row._row, col).setValue(c.number));
    return copies.length;
  } finally {
    lock.releaseLock();
  }
}

// ERP 결과 기록 뒤처리용: 복사에 실패해도 결과 기록은 성공으로 둔다(다음 입고확인 조회 때 다시 복사됨).
function copySubCodePurchaseNosSafe_(site) {
  try {
    return copySubCodePurchaseNos_(site);
  } catch (err) {
    Logger.log('하위코드 구매요청번호 복사 실패 [' + site + ']: ' + (err && err.message || err));
    return 0;
  }
}

// 구매 행 전체 읽기. 시트에 구매요청번호를 직접 적은 경우에도 하위코드 행에 번호가 따라가도록 이때 맞춘다.
function readPoRowsSynced_(site) {
  const rows = readAll_(sheet_(poInSheetName_(site)));
  if (!subCodeNumberCopies_(rows).length) return rows;
  return copySubCodePurchaseNosSafe_(site) ? readAll_(sheet_(poInSheetName_(site))) : rows;
}

// ------------------------- 세트 묶음 행 찾기 -------------------------

function findSetRows_(rows, setKey) {
  const key = String(setKey || '').trim();
  const list = key ? rows.filter(r => setKeyOf_(r) === key && !isCancelledRow_(r)) : [];
  if (!list.length) throw new Error('세트 요청을 찾을 수 없습니다(이미 취소됐을 수 있습니다). 새로고침하세요.');
  return list;
}

// 구매코드 행 + 딸린 하위코드 행(취소 제외). 하위코드가 없는 행이면 그 행만.
function withLinkedRows_(rows, row) {
  if (!setKeyOf_(row) || !isLinkedPurchaseRow_(row)) return [row];
  return [row].concat(rows.filter(r => r._row !== row._row && setKeyOf_(r) === setKeyOf_(row) &&
    isReceiveOnlyRow_(r) && setLinkOf_(r) === setLinkOf_(row) && !isCancelledRow_(r)));
}

function setRowLabel_(r) {
  return (r['자재명'] || '') + '(' + r['자재코드'] + ')';
}

function assertNotSubCodeRow_(row, what) {
  if (!isReceiveOnlyRow_(row)) return;
  throw new Error('하위코드는 ERP가 구매코드(' + row[SET_LINK_COLUMN] + ')에 자동으로 붙이는 자재라 따로 ' + what +
    '할 수 없습니다. 구매코드 행이나 세트 묶음 버튼을 쓰세요.');
}

// ------------------------- 판정 -------------------------

// 판정을 바꿀 수 있는 행인지 검사한다(updateStockUsage_ / 세트 판정 공용).
function assertJudgeableRow_(row) {
  if (isSafetyStockRow_(row)) throw new Error('안전재고 건은 판정을 변경할 수 없습니다.');
  if (isStockRefillRow_(row)) throw new Error('재고보충 행은 판정하지 않습니다(이미 구매필요로 등록된 재고용 구매).');
  const info = computeInboundStatus_(row);
  if (info.status === '취소') throw new Error('취소된 요청은 판정을 변경할 수 없습니다.');
  if (STOCK_USAGE_LOCKED_STATUSES.indexOf(info.status) !== -1) {
    throw new Error('구매완료 이후에는 판정을 변경할 수 없습니다.');
  }
  if ((Number(row['누적출고수량']) || 0) > 0) throw new Error('이미 출고가 시작된 요청은 판정을 바꿀 수 없습니다.');
  const erpStatus = erpStatusOf_(row);
  if (ERP_LOCKED_STATUSES.indexOf(erpStatus) !== -1) {
    throw new Error('ERP 청구서 ' + erpStatus + ' 상태라 판정을 바꿀 수 없습니다.');
  }
  // 환경안전 취합: [안전용품구매]로 들어온 취합 건은 [환경안전 취합] 화면에서만 처리한다.
  // 이미 취합 확정(취합번호 있음)된 건도 취합 묶음이 어긋나지 않게 여기서 바꾸지 않는다.
  const collectNo = String(row[ENV_COLLECT_NO_COLUMN] || '').trim();
  if (collectNo || (isEnvCollectWaitingRow_(row) && purchaseRouteOf_(row) === SAFETY_SUPPLY_ZONE)) {
    throw new Error('환경안전 취합 건입니다. [환경안전 취합] 화면에서 확정·제외·취소하세요.' + (collectNo ? ' (' + collectNo + ')' : ''));
  }
}

/**
 * 여러 행에 같은 판정을 적용한다. 한 행이라도 안 되면 아무것도 바꾸지 않는다. 락 안에서 호출한다.
 *  - raw 'O' / 'X' / 'REFILL'. 요청자에게 나갈 것이 없는 행(출고 N·구매만)은 REFILL이면 구매필요(X)로 넣는다.
 *  - extras: 구매 행 없이 재고에서만 나가는 구성 자재(재고 검사용, 세트 판정 때만).
 */
function applyJudgement_(site, sheet, rows, raw, extras) {
  const single = rows.length === 1;
  rows.forEach(r => {
    try {
      assertJudgeableRow_(r);
    } catch (err) {
      if (single) throw err;
      throw new Error(setRowLabel_(r) + ': ' + err.message);
    }
  });
  if (raw === 'REFILL' && rows.every(isStockOnlyPurchaseRow_)) {
    throw new Error('직접출고 행은 구매 안 함/구매필요만 고를 수 있습니다.');
  }
  // 재고 부족이면 [출고만]/[출고+보충] 불가(재고를 채우는 구매 행의 O는 '구매 안 함'이라 재고와 무관).
  if (raw === 'O' || raw === 'REFILL') {
    const need = rows
      .filter(r => !isStockOnlyPurchaseRow_(r) && isStockManagedRow_(r))
      .map(r => ({ itemId: String(r['자재코드']).trim(), qty: Number(r['요청수량']) || 0, item: { ItemName: r['자재명'] } }))
      .concat((extras || []).filter(x => x.stockManaged && x.remaining > 0)
        .map(x => ({ itemId: x.itemId, qty: x.remaining, item: { ItemName: x.itemName } })));
    const short = stockShortages_(site, need);
    if (short.length) {
      if (single) throw new Error(`재고 부족 — 구매필요 (현재고 ${short[0].current}, 요청 ${short[0].need})`);
      throw new Error('재고 부족 — 구매필요: ' + short.map(s => `${s.name}(${s.itemId}) 현재고 ${s.current}, 필요 ${s.need}`).join(' / '));
    }
  }

  const equipment = raw === 'O' ? {} : readUsedEquipmentMap_(site).byCode;
  const heads = headers_(sheet);
  rows.forEach(row => {
    const stockUse = raw === 'O' ? 'O' : 'X';
    const refill = raw === 'REFILL' && !isStockOnlyPurchaseRow_(row);
    const u = { '재고사용(O,X)': stockUse, [REFILL_COLUMN]: refill ? 'Y' : '' };
    // 하이닉스 4단계: 사용설비가 환경안전용품·소모품인 자재를 구매(X)로 정하면 바로 구매대기가 아니라 취합대기로 보낸다
    // (환경안전은 모았다가 한 번에 구매). 출고만(O)으로 바꾸면 취합대기를 푼다. [출고+보충]도 구매가 걸리므로 같다.
    // 하위코드(입고 전용)는 우리가 구매하지 않으므로 취합하지 않는다.
    if (stockUse === 'X') {
      if (!isReceiveOnlyRow_(row) && !isEnvSafetyValue_(row['자재코드']) &&
        isEnvCollectEquipment_(equipment[normalizeMaterialCode_(row['자재코드'])] || '')) {
        u[ENV_COLLECT_STATE_COLUMN] = ENV_COLLECT_WAITING;
      }
    } else if (isEnvCollectWaitingRow_(row)) {
      u[ENV_COLLECT_STATE_COLUMN] = '';
    }
    if (stockUse === 'O') {
      u['구매요청번호'] = '재고사용';
    } else if (String(row['구매요청번호'] || '').trim() === '재고사용') {
      u['구매요청번호'] = '';
    }
    writeRowCells_(sheet, heads, row._row, u);
  });
}

// 세트 묶음 단위 판정. body: { site, pin, setKey, value: 'O' | 'X' | 'REFILL' }
function judgeSet_(body) {
  const lock = scriptLock_();
  lock.waitLock(30000);
  try {
    const site = assertSite_(body.site);
    assertManagerRole_(body.pin);
    const raw = String(body.value || '').trim().toUpperCase();
    if (raw !== 'O' && raw !== 'X' && raw !== 'REFILL') throw new Error('올바르지 않은 값입니다.');
    const sheet = sheet_(poInSheetName_(site));
    const all = readAll_(sheet);
    const rows = findSetRows_(all, body.setKey);
    const extras = raw === 'X' ? [] : setExtraLines_(site, rows, null, null);
    applyJudgement_(site, sheet, rows, raw, extras);
    // 다시 판정하면 이전 추가 구매(재고보충 행) 중 아직 구매 전인 것은 취소한다(개별 판정과 같음).
    let extraCancelled = 0;
    rows.forEach(r => {
      if (!isStockOnlyPurchaseRow_(r)) extraCancelled += cancelOpenStockRefillRows_(site, sheet, r, all).cancelled;
    });
    return { count: rows.length, extraCancelled };
  } finally {
    lock.releaseLock();
  }
}

// ------------------------- 취소 -------------------------

// 세트 묶음 단위 취소. 한 행이라도 취소할 수 없으면 아무것도 바꾸지 않는다. body: { site, pin, setKey }
function cancelSet_(body) {
  const lock = scriptLock_();
  lock.waitLock(30000);
  try {
    const site = assertSite_(body.site);
    const user = handleLogin_(body.pin);
    const sheet = sheet_(poInSheetName_(site));
    const rows = findSetRows_(readAll_(sheet), body.setKey);
    cancelPoRows_(sheet, rows, user);
    return { count: rows.length };
  } finally {
    lock.releaseLock();
  }
}

function cancelPoRows_(sheet, rows, user) {
  rows.forEach(r => {
    try {
      assertCancellableRow_(r, user);
    } catch (err) {
      throw rows.length === 1 ? err : new Error(setRowLabel_(r) + ': ' + err.message);
    }
  });
  const heads = headers_(sheet);
  rows.forEach(r => {
    const u = { '재고사용(O,X)': '취소' };
    if (!hasRealPurchaseReqNo_(r)) u['구매요청번호'] = '취소';
    writeRowCells_(sheet, heads, r._row, u);
  });
}

// ------------------------- 세트 출고 (입고확인 [세트 출고]) -------------------------

// 부족한 자재 목록. lines = [{ itemId, qty, item }], 같은 자재는 합쳐서 비교한다.
function stockShortages_(site, lines) {
  const stockMap = buildStockMap_(site);
  const need = {};
  const order = [];
  lines.forEach(l => {
    if (isEnvSafetyCode_(l.itemId)) return;
    const code = String(l.itemId).trim();
    if (!need[code]) {
      need[code] = { itemId: code, name: (l.item && l.item.ItemName) || '', unit: (l.item && l.item.Unit) || '', need: 0, current: stockMap[code] || 0 };
      order.push(code);
    }
    need[code].need += l.qty;
  });
  return order.map(c => need[c]).filter(n => n.need > n.current);
}

/**
 * 구매 행 없이 재고에서만 나가는 구성 자재(구매 N·입고 N·출고 Y, 예: PTFE TUBE)와 남은 출고 수량.
 * 필요 수량 = 세트수량 × 구성수량, 이미 나간 수량 = 출고 시트에서 같은 세트묶음키·자재코드 합계.
 * 직접출고 보충 세트는 이미 출고가 끝난 건이라 빈 목록.
 */
function setExtraLines_(site, rows, bundleMap, outRows) {
  const base = rows[0];
  if (rows.some(isReplenishRow_)) return [];
  const key = setKeyOf_(base);
  const comps = bundleComponentsOrThrow_(site, base[SET_NAME_COLUMN], bundleMap)
    .filter(c => !c._f.buy && !c._f.inbound && c._f.ship);
  if (!comps.length) return [];
  const shipped = {};
  (outRows || readAll_(sheet_(txSheetName_(site)))).forEach(r => {
    if (setKeyOf_(r) !== key) return;
    const code = normalizeMaterialCode_(r['자재코드']);
    shipped[code] = (shipped[code] || 0) + (Number(r['출고수량']) || 0);
  });
  const byCode = {};
  const lines = [];
  comps.forEach(c => {
    const code = normalizeMaterialCode_(c['자재코드']);
    const need = (Number(base[SET_QTY_COLUMN]) || 0) * Number(c['수량']);
    if (byCode[code]) { byCode[code].need += need; return; }
    byCode[code] = { itemId: String(c['자재코드']).trim(), itemName: c['품명'] || '', spec: c['규격'] || '',
      stockManaged: c._f.stock, need, shipped: shipped[code] || 0 };
    lines.push(byCode[code]);
  });
  lines.forEach(l => { l.remaining = Math.max(0, l.need - l.shipped); });
  return lines;
}

// 입고확인 화면용: 조회된 세트 묶음마다 재고에서만 나가는 자재를 붙인다. { 세트묶음키: { extras, error } }
function buildSetGroups_(site, allRows, visibleRows, stockMap) {
  const keys = visibleRows.map(setKeyOf_).filter((k, i, a) => k && a.indexOf(k) === i);
  const groups = {};
  if (!keys.length) return groups;
  let bundleMap = null;
  let outRows = null;
  keys.forEach(key => {
    const rows = allRows.filter(r => setKeyOf_(r) === key && !isCancelledRow_(r));
    groups[key] = { extras: [], error: '' };
    if (!rows.length || rows.some(isReplenishRow_)) return;
    try {
      if (!bundleMap) bundleMap = loadBundleComponentsMap_(site);
      if (!outRows) outRows = readAll_(sheet_(txSheetName_(site)));
      groups[key].extras = setExtraLines_(site, rows, bundleMap, outRows)
        .map(x => Object.assign(x, { stock: x.stockManaged ? stockMap[x.itemId] || 0 : null }));
    } catch (err) {
      groups[key].error = String(err && err.message || err);
    }
  });
  return groups;
}

/**
 * 세트 묶음 요청출고: 출고 Y인 구매 행의 남은 수량 전부 + 재고에서만 나가는 구성 자재를 한 번에 출고한다.
 * 아직 입고되지 않은 행이 있거나 재고가 하나라도 부족하면 아무것도 바꾸지 않는다. body: { site, pin, setKey, note }
 */
function shipSet_(body) {
  const lock = scriptLock_();
  lock.waitLock(30000);
  try {
    const site = assertSite_(body.site);
    const worker = assertManagerRole_(body.pin);
    const sheet = sheet_(poInSheetName_(site));
    const rows = findSetRows_(readAll_(sheet), body.setKey);
    if (rows.some(isReplenishRow_)) throw new Error(REPLENISH_NO_OUTBOUND_MESSAGE);

    const targets = [];
    const notReady = [];
    rows.filter(isShipManagedRow_).forEach(r => {
      const shipped = Number(r['누적출고수량']) || 0;
      const qty = (Number(r['요청수량']) || 0) - shipped;
      if (qty <= 0) return;
      assertRequestOutboundRow_(r);
      if (outboundLimitQty_(r) - shipped < qty) notReady.push(setRowLabel_(r));
      targets.push({ row: r, qty });
    });
    if (notReady.length) {
      throw new Error('아직 판정·입고가 끝나지 않은 자재가 있어 세트로 출고할 수 없습니다: ' + notReady.join(', '));
    }
    const extras = setExtraLines_(site, rows, null, null).filter(x => x.remaining > 0);
    if (!targets.length && !extras.length) throw new Error('이미 모두 출고된 세트입니다. 새로고침하세요.');

    const itemMap = {};
    readAll_(sheet_('Items')).forEach(it => { itemMap[String(it.ItemID).trim()] = it; });
    const itemOf = (code, name, spec) => itemMap[String(code).trim()] || { ItemID: code, ItemName: name || '', Spec: spec || '', Unit: '' };
    const lines = targets.map(t => ({
      itemId: String(t.row['자재코드']).trim(), qty: t.qty, row: t.row, stockManaged: isStockManagedRow_(t.row),
      item: itemOf(t.row['자재코드'], t.row['자재명'], t.row['규격'])
    })).concat(extras.map(x => ({
      itemId: x.itemId, qty: x.remaining, row: null, stockManaged: x.stockManaged, item: itemOf(x.itemId, x.itemName, x.spec)
    })));
    assertOutboundStock_(site, lines, rows[0][SET_NAME_COLUMN]);

    const note = String(body.note || '').trim();
    logTransactions_(site, lines.map(l => Object.assign(requestOutTx_(site, l.row || rows[0], l.qty, worker, note, l.item),
      l.row ? {} : { itemId: l.itemId, setKey: setKeyOf_(rows[0]) }, { noStock: !l.stockManaged })));
    applyStockDeltas_(site, lines.filter(l => l.stockManaged).map(l => ({ itemId: l.itemId, delta: -l.qty, item: l.item })));
    const heads = headers_(sheet);
    const today = Utilities.formatDate(new Date(), 'Asia/Seoul', 'yyyy-MM-dd');
    targets.forEach(t => writeRowCells_(sheet, heads, t.row._row, {
      '누적출고수량': Number(t.row['요청수량']) || 0, '출고여부': '출고완료', '최종출고일': today
    }));
    return { count: lines.length };
  } finally {
    lock.releaseLock();
  }
}

// ------------------------- 자재관리 메뉴 -------------------------

// "묶음자재 열 추가(7단계)": 묶음자재 5개 열 + 구매발주및입고·출고 시트의 세트 열. 여러 번 실행해도 안전하다.
function addBundleFlagColumnsFromMenu() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const lines = [];
  SITES.forEach(site => {
    const name = bundledMaterialsSheetName_(site);
    const sheet = ss.getSheetByName(name);
    if (!sheet) { lines.push(name + ': 시트 없음(setupSpreadsheet 실행 필요)'); return; }
    const have = sheet.getLastColumn() ? headers_(sheet).map(normalizeHeader_) : [];
    const add = BUNDLE_FLAG_HEADERS.filter(h => have.indexOf(normalizeHeader_(h)) === -1);
    ensureColumns_(sheet, add);
    lines.push(name + ': ' + (add.length ? add.join(', ') + ' 추가' : '이미 있음'));
    // sheet_()가 구매발주및입고·출고 시트의 세트 열을 맨 오른쪽에 붙인다.
    [poInSheetName_(site), txSheetName_(site)].forEach(n => { if (ss.getSheetByName(n)) sheet_(n); });
  });
  const msg = '묶음자재 열 추가\n\n' + lines.join('\n') +
    '\n\n구매발주및입고(세트 열 6개)·출고(세트묶음키, 재고제외) 시트의 열도 확인했습니다.';
  try { SpreadsheetApp.getUi().alert(msg); } catch (e) { Logger.log(msg); }
  return msg;
}

const BUNDLE_AUDIT_SHEET_NAME = '세트구성점검';

// 세트 구성 점검: 문제 목록 [[사이트, 시트 행, 세트명, 자재코드, 품명, 문제]]. 시트 값은 고치지 않는다.
function auditBundles_() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const out = [];
  clearUsedMaterialCache_();
  SITES.forEach(site => {
    if (!ss.getSheetByName(bundledMaterialsSheetName_(site)) || !ss.getSheetByName(usedMaterialsSheetName_(site))) return;
    const used = loadUsedMaterialRows_(site);
    const codes = new Set(used.map(r => normalizeMaterialCode_(r['자재코드'])));
    const setNames = new Set(used.filter(r => isSetItemName_(r['품명'])).map(r => normalizeSetName_(r['품명'])));
    const map = loadBundleComponentsMap_(site);
    Object.keys(map).forEach(key => {
      const comps = map[key];
      const add = (c, problem) => out.push([site, c._row, c['세트명'], c['자재코드'], c['품명'], problem]);
      if (!setNames.has(key)) add(comps[0], '사용자재에 세트 줄(품명 "*** 세트명")이 없음 — 검색되지 않음');
      comps.forEach(c => {
        const code = normalizeMaterialCode_(c['자재코드']);
        if (!code) add(c, '자재코드 빈칸');
        else if (!codes.has(code)) add(c, '사용자재에 없음');
        if (!(Number(c['수량']) > 0)) add(c, '수량이 0보다 큰 숫자가 아님');
        const bad = invalidBundleFlags_(c);
        if (bad.length) add(c, '플래그 값이 Y/N이 아님: ' + bad.join(', '));
        if (String(c['구별'] || '').trim() === BUNDLE_KIND_SUB && bundleFlag_(c['구매리스트']) === 'Y') {
          add(c, '하위코드인데 구매리스트가 Y(빈칸 포함) — ERP 자동분과 이중 구매 확인');
        }
      });
      const linkError = linkBundleComponents_(comps);
      if (linkError) add(comps[0], linkError);
    });
  });
  return out;
}

function auditBundlesFromMenu() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const rows = auditBundles_();
  const sheet = ss.getSheetByName(BUNDLE_AUDIT_SHEET_NAME) || ss.insertSheet(BUNDLE_AUDIT_SHEET_NAME);
  sheet.clear();
  const header = ['사이트', '묶음자재 행', '세트명', '자재코드', '품명',
    '문제 (' + Utilities.formatDate(new Date(), 'Asia/Seoul', 'yyyy-MM-dd HH:mm') + ')'];
  sheet.getRange(1, 1, 1, header.length).setValues([header]).setFontWeight('bold').setBackground('#f1f3f4');
  sheet.setFrozenRows(1);
  if (rows.length) sheet.getRange(2, 1, rows.length, header.length).setNumberFormat('@').setValues(rows);
  const max = 20;
  const msg = rows.length
    ? '세트 구성 점검: 확인할 것 ' + rows.length + '건 ("' + BUNDLE_AUDIT_SHEET_NAME + '" 시트에 전체 목록)\n\n' +
      rows.slice(0, max).map(r => r[0] + ' ' + r[1] + '행 ' + r[3] + ' ' + r[4] + ': ' + r[5]).join('\n') +
      (rows.length > max ? '\n외 ' + (rows.length - max) + '건' : '')
    : '세트 구성 점검: 이상 없음';
  try { SpreadsheetApp.getUi().alert(msg); } catch (e) { Logger.log(msg); }
  return msg;
}
