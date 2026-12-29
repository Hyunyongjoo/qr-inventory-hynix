// app.js — QR 자재 입출고 관리 PWA 메인 로직
(() => {
  'use strict';

  // 삼성용 앱(qr_inv_*)과 같은 도메인(github.io)에서 localStorage가 섞이지 않도록 qr_hx_ 접두어를 쓴다.
  const USER_KEY = 'qr_hx_user';
  const SITE_KEY = 'qr_hx_site';
  // 이 앱의 서비스워커 캐시 이름 접두어(sw.js CACHE_NAME과 맞출 것). 강제 초기화 때 이 캐시만 지운다.
  const CACHE_PREFIX = 'qr-hynix-shell-';
  // 임시 디버그 스위치: QR 파싱/조회 확인용 패널을 스캔 화면에 표시한다. 문제 해결 후 false로 바꾸세요.
  const DEBUG_QR = true;
  // SK하이닉스 사이트. 서버(Code.gs SITES/ZONES)와 같아야 한다.
  const SITES = ['이천', '청주', '용인'];
  // 하이닉스 라인. Code.gs ZONES와 같게. 이천·용인은 라인 구분이 없다(시트 라인 열은 빈칸).
  // 하이닉스 6단계: 청주만 구매 진입에 [M11] [M15] 버튼(= 일반 구매 + 라인)을 보여 주고, 그 요청 행의 라인 열에 저장한다.
  // 출고 화면은 라인 선택 없이 특이사항 라인 버튼(출고특이사항버튼 시트)으로 구분하고, 서버가 출고 시트 라인 열을 채운다.
  const ZONES = {
    '이천': [],
    '청주': ['M11', 'M15'],
    '용인': []
  };
  // 구매경로(서버 Code.gs ROUTE_*와 같은 값). 직접출고 = 요청 없이 출고 화면에서 출고할 때 자동으로 만든 구매 행
  // (5단계 전 '출고보충' — 서버가 직접출고로 바꿔 보낸다). 재고보충 = [구매필요] 판정 때 추가 구매 수량으로 만든 재고용 구매 행.
  const ROUTE_REPLENISH = '직접출고';
  const ROUTE_STOCK_REFILL = '재고보충';
  const ROUTE_CLEANING = '세정';
  const ROUTE_REPAIR = '수리';
  // 세트 하위코드(입고 전용 행). 서버 Set.gs ROUTE_SUB_CODE와 같게.
  const ROUTE_SUB_CODE = '하위코드';
  // 안전재고구매는 하이닉스에서 쓰지 않는다. 코드는 남겨 두고 버튼·필터만 끈다(true로 바꾸면 다시 보인다).
  const SAFETY_STOCK_ENABLED = false;
  // "건별 출고" 모드(출고 방식 선택 화면)를 쓰는 사이트. 삼성용에서는 기흥 전용이었다.
  // 여기에 없는 사이트는 출고 시 라인 선택 후 바로 라인별 출고 스캔으로 간다.
  // 하이닉스: 건별 출고 사이트 없음(해당 없음).
  const PER_CASE_OUT_SITES = [];
  // 구매 라인 선택 화면의 "안전재고구매" 버튼 값. 서버(Code.gs SAFETY_STOCK_ZONE)와 일치해야 한다.
  const SAFETY_STOCK_ZONE = '안전재고';
  // 구매 라인 선택 화면의 "안전용품구매" 버튼 값. 서버(Code.gs SAFETY_SUPPLY_ZONE)와 일치해야 한다.
  // 안전재고와 달리 라인담당자도 사용할 수 있고, 자재 목록은 사용설비에 "안전용품"이 포함된 자재로 한정된다.
  const SAFETY_SUPPLY_ZONE = '안전용품';
  // 환경안전 취합(서버 Code.gs ENV_COLLECT_*): [안전용품구매] 요청은 취합대기로 저장되고 [환경안전 취합] 화면에서 한 번에 확정한다.
  const ENV_COLLECT_WAITING = '취합대기';
  // [세정]/[수리] 항목 버튼 캐시(사이트별). 구매 메뉴에 들어갈 때 미리 받아 두고, 다음부터 즉시 보여 준 뒤 뒤에서 갱신한다.
  const QUICK_ITEMS_KEY_PREFIX = 'qr_hx_quick_items_';

  const state = {
    user: null,
    site: null,
    currentScanItem: null,
    scanType: 'IN',
    scanZone: null,
    html5QrCode: null,
    scanning: false,
    scanBusy: false,
    cart: [],
    currentView: null,
    hasOpenPo: false,
    currentPurchaseItem: null,
    // 구매 종류: 'general'(일반 구매) / '세정' / '수리' / 'safetySupply'(안전용품구매) / 'safetyStock'(꺼 둠)
    purchaseKind: 'general',
    quickItems: [],
    outSearchRows: [],
    // 출고 화면: 현재 탭('search' | 'qr'), 검색 목록 체크 선택(index), 특이사항 빠른 버튼
    outTab: 'search',
    outSelectedIdx: new Set(),
    outNoteButtons: [],
    purchaseCart: [],
    purchaseSearchRows: [],
    purchaseSelectedIdx: new Set(),
    currentReturnItem: null,
    returnCart: [],
    returnHtml5QrCode: null,
    returnScanning: false,
    returnScanBusy: false,
    orderOutNo: '',
    orderOutItems: [],
    orderOutHtml5QrCode: null,
    orderOutScanning: false,
    transferSupplySite: null,
    currentTransferItem: null,
    transferStockRows: [],
    transferSelectedIdx: new Set(),
    transferCart: [],
    transferHtml5QrCode: null,
    transferScanning: false,
    transferScanBusy: false,
    transferListData: { incoming: [], approvedOutgoing: [], returnable: [] },
    inboundRows: [],
    inboundSummaryRows: [],
    // 세트 묶음: 서버가 준 묶음별 정보({ 세트묶음키: { extras, error } }), 펼친 묶음, 처리 중인 묶음
    inboundSetGroups: {},
    inboundOpenSets: new Set(),
    inboundSetBusy: new Set(),
    inboundFilter: null,
    inboundLineOrderFilter: null,
    inboundPurchaseReqFilter: null,
    inboundZoneFilter: null,
    inboundViewMode: 'summary',
    inboundLoadedSite: null,
    downloadRows: { purchase: [], outbound: [], transaction: [] },
    downloadLoadedSite: null,
    ocrTarget: null,
    ocrStream: null,
    ocrLastCode: '',
    ocrWorker: null,
    ocrScanning: false,
    ocrScanTimer: null,
    ocrStartAt: 0,
    ocrCandidate: null,
    // 청구서 관리 화면. site: 조회 중인 사이트(서버가 권한으로 결정, 관리자는 선택 가능), pin: 그 화면을 연 사용자
    erp: { site: null, pin: null, appSite: null, siteList: null, data: null, tab: 'pending', selected: new Set(), typeCode: '', varsDraft: {}, busy: false, loadSeq: 0 },
    // 환경안전 취합 화면. selected/excluded: rowIndex, qty: { rowIndex: 수량 }, expanded: 자재코드(펼친 묶음)
    envCollect: { site: null, data: null, selected: new Set(), excluded: new Set(), qty: {}, expanded: new Set(), busy: false, loadSeq: 0 }
  };

  // popstate(뒤로가기) 처리 중 switchView가 다시 history.pushState를 호출해
  // 뒤로가기 한 번에 히스토리 항목이 새로 쌓이는 것을 막기 위한 플래그.
  let handlingPopState = false;

  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

  // 버튼 클릭 등에서 예외가 발생하면 화면이 아무 반응 없이 멈춘 것처럼 보인다.
  // 어떤 오류든 토스트로 바로 보이게 해서, 다음에 같은 문제가 생겨도 원인을 바로 알 수 있게 한다.
  window.addEventListener('error', (e) => {
    console.error('전역 오류:', e.error || e.message);
    try { toast('오류 발생: ' + (e.message || '알 수 없는 오류'), 'error'); } catch (_) {}
  });
  window.addEventListener('unhandledrejection', (e) => {
    const reason = e.reason;
    console.error('처리되지 않은 오류(Promise):', reason);
    try { toast('오류 발생: ' + ((reason && reason.message) || reason), 'error'); } catch (_) {}
  });

  // ------------------------- 초기화 -------------------------

  window.addEventListener('DOMContentLoaded', init);

  function init() {
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.register('sw.js').catch((e) => console.warn('SW 등록 실패', e));
    }

    // 화면(index.html)과 스크립트(app.js) 버전이 잠깐 어긋난 상태(예: 캐시 갱신 중 일부만
    // 새로 받아온 경우)에서 특정 화면의 요소를 찾지 못해 bindXxx() 하나가 실패하더라도,
    // 그 뒤에 이어지는 다른 화면 바인딩과 로그인 화면 진입까지는 막히지 않게 각각 감싸서 실행한다.
    [bindLogin, bindSite, bindNav, bindActions, bindLine, bindOutMode, bindOrderOut, bindHome, bindScan,
      bindPurchase, bindReturn, bindTransfer, bindErp, bindEnvCollect, bindItems, bindInboundCheck, bindHistory, bindDownload, bindLogout, bindHardRefresh,
      bindBackNavigation, bindPullToRefreshGuard, bindOcr
    ].forEach((bindFn) => {
      try {
        bindFn();
      } catch (err) {
        console.error(bindFn.name + ' 초기화 실패', err);
        try { toast(bindFn.name + ' 초기화 실패: ' + (err.message || err) + ' (캐시 초기화 후 다시 시도해 주세요)', 'error'); } catch (_) {}
      }
    });

    window.addEventListener('online', () => flushQueue(true));

    const saved = localStorage.getItem(USER_KEY);
    if (saved) {
      state.user = JSON.parse(saved);
      enterApp();
    } else {
      showLoginView();
    }
  }

  function toast(message, type = '') {
    const container = $('#toast-container');
    const el = document.createElement('div');
    el.className = 'toast' + (type ? ' toast-' + type : '');
    el.textContent = message;
    container.appendChild(el);
    setTimeout(() => el.remove(), 3200);
  }

  function debounce(fn, delay) {
    let t;
    return (...args) => {
      clearTimeout(t);
      t = setTimeout(() => fn(...args), delay);
    };
  }

  function formatDateTime(value) {
    const d = new Date(value);
    if (isNaN(d.getTime())) return String(value || '');
    return d.toLocaleString('ko-KR', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
  }

  // ------------------------- 로그인 -------------------------

  let pinBuffer = '';

  function bindLogin() {
    $$('.pin-key').forEach((btn) => {
      btn.addEventListener('click', () => {
        const key = btn.dataset.key;
        if (key === 'clear') {
          pinBuffer = '';
        } else if (key === 'back') {
          pinBuffer = pinBuffer.slice(0, -1);
        } else if (pinBuffer.length < 4) {
          pinBuffer += key;
        }
        renderPinDots();
        $('#login-error').classList.add('hidden');
        if (pinBuffer.length === 4) attemptLogin();
      });
    });
  }

  function renderPinDots() {
    $$('.pin-dot').forEach((dot, i) => dot.classList.toggle('filled', i < pinBuffer.length));
  }

  async function attemptLogin() {
    try {
      const user = await Api.post('verifyPin', { pin: pinBuffer });
      state.user = user;
      localStorage.setItem(USER_KEY, JSON.stringify(user));
      pinBuffer = '';
      renderPinDots();
      enterApp();
    } catch (err) {
      $('#login-error').textContent = err.message || '로그인 실패';
      $('#login-error').classList.remove('hidden');
      pinBuffer = '';
      renderPinDots();
    }
  }

  function bindLogout() {
    $('#logout-btn').addEventListener('click', () => {
      if (!confirm('로그아웃 하시겠습니까?')) return;
      localStorage.removeItem(USER_KEY);
      localStorage.removeItem(SITE_KEY);
      state.user = null;
      state.site = null;
      state.cart = [];
      state.currentView = null;
      stopScanning();
      closeOcrCamera();
      showLoginView();
    });
  }

  // 서비스워커/캐시가 예전 버전을 계속 서빙해서 화면이 이상하게 멈추는 경우를 위한 강제 초기화 버튼.
  // 로그인/사이트 정보(localStorage)는 남겨두고, 캐시된 앱 파일만 지운 뒤 새로고침한다.
  function bindHardRefresh() {
    $('#hard-refresh-btn').addEventListener('click', async () => {
      if (!confirm('앱 캐시를 초기화하고 새로고침할까요? (로그인 정보는 유지됩니다)')) return;
      try {
        if ('serviceWorker' in navigator) {
          // 같은 도메인의 삼성용 앱 서비스워커는 건드리지 않도록 이 앱 경로(scope)의 등록만 해제한다.
          const myScope = new URL('./', location.href).href;
          const regs = await navigator.serviceWorker.getRegistrations();
          await Promise.all(regs.filter((r) => r.scope === myScope).map((r) => r.unregister()));
        }
        if ('caches' in window) {
          const keys = await caches.keys();
          await Promise.all(keys.filter((k) => k.startsWith(CACHE_PREFIX)).map((k) => caches.delete(k)));
        }
      } catch (err) {
        console.error('캐시 초기화 실패', err);
      } finally {
        location.reload();
      }
    });
  }

  function showLoginView() {
    $('#app-header').classList.add('hidden');
    $('#bottom-nav').classList.add('hidden');
    $$('.view').forEach((v) => v.classList.add('hidden'));
    $('#view-login').classList.remove('hidden');
  }

  async function enterApp() {
    $('#app-header').classList.remove('hidden');
    $('#bottom-nav').classList.remove('hidden');
    $('#view-login').classList.add('hidden');
    $('#worker-name').textContent = state.user.name + (state.user.role ? ` (${state.user.role})` : '');
    applyRoleMenus_();

    const savedSite = localStorage.getItem(SITE_KEY);
    state.site = SITES.includes(savedSite) ? savedSite : null;

    if (state.site) {
      updateSiteBadge();
      // 저장된 사이트가 있어 곧장 "입출고" 화면으로 넘어가더라도, 뒤로가기 히스토리의
      // 맨 아래에는 항상 사이트 선택 화면이 깔려 있어야 한다(둘 다 switchView라 히스토리에
      // 순서대로 쌓이고, 같은 동기 코드 안에서 바로 다음 줄로 덮어써 화면 깜빡임은 없다).
      switchView('site');
      switchView('actions');
    } else {
      switchView('site');
    }
    updateOfflineBadge();
    flushQueue(false);
    refreshUserInfo();
  }

  // 로그인 정보는 기기에 저장돼 있어 Users 시트에서 Role/사이트를 바꿔도(예: 자재담당자 → 자재관리자)
  // 다시 로그인하기 전까지 반영되지 않는다. 앱을 열 때 뒤에서 한 번 다시 조회해 메뉴 표시만 갱신한다.
  // 실패(오프라인 등)하면 저장된 정보를 그대로 쓴다.
  async function refreshUserInfo() {
    if (!state.user || !state.user.pin) return;
    try {
      const user = await Api.post('verifyPin', { pin: state.user.pin });
      if (!state.user || String(user.pin) !== String(state.user.pin)) return;
      state.user = user;
      localStorage.setItem(USER_KEY, JSON.stringify(user));
      $('#worker-name').textContent = user.name + (user.role ? ` (${user.role})` : '');
      applyRoleMenus_();
    } catch (_) { /* 저장된 로그인 정보 유지 */ }
  }

  // 역할별 메뉴 표시(하이닉스 5단계). 라인담당자 등 자재담당자·관리자가 아닌 사용자는 요청만 한다:
  // 입고(QR·OCR 스캔 입고)·출고·반납·이관·환경안전 취합은 숨긴다(서버도 pin으로 역할을 다시 확인한다).
  // 구매 진입의 [세정]/[수리]는 renderLineButtons가 숨긴다.
  function applyRoleMenus_() {
    const manager = canManageInbound();
    ['#action-in-btn', '#action-out-btn', '#action-return-btn', '#action-transfer-btn', '#action-env-collect-btn']
      .forEach((sel) => { const el = $(sel); if (el) el.classList.toggle('hidden', !manager); });
    $('#action-erp-btn').classList.toggle('hidden', !canUseErp());
    // 자재 탭은 라인담당자에게 보기 전용([+ 신규 등록] 숨김).
    const newItemBtn = $('#new-item-btn');
    if (newItemBtn) newItemBtn.classList.toggle('hidden', !manager);
  }

  // ------------------------- 사이트 선택 -------------------------

  function bindSite() {
    // '.site-btn' 클래스는 라인별/건별 출고 선택 버튼 등 다른 화면에서도 스타일 목적으로
    // 재사용되므로, 사이트 선택 화면(#view-site) 안의 버튼으로만 범위를 한정해야 한다.
    // 문서 전체를 대상으로 하면 다른 화면의 버튼 클릭에도 selectSite(undefined)가 함께
    // 실행되어 state.site가 초기화되고 엉뚱한 화면으로 튕기는 문제가 있었다.
    $$('.site-btn', $('#view-site')).forEach((btn) => {
      btn.addEventListener('click', () => selectSite(btn.dataset.site));
    });
    $('#site-badge').addEventListener('click', () => switchView('site'));
  }

  function selectSite(site) {
    state.site = site;
    state.scanZone = null;
    localStorage.setItem(SITE_KEY, site);
    updateSiteBadge();
    switchView('actions');
  }

  function updateSiteBadge() {
    const badge = $('#site-badge');
    if (state.site) {
      badge.textContent = state.site;
      badge.classList.remove('hidden');
    } else {
      badge.classList.add('hidden');
    }
  }

  // ------------------------- 입고/출고 선택 -------------------------

  function bindActions() {
    $('#action-purchase-btn').addEventListener('click', () => startTransactionFlow('PURCHASE'));
    $('#action-in-btn').addEventListener('click', () => startTransactionFlow('IN'));
    $('#action-out-btn').addEventListener('click', () => startTransactionFlow('OUT'));
    $('#action-return-btn').addEventListener('click', () => startTransactionFlow('RETURN'));
    $('#action-transfer-btn').addEventListener('click', () => startTransactionFlow('TRANSFER'));
  }

  function startTransactionFlow(type) {
    // 숨긴 메뉴를 다른 경로로 열어도(예전 화면 캐시 등) 라인담당자는 입고·출고·반납·이관을 시작하지 않는다.
    if (type !== 'PURCHASE' && !canManageInbound()) {
      toast('입고·출고·반납은 자재담당자가 처리합니다. 구매(입고 요청)를 이용하세요.', 'error');
      return;
    }
    state.scanType = type;
    if (type === 'PURCHASE') {
      // 구매 종류 선택 화면(라인 선택 화면 자리): [일반 구매] [세정] [수리] [안전용품구매]
      state.scanZone = null;
      switchView('line');
      renderLineButtons();
      // [세정]/[수리] 항목을 미리 받아 둔다(버튼을 누르기 전에 캐시가 채워지도록, 실패해도 조용히 넘어간다).
      prefetchQuickItems(state.site);
    } else if (type === 'OUT') {
      // 하이닉스는 출고 라인 구분이 없어 바로 출고 화면으로 간다(라인 값은 빈칸).
      state.scanZone = '';
      goToScan();
    } else if (type === 'RETURN') {
      goToReturn();
    } else if (type === 'TRANSFER') {
      goToTransferMenu();
    } else {
      goToScan();
    }
  }

  // ------------------------- 구매/출고 Line 선택 -------------------------

  function bindLine() {
    $('#line-back-btn').addEventListener('click', () => switchView('actions'));
  }

  // 구매 종류 선택 화면(view-line을 그대로 쓴다). 라인 버튼 대신 구매 종류 버튼을 이 순서로 보여 준다:
  // [일반 구매] [세정] [수리] [안전용품구매] (+ 안전재고구매: SAFETY_STOCK_ENABLED일 때 관리자/자재담당자만)
  // 하이닉스 6단계: 라인이 있는 사이트(청주)는 [일반 구매] 자리에 라인 버튼을 보여 준다 → [M11] [M15] [세정] [수리] [안전용품구매].
  //   라인 버튼은 일반 구매(입고 요청)와 같은 화면·흐름이고 state.scanZone에 라인이 들어가 요청 행 라인 열에 저장된다.
  // 하이닉스 5단계: 라인담당자에게는 [일반 구매](또는 라인 버튼)와 [안전용품구매]만 보인다(세정·수리는 자재담당자·관리자).
  function renderLineButtons() {
    const siteZones = ZONES[state.site] || [];
    $('#line-view-title').textContent = siteZones.length ? '라인 또는 구매 종류를 선택하세요' : '구매 종류를 선택하세요';
    const grid = $('#line-grid');
    const kinds = siteZones.length
      ? siteZones.map((z) => ({ kind: 'general', label: z, zone: z }))
      : [{ kind: 'general', label: '일반 구매', zone: '' }];
    if (canManageInbound()) {
      kinds.push({ kind: ROUTE_CLEANING, label: '세정', zone: '' }, { kind: ROUTE_REPAIR, label: '수리', zone: '' });
    }
    kinds.push({ kind: 'safetySupply', label: '안전용품구매', zone: SAFETY_SUPPLY_ZONE, cls: ' site-btn-safety' });
    if (SAFETY_STOCK_ENABLED && canManageInbound()) {
      kinds.push({ kind: 'safetyStock', label: '안전재고구매', zone: SAFETY_STOCK_ZONE, cls: ' site-btn-safety' });
    }
    grid.innerHTML = kinds.map((k, i) =>
      `<button class="site-btn${k.cls || ''}" data-idx="${i}">${escapeHtml(k.label)}</button>`).join('');
    $$('.site-btn', grid).forEach((btn) => {
      btn.addEventListener('click', () => {
        const k = kinds[Number(btn.dataset.idx)];
        state.purchaseKind = k.kind;
        state.scanZone = k.zone;
        goToPurchase();
      });
    });
  }

  // ------------------------- 출고 방식 선택 (라인별 / 건별, PER_CASE_OUT_SITES 전용) -------------------------

  function bindOutMode() {
    $('#out-mode-back-btn').addEventListener('click', () => {
      switchView('line');
      if (state.currentView === 'line') renderLineButtons();
    });
    $('#out-mode-by-line-btn').addEventListener('click', () => goToScan());
    $('#out-mode-by-order-btn').addEventListener('click', () => goToOrderOut());
  }

  function goToOutMode() {
    switchView('out-mode');
    $('#out-mode-context-label').textContent = `${state.site} · ${state.scanZone} · 출고`;
  }

  function goToScan() {
    state.currentScanItem = null;
    state.cart = [];
    $('#scan-result-card').classList.add('hidden');
    $('#manual-code-input').value = '';
    clearScanError();
    clearLookupError();
    clearManualCodeMatches();
    hidePoInfo();
    if (DEBUG_QR) {
      $('#scan-debug-raw').textContent = '';
      $('#scan-debug-lookup').textContent = '';
      debugCheckItemsHealth();
    }
    switchView('scan');
    updateScanContext();
    renderCart();
  }

  function updateScanContext() {
    const label = $('#scan-context-label');
    label.textContent = state.scanType === 'OUT' ? `${state.site} · 출고` : `${state.site} · 입고`;
    // 출고 화면에만 자재 검색 목록(사용자재 기준, 세트 포함, 현재고 표시)을 보여 준다.
    const isOut = state.scanType === 'OUT';
    $('#out-tab-bar').classList.toggle('hidden', !isOut);
    $('#out-note-section').classList.toggle('hidden', !isOut);
    if (isOut) {
      $('#out-search-input').value = '';
      $('#out-spec-search-input').value = '';
      $('#out-search-results').innerHTML = '';
      $('#out-note-input').value = '';
      state.outSearchRows = [];
      state.outSelectedIdx = new Set();
      renderOutBulkUI();
      loadOutNoteButtons();
    }
    // 하이닉스는 검색 출고가 주력이라 출고 화면은 [자재 검색] 탭으로 연다. 입고는 QR 화면 그대로.
    setOutTab('search');
  }

  // ------------------------- 내비게이션 -------------------------

  function bindNav() {
    $$('.nav-btn').forEach((btn) => {
      btn.addEventListener('click', () => switchView(btn.dataset.view));
    });
  }

  // switchView가 실제로 화면을 바꿨으면 true, 사용자가 확인창에서 취소해 화면을 그대로
  // 유지했으면 false를 반환한다. 뒤로가기(popstate) 핸들러가 이 값을 보고 브라우저 히스토리를
  // 앱 화면과 다시 맞출지 판단한다.
  function switchView(name) {
    if (name !== 'site' && !state.site) name = 'site';

    if (state.currentView === 'scan' && name !== 'scan' && state.cart.length > 0) {
      if (!confirm(`담아둔 ${state.cart.length}건이 사라집니다. 이동하시겠습니까?`)) return false;
      state.cart = [];
      renderCart();
    }

    if (state.currentView === 'purchase' && name !== 'purchase' && state.purchaseCart.length > 0) {
      if (!confirm(`담아둔 ${state.purchaseCart.length}건이 사라집니다. 이동하시겠습니까?`)) return false;
      state.purchaseCart = [];
      renderPurchaseCart();
    }

    if (state.currentView === 'return' && name !== 'return' && state.returnCart.length > 0) {
      if (!confirm(`담아둔 ${state.returnCart.length}건이 사라집니다. 이동하시겠습니까?`)) return false;
      state.returnCart = [];
      renderReturnCart();
    }

    if (state.currentView === 'transfer-request' && name !== 'transfer-request' && state.transferCart.length > 0) {
      if (!confirm(`담아둔 ${state.transferCart.length}건이 사라집니다. 이동하시겠습니까?`)) return false;
      state.transferCart = [];
      renderTransferCart();
    }

    if (state.currentView === 'order-out' && name !== 'order-out' && state.orderOutItems.some((it) => it.checked)) {
      if (!confirm('확인한 출고 목록이 사라집니다. 이동하시겠습니까?')) return false;
      state.orderOutNo = '';
      state.orderOutItems = [];
      renderOrderOutSubmitUI();
    }

    $$('.view').forEach((v) => v.classList.add('hidden'));
    $('#view-' + name).classList.remove('hidden');
    $$('.nav-btn').forEach((b) => b.classList.toggle('active', b.dataset.view === name));

    if (name !== 'scan') stopScanning();
    if (name !== 'return') stopReturnScanning();
    if (name !== 'order-out') stopOrderOutScanning();
    if (name !== 'transfer-request') stopTransferScanning();
    if (state.ocrTarget && name !== state.ocrTarget) closeOcrCamera();
    if (name !== 'scan' && name !== 'return') hideOcrConfirm();

    if (name === 'home') loadStock();
    if (name === 'items') loadItems();
    if (name === 'history') loadHistory();
    if (name === 'inbound') enterInboundCheck();
    if (name === 'download') enterDownloadView();
    if (name === 'env-collect') enterEnvCollect();

    state.currentView = name;
    if (name === 'erp') enterErp();
    else hideErpFooter();

    // 뒤로가기(popstate)에 반응해 화면을 맞추는 중에는 다시 히스토리를 쌓지 않는다
    // (브라우저가 이미 그 방향으로 이동을 완료한 상태라 여기서 또 push하면 앞으로 가기가 꼬인다).
    if (!handlingPopState) pushViewHistory_(name);
    return true;
  }

  // 사이트 선택 화면이 뒤로가기 히스토리의 맨 아래(루트)다 — enterApp()이 항상 이 화면을
  // 먼저 쌓아두므로, 다른 모든 화면(입출고 탭 포함)에서는 뒤로가기를 누르면 앞서 있던 화면으로
  // 돌아가고, 이 화면에서 뒤로가기를 눌렀을 때만 더 돌아갈 곳이 없으므로 앱 종료를 확인한다.
  function isMainAppScreen_(name) {
    return name === 'site';
  }

  function pushViewHistory_(name) {
    history.pushState({ qrInvView: name }, '', location.href);
  }

  // 하드웨어/브라우저 뒤로가기 버튼(스와이프 포함) 처리.
  // - 메인 화면이면: 취소를 선택했을 때만 히스토리를 다시 쌓아 제자리로 되돌리고, 확인을
  //   선택하면 그대로 두어(브라우저는 이미 뒤로 이동을 마친 뒤) 실제로 앱을 벗어나게(=종료) 한다.
  // - 그 외 화면이면: 그 히스토리 항목에 저장해둔 화면 이름으로 switchView를 호출해 맞춘다.
  function handlePopState_(e) {
    // 로그인 전(switchView가 한 번도 호출되지 않아 아직 앱 화면 추적이 시작되지 않은 상태)에는
    // 관여하지 않고 기본 브라우저 동작에 맡긴다.
    if (!state.currentView) return;

    if (isMainAppScreen_(state.currentView)) {
      // 브라우저는 이미 뒤로 이동을 마친 뒤이므로, 취소를 선택했을 때만 히스토리를 다시
      // 쌓아 제자리로 되돌린다. 확인을 선택하면 그대로 두어 실제로 앱을 벗어나게(=종료) 한다.
      if (!confirm('앱을 종료하시겠습니까?')) {
        pushViewHistory_(state.currentView);
      }
      return;
    }

    const targetView = (e.state && e.state.qrInvView) || 'actions';
    handlingPopState = true;
    const navigated = switchView(targetView);
    handlingPopState = false;

    // 사용자가 확인창에서 취소해 화면을 바꾸지 않았다면, 브라우저 히스토리만 뒤로 간 상태이므로
    // 원래 화면을 다시 쌓아 앱 화면과 히스토리 위치를 맞춘다.
    if (!navigated) pushViewHistory_(state.currentView);
  }

  function bindBackNavigation() {
    window.addEventListener('popstate', handlePopState_);
  }

  // 삼성 인터넷 등 overscroll-behavior CSS만으로는 잡아당김 새로고침(pull-to-refresh)이 완전히
  // 막히지 않는 브라우저를 위한 보강 처리. 실제 스크롤 영역(#view-container)이 이미 맨 위에
  // 있는 상태에서 더 아래로 당기는 제스처만 막고, 리스트를 정상적으로 스크롤하는 중에는
  // 관여하지 않는다(그렇지 않으면 리스트 스크롤 자체가 막혀버린다).
  let ptrGuardStartY = 0;

  function bindPullToRefreshGuard() {
    document.addEventListener('touchstart', (e) => {
      if (e.touches.length !== 1) return;
      ptrGuardStartY = e.touches[0].clientY;
    }, { passive: true });

    document.addEventListener('touchmove', (e) => {
      if (e.touches.length !== 1) return;
      const scrollEl = document.getElementById('view-container');
      if (!scrollEl) return;
      const deltaY = e.touches[0].clientY - ptrGuardStartY;
      if (deltaY <= 0) return; // 아래로 당기는(=위로 스크롤하려는) 제스처가 아니면 무시
      if (scrollEl.scrollTop <= 0) {
        e.preventDefault();
      }
    }, { passive: false });
  }

  function escapeHtml(str) {
    return String(str || '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  // API 호출 실패 시 오류 메시지와 "재시도" 버튼을 함께 표시한다.
  // retryFn은 실패했던 요청과 동일한 함수를 다시 실행해 그 자리에서 재조회한다.
  function renderApiError_(el, err, retryFn) {
    el.innerHTML = `
      <div class="empty-state api-error-state">
        <p>오류: ${escapeHtml(err.message)}</p>
        <button type="button" class="btn btn-secondary btn-small api-retry-btn">재시도</button>
      </div>
    `;
    $('.api-retry-btn', el).addEventListener('click', retryFn);
  }

  // ------------------------- 홈 / 재고 현황 -------------------------

  function bindHome() {
    $('#home-search').addEventListener('input', debounce(loadStock, 300));
  }

  async function loadStock() {
    if (!state.site) return;
    const listEl = $('#home-stock-list');
    listEl.innerHTML = `<div class="empty-state">불러오는 중...</div>`;
    try {
      const rows = await Api.get('stock', {
        site: state.site,
        q: $('#home-search').value
      });
      if (!rows.length) {
        listEl.innerHTML = `<div class="empty-state">재고 데이터가 없습니다.</div>`;
        return;
      }
      listEl.innerHTML = rows.map((r) => `
        <div class="stock-row">
          <div class="row-main">
            <span class="primary">${escapeHtml(r.ItemName)}</span>
            <span class="secondary">${escapeHtml(r.ItemID)}${r.Spec ? ' · ' + escapeHtml(r.Spec) : ''}</span>
          </div>
          <div class="row-qty">${r.Quantity.toLocaleString()} <span class="secondary">${escapeHtml(r.Unit)}</span></div>
        </div>
      `).join('');
    } catch (err) {
      renderApiError_(listEl, err, loadStock);
    }
  }

  // ------------------------- QR 스캔 -------------------------

  function bindScan() {
    $('#scan-toggle-btn').addEventListener('click', toggleScanning);
    $('#manual-lookup-btn').addEventListener('click', doManualCodeLookup);
    $('#manual-code-input').addEventListener('keydown', (e) => {
      if (e.key === 'Enter') doManualCodeLookup();
    });
    $('#scan-add-btn').addEventListener('click', addToCart);
    $('#scan-cancel-btn').addEventListener('click', cancelScan);
    $('#cart-clear-btn').addEventListener('click', () => {
      if (!state.cart.length) return;
      if (!confirm('담아둔 목록을 모두 삭제할까요?')) return;
      state.cart = [];
      renderCart();
    });
    $('#cart-submit-btn').addEventListener('click', submitCart);
    $('#out-search-input').addEventListener('input', debounce(searchOutMaterials, 300));
    $('#out-spec-search-input').addEventListener('input', debounce(searchOutMaterials, 300));
    $('#out-select-all').addEventListener('change', (e) => toggleOutSelectAll(e.target.checked));
    $('#out-bulk-add-btn').addEventListener('click', openOutBulkQuantityModal);
    $$('.out-tab').forEach((b) => b.addEventListener('click', () => setOutTab(b.dataset.tab)));
    $('#scan-back-btn').addEventListener('click', () => {
      let target = 'actions';
      if (state.scanType === 'OUT' && PER_CASE_OUT_SITES.includes(state.site)) target = 'out-mode';
      switchView(target);
      // switchView는 사용자가 확인 취소 시 뷰를 바꾸지 않으므로, 실제로 이동했을 때만 Line 버튼을 다시 그림
      if (target === 'line' && state.currentView === 'line') {
        renderLineButtons();
      }
      if (target === 'out-mode' && state.currentView === 'out-mode') {
        goToOutMode();
      }
    });
  }

  function toggleScanning() {
    if (state.scanning) {
      stopScanning();
    } else {
      startScanning();
    }
  }

  function showScanError(message) {
    const el = $('#scan-error-text');
    el.textContent = message;
    el.classList.remove('hidden');
  }

  function clearScanError() {
    const el = $('#scan-error-text');
    el.textContent = '';
    el.classList.add('hidden');
  }

  function startScanning() {
    // OCR 스캔과 같은 박스를 공유하므로, QR 스캔을 켜기 전에 OCR 스캔이 켜져 있으면 먼저 끈다.
    if (state.ocrScanning && state.ocrTarget === 'scan') closeOcrCamera();
    clearScanError();

    if (typeof Html5Qrcode === 'undefined') {
      showScanError('QR 스캐너 라이브러리를 불러오지 못했습니다. 앱을 새로고침해 주세요.');
      toast('QR 스캐너 라이브러리를 불러오지 못했습니다.', 'error');
      return;
    }

    const isSecureContext = window.isSecureContext || ['localhost', '127.0.0.1'].includes(location.hostname);
    if (!isSecureContext || !navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      showScanError('카메라를 사용하려면 HTTPS 주소로 접속해야 합니다. 자재코드를 직접 입력해 주세요.');
      toast('보안 연결(HTTPS)이 아니어서 카메라를 사용할 수 없습니다.', 'error');
      return;
    }

    // 카메라 스트림이 붙기 전에 컨테이너를 먼저 표시해야 html5-qrcode가 올바른 크기를 측정합니다.
    $('#qr-reader').classList.remove('hidden');

    state.html5QrCode = new Html5Qrcode('qr-reader');
    state.html5QrCode
      .start(
        { facingMode: 'environment' },
        {
          fps: 10,
          qrbox: (viewfinderWidth, viewfinderHeight) => {
            const edge = Math.floor(Math.min(viewfinderWidth, viewfinderHeight) * 0.7);
            const size = Math.max(150, Math.min(edge, 300));
            return { width: size, height: size };
          }
        },
        (decodedText) => {
          // 카메라는 계속 켜둔 채 연속으로 스캔한다. 이미 조회 중이거나 결과 카드가
          // 떠 있는 동안(같은 QR이 화면에 계속 잡히는 경우 등)에는 새 스캔을 무시한다.
          if (state.scanBusy || state.currentScanItem) return;
          handleScannedCode(decodedText);
        },
        () => {} // 프레임마다 실패하는 것은 정상 (인식 전까지)
      )
      .then(() => {
        state.scanning = true;
        $('#scan-toggle-btn').textContent = '스캔 중지';
      })
      .catch((err) => {
        $('#qr-reader').classList.add('hidden');
        state.scanning = false;
        $('#scan-toggle-btn').textContent = 'QR 스캔 시작';
        const message = String((err && err.message) || err || '');
        let friendly = '카메라를 시작할 수 없습니다.';
        if (/NotAllowedError|Permission/i.test(message)) {
          friendly = '카메라 권한이 거부되었습니다. 브라우저 설정에서 카메라 접근을 허용해 주세요.';
        } else if (/NotFoundError|no camera/i.test(message)) {
          friendly = '사용 가능한 카메라를 찾을 수 없습니다.';
        } else if (/NotReadableError/i.test(message)) {
          friendly = '카메라가 다른 앱에서 사용 중입니다. 다른 앱을 종료한 후 다시 시도해 주세요.';
        }
        showScanError(friendly + ' 자재코드를 직접 입력해도 됩니다.');
        toast(friendly, 'error');
      });
  }

  function stopScanning() {
    if (state.html5QrCode && state.scanning) {
      state.html5QrCode.stop().then(() => state.html5QrCode.clear()).catch(() => {});
    }
    state.scanning = false;
    $('#qr-reader').classList.add('hidden');
    $('#scan-toggle-btn').textContent = 'QR 스캔 시작';
  }

  function showLookupError(message) {
    const el = $('#scan-lookup-error');
    el.textContent = message;
    el.classList.remove('hidden');
  }

  function clearLookupError() {
    const el = $('#scan-lookup-error');
    el.textContent = '';
    el.classList.add('hidden');
  }

  // 자재코드 직접 입력(수동 조회) 전용 부분 일치 검색. QR 스캔 경로(handleScannedCode)는
  // 정확 일치 그대로 두고, "조회" 버튼/Enter로 들어온 입력만 앞자리 부분 일치로 찾는다.
  //  - 0건  → "등록되지 않은 자재" 표시
  //  - 1건  → 그 자재코드로 바로 자재 정보 조회(handleScannedCode)
  //  - 2건+ → 목록으로 표시, 항목을 고르면 그 자재코드로 조회
  async function doManualCodeLookup() {
    const code = $('#manual-code-input').value.trim();
    if (!code) return;
    if (state.scanBusy) return;
    clearLookupError();
    clearManualCodeMatches();
    state.scanBusy = true;
    let matches;
    try {
      matches = await Api.get('searchItemCodes', { code });
    } catch (err) {
      state.scanBusy = false;
      const msg = err.message || '조회 중 오류가 발생했습니다.';
      showLookupError(msg);
      toast(msg, 'error');
      debugSetLookup('부분검색 실패: ' + msg);
      return;
    }
    state.scanBusy = false;

    if (!matches.length) {
      showLookupError('등록되지 않은 자재입니다.');
      debugSetLookup('부분검색 결과 없음: ' + code);
      return;
    }
    if (matches.length === 1) {
      handleScannedCode(matches[0].ItemID);
      return;
    }
    renderManualCodeMatches(matches);
    debugSetLookup(`부분검색 결과 ${matches.length}건 — 자재를 선택하세요`);
  }

  function renderManualCodeMatches(items) {
    const el = $('#manual-code-matches');
    if (!el) return;
    if (!items || !items.length) {
      el.innerHTML = '';
      return;
    }
    el.innerHTML = items.map((it, i) => `
      <div class="item-row manual-code-match" data-idx="${i}">
        <div class="row-main">
          <span class="primary">${escapeHtml(it.ItemName)}</span>
          <span class="secondary">${escapeHtml(it.ItemID)}${it.Spec ? ' · ' + escapeHtml(it.Spec) : ''}</span>
        </div>
      </div>
    `).join('');
    $$('.manual-code-match', el).forEach((row, i) => {
      row.addEventListener('click', () => {
        clearManualCodeMatches();
        $('#manual-code-input').value = items[i].ItemID;
        handleScannedCode(items[i].ItemID);
      });
    });
  }

  function clearManualCodeMatches() {
    const el = $('#manual-code-matches');
    if (el) el.innerHTML = '';
  }

  // ------------------------- 디버그 패널 (임시) -------------------------

  function debugPanelShow() {
    if (!DEBUG_QR) return;
    $('#scan-debug-panel').classList.remove('hidden');
  }

  function debugSetRaw(raw, parsed) {
    if (!DEBUG_QR) return;
    debugPanelShow();
    $('#scan-debug-raw').textContent = `스캔 원본: ${raw}  →  파싱된 코드: ${parsed}`;
  }

  function debugSetLookup(text) {
    if (!DEBUG_QR) return;
    debugPanelShow();
    $('#scan-debug-lookup').textContent = text;
  }

  async function debugCheckItemsHealth() {
    if (!DEBUG_QR) return;
    debugPanelShow();
    $('#scan-debug-health').textContent = 'Items 시트 확인 중...';
    try {
      const ping = await Api.get('ping');
      if (ping.itemsSheetOk && ping.itemCount > 0) {
        $('#scan-debug-health').textContent = `Items 시트 정상 (${ping.itemCount}건 등록됨)`;
      } else {
        $('#scan-debug-health').textContent = `⚠ Items 시트 문제: ${ping.itemsError || '등록된 자재 없음 (' + ping.itemCount + '건)'}`;
      }
    } catch (err) {
      $('#scan-debug-health').textContent = '⚠ ping 조회 실패: ' + (err.message || err);
    }
  }

  async function handleScannedCode(rawCode) {
    clearLookupError();
    clearManualCodeMatches();
    const code = String(rawCode || '').trim();
    debugSetRaw(rawCode, code || '(빈 값)');
    if (DEBUG_QR) toast(`스캔된 코드: ${code || '(빈 값)'}`, '');

    if (!code) {
      showLookupError('QR 코드에서 자재코드를 읽을 수 없습니다.');
      debugSetLookup('조회 안 함 (파싱된 코드가 없음)');
      return;
    }

    state.scanBusy = true;
    try {
      if (state.scanType === 'IN') {
        // 입고 화면 전용 경량 조회: 재고 시트는 읽지 않고, 자재 정보 + 미완료 발주만 한 번에 받아온다.
        debugSetLookup('자재 + 발주 이력 조회 중...');
        const result = await Api.get('scanLookup', { site: state.site, code });
        const hasOpenPo = !!(result.openPos && result.openPos.length);
        if (!hasOpenPo) {
          // 발주 이력이 없는 자재는 카드를 띄우지 않고 토스트만 표시한 뒤, 곧바로 다음 스캔을 받는다
          // (currentScanItem을 채우지 않아야 스캔 콜백의 가드에 걸리지 않고 연속 스캔이 이어진다).
          debugSetLookup(`조회 성공: ${result.item.ItemName} (${result.item.ItemID}), 발주 이력 없음`);
          toast(`${result.item.ItemName}: 발주 이력이 없습니다. 입고할 수 없습니다.`, 'error');
          $('#manual-code-input').value = '';
          return;
        }
        state.currentScanItem = result.item;
        renderScanResultIn(result.item, result.openPos);
        debugSetLookup(`조회 성공: ${result.item.ItemName} (${result.item.ItemID}), 미완료 발주 ${result.openPos.length}건`);
        if (DEBUG_QR) toast(`조회 결과: ${result.item.ItemName} · 발주 ${result.openPos.length}건`, 'success');
      } else {
        // 출고 화면 전용 경량 조회: 로그인한 사이트의 재고만 1번 읽어온다 (이천/청주/용인 전체를 읽는
        // itemByCode 대신 사용해, 스캔할 때마다 시트 3개를 읽던 것을 1개로 줄여 속도를 개선한다).
        debugSetLookup('자재 + 현재 사이트 재고 조회 중...');
        const result = await Api.get('scanLookupOut', { site: state.site, code });
        const availableQty = Number(result.quantity) || 0;
        // 자재코드 '환경안전용품'(result.stockExempt)은 재고 관리 제외 품목이라 재고 0이어도 출고한다.
        if (availableQty <= 0 && !result.stockExempt) {
          // 재고가 없는 자재는 카드를 띄우지 않고 토스트만 표시한 뒤, 곧바로 다음 스캔을 받는다
          // (마이너스 재고 출고를 애초에 막고, currentScanItem을 채우지 않아 연속 스캔이 이어진다).
          debugSetLookup(`조회 성공: ${result.item.ItemName} (${result.item.ItemID}), 재고 없음`);
          toast(`${result.item.ItemName}: 재고가 없습니다.`, 'error');
          $('#manual-code-input').value = '';
          return;
        }
        state.currentScanItem = Object.assign({}, result.item, {
          _stock: availableQty, _stockExempt: !!result.stockExempt, _requestRows: result.requestRows || []
        });
        renderScanResultOut(result.item, availableQty);
        debugSetLookup(`조회 성공: ${result.item.ItemName} (${result.item.ItemID}), 현재고 ${availableQty}`);
        if (DEBUG_QR) toast(`조회 결과: ${result.item.ItemName} (${result.item.ItemID}) 발견`, 'success');
      }
      $('#manual-code-input').value = '';
    } catch (err) {
      const message = err.message || '조회 중 알 수 없는 오류가 발생했습니다.';
      showLookupError(message);
      toast(message, 'error');
      debugSetLookup('조회 실패: ' + message);
    } finally {
      state.scanBusy = false;
    }
  }

  // 입고 화면: 자재코드/품명/규격만 보여주고, 재고 현황과 메모 입력은 표시하지 않는다.
  // 발주 이력이 없는 경우는 handleScannedCode에서 이 함수를 호출하기 전에 걸러지므로,
  // 여기서는 항상 미완료 발주가 있는 경우만 그린다.
  function renderScanResultIn(item, openPos) {
    $('#scan-result-card').classList.remove('hidden');
    $('#scan-item-title').classList.add('hidden');
    $('#scan-item-info-in').classList.remove('hidden');
    $('#in-item-code').textContent = item.ItemID;
    $('#in-item-name').textContent = item.ItemName;
    $('#in-item-spec').textContent = item.Spec || '-';
    $('#in-item-stock-row').classList.add('hidden');

    $('#scan-quantity').value = '';
    $('#scan-quantity').disabled = false;
    $('#scan-add-btn').disabled = false;
    state.hasOpenPo = true;

    renderOpenPos(openPos);
  }

  // 출고 화면: 자재코드/품명/규격 + 현재 로그인한 사이트의 재고만 보여준다
  // (구매발주 매칭은 입고 전용이라 표시하지 않음. 다른 사이트 재고는 조회하지 않는다).
  // 자재코드 '환경안전용품'(띄어쓰기·대소문자 무시) = 재고 관리 제외 품목. 서버 isEnvSafetyCode_(Erp.gs)와 같은 기준.
  function isEnvSafetyCode_(code) {
    return String(code == null ? '' : code).normalize('NFC').replace(/\s+/g, '').toUpperCase() === '환경안전용품';
  }

  function renderScanResultOut(item, quantity) {
    $('#scan-result-card').classList.remove('hidden');
    $('#scan-item-title').classList.add('hidden');
    $('#scan-item-info-in').classList.remove('hidden');
    $('#in-item-code').textContent = item.isSet ? '세트' : item.ItemID;
    $('#in-item-name').textContent = item.ItemName;
    $('#in-item-spec').textContent = item.isSet
      ? (item.components || []).map((c) => `${c.itemName || c.itemId} ×${c.perSet}`).join(', ')
      : (item.Spec || '-');
    $('#in-item-stock-row').classList.remove('hidden');
    $('#in-item-stock').textContent = item.isSet
      ? (item.maxSets == null ? '재고 관리 제외' : `최대 ${Number(item.maxSets).toLocaleString()}세트 출고 가능`)
      : isEnvSafetyCode_(item.ItemID)
        ? '재고 관리 제외(환경안전용품)'
        : `${Number(quantity).toLocaleString()}${item.Unit ? ' ' + item.Unit : ''}`;

    $('#scan-quantity').value = '';
    $('#scan-quantity').disabled = false;
    $('#scan-add-btn').disabled = false;
    state.hasOpenPo = true;

    hidePoInfo();
  }

  // ------------------------- 구매발주 FIFO 매칭 표시 (입고 전용) -------------------------

  function poStatusClass(status) {
    return status === '입고완료' ? 'po-status-done' : status === '부분입고' ? 'po-status-partial' : 'po-status-none';
  }

  // 필요일자에서 "N월 발주" 형태의 짧은 라벨을 만든다 (입고 완료 후 요약 토스트용). 날짜가 없으면 그냥 "발주".
  function formatPoLabel(entry) {
    if (entry.dueDate) {
      const d = new Date(entry.dueDate);
      if (!isNaN(d.getTime())) return `${d.getMonth() + 1}월 발주`;
    }
    return '발주';
  }

  // 필요일자를 YYYY-MM-DD로 표시한다 (스캔 직후 발주 현황 목록용).
  function formatPoDate(dueDate) {
    if (!dueDate) return '날짜 없음';
    const d = new Date(dueDate);
    if (isNaN(d.getTime())) return String(dueDate);
    const pad = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  }

  function hidePoInfo() {
    $('#scan-po-header').classList.add('hidden');
    $('#scan-po-list').classList.add('hidden');
    $('#scan-po-none').classList.add('hidden');
  }

  // list는 필요일자 오름차순(오래된 발주 먼저) 배열. 첫 번째 항목이 FIFO상 다음 입고 대상이라 강조 표시한다.
  function renderOpenPos(list) {
    if (!list || !list.length) {
      $('#scan-po-header').classList.add('hidden');
      $('#scan-po-list').classList.add('hidden');
      $('#scan-po-none').textContent = '발주 이력이 없습니다. 입고할 수 없습니다.';
      $('#scan-po-none').classList.remove('hidden');
      return;
    }

    $('#scan-po-none').classList.add('hidden');
    $('#scan-po-header').classList.remove('hidden');
    $('#scan-po-list').innerHTML = list.map((po, i) => `
      <div class="po-row${i === 0 ? ' po-row-current' : ''}">
        <div class="po-row-main">
          <span class="po-row-title">${formatPoDate(po.dueDate)}${i === 0 ? '<span class="po-row-current-badge">현재 입고 대상</span>' : ''}</span>
          <span class="po-row-detail">요청 ${Number(po.requestedQty).toLocaleString()}개 / 입고 ${Number(po.cumulativeQty).toLocaleString()}개 / 잔여 ${Number(po.remainingQty).toLocaleString()}개</span>
        </div>
        <span class="po-status-tag ${poStatusClass(po.status)}">${escapeHtml(po.status)}</span>
      </div>
    `).join('');
    $('#scan-po-list').classList.remove('hidden');
  }

  // ------------------------- 스캔 장바구니 -------------------------

  function addToCart() {
    if (!state.currentScanItem) return;
    if (!state.site) { toast('사이트를 선택하세요.', 'error'); return; }
    if (state.scanType === 'IN' && !state.hasOpenPo) {
      toast('발주 이력이 없어 입고할 수 없습니다.', 'error');
      return;
    }
    const quantity = Number($('#scan-quantity').value);

    if (!quantity || quantity <= 0) {
      toast('올바른 수량을 입력하세요.', 'error');
      return;
    }
    const item = state.currentScanItem;
    const entry = {
      uid: 'c' + Date.now() + Math.floor(Math.random() * 1000),
      itemId: item.isSet ? '' : item.ItemID,
      itemName: item.ItemName,
      spec: item.Spec,
      unit: item.Unit,
      quantity,
      zone: '',
      isSet: !!item.isSet,
      setName: item.isSet ? item.setName : '',
      components: item.components || [],
      stock: item._stock,
      requestRows: item._requestRows || [],
      stockExempt: !!item._stockExempt
    };
    // 출고: 담은 목록 전체(같은 자재 여러 줄, 세트 구성 자재 포함)의 합계가 현재고를 넘으면 담지 않는다
    // (서버 stockOut_도 다시 검증한다).
    if (state.scanType === 'OUT') {
      const check = outCartCheck_(state.cart.concat([entry]));
      if (check.messages.length) {
        toast(check.messages.join(' / '), 'error');
        return;
      }
    }
    state.cart.push(entry);
    renderCart();
    toast(`${item.ItemName} 담았습니다.`, 'success');
    resetScanCard();
  }

  // 출고 담은 목록 검사: 자재별(세트는 구성 자재로 풀어 같은 자재 낱개와 합침) 필요 수량 합계가 현재고를 넘는지.
  // 반환 { overKeys: Set(자재키), messages: [문구], byKey: Map }. 재고 관리 제외 품목은 검사하지 않는다.
  function outItemKey_(code) {
    return String(code == null ? '' : code).replace(/\s+/g, '').toUpperCase();
  }

  function outCartNeeds_(entries) {
    const need = new Map();
    const add = (code, name, qty, stock, exempt, uid) => {
      if (exempt || stock == null) return;
      const key = outItemKey_(code);
      const cur = need.get(key) || { code, name, qty: 0, stock: Number(stock) || 0, uids: new Set() };
      cur.qty += qty;
      cur.uids.add(uid);
      need.set(key, cur);
    };
    entries.forEach((c) => {
      if (c.isSet) {
        (c.components || []).forEach((comp) => add(comp.itemId, comp.itemName, comp.perSet * c.quantity, comp.stock, comp.stockExempt, c.uid));
      } else {
        add(c.itemId, c.itemName, c.quantity, c.stock, c.stockExempt || isEnvSafetyCode_(c.itemId), c.uid);
      }
    });
    return need;
  }

  function outCartCheck_(entries) {
    const need = outCartNeeds_(entries);
    const overKeys = new Set();
    const messages = [];
    need.forEach((n, key) => {
      if (n.qty <= n.stock) return;
      overKeys.add(key);
      messages.push(`${n.name || n.code}: 현재고 ${n.stock}, 담은 합계 ${n.qty} - 재고 초과`);
    });
    return { overKeys, messages, need };
  }

  // 현재고 표시: "현재고 5". 5단계에서 예약 재고(출고 대기)는 없앴다 — 현재고만 보여 준다.
  function outStockText_(m) {
    if (m.stockExempt) return '재고 관리 제외';
    const st = Number(m.stock) || 0;
    return st > 0 ? `현재고 ${st.toLocaleString()}` : '재고 없음';
  }

  // 아직 출고하지 않은 요청 행 표시: "요청 2건(홍길동 3개 …)".
  function outRequestText_(m) {
    const rows = (m && m.requestRows) || [];
    if (!rows.length) return '';
    const first = rows[0];
    return `요청 ${rows.length}건 (${first.requester || '-'} ${Number(first.qty).toLocaleString()}개${rows.length > 1 ? ' 외' : ''})`;
  }

  // ---- 출고 화면 탭: [자재 검색](기본) / [QR 스캔] ----
  function setOutTab(tab) {
    state.outTab = tab === 'qr' ? 'qr' : 'search';
    const isOut = state.scanType === 'OUT';
    $$('.out-tab').forEach((b) => b.classList.toggle('is-active', b.dataset.tab === state.outTab));
    $('#out-search-section').classList.toggle('hidden', !isOut || state.outTab !== 'search');
    $('#scan-qr-panel').classList.toggle('hidden', isOut && state.outTab !== 'qr');
    if (isOut && state.outTab === 'search') {
      stopScanning();
      closeOcrCamera();
      resetScanCard();
      setTimeout(() => { const el = $('#out-search-input'); if (el) el.focus(); }, 0);
    }
  }

  // 출고 화면 자재 검색 목록(사용자재 기준, 세트 포함). 체크해서 [선택 자재 담기]. 재고 0이면 선택 불가.
  async function searchOutMaterials() {
    const q = $('#out-search-input').value.trim();
    const specQ = $('#out-spec-search-input').value.trim();
    const resultsEl = $('#out-search-results');
    state.outSearchRows = [];
    state.outSelectedIdx = new Set();
    renderOutBulkUI();
    if (!q && !specQ) {
      resultsEl.innerHTML = '';
      return;
    }
    resultsEl.innerHTML = `<div class="empty-state">검색 중...</div>`;
    try {
      const site = state.site;
      const rows = await Api.get('searchOutMaterials', { site, query: q, specQuery: specQ });
      if (state.site !== site || state.currentView !== 'scan' || state.scanType !== 'OUT') return;
      // 응답이 오기 전에 검색어가 바뀌었으면 그리지 않는다(다음 응답이 그린다).
      if ($('#out-search-input').value.trim() !== q || $('#out-spec-search-input').value.trim() !== specQ) return;
      state.outSearchRows = rows;
      renderOutSearchList(rows);
    } catch (err) {
      renderApiError_(resultsEl, err, searchOutMaterials);
    }
  }

  function outRowAvailable_(m) {
    if (m.isSet) return !m.error && (m.maxSets == null || m.maxSets > 0);
    return m.stockExempt || Number(m.stock) > 0;
  }

  function renderOutSearchList(rows) {
    const resultsEl = $('#out-search-results');
    if (!rows.length) {
      resultsEl.innerHTML = `<div class="empty-state">검색 결과가 없습니다.</div>`;
      renderOutBulkUI();
      return;
    }
    resultsEl.innerHTML = rows.map((m, i) => {
      const ok = outRowAvailable_(m);
      let stockText;
      if (m.isSet) {
        stockText = m.error ? escapeHtml(m.error)
          : (m.maxSets == null ? '재고 관리 제외' : (m.maxSets > 0 ? `최대 ${m.maxSets}세트` : '재고 없음'));
      } else {
        stockText = escapeHtml(outStockText_(m));
      }
      const shortage = m.isSet && !m.error && m.shortage && m.shortage.length
        ? `<span class="cart-error-msg">부족: ${escapeHtml(m.shortage.join(', '))}</span>` : '';
      const reqText = m.isSet ? '' : outRequestText_(m);
      return `
        <div class="item-row out-search-row${ok ? '' : ' is-unavailable'}" data-idx="${i}">
          <label class="item-checkbox-wrap">
            <input type="checkbox" class="out-item-checkbox" data-idx="${i}" ${ok ? '' : 'disabled'} ${state.outSelectedIdx.has(i) ? 'checked' : ''} />
          </label>
          <div class="row-main out-item-main" data-idx="${i}">
            <span class="primary">${escapeHtml(m.itemName)}</span>
            <span class="secondary">${m.isSet ? '세트' : escapeHtml(m.itemId)}${m.bqms ? ' · ' + escapeHtml(m.bqms) : ''}${m.spec ? ' · ' + escapeHtml(m.spec) : ''}</span>
            ${shortage}
            ${m.isSet && !m.error ? setComponentsHtml_(m) : ''}
            ${reqText ? `<span class="secondary out-request-hint">${escapeHtml(reqText)}</span>` : ''}
          </div>
          <span class="po-status-tag ${ok ? 'po-status-done' : 'po-status-none'}">${stockText}</span>
        </div>
      `;
    }).join('');
    $$('.out-item-checkbox', resultsEl).forEach((cb) => {
      cb.addEventListener('click', (e) => e.stopPropagation());
      cb.addEventListener('change', (e) => {
        const i = Number(cb.dataset.idx);
        if (e.target.checked) state.outSelectedIdx.add(i);
        else state.outSelectedIdx.delete(i);
        renderOutBulkUI();
      });
    });
    $$('.out-item-main', resultsEl).forEach((el) => {
      el.addEventListener('click', (e) => {
        if (e.target.closest('.set-components')) return; // 구성 펼치기
        const i = Number(el.dataset.idx);
        const m = rows[i];
        if (!outRowAvailable_(m)) {
          toast(m.isSet && m.shortage && m.shortage.length
            ? `재고 부족으로 세트를 출고할 수 없습니다: ${m.shortage.join(', ')}`
            : `${m.itemName}: 출고할 수 있는 재고가 없습니다.`, 'error');
          return;
        }
        const cb = resultsEl.querySelector(`.out-item-checkbox[data-idx="${i}"]`);
        if (cb) { cb.checked = !cb.checked; cb.dispatchEvent(new Event('change')); }
      });
    });
    renderOutBulkUI();
  }

  function renderOutBulkUI() {
    const total = state.outSearchRows.filter(outRowAvailable_).length;
    const selected = state.outSelectedIdx.size;
    $('#out-select-all-row').classList.toggle('hidden', total === 0);
    const btn = $('#out-bulk-add-btn');
    btn.disabled = selected === 0;
    btn.textContent = selected > 0 ? `선택 자재 담기 (${selected})` : '선택 자재 담기';
    const all = $('#out-select-all');
    all.checked = total > 0 && selected === total;
    all.indeterminate = selected > 0 && selected < total;
  }

  function toggleOutSelectAll(checked) {
    state.outSelectedIdx = new Set();
    if (checked) state.outSearchRows.forEach((m, i) => { if (outRowAvailable_(m)) state.outSelectedIdx.add(i); });
    $$('.out-item-checkbox', $('#out-search-results')).forEach((cb) => {
      cb.checked = state.outSelectedIdx.has(Number(cb.dataset.idx));
    });
    renderOutBulkUI();
  }

  // 검색 행 → 담은 목록 항목
  function outCartEntryFrom_(m, quantity) {
    if (m.isSet) {
      return {
        uid: 'c' + Date.now() + Math.floor(Math.random() * 100000),
        itemId: '', itemName: m.itemName, spec: '', unit: '세트', quantity, zone: '',
        isSet: true, setName: m.setName, components: m.components || [], stockExempt: false
      };
    }
    return {
      uid: 'c' + Date.now() + Math.floor(Math.random() * 100000),
      itemId: m.itemId, itemName: m.itemName, spec: m.spec, unit: m.unit || '', quantity, zone: '',
      isSet: false, setName: '', components: [],
      stock: m.stockExempt ? null : Number(m.stock) || 0,
      requestRows: m.requestRows || [],
      stockExempt: !!m.stockExempt
    };
  }

  // [선택 자재 담기]: 선택한 자재마다 수량을 입력받아 담는다(기본 1). 이미 담긴 자재는 같은 줄 수량에 더한다.
  // 담은 뒤에도 검색 목록은 그대로 둔다(선택만 해제).
  function openOutBulkQuantityModal() {
    const items = [...state.outSelectedIdx].sort((a, b) => a - b).map((i) => ({ m: state.outSearchRows[i], idx: i }));
    if (!items.length) return;
    const html = `
      <div class="modal-sheet">
        <h3>출고 수량 입력 (${items.length}개)</h3>
        <div class="list">
          ${items.map(({ m, idx }) => `
            <div class="bulk-qty-row" data-idx="${idx}">
              <div class="row-main">
                <span class="primary">${escapeHtml(m.itemName)}</span>
                <span class="secondary">${m.isSet ? (m.maxSets == null ? '세트' : `세트 · 최대 ${m.maxSets}세트`) : escapeHtml(m.itemId) + ' · ' + escapeHtml(outStockText_(m))}</span>
              </div>
              <input type="number" class="input bulk-qty-input" data-idx="${idx}" min="1" step="1" inputmode="numeric" value="1" />
            </div>
          `).join('')}
        </div>
        <div class="modal-actions">
          <button class="btn btn-secondary" id="out-bulk-cancel">취소</button>
          <button class="btn btn-primary" id="out-bulk-confirm">담기</button>
        </div>
      </div>
    `;
    openModal(html);
    $('#out-bulk-cancel').addEventListener('click', closeModal);
    $('#out-bulk-confirm').addEventListener('click', () => {
      const adds = [];
      for (const el of $$('.bulk-qty-input')) {
        const m = state.outSearchRows[Number(el.dataset.idx)];
        const qty = Number(el.value);
        if (!qty || qty <= 0 || !Number.isInteger(qty)) {
          toast(`${m.itemName}의 수량을 입력하세요.`, 'error');
          return;
        }
        adds.push({ m, qty });
      }
      adds.forEach(({ m, qty }) => {
        const same = state.cart.find((c) => (m.isSet ? c.isSet && c.setName === m.setName : !c.isSet && outItemKey_(c.itemId) === outItemKey_(m.itemId)));
        if (same) {
          same.quantity = Number(same.quantity) + qty;
          delete same.error;
        } else {
          state.cart.push(outCartEntryFrom_(m, qty));
        }
      });
      closeModal();
      state.outSelectedIdx = new Set();
      $$('.out-item-checkbox', $('#out-search-results')).forEach((cb) => { cb.checked = false; });
      renderOutBulkUI();
      renderCart();
      const check = outCartCheck_(state.cart);
      toast(check.messages.length ? `담았습니다. 재고 초과 확인: ${check.messages.join(' / ')}` : `${adds.length}개 자재를 담았습니다.`,
        check.messages.length ? 'error' : 'success');
    });
  }

  // 특이사항 빠른 버튼(출고특이사항버튼 시트): 누르면 특이사항에 값이 들어간다(이미 값이 있으면 뒤에 덧붙임).
  async function loadOutNoteButtons() {
    const el = $('#out-note-buttons');
    state.outNoteButtons = [];
    el.innerHTML = '';
    try {
      const site = state.site;
      const names = await Api.get('outNoteButtons', { site });
      if (state.site !== site) return;
      state.outNoteButtons = names || [];
      el.innerHTML = state.outNoteButtons.map((n, i) =>
        `<button type="button" class="btn btn-small btn-secondary out-note-btn" data-idx="${i}">${escapeHtml(n)}</button>`).join('');
      $$('.out-note-btn', el).forEach((btn) => {
        btn.addEventListener('click', () => {
          const v = state.outNoteButtons[Number(btn.dataset.idx)];
          const input = $('#out-note-input');
          const cur = input.value.trim();
          input.value = cur ? `${cur} ${v}` : v;
        });
      });
    } catch (err) {
      el.innerHTML = '';
    }
  }

  // 자재 정보 화면만 초기화하고 다음 스캔 대기 상태로 복귀 (담은 목록에는 추가하지 않음)
  function resetScanCard() {
    state.currentScanItem = null;
    $('#scan-result-card').classList.add('hidden');
    $('#scan-quantity').value = '';
    $('#manual-code-input').value = '';
  }

  function cancelScan() {
    if (!state.currentScanItem) return;
    resetScanCard();
  }

  function renderCart() {
    const cart = state.cart;
    $('#cart-count').textContent = cart.length;
    $('#cart-submit-count').textContent = cart.length;
    $('#cart-submit-label').textContent = state.scanType === 'IN' ? '입고 완료' : '출고 완료';

    $('#scan-cart-section').classList.toggle('hidden', cart.length === 0);
    $('#cart-footer').classList.toggle('hidden', cart.length === 0);
    $('#view-container').classList.toggle('has-cart-footer', cart.length > 0 || state.purchaseCart.length > 0 || state.returnCart.length > 0 || state.transferCart.length > 0);

    const listEl = $('#cart-list');
    if (state.scanType === 'OUT') {
      renderOutCart_(listEl);
      return;
    }
    $('#cart-submit-btn').disabled = false;
    listEl.innerHTML = cart.map((c) => `
      <div class="cart-row${c.error ? ' cart-row-error' : ''}" data-uid="${c.uid}">
        <div class="row-main">
          <span class="primary">${escapeHtml(c.itemName)}${c.spec ? ' / ' + escapeHtml(c.spec) : ''}</span>
          <span class="secondary">${c.isSet ? '세트' : escapeHtml(c.itemId)} · 수량 ${Number(c.quantity).toLocaleString()}${escapeHtml(c.unit || '')}</span>
          ${c.error ? `<span class="cart-error-msg">${escapeHtml(c.error)}</span>` : ''}
        </div>
        <button class="cart-delete-btn" data-uid="${c.uid}" aria-label="삭제">🗑️</button>
      </div>
    `).join('');

    $$('.cart-delete-btn', listEl).forEach((btn) => {
      btn.addEventListener('click', () => removeFromCart(btn.dataset.uid));
    });
  }

  // 출고 담은 목록: 수량 수정·삭제. 수량을 바꾸면 바로 현재고와 비교해 초과 줄은 빨간색 + 안내,
  // 초과가 하나라도 있으면 출고 버튼을 비활성화한다(서버 검증은 그대로).
  function renderOutCart_(listEl) {
    const check = outCartCheck_(state.cart);
    const overUids = new Set();
    check.need.forEach((n, key) => { if (check.overKeys.has(key)) n.uids.forEach((u) => overUids.add(u)); });
    listEl.innerHTML = state.cart.map((c) => {
      const over = overUids.has(c.uid);
      let overMsg = '';
      if (over) {
        overMsg = c.isSet
          ? '구성 자재 재고 초과: ' + (c.components || []).filter((comp) => check.overKeys.has(outItemKey_(comp.itemId)))
            .map((comp) => `${comp.itemName || comp.itemId} 현재고 ${comp.stock}`).join(', ')
          : `재고 초과: 현재고 ${c.stock}`;
      }
      const reqText = c.isSet ? '' : outRequestText_(c);
      const sub = (c.isSet ? '세트' : `${escapeHtml(c.itemId)}${c.stockExempt ? ' · 재고 관리 제외' : ` · ${escapeHtml(outStockText_(c))}`}`) +
        (reqText ? ` · ${escapeHtml(reqText)}` : '');
      return `
        <div class="cart-row purchase-cart-row${c.error || over ? ' cart-row-error' : ''}" data-uid="${c.uid}">
          <div class="row-main">
            <span class="primary">${escapeHtml(c.itemName)}${c.spec ? ' / ' + escapeHtml(c.spec) : ''}</span>
            <span class="secondary">${sub}</span>
            ${over ? `<span class="cart-error-msg">${escapeHtml(overMsg)}</span>` : ''}
            ${c.error ? `<span class="cart-error-msg">${escapeHtml(c.error)}</span>` : ''}
          </div>
          <input type="number" class="input cart-qty-input out-cart-qty" data-uid="${c.uid}" min="1" step="1" inputmode="numeric" value="${c.quantity}" aria-label="수량" />
          <button class="cart-delete-btn" data-uid="${c.uid}" aria-label="삭제">🗑️</button>
        </div>
      `;
    }).join('');
    $$('.cart-delete-btn', listEl).forEach((btn) => {
      btn.addEventListener('click', () => removeFromCart(btn.dataset.uid));
    });
    $$('.out-cart-qty', listEl).forEach((input) => {
      input.addEventListener('change', () => {
        const item = state.cart.find((c) => c.uid === input.dataset.uid);
        if (!item) return;
        const qty = Number(input.value);
        if (!qty || qty <= 0 || !Number.isInteger(qty)) {
          toast('올바른 수량을 입력하세요.', 'error');
        } else {
          item.quantity = qty;
          delete item.error;
        }
        renderCart();
      });
      input.addEventListener('keydown', (e) => { if (e.key === 'Enter') input.blur(); });
    });
    const btn = $('#cart-submit-btn');
    btn.disabled = check.overKeys.size > 0;
    $('#cart-submit-label').textContent = check.overKeys.size > 0 ? '재고 초과 - 수량 확인' : '출고 완료';
  }

  function removeFromCart(uid) {
    state.cart = state.cart.filter((c) => c.uid !== uid);
    renderCart();
  }

  function showBatchLoading(current, total) {
    $('#batch-loading-overlay').classList.remove('hidden');
    $('#batch-loading-text').textContent = `처리 중... (${current}/${total})`;
  }

  function hideBatchLoading() {
    $('#batch-loading-overlay').classList.add('hidden');
  }

  // stockIn 응답의 allocations(FIFO로 채워진 발주별 내역)를 사람이 읽을 문장으로 만든다.
  // 예: "TRANSMITTER: 1월 발주 3개 완료 + 3월 발주 2개 부분입고"
  function formatReceiptBreakdown(itemName, data) {
    const parts = (data.allocations || []).map((a) => {
      const label = formatPoLabel(a);
      const statusWord = a.status === '입고완료' ? '완료' : (a.status === '부분입고' ? '부분입고' : '미입고');
      return `${label} ${Number(a.appliedQty).toLocaleString()}개 ${statusWord}`;
    });
    if (data.unmatchedQty > 0) {
      parts.push(`발주없음 ${Number(data.unmatchedQty).toLocaleString()}개 직접입고`);
    }
    if (!parts.length) return null;
    return `${itemName}: ${parts.join(' + ')}`;
  }

  async function submitCart() {
    if (!state.cart.length) return;
    if (!state.site) { toast('사이트를 선택하세요.', 'error'); return; }

    stopScanning();
    closeOcrCamera();

    const btn = $('#cart-submit-btn');
    const isOut = state.scanType === 'OUT';
    if (isOut) {
      // 이전 시도의 오류 표시는 지우고 다시 검사한다(실패 건 재시도).
      state.cart.forEach((c) => { delete c.error; });
      const check = outCartCheck_(state.cart);
      if (check.messages.length) {
        toast(check.messages.join(' / '), 'error');
        renderCart();
        return;
      }
      // 하이닉스 5단계 안전장치: 같은 자재에 아직 출고하지 않은 요청 행이 있으면(가장 오래된 요청) 그 건으로 출고할지 묻는다.
      // 확인 = 그 요청 행에 연결된 요청출고(보충 행 생성 없음, 판정 전 요청이면 [출고+보충]으로 판정)
      // 취소 = 직접출고(출고 수량만큼 직접출고 구매 행 생성). 세트는 묻지 않는다(세트 출고 동작은 그대로).
      for (const c of state.cart) {
        if (c.requestRowIndex === undefined) {
          c.requestRowIndex = 0;
          const req = !c.isSet && (c.requestRows || [])[0];
          if (req) {
            const more = c.requestRows.length > 1 ? `\n(다른 요청 ${c.requestRows.length - 1}건은 그대로 남습니다)` : '';
            const over = Number(c.quantity) > Number(req.qty) ? `\n요청 수량을 넘는 ${Number(c.quantity) - Number(req.qty)}개는 직접출고됩니다.` : '';
            if (confirm(`${c.itemName}\n${req.requester || '-'}님 요청(${req.qty}개) 건으로 출고할까요?${req.keyFoundry ? ' (KEY-FOUNDRY)' : ''}${over}${more}\n\n확인 = 요청 건으로 출고\n취소 = 직접출고`)) {
              c.requestRowIndex = req.rowIndex;
            }
          }
        }
      }
    }
    btn.disabled = true;
    const outNote = isOut ? $('#out-note-input').value.trim() : '';
    showBatchLoading(0, state.cart.length);

    const finishedUids = [];
    let successCount = 0;
    let queuedCount = 0;
    let failCount = 0;

    for (let i = 0; i < state.cart.length; i++) {
      const c = state.cart[i];
      showBatchLoading(i + 1, state.cart.length);
      if (isOut && c.error) { failCount++; continue; }
      try {
        const action = state.scanType === 'IN' ? 'stockIn' : 'stockOut';
        // 장바구니 항목마다 requestId를 한 번만 만들어 두고, 실패 후 재시도할 때도 같은 값을 보낸다
        // (서버에 이미 반영됐는데 응답만 실패한 경우 재시도가 이중 반영되지 않도록).
        if (!c.requestId) c.requestId = Api.newRequestId();
        const payload = { itemId: c.itemId, site: state.site, quantity: c.quantity, pin: state.user.pin, requestId: c.requestId };
        if (state.scanType === 'OUT' && c.isSet) {
          payload.setName = c.setName;
          payload.itemName = c.itemName;
        }
        if (isOut) {
          payload.note = outNote;
          if (c.requestRowIndex) payload.requestRowIndex = c.requestRowIndex;
        }

        const result = await Api.postWithQueue(action, payload);
        if (result.queued) {
          queuedCount++;
        } else {
          successCount++;
          if (state.scanType === 'IN' && result.data) {
            const breakdown = formatReceiptBreakdown(c.itemName, result.data);
            if (breakdown) toast(breakdown, 'success');
          }
          if (state.scanType === 'OUT' && result.data && result.data.replenishError) {
            toast(`${c.itemName}: 출고는 완료됐지만 직접출고 구매 등록 실패 - 관리자에게 알려주세요`, 'error');
          }
          if (isOut && result.data && result.data.linkedQty) {
            toast(`${c.itemName}: ${result.data.requester || ''}님 요청 건으로 ${result.data.linkedQty}개 출고` +
              (result.data.judgedRefill ? ' (출고+보충으로 판정)' : ''), 'success');
          }
        }
        finishedUids.push(c.uid);
      } catch (err) {
        failCount++;
        c.error = err.message || '처리 실패';
      }
    }

    hideBatchLoading();
    btn.disabled = false;
    updateOfflineBadge();

    // 성공/오프라인 대기 처리된 항목은 목록에서 제거하고, 실패한 항목만 남겨 재시도할 수 있게 함
    state.cart = state.cart.filter((c) => !finishedUids.includes(c.uid));
    if (isOut && !state.cart.length) $('#out-note-input').value = '';
    renderCart();
    // 재고가 바뀌었으므로 검색 목록(현재고·요청 표시)을 새로 읽는다.
    if (isOut && successCount && ($('#out-search-input').value.trim() || $('#out-spec-search-input').value.trim())) searchOutMaterials();

    const typeLabel = state.scanType === 'IN' ? '입고' : '출고';
    const parts = [];
    if (successCount) parts.push(`${successCount}건 성공`);
    if (queuedCount) parts.push(`${queuedCount}건 오프라인 대기`);
    if (failCount) parts.push(`${failCount}건 실패`);
    toast(`${typeLabel} 일괄 처리: ${parts.join(', ')}`, failCount ? 'error' : 'success');
  }

  // ------------------------- 구매요청(Purchase) -------------------------

  function bindPurchase() {
    $('#purchase-back-btn').addEventListener('click', () => {
      switchView('line');
      if (state.currentView === 'line') renderLineButtons();
    });
    $('#purchase-search-input').addEventListener('input', debounce(searchMaterials, 300));
    $('#purchase-spec-search-input').addEventListener('input', debounce(searchMaterials, 300));
    $('#purchase-select-all').addEventListener('change', (e) => togglePurchaseSelectAll(e.target.checked));
    $('#purchase-bulk-add-btn').addEventListener('click', openPurchaseBulkQuantityModal);
    $('#purchase-add-btn').addEventListener('click', addToPurchaseCart);
    $('#purchase-cancel-btn').addEventListener('click', cancelPurchaseSelection);
    $('#purchase-cart-clear-btn').addEventListener('click', () => {
      if (!state.purchaseCart.length) return;
      if (!confirm('담아둔 목록을 모두 삭제할까요?')) return;
      state.purchaseCart = [];
      renderPurchaseCart();
    });
    $('#purchase-submit-btn').addEventListener('click', submitPurchaseCart);
  }

  function goToPurchase() {
    state.currentPurchaseItem = null;
    state.purchaseCart = [];
    state.purchaseSearchRows = [];
    state.purchaseSelectedIdx = new Set();
    $('#purchase-result-card').classList.add('hidden');
    $('#purchase-search-input').value = '';
    $('#purchase-spec-search-input').value = '';
    $('#purchase-search-results').innerHTML = '';
    $('#purchase-required-date').value = '';
    $('#purchase-note1').value = '';
    $('#purchase-note2').value = '';
    switchView('purchase');
    // 청주 라인 버튼으로 들어온 일반 구매는 라인을 보여 준다(예: 청주 · M11 · 구매요청).
    const kindLabel = state.scanZone === SAFETY_STOCK_ZONE ? '안전재고구매'
      : state.scanZone === SAFETY_SUPPLY_ZONE ? '안전용품구매'
      : isQuickPurchase() ? state.purchaseKind
      : state.scanZone ? state.scanZone
      : '일반 구매';
    $('#purchase-context-label').textContent = `${state.site} · ${kindLabel} · 구매요청`;
    // [세정]/[수리] 화면은 자재 검색 대신 세정수리항목 시트의 항목 버튼을 보여 준다.
    const quick = isQuickPurchase();
    $('#purchase-search-input').classList.toggle('hidden', quick);
    $('#purchase-spec-search-input').classList.toggle('hidden', quick);
    $('#purchase-search-results').classList.toggle('hidden', quick);
    $('#purchase-quick-section').classList.toggle('hidden', !quick);
    if (quick) loadQuickItems();
    renderPurchaseCart();
    renderPurchaseBulkUI();
    // 안전용품은 대상 자재가 한정돼 있으므로 진입하자마자 전체 목록을 보여준다.
    if (isSafetySupplyPurchase()) searchMaterials();
  }

  function isQuickPurchase() {
    return state.purchaseKind === ROUTE_CLEANING || state.purchaseKind === ROUTE_REPAIR;
  }

  // ---- [세정]/[수리] 항목 캐시: 메모리 + localStorage(qr_hx_quick_items_<사이트>) ----
  const quickItemsFetches = {};

  function readQuickItemsCache(site) {
    try {
      const v = JSON.parse(localStorage.getItem(QUICK_ITEMS_KEY_PREFIX + site) || 'null');
      return v && v.data && typeof v.data === 'object' ? v.data : null;
    } catch (_) {
      return null;
    }
  }

  // 서버에서 두 구분(세정·수리)을 한 번에 받아 localStorage에 저장한다. 같은 사이트 요청이 진행 중이면 그 요청을 같이 기다린다.
  // 서버가 아직 quickItemsAll을 모르면(새 버전 배포 전) 구분별 예전 API로 대신 받는다.
  function fetchQuickItemsAll(site) {
    if (quickItemsFetches[site]) return quickItemsFetches[site];
    const p = Api.get('quickItemsAll', { site })
      .catch(async (err) => {
        if (!/알 수 없는 action/.test(err.message || '')) throw err;
        const [c, r] = await Promise.all([
          Api.get('quickItems', { site, kind: ROUTE_CLEANING }),
          Api.get('quickItems', { site, kind: ROUTE_REPAIR })
        ]);
        return { [ROUTE_CLEANING]: c, [ROUTE_REPAIR]: r };
      })
      .then((data) => {
        try { localStorage.setItem(QUICK_ITEMS_KEY_PREFIX + site, JSON.stringify({ at: Date.now(), data })); } catch (_) {}
        return data;
      })
      .finally(() => { delete quickItemsFetches[site]; });
    quickItemsFetches[site] = p;
    return p;
  }

  function prefetchQuickItems(site) {
    if (!site) return;
    fetchQuickItemsAll(site).catch(() => { /* 진입 시 다시 시도한다 */ });
  }

  // 세정수리항목 시트에서 이 사이트·구분의 항목 버튼을 읽어 그린다. 자재코드가 사용자재 시트에 없는 항목은 비활성.
  // 저장된 항목이 있으면 바로 그리고, 뒤에서 조용히 새로 받아 바뀐 경우에만 다시 그린다.
  async function loadQuickItems() {
    const el = $('#purchase-quick-items');
    const kind = state.purchaseKind;
    const site = state.site;
    const stillHere = () => state.purchaseKind === kind && state.site === site && state.currentView === 'purchase';
    const cached = readQuickItemsCache(site);
    let shownJson = null;
    if (cached && Array.isArray(cached[kind])) {
      renderQuickItems(cached[kind], kind);
      shownJson = JSON.stringify(cached[kind]);
    } else {
      state.quickItems = [];
      el.innerHTML = `<div class="empty-state">불러오는 중...</div>`;
    }
    try {
      const data = await fetchQuickItemsAll(site);
      if (!stillHere()) return;
      const items = (data && data[kind]) || [];
      if (JSON.stringify(items) !== shownJson) renderQuickItems(items, kind);
    } catch (err) {
      if (!stillHere()) return;
      if (shownJson === null) renderApiError_(el, err, loadQuickItems);
    }
  }

  function renderQuickItems(items, kind) {
    const el = $('#purchase-quick-items');
    state.quickItems = items;
    if (!items.length) {
      el.innerHTML = `<div class="empty-state">등록된 항목이 없습니다. ('세정수리항목' 시트에 ${escapeHtml(kind)} 항목을 추가하세요)</div>`;
      return;
    }
    el.innerHTML = `<div class="site-grid quick-item-grid">${items.map((it, i) => `
      <button type="button" class="site-btn quick-item-btn${it.valid ? '' : ' is-disabled'}" data-idx="${i}" ${it.valid ? '' : 'aria-disabled="true"'}>
        ${escapeHtml(it.label)}
        <small class="quick-item-sub">${it.valid ? escapeHtml(it.itemId) : '사용자재에 없음'}</small>
      </button>`).join('')}</div>
      ${items.some((it) => !it.valid) ? `<p class="muted">회색 버튼은 자재코드가 ${escapeHtml(state.site)}_사용자재 시트에 없어 담을 수 없습니다.</p>` : ''}`;
    $$('.quick-item-btn', el).forEach((btn) => {
      btn.addEventListener('click', () => addQuickItemToCart(state.quickItems[Number(btn.dataset.idx)]));
    });
  }

  // 항목 버튼 한 번 = 담은 목록에 1개. 이미 담긴 자재면 같은 줄의 수량을 1 늘린다.
  function addQuickItemToCart(it) {
    if (!it) return;
    if (!it.valid) {
      toast(`${it.label}: ${it.reason || '사용자재 시트에 없는 자재코드입니다.'}`, 'error');
      return;
    }
    const existing = state.purchaseCart.find((c) => c.itemId === it.itemId);
    if (existing) {
      existing.quantity = Number(existing.quantity) + 1;
    } else {
      state.purchaseCart.push({
        uid: 'p' + Date.now() + Math.floor(Math.random() * 1000),
        itemId: it.itemId,
        bqms: it.bqms,
        itemName: it.itemName || it.label,
        spec: it.spec,
        quantity: 1
      });
    }
    renderPurchaseCart();
    toast(`${it.label} ${existing ? existing.quantity : 1}개`, 'success');
  }

  function isSafetySupplyPurchase() {
    return state.scanZone === SAFETY_SUPPLY_ZONE;
  }

  // 품명 검색창(자재코드/F CODE/품명)과 규격 검색창은 AND 조건으로 함께 서버에 전달된다
  // (둘 다 입력하면 두 조건을 모두 만족하는 자재만 반환됨 — searchMaterials_ 참고).
  // 안전용품구매 화면은 scope=safetySupply로 안전용품 자재 안에서만, 그 외(라인/안전재고)는 안전용품을
  // 뺀 자재 안에서만 검색된다. 안전용품구매 화면은 검색어가 비어 있으면 안전용품 전체 목록을 보여준다.
  async function searchMaterials() {
    const q = $('#purchase-search-input').value.trim();
    const specQ = $('#purchase-spec-search-input').value.trim();
    const resultsEl = $('#purchase-search-results');
    const safetySupply = isSafetySupplyPurchase();
    state.purchaseSearchRows = [];
    state.purchaseSelectedIdx = new Set();
    if (!q && !specQ && !safetySupply) {
      resultsEl.innerHTML = '';
      renderPurchaseBulkUI();
      return;
    }
    resultsEl.innerHTML = `<div class="empty-state">검색 중...</div>`;
    renderPurchaseBulkUI();
    try {
      const requestedZone = state.scanZone;
      const rows = await Api.get('searchMaterials', {
        site: state.site, query: q, specQuery: specQ, scope: safetySupply ? 'safetySupply' : ''
      });
      // 응답이 오기 전에 다른 라인 화면으로 옮겨간 경우 이전 화면의 결과를 그리지 않는다.
      if (state.scanZone !== requestedZone) return;
      state.purchaseSearchRows = rows;
      renderPurchaseSearchList(rows);
    } catch (err) {
      renderApiError_(resultsEl, err, searchMaterials);
      renderPurchaseBulkUI();
    }
  }

  // 세트 구성 자재와 처리(구매 / ERP 자동 / 구매만 / 재고에서만). 구매·출고 세트 담기 공용.
  function setComponentsHtml_(m) {
    if (!m || !m.isSet) return '';
    if (m.error) return `<span class="cart-error-msg">${escapeHtml(m.error)}</span>`;
    const comps = m.components || [];
    const counts = {};
    comps.forEach((c) => { const t = c.tag || '일반'; counts[t] = (counts[t] || 0) + 1; });
    return `
      <details class="set-components">
        <summary>구성 ${comps.length}종 (${Object.keys(counts).map((t) => `${escapeHtml(t)} ${counts[t]}`).join(' · ')})</summary>
        ${comps.map((c) => `<div class="secondary">${escapeHtml(c.itemName)} (${escapeHtml(c.itemId)}) × ${Number(c.perSet).toLocaleString()}${c.kind ? ' · ' + escapeHtml(c.kind) : ''}${c.tag ? ` · <strong>${escapeHtml(c.tag)}</strong>` : ''}</div>`).join('')}
      </details>`;
  }

  function renderPurchaseSearchList(rows) {
    const resultsEl = $('#purchase-search-results');
    if (!rows.length) {
      resultsEl.innerHTML = `<div class="empty-state">검색 결과가 없습니다.</div>`;
      renderPurchaseBulkUI();
      return;
    }
    resultsEl.innerHTML = rows.map((m, i) => `
      <div class="item-row" data-idx="${i}">
        <label class="item-checkbox-wrap">
          <input type="checkbox" class="purchase-item-checkbox" data-idx="${i}" />
        </label>
        <div class="row-main purchase-item-main" data-idx="${i}">
          <span class="primary">${escapeHtml(m.itemName)}</span>
          <span class="secondary">${escapeHtml(m.itemId)}${m.bqms ? ' · ' + escapeHtml(m.bqms) : ''}${m.spec ? ' · ' + escapeHtml(m.spec) : ''}${m.equipment ? ' · ' + escapeHtml(m.equipment) : ''}</span>
          ${m.error ? `<span class="cart-error-msg">${escapeHtml(m.error)}</span>` : ''}
        </div>
        <button type="button" class="item-photo-btn" data-idx="${i}" title="사진 보기" aria-label="사진 보기">📷</button>
      </div>
    `).join('');
    $$('.purchase-item-main', resultsEl).forEach((el, i) => {
      el.addEventListener('click', () => selectPurchaseMaterial(rows[i]));
    });
    $$('.purchase-item-checkbox', resultsEl).forEach((cb, i) => {
      cb.addEventListener('click', (e) => e.stopPropagation());
      cb.addEventListener('change', (e) => {
        if (e.target.checked) state.purchaseSelectedIdx.add(i);
        else state.purchaseSelectedIdx.delete(i);
        renderPurchaseBulkUI();
      });
    });
    $$('.item-photo-btn', resultsEl).forEach((btn, i) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        openMaterialPhoto(rows[i]);
      });
    });
    renderPurchaseBulkUI();
  }

  function togglePurchaseSelectAll(checked) {
    state.purchaseSelectedIdx = checked
      ? new Set(state.purchaseSearchRows.map((_, i) => i))
      : new Set();
    $$('.purchase-item-checkbox', $('#purchase-search-results')).forEach((cb, i) => {
      cb.checked = state.purchaseSelectedIdx.has(i);
    });
    renderPurchaseBulkUI();
  }

  function renderPurchaseBulkUI() {
    const total = state.purchaseSearchRows.length;
    const selected = state.purchaseSelectedIdx.size;

    $('#purchase-select-all-row').classList.toggle('hidden', total === 0);

    const bulkBtn = $('#purchase-bulk-add-btn');
    bulkBtn.disabled = selected === 0;
    bulkBtn.textContent = selected > 0 ? `${selected}개 선택됨 · 담기` : '선택된 자재 없음';

    const selectAllCb = $('#purchase-select-all');
    selectAllCb.checked = total > 0 && selected === total;
    selectAllCb.indeterminate = selected > 0 && selected < total;
  }

  function openPurchaseBulkQuantityModal() {
    const items = state.purchaseSearchRows
      .map((m, i) => ({ ...m, idx: i }))
      .filter((m) => state.purchaseSelectedIdx.has(m.idx));
    if (!items.length) return;

    const html = `
      <div class="modal-sheet">
        <h3>선택한 자재 수량 입력 (${items.length}개)</h3>
        <div class="list">
          ${items.map((m) => `
            <div class="bulk-qty-row" data-idx="${m.idx}">
              <div class="row-main">
                <span class="primary">${escapeHtml(m.itemName)}</span>
                <span class="secondary">${escapeHtml(m.itemId)}${m.bqms ? ' · ' + escapeHtml(m.bqms) : ''}${m.spec ? ' · ' + escapeHtml(m.spec) : ''}${m.equipment ? ' · ' + escapeHtml(m.equipment) : ''}</span>
              </div>
              <input type="number" class="input bulk-qty-input" data-idx="${m.idx}" min="1" step="1" placeholder="수량" inputmode="numeric" />
            </div>
          `).join('')}
        </div>
        <div class="modal-actions">
          <button class="btn btn-secondary" id="bulk-qty-cancel">취소</button>
          <button class="btn btn-primary" id="bulk-qty-confirm">확인</button>
        </div>
      </div>
    `;
    openModal(html);
    $('#bulk-qty-cancel').addEventListener('click', closeModal);
    $('#bulk-qty-confirm').addEventListener('click', () => {
      const qtyByIdx = new Map();
      for (const el of $$('.bulk-qty-input')) {
        const idx = Number(el.dataset.idx);
        const qty = Number(el.value);
        if (state.purchaseSearchRows[idx].error) {
          toast(state.purchaseSearchRows[idx].error, 'error');
          return;
        }
        if (!qty || qty <= 0) {
          const m = state.purchaseSearchRows[idx];
          toast(`${m.itemName}의 수량을 입력하세요.`, 'error');
          return;
        }
        qtyByIdx.set(idx, qty);
      }

      qtyByIdx.forEach((qty, idx) => {
        const m = state.purchaseSearchRows[idx];
        state.purchaseCart.push({
          uid: 'p' + Date.now() + Math.floor(Math.random() * 1000) + idx,
          itemId: m.itemId,
          bqms: m.bqms,
          itemName: m.itemName,
          spec: m.spec,
          isSet: m.isSet,
          components: m.components,
          quantity: qty
        });
      });
      renderPurchaseCart();
      closeModal();
      toast(`${qtyByIdx.size}개 자재를 담았습니다.`, 'success');

      state.purchaseSelectedIdx = new Set();
      state.purchaseSearchRows = [];
      $('#purchase-search-input').value = '';
      $('#purchase-spec-search-input').value = '';
      $('#purchase-search-results').innerHTML = '';
      renderPurchaseBulkUI();
      if (isSafetySupplyPurchase()) searchMaterials();
      $('#purchase-search-input').focus();
    });
  }

  // 사진 아이콘 클릭: 로딩 → getPhotoUrl 조회 → 사진 또는 "등록된 사진이 없습니다" 표시.
  async function openMaterialPhoto(material) {
    const html = `
      <div class="modal-sheet photo-modal">
        <h3>${escapeHtml(material.itemName)}</h3>
        <p class="muted">${escapeHtml(material.itemId)}${material.bqms ? ' · ' + escapeHtml(material.bqms) : ''}</p>
        <div id="photo-modal-body" class="photo-modal-body">
          <div class="empty-state">불러오는 중...</div>
        </div>
        <div class="modal-actions">
          <button class="btn btn-secondary btn-block" id="photo-modal-close">닫기</button>
        </div>
      </div>
    `;
    openModal(html);
    $('#photo-modal-close').addEventListener('click', closeModal);

    async function loadPhoto() {
      const loadingEl = $('#photo-modal-body');
      if (!loadingEl) return;
      loadingEl.innerHTML = `<div class="empty-state">불러오는 중...</div>`;
      try {
        const url = await Api.get('getPhotoUrl', { itemId: material.itemId });
        const bodyEl = $('#photo-modal-body');
        if (!bodyEl) return; // 응답 오기 전에 팝업이 닫힌 경우
        bodyEl.innerHTML = url
          ? `<img src="${escapeHtml(url)}" alt="${escapeHtml(material.itemName)}" class="photo-modal-img" />`
          : `<div class="empty-state">등록된 사진이 없습니다.</div>`;
      } catch (err) {
        const bodyEl = $('#photo-modal-body');
        if (bodyEl) renderApiError_(bodyEl, err, loadPhoto);
      }
    }
    await loadPhoto();
  }

  function selectPurchaseMaterial(material) {
    if (material.error) { toast(material.error, 'error'); return; }
    $('#purchase-item-components').innerHTML = setComponentsHtml_(material);
    state.currentPurchaseItem = material;
    $('#purchase-result-card').classList.remove('hidden');
    $('#purchase-item-code').textContent = material.itemId;
    $('#purchase-item-bqms').textContent = material.bqms || '-';
    $('#purchase-item-name').textContent = material.itemName;
    $('#purchase-item-spec').textContent = material.spec || '-';
    $('#purchase-item-equipment').textContent = material.equipment || '-';
    $('#purchase-quantity').value = '';
    $('#purchase-search-results').innerHTML = '';
    state.purchaseSelectedIdx = new Set();
    renderPurchaseBulkUI();
  }

  function cancelPurchaseSelection() {
    state.currentPurchaseItem = null;
    $('#purchase-result-card').classList.add('hidden');
    $('#purchase-quantity').value = '';
    renderPurchaseSearchList(state.purchaseSearchRows);
  }

  function addToPurchaseCart() {
    if (!state.currentPurchaseItem) return;
    const quantity = Number($('#purchase-quantity').value);
    if (!quantity || quantity <= 0) {
      toast('올바른 수량을 입력하세요.', 'error');
      return;
    }

    const m = state.currentPurchaseItem;
    state.purchaseCart.push({
      uid: 'p' + Date.now() + Math.floor(Math.random() * 1000),
      itemId: m.itemId,
      bqms: m.bqms,
      itemName: m.itemName,
      spec: m.spec,
      isSet: m.isSet,
      components: m.components,
      quantity
    });
    renderPurchaseCart();
    toast(`${m.itemName} 담았습니다.`, 'success');

    // 다음 자재를 바로 검색할 수 있도록 검색창/선택 카드를 초기화한다.
    state.currentPurchaseItem = null;
    $('#purchase-result-card').classList.add('hidden');
    $('#purchase-search-input').value = '';
    $('#purchase-spec-search-input').value = '';
    $('#purchase-search-results').innerHTML = '';
    if (isSafetySupplyPurchase()) searchMaterials();
    $('#purchase-search-input').focus();
  }

  function renderPurchaseCart() {
    const cart = state.purchaseCart;
    $('#purchase-cart-count').textContent = cart.length;
    $('#purchase-submit-count').textContent = cart.length;

    $('#purchase-cart-section').classList.toggle('hidden', cart.length === 0);
    $('#purchase-cart-footer').classList.toggle('hidden', cart.length === 0);
    $('#view-container').classList.toggle('has-cart-footer', cart.length > 0 || state.cart.length > 0 || state.returnCart.length > 0 || state.transferCart.length > 0);

    const listEl = $('#purchase-cart-list');
    listEl.innerHTML = cart.map((c) => `
      <div class="cart-row purchase-cart-row" data-uid="${c.uid}">
        <div class="row-main">
          <span class="primary">${escapeHtml(c.itemName)}${c.spec ? ' / ' + escapeHtml(c.spec) : ''}</span>
          <span class="secondary">${escapeHtml(c.itemId)}${c.bqms ? ' · ' + escapeHtml(c.bqms) : ''}</span>
          ${setComponentsHtml_(c)}
        </div>
        <input type="number" class="input cart-qty-input" data-uid="${c.uid}" min="1" step="1" inputmode="numeric" value="${c.quantity}" aria-label="수량" />
        <button class="cart-delete-btn" data-uid="${c.uid}" aria-label="삭제">🗑️</button>
      </div>
    `).join('');
    $$('.cart-delete-btn', listEl).forEach((btn) => {
      btn.addEventListener('click', () => removeFromPurchaseCart(btn.dataset.uid));
    });
    $$('.cart-qty-input', listEl).forEach((input) => {
      input.addEventListener('change', () => updatePurchaseCartQuantity(input.dataset.uid, input.value));
      input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') input.blur();
      });
    });
  }

  function updatePurchaseCartQuantity(uid, rawValue) {
    const item = state.purchaseCart.find((c) => c.uid === uid);
    if (!item) return;
    const qty = Number(rawValue);
    if (!qty || qty <= 0) {
      toast('올바른 수량을 입력하세요.', 'error');
      renderPurchaseCart();
      return;
    }
    item.quantity = qty;
    renderPurchaseCart();
  }

  function removeFromPurchaseCart(uid) {
    state.purchaseCart = state.purchaseCart.filter((c) => c.uid !== uid);
    renderPurchaseCart();
  }

  async function submitPurchaseCart() {
    if (!state.purchaseCart.length) return;
    if (!state.site) {
      toast('사이트를 확인하세요.', 'error');
      return;
    }

    const btn = $('#purchase-submit-btn');
    btn.disabled = true;
    try {
      const payload = {
        site: state.site,
        zone: state.scanZone,
        safetyStock: state.scanZone === SAFETY_STOCK_ZONE,
        safetySupply: isSafetySupplyPurchase(),
        // 세정/수리 화면이면 서버가 구매경로에 남겨 유상 세정/수리로 제안한다.
        purchaseKind: isQuickPurchase() ? state.purchaseKind : '',
        pin: state.user.pin,
        requiredDate: $('#purchase-required-date').value,
        note1: $('#purchase-note1').value.trim(),
        note2: $('#purchase-note2').value.trim(),
        items: state.purchaseCart.map((c) => ({
          itemId: c.itemId, bqms: c.bqms, itemName: c.itemName, spec: c.spec, quantity: c.quantity
        }))
      };
      const result = await Api.postWithQueue('submitPurchase', payload);
      if (result.queued) {
        toast('오프라인 상태입니다. 온라인 복귀 시 자동으로 등록됩니다.', '');
      } else {
        const collected = (result.data && result.data.collected) || 0;
        toast(collected
          ? `구매요청 ${state.purchaseCart.length}건이 등록되었습니다. 환경안전 취합대기 ${collected}건은 자재담당자가 모아서 한 번에 구매합니다.`
          : `구매요청 ${state.purchaseCart.length}건이 등록되었습니다.`, 'success');
        if (result.data && result.data.keyFoundry) {
          toast('키파운드리 건으로 표시했습니다. 출고할 때 KEY-FOUNDRY로 따로 출고 등록됩니다.', '');
        }
      }
      state.purchaseCart = [];
      $('#purchase-required-date').value = '';
      $('#purchase-note1').value = '';
      $('#purchase-note2').value = '';
      renderPurchaseCart();
      updateOfflineBadge();
    } catch (err) {
      toast(err.message || '구매요청 처리 중 오류가 발생했습니다.', 'error');
    } finally {
      btn.disabled = false;
    }
  }

  // ------------------------- 반납(Return) -------------------------

  function bindReturn() {
    $('#return-back-btn').addEventListener('click', () => switchView('actions'));
    $('#return-scan-toggle-btn').addEventListener('click', toggleReturnScanning);
    $('#return-manual-lookup-btn').addEventListener('click', () => {
      const code = $('#return-manual-code-input').value.trim();
      if (code) handleReturnScannedCode(code);
    });
    $('#return-search-input').addEventListener('input', debounce(searchReturnMaterials, 300));
    $('#return-add-btn').addEventListener('click', addToReturnCart);
    $('#return-cancel-btn').addEventListener('click', cancelReturnSelection);
    $('#return-cart-clear-btn').addEventListener('click', () => {
      if (!state.returnCart.length) return;
      if (!confirm('담아둔 목록을 모두 삭제할까요?')) return;
      state.returnCart = [];
      renderReturnCart();
    });
    $('#return-submit-btn').addEventListener('click', submitReturnCart);
  }

  function goToReturn() {
    state.currentReturnItem = null;
    state.returnCart = [];
    $('#return-result-card').classList.add('hidden');
    $('#return-search-input').value = '';
    $('#return-search-results').innerHTML = '';
    $('#return-manual-code-input').value = '';
    clearReturnScanError();
    clearReturnLookupError();
    switchView('return');
    $('#return-context-label').textContent = `${state.site} · 반납`;
    renderReturnCart();
  }

  function toggleReturnScanning() {
    if (state.returnScanning) {
      stopReturnScanning();
    } else {
      startReturnScanning();
    }
  }

  function showReturnScanError(message) {
    const el = $('#return-scan-error-text');
    el.textContent = message;
    el.classList.remove('hidden');
  }

  function clearReturnScanError() {
    const el = $('#return-scan-error-text');
    el.textContent = '';
    el.classList.add('hidden');
  }

  function showReturnLookupError(message) {
    const el = $('#return-lookup-error');
    el.textContent = message;
    el.classList.remove('hidden');
  }

  function clearReturnLookupError() {
    const el = $('#return-lookup-error');
    el.textContent = '';
    el.classList.add('hidden');
  }

  // 입고 화면의 QR 스캔(startScanning)과 동일한 방식: html5-qrcode로 카메라를 켜고,
  // 인식되면 콜백으로 원본 텍스트를 넘긴다. 카메라는 계속 켜둔 채 연속으로 스캔하되,
  // 이미 조회 중이거나 결과 카드가 떠 있는 동안에는 새 스캔을 무시한다.
  function startReturnScanning() {
    // OCR 스캔과 같은 박스를 공유하므로, QR 스캔을 켜기 전에 OCR 스캔이 켜져 있으면 먼저 끈다.
    if (state.ocrScanning && state.ocrTarget === 'return') closeOcrCamera();
    clearReturnScanError();

    if (typeof Html5Qrcode === 'undefined') {
      showReturnScanError('QR 스캐너 라이브러리를 불러오지 못했습니다. 앱을 새로고침해 주세요.');
      toast('QR 스캐너 라이브러리를 불러오지 못했습니다.', 'error');
      return;
    }

    const isSecureContext = window.isSecureContext || ['localhost', '127.0.0.1'].includes(location.hostname);
    if (!isSecureContext || !navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      showReturnScanError('카메라를 사용하려면 HTTPS 주소로 접속해야 합니다. 자재코드를 직접 입력해 주세요.');
      toast('보안 연결(HTTPS)이 아니어서 카메라를 사용할 수 없습니다.', 'error');
      return;
    }

    $('#return-qr-reader').classList.remove('hidden');

    state.returnHtml5QrCode = new Html5Qrcode('return-qr-reader');
    state.returnHtml5QrCode
      .start(
        { facingMode: 'environment' },
        {
          fps: 10,
          qrbox: (viewfinderWidth, viewfinderHeight) => {
            const edge = Math.floor(Math.min(viewfinderWidth, viewfinderHeight) * 0.7);
            const size = Math.max(150, Math.min(edge, 300));
            return { width: size, height: size };
          }
        },
        (decodedText) => {
          if (state.returnScanBusy || state.currentReturnItem) return;
          handleReturnScannedCode(decodedText);
        },
        () => {} // 프레임마다 실패하는 것은 정상 (인식 전까지)
      )
      .then(() => {
        state.returnScanning = true;
        $('#return-scan-toggle-btn').textContent = '스캔 중지';
      })
      .catch((err) => {
        $('#return-qr-reader').classList.add('hidden');
        state.returnScanning = false;
        $('#return-scan-toggle-btn').textContent = 'QR 스캔 시작';
        const message = String((err && err.message) || err || '');
        let friendly = '카메라를 시작할 수 없습니다.';
        if (/NotAllowedError|Permission/i.test(message)) {
          friendly = '카메라 권한이 거부되었습니다. 브라우저 설정에서 카메라 접근을 허용해 주세요.';
        } else if (/NotFoundError|no camera/i.test(message)) {
          friendly = '사용 가능한 카메라를 찾을 수 없습니다.';
        } else if (/NotReadableError/i.test(message)) {
          friendly = '카메라가 다른 앱에서 사용 중입니다. 다른 앱을 종료한 후 다시 시도해 주세요.';
        }
        showReturnScanError(friendly + ' 자재코드를 직접 입력해도 됩니다.');
        toast(friendly, 'error');
      });
  }

  function stopReturnScanning() {
    if (state.returnHtml5QrCode && state.returnScanning) {
      state.returnHtml5QrCode.stop().then(() => state.returnHtml5QrCode.clear()).catch(() => {});
    }
    state.returnScanning = false;
    $('#return-qr-reader').classList.add('hidden');
    $('#return-scan-toggle-btn').textContent = 'QR 스캔 시작';
  }

  // QR/수동 입력으로 들어온 코드를 Items 시트에서 정확히 일치하는 자재코드로 조회한다.
  // 발주(구매발주및입고) 이력은 전혀 확인하지 않는다 - 반납은 발주 유무와 무관하게 처리된다.
  async function handleReturnScannedCode(rawCode) {
    const code = String(rawCode || '').trim();
    if (!code) return;
    clearReturnLookupError();
    if (DEBUG_QR) toast(`스캔된 코드: ${code}`, '');
    state.returnScanBusy = true;
    try {
      const item = await Api.get('itemByCode', { code });
      selectReturnMaterial(item);
      $('#return-manual-code-input').value = '';
    } catch (err) {
      showReturnLookupError(err.message);
      toast(err.message, 'error');
    } finally {
      state.returnScanBusy = false;
    }
  }

  // 자재명/자재코드 검색도 Items 시트(전체 자재 마스터)를 대상으로 한다 (발주 이력과 무관).
  async function searchReturnMaterials() {
    const q = $('#return-search-input').value.trim();
    const resultsEl = $('#return-search-results');
    if (!q) {
      resultsEl.innerHTML = '';
      return;
    }
    resultsEl.innerHTML = `<div class="empty-state">검색 중...</div>`;
    try {
      const rows = await Api.get('items', { q });
      if (!rows.length) {
        resultsEl.innerHTML = `<div class="empty-state">검색 결과가 없습니다.</div>`;
        return;
      }
      resultsEl.innerHTML = rows.map((it, i) => `
        <div class="item-row" data-idx="${i}">
          <div class="row-main">
            <span class="primary">${escapeHtml(it.ItemName)}</span>
            <span class="secondary">${escapeHtml(it.ItemID)}${it.Spec ? ' · ' + escapeHtml(it.Spec) : ''}</span>
          </div>
        </div>
      `).join('');
      $$('.item-row', resultsEl).forEach((row, i) => {
        row.addEventListener('click', () => selectReturnMaterial(rows[i]));
      });
    } catch (err) {
      renderApiError_(resultsEl, err, searchReturnMaterials);
    }
  }

  function selectReturnMaterial(item) {
    state.currentReturnItem = item;
    $('#return-result-card').classList.remove('hidden');
    $('#return-item-code').textContent = item.ItemID;
    $('#return-item-name').textContent = item.ItemName;
    $('#return-item-spec').textContent = item.Spec || '-';
    $('#return-quantity').value = '';
    $('#return-search-results').innerHTML = '';
  }

  function cancelReturnSelection() {
    state.currentReturnItem = null;
    $('#return-result-card').classList.add('hidden');
    $('#return-quantity').value = '';
    $('#return-manual-code-input').value = '';
  }

  function addToReturnCart() {
    if (!state.currentReturnItem) return;
    const quantity = Number($('#return-quantity').value);
    if (!quantity || quantity <= 0) {
      toast('올바른 수량을 입력하세요.', 'error');
      return;
    }

    const item = state.currentReturnItem;
    state.returnCart.push({
      uid: 'r' + Date.now() + Math.floor(Math.random() * 1000),
      itemId: item.ItemID,
      itemName: item.ItemName,
      spec: item.Spec,
      quantity
    });
    renderReturnCart();
    toast(`${item.ItemName} 담았습니다.`, 'success');

    // 다음 자재를 바로 검색할 수 있도록 검색창/선택 카드를 초기화한다.
    state.currentReturnItem = null;
    $('#return-result-card').classList.add('hidden');
    $('#return-search-input').value = '';
    $('#return-search-results').innerHTML = '';
    $('#return-manual-code-input').value = '';
    $('#return-search-input').focus();
  }

  function renderReturnCart() {
    const cart = state.returnCart;
    $('#return-cart-count').textContent = cart.length;
    $('#return-submit-count').textContent = cart.length;

    $('#return-cart-section').classList.toggle('hidden', cart.length === 0);
    $('#return-cart-footer').classList.toggle('hidden', cart.length === 0);
    $('#view-container').classList.toggle('has-cart-footer', cart.length > 0 || state.cart.length > 0 || state.purchaseCart.length > 0 || state.transferCart.length > 0);

    const listEl = $('#return-cart-list');
    listEl.innerHTML = cart.map((c) => `
      <div class="cart-row" data-uid="${c.uid}">
        <div class="row-main">
          <span class="primary">${escapeHtml(c.itemName)}${c.spec ? ' / ' + escapeHtml(c.spec) : ''}</span>
          <span class="secondary">${escapeHtml(c.itemId)} · 수량 ${Number(c.quantity).toLocaleString()}</span>
        </div>
        <button class="cart-delete-btn" data-uid="${c.uid}" aria-label="삭제">🗑️</button>
      </div>
    `).join('');
    $$('.cart-delete-btn', listEl).forEach((btn) => {
      btn.addEventListener('click', () => removeFromReturnCart(btn.dataset.uid));
    });
  }

  function removeFromReturnCart(uid) {
    state.returnCart = state.returnCart.filter((c) => c.uid !== uid);
    renderReturnCart();
  }

  async function submitReturnCart() {
    if (!state.returnCart.length) return;
    if (!state.site) {
      toast('사이트를 확인하세요.', 'error');
      return;
    }

    const btn = $('#return-submit-btn');
    btn.disabled = true;
    try {
      const payload = {
        site: state.site,
        pin: state.user.pin,
        items: state.returnCart.map((c) => ({
          itemId: c.itemId, itemName: c.itemName, spec: c.spec, quantity: c.quantity
        }))
      };
      const result = await Api.postWithQueue('stockReturn', payload);
      if (result.queued) {
        toast('오프라인 상태입니다. 온라인 복귀 시 자동으로 등록됩니다.', '');
      } else {
        toast(`반납 ${state.returnCart.length}건이 처리되었습니다.`, 'success');
        // 반납만큼 줄인 출고보충 구매 / 이미 판정돼 그대로 둔 분량 안내
        ((result.data && result.data.messages) || []).forEach((m) => toast(m, ''));
      }
      state.returnCart = [];
      renderReturnCart();
      updateOfflineBadge();
    } catch (err) {
      toast(err.message || '반납 처리 중 오류가 발생했습니다.', 'error');
    } finally {
      btn.disabled = false;
    }
  }

  // ------------------------- 건별 출고 (PER_CASE_OUT_SITES 전용) -------------------------

  function bindOrderOut() {
    $('#order-out-back-btn').addEventListener('click', () => switchView('out-mode'));
    $('#order-out-lookup-btn').addEventListener('click', lookupOrderOutItems);
    $('#order-out-no-input').addEventListener('keydown', (e) => {
      if (e.key === 'Enter') lookupOrderOutItems();
    });
    $('#order-out-scan-toggle-btn').addEventListener('click', toggleOrderOutScanning);
    $('#order-out-submit-btn').addEventListener('click', submitOrderOut);
  }

  function goToOrderOut() {
    state.orderOutNo = '';
    state.orderOutItems = [];
    $('#order-out-no-input').value = '';
    $('#order-out-list-section').classList.add('hidden');
    clearOrderOutLookupError();
    clearOrderOutScanError();
    switchView('order-out');
    $('#order-out-context-label').textContent = `${state.site} · ${state.scanZone} · 건별 출고`;
    renderOrderOutSubmitUI();
  }

  function showOrderOutLookupError(message) {
    const el = $('#order-out-lookup-error');
    el.textContent = message;
    el.classList.remove('hidden');
  }

  function clearOrderOutLookupError() {
    const el = $('#order-out-lookup-error');
    el.textContent = '';
    el.classList.add('hidden');
  }

  async function lookupOrderOutItems() {
    const orderNo = $('#order-out-no-input').value.trim();
    if (!orderNo) return;
    clearOrderOutLookupError();
    $('#order-out-list-section').classList.add('hidden');
    try {
      const rows = await Api.get('getByLineOrderNo', { site: state.site, orderNo });
      state.orderOutNo = orderNo;
      state.orderOutItems = rows.map((r) => ({
        itemId: r.itemId,
        itemName: r.itemName,
        spec: r.spec,
        bqms: r.bqms,
        requestedQty: r.requestedQty,
        quantity: r.requestedQty,
        checked: false
      }));
      $('#order-out-list-title').textContent = `${orderNo} · 자재 ${rows.length}건`;
      $('#order-out-list-section').classList.remove('hidden');
      renderOrderOutItems();
    } catch (err) {
      showOrderOutLookupError(err.message);
      toast(err.message, 'error');
    }
  }

  function renderOrderOutItems() {
    const items = state.orderOutItems;
    const listEl = $('#order-out-items');
    listEl.innerHTML = items.map((it, i) => `
      <div class="item-row" data-idx="${i}">
        <label class="item-checkbox-wrap">
          <input type="checkbox" class="order-out-item-checkbox" data-idx="${i}" ${it.checked ? 'checked' : ''} />
        </label>
        <div class="row-main">
          <span class="primary">${escapeHtml(it.itemName)}${it.spec ? ' / ' + escapeHtml(it.spec) : ''}</span>
          <span class="secondary">${escapeHtml(it.itemId)}${it.bqms ? ' · ' + escapeHtml(it.bqms) : ''} · 요청수량 ${Number(it.requestedQty).toLocaleString()}</span>
        </div>
        <input type="number" class="input order-out-item-qty" data-idx="${i}" min="1" step="1" inputmode="numeric" value="${it.quantity}" />
      </div>
    `).join('');

    $$('.order-out-item-checkbox', listEl).forEach((cb, i) => {
      cb.addEventListener('change', (e) => {
        state.orderOutItems[i].checked = e.target.checked;
        renderOrderOutSubmitUI();
      });
    });
    $$('.order-out-item-qty', listEl).forEach((input, i) => {
      input.addEventListener('input', (e) => {
        state.orderOutItems[i].quantity = Number(e.target.value) || 0;
      });
    });

    renderOrderOutSubmitUI();
  }

  function renderOrderOutSubmitUI() {
    const checkedCount = state.orderOutItems.filter((it) => it.checked).length;
    $('#order-out-submit-count').textContent = checkedCount;
    $('#order-out-cart-footer').classList.toggle('hidden', checkedCount === 0);
    $('#view-container').classList.toggle('has-cart-footer',
      checkedCount > 0 || state.cart.length > 0 || state.purchaseCart.length > 0 || state.returnCart.length > 0 || state.transferCart.length > 0);
  }

  function showOrderOutScanError(message) {
    const el = $('#order-out-scan-error-text');
    el.textContent = message;
    el.classList.remove('hidden');
  }

  function clearOrderOutScanError() {
    const el = $('#order-out-scan-error-text');
    el.textContent = '';
    el.classList.add('hidden');
  }

  function toggleOrderOutScanning() {
    if (state.orderOutScanning) {
      stopOrderOutScanning();
    } else {
      startOrderOutScanning();
    }
  }

  // QR로 스캔된 자재코드를 이미 조회된 목록(state.orderOutItems)에서 찾아 체크만 한다.
  // 반납/입고/출고 스캔과 달리 서버 조회가 필요 없어 동기적으로 즉시 처리한다.
  function startOrderOutScanning() {
    clearOrderOutScanError();

    if (typeof Html5Qrcode === 'undefined') {
      showOrderOutScanError('QR 스캐너 라이브러리를 불러오지 못했습니다. 앱을 새로고침해 주세요.');
      toast('QR 스캐너 라이브러리를 불러오지 못했습니다.', 'error');
      return;
    }

    const isSecureContext = window.isSecureContext || ['localhost', '127.0.0.1'].includes(location.hostname);
    if (!isSecureContext || !navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      showOrderOutScanError('카메라를 사용하려면 HTTPS 주소로 접속해야 합니다. 체크박스로 직접 확인해 주세요.');
      toast('보안 연결(HTTPS)이 아니어서 카메라를 사용할 수 없습니다.', 'error');
      return;
    }

    $('#order-out-qr-reader').classList.remove('hidden');

    state.orderOutHtml5QrCode = new Html5Qrcode('order-out-qr-reader');
    state.orderOutHtml5QrCode
      .start(
        { facingMode: 'environment' },
        {
          fps: 10,
          qrbox: (viewfinderWidth, viewfinderHeight) => {
            const edge = Math.floor(Math.min(viewfinderWidth, viewfinderHeight) * 0.7);
            const size = Math.max(150, Math.min(edge, 300));
            return { width: size, height: size };
          }
        },
        (decodedText) => handleOrderOutScannedCode(decodedText),
        () => {} // 프레임마다 실패하는 것은 정상 (인식 전까지)
      )
      .then(() => {
        state.orderOutScanning = true;
        $('#order-out-scan-toggle-btn').textContent = '스캔 중지';
      })
      .catch((err) => {
        $('#order-out-qr-reader').classList.add('hidden');
        state.orderOutScanning = false;
        $('#order-out-scan-toggle-btn').textContent = 'QR 스캔으로 확인';
        const message = String((err && err.message) || err || '');
        let friendly = '카메라를 시작할 수 없습니다.';
        if (/NotAllowedError|Permission/i.test(message)) {
          friendly = '카메라 권한이 거부되었습니다. 브라우저 설정에서 카메라 접근을 허용해 주세요.';
        } else if (/NotFoundError|no camera/i.test(message)) {
          friendly = '사용 가능한 카메라를 찾을 수 없습니다.';
        } else if (/NotReadableError/i.test(message)) {
          friendly = '카메라가 다른 앱에서 사용 중입니다. 다른 앱을 종료한 후 다시 시도해 주세요.';
        }
        showOrderOutScanError(friendly + ' 체크박스로 직접 확인해 주세요.');
        toast(friendly, 'error');
      });
  }

  function stopOrderOutScanning() {
    if (state.orderOutHtml5QrCode && state.orderOutScanning) {
      state.orderOutHtml5QrCode.stop().then(() => state.orderOutHtml5QrCode.clear()).catch(() => {});
    }
    state.orderOutScanning = false;
    $('#order-out-qr-reader').classList.add('hidden');
    $('#order-out-scan-toggle-btn').textContent = 'QR 스캔으로 확인';
  }

  function handleOrderOutScannedCode(rawCode) {
    const code = String(rawCode || '').trim();
    if (!code) return;
    const idx = state.orderOutItems.findIndex((it) => it.itemId === code);
    if (idx === -1) {
      toast(`목록에 없는 자재코드입니다: ${code}`, 'error');
      return;
    }
    if (state.orderOutItems[idx].checked) return; // 이미 체크된 자재는 조용히 무시
    state.orderOutItems[idx].checked = true;
    renderOrderOutItems();
    toast(`${state.orderOutItems[idx].itemName} 확인됨`, 'success');
  }

  async function submitOrderOut() {
    const items = state.orderOutItems.filter((it) => it.checked && it.quantity > 0);
    if (!items.length) return;
    if (!confirm(`선택한 ${items.length}건을 출고 처리할까요?`)) return;

    stopOrderOutScanning();

    const btn = $('#order-out-submit-btn');
    btn.disabled = true;
    try {
      const result = await Api.post('stockOutByOrder', {
        site: state.site,
        zone: state.scanZone,
        pin: state.user.pin,
        orderNo: state.orderOutNo,
        items: items.map((it) => ({ itemId: it.itemId, quantity: it.quantity }))
      });
      toast(`${result.count}건 출고 완료`, 'success');
      state.orderOutNo = '';
      state.orderOutItems = [];
      $('#order-out-no-input').value = '';
      $('#order-out-list-section').classList.add('hidden');
      renderOrderOutSubmitUI();
    } catch (err) {
      toast(err.message || '출고 처리 중 오류가 발생했습니다.', 'error');
    } finally {
      btn.disabled = false;
    }
  }

  // ------------------------- 사이트간 이관(Transfer) -------------------------

  function bindTransfer() {
    $('#transfer-menu-back-btn').addEventListener('click', () => switchView('actions'));
    $('#transfer-request-btn').addEventListener('click', goToTransferRequest);
    $('#transfer-confirm-btn').addEventListener('click', goToTransferConfirm);

    $('#transfer-request-back-btn').addEventListener('click', () => switchView('transfer-menu'));
    $('#transfer-supply-select').addEventListener('change', onTransferSupplyChange);
    $('#transfer-scan-toggle-btn').addEventListener('click', toggleTransferScanning);
    $('#transfer-search-btn').addEventListener('click', loadTransferStock);
    $('#transfer-search-input').addEventListener('keydown', (e) => {
      if (e.key === 'Enter') loadTransferStock();
    });
    $('#transfer-select-all').addEventListener('change', (e) => toggleTransferSelectAll(e.target.checked));
    $('#transfer-bulk-add-btn').addEventListener('click', openTransferBulkQuantityModal);
    $('#transfer-quantity').addEventListener('input', () => {
      const item = state.currentTransferItem;
      if (!item || item.stock == null) return;
      const v = Number($('#transfer-quantity').value);
      if (v > item.stock) {
        $('#transfer-quantity').value = item.stock;
        toast(`현재고 ${Number(item.stock).toLocaleString()}개까지 가능합니다.`, 'error');
      }
    });
    $('#transfer-add-btn').addEventListener('click', addToTransferCart);
    $('#transfer-cancel-btn').addEventListener('click', cancelTransferSelection);
    $('#transfer-cart-clear-btn').addEventListener('click', () => {
      if (!state.transferCart.length) return;
      if (!confirm('담아둔 목록을 모두 삭제할까요?')) return;
      state.transferCart = [];
      renderTransferCart();
    });
    $('#transfer-submit-btn').addEventListener('click', submitTransferCart);

    $('#transfer-confirm-back-btn').addEventListener('click', () => switchView('transfer-menu'));
  }

  // 공급사이트를 바꾸면 이전 사이트 기준으로 조회했던 재고 목록/선택은 무효이므로 비운다.
  function onTransferSupplyChange() {
    state.currentTransferItem = null;
    state.transferStockRows = [];
    state.transferSelectedIdx = new Set();
    $('#transfer-result-card').classList.add('hidden');
    $('#transfer-search-results').innerHTML = '';
    clearTransferLookupError();
    renderTransferBulkUI();
  }

  function goToTransferMenu() {
    switchView('transfer-menu');
    $('#transfer-menu-context-label').textContent = `${state.site} · 이관`;
  }

  // ----- 이관 요청 (빌리는 사이트) -----

  function goToTransferRequest() {
    state.currentTransferItem = null;
    state.transferCart = [];
    state.transferStockRows = [];
    state.transferSelectedIdx = new Set();
    state.transferSupplySite = null;
    $('#transfer-result-card').classList.add('hidden');
    $('#transfer-search-input').value = '';
    $('#transfer-search-results').innerHTML = '';
    $('#transfer-return-date').value = '';
    clearTransferScanError();
    clearTransferLookupError();
    populateTransferSupplyOptions();
    switchView('transfer-request');
    $('#transfer-request-context-label').textContent = `${state.site} · 이관 요청`;
    renderTransferBulkUI();
    renderTransferCart();
  }

  // 공급사이트 드롭다운은 현재 사이트를 제외한 나머지 사이트만 채운다.
  function populateTransferSupplyOptions() {
    const sel = $('#transfer-supply-select');
    if (!sel) return;
    const others = SITES.filter((s) => s !== state.site);
    sel.innerHTML = `<option value="">공급사이트 선택</option>` +
      others.map((s) => `<option value="${escapeHtml(s)}">${escapeHtml(s)}</option>`).join('');
  }

  function toggleTransferScanning() {
    if (state.transferScanning) stopTransferScanning();
    else startTransferScanning();
  }

  function showTransferScanError(message) {
    const el = $('#transfer-scan-error-text');
    el.textContent = message;
    el.classList.remove('hidden');
  }
  function clearTransferScanError() {
    const el = $('#transfer-scan-error-text');
    el.textContent = '';
    el.classList.add('hidden');
  }
  function showTransferLookupError(message) {
    const el = $('#transfer-lookup-error');
    el.textContent = message;
    el.classList.remove('hidden');
  }
  function clearTransferLookupError() {
    const el = $('#transfer-lookup-error');
    el.textContent = '';
    el.classList.add('hidden');
  }

  // 반납(startReturnScanning)/입고 스캔과 동일한 방식: html5-qrcode로 카메라를 켜고 인식되면
  // 원본 텍스트를 콜백으로 넘긴다. 조회 중이거나 결과 카드가 떠 있는 동안에는 새 스캔을 무시한다.
  function startTransferScanning() {
    clearTransferScanError();

    if (typeof Html5Qrcode === 'undefined') {
      showTransferScanError('QR 스캐너 라이브러리를 불러오지 못했습니다. 앱을 새로고침해 주세요.');
      toast('QR 스캐너 라이브러리를 불러오지 못했습니다.', 'error');
      return;
    }

    const isSecureContext = window.isSecureContext || ['localhost', '127.0.0.1'].includes(location.hostname);
    if (!isSecureContext || !navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      showTransferScanError('카메라를 사용하려면 HTTPS 주소로 접속해야 합니다. 자재코드를 직접 입력해 주세요.');
      toast('보안 연결(HTTPS)이 아니어서 카메라를 사용할 수 없습니다.', 'error');
      return;
    }

    $('#transfer-qr-reader').classList.remove('hidden');

    state.transferHtml5QrCode = new Html5Qrcode('transfer-qr-reader');
    state.transferHtml5QrCode
      .start(
        { facingMode: 'environment' },
        {
          fps: 10,
          qrbox: (viewfinderWidth, viewfinderHeight) => {
            const edge = Math.floor(Math.min(viewfinderWidth, viewfinderHeight) * 0.7);
            const size = Math.max(150, Math.min(edge, 300));
            return { width: size, height: size };
          }
        },
        (decodedText) => {
          if (state.transferScanBusy || state.currentTransferItem) return;
          handleTransferScannedCode(decodedText);
        },
        () => {}
      )
      .then(() => {
        state.transferScanning = true;
        $('#transfer-scan-toggle-btn').textContent = '중지';
      })
      .catch((err) => {
        $('#transfer-qr-reader').classList.add('hidden');
        state.transferScanning = false;
        $('#transfer-scan-toggle-btn').textContent = '스캔';
        const message = String((err && err.message) || err || '');
        let friendly = '카메라를 시작할 수 없습니다.';
        if (/NotAllowedError|Permission/i.test(message)) {
          friendly = '카메라 권한이 거부되었습니다. 브라우저 설정에서 카메라 접근을 허용해 주세요.';
        } else if (/NotFoundError|no camera/i.test(message)) {
          friendly = '사용 가능한 카메라를 찾을 수 없습니다.';
        } else if (/NotReadableError/i.test(message)) {
          friendly = '카메라가 다른 앱에서 사용 중입니다. 다른 앱을 종료한 후 다시 시도해 주세요.';
        }
        showTransferScanError(friendly + ' 자재코드를 직접 입력해도 됩니다.');
        toast(friendly, 'error');
      });
  }

  function stopTransferScanning() {
    if (state.transferHtml5QrCode && state.transferScanning) {
      state.transferHtml5QrCode.stop().then(() => state.transferHtml5QrCode.clear()).catch(() => {});
    }
    state.transferScanning = false;
    $('#transfer-qr-reader').classList.add('hidden');
    $('#transfer-scan-toggle-btn').textContent = '스캔';
  }

  // QR 스캔: 스캔한 코드를 검색어로 넣고 공급사이트 재고를 조회한다. 정확히 일치하는 자재가
  // 목록에 있으면 곧바로 선택 카드를 띄운다(연속 스캔은 결과 카드가 떠 있는 동안 무시됨).
  async function handleTransferScannedCode(rawCode) {
    const code = String(rawCode || '').trim();
    if (!code) return;
    const supplySite = $('#transfer-supply-select').value;
    if (!supplySite) { toast('공급사이트를 먼저 선택하세요.', 'error'); return; }
    clearTransferLookupError();
    if (DEBUG_QR) toast(`스캔된 코드: ${code}`, '');
    state.transferScanBusy = true;
    try {
      $('#transfer-search-input').value = code;
      const rows = await Api.get('getSupplySiteStock', { site: supplySite, query: code });
      state.transferStockRows = rows;
      renderTransferStockList(rows, code);
      const exact = rows.find((r) => String(r.itemId).trim() === code);
      if (exact) {
        selectTransferStock(exact);
      } else if (!rows.length) {
        showTransferLookupError(`공급사이트(${supplySite})에 재고가 있는 "${code}" 자재가 없습니다.`);
      }
    } catch (err) {
      showTransferLookupError(err.message);
      toast(err.message, 'error');
    } finally {
      state.transferScanBusy = false;
    }
  }

  // "조회" 버튼 / Enter: 공급사이트 재고를 조회한다. 검색어가 있으면 해당 자재만, 없으면
  // 현재고가 있는 전체 재고를 표시한다(현재고 0 이하 항목은 서버에서 제외됨).
  async function loadTransferStock() {
    const supplySite = $('#transfer-supply-select').value;
    if (!supplySite) { toast('공급사이트를 먼저 선택하세요.', 'error'); return; }
    const q = $('#transfer-search-input').value.trim();
    const resultsEl = $('#transfer-search-results');
    clearTransferLookupError();
    state.currentTransferItem = null;
    $('#transfer-result-card').classList.add('hidden');
    resultsEl.innerHTML = `<div class="empty-state">조회 중...</div>`;
    try {
      const rows = await Api.get('getSupplySiteStock', { site: supplySite, query: q });
      state.transferStockRows = rows;
      renderTransferStockList(rows, q);
    } catch (err) {
      state.transferStockRows = [];
      renderApiError_(resultsEl, err, loadTransferStock);
    }
  }

  function renderTransferStockList(rows, q) {
    const resultsEl = $('#transfer-search-results');
    state.transferSelectedIdx = new Set();
    if (!rows.length) {
      resultsEl.innerHTML = `<div class="empty-state">${q ? '검색 결과가 없습니다.' : '재고가 있는 자재가 없습니다.'}</div>`;
      renderTransferBulkUI();
      return;
    }
    resultsEl.innerHTML = rows.map((r, i) => `
      <div class="stock-row transfer-stock-row" data-idx="${i}">
        <label class="item-checkbox-wrap">
          <input type="checkbox" class="transfer-item-checkbox" data-idx="${i}" />
        </label>
        <div class="row-main transfer-stock-main" data-idx="${i}">
          <span class="primary">${escapeHtml(r.itemName)}</span>
          <span class="secondary">${escapeHtml(r.itemId)}${r.spec ? ' · ' + escapeHtml(r.spec) : ''}</span>
        </div>
        <div class="row-qty">${Number(r.quantity).toLocaleString()} <span class="secondary">${escapeHtml(r.unit || '')}</span></div>
      </div>
    `).join('');
    $$('.transfer-stock-main', resultsEl).forEach((el, i) => {
      el.addEventListener('click', () => selectTransferStock(rows[i]));
    });
    $$('.transfer-item-checkbox', resultsEl).forEach((cb, i) => {
      cb.addEventListener('click', (e) => e.stopPropagation());
      cb.addEventListener('change', (e) => {
        if (e.target.checked) state.transferSelectedIdx.add(i);
        else state.transferSelectedIdx.delete(i);
        renderTransferBulkUI();
      });
    });
    renderTransferBulkUI();
  }

  // 전체선택 체크박스 + "N개 선택됨 · 담기" 버튼 상태를 현재 선택 개수에 맞춰 갱신한다
  // (구매요청 화면의 renderPurchaseBulkUI와 같은 패턴).
  function renderTransferBulkUI() {
    const total = state.transferStockRows.length;
    const selected = state.transferSelectedIdx.size;

    $('#transfer-select-all-row').classList.toggle('hidden', total === 0);

    const bulkBtn = $('#transfer-bulk-add-btn');
    bulkBtn.disabled = selected === 0;
    bulkBtn.textContent = selected > 0 ? `${selected}개 선택됨 · 담기` : '선택된 자재 없음';

    const selectAllCb = $('#transfer-select-all');
    selectAllCb.checked = total > 0 && selected === total;
    selectAllCb.indeterminate = selected > 0 && selected < total;
  }

  function toggleTransferSelectAll(checked) {
    state.transferSelectedIdx = checked
      ? new Set(state.transferStockRows.map((_, i) => i))
      : new Set();
    $$('.transfer-item-checkbox', $('#transfer-search-results')).forEach((cb, i) => {
      cb.checked = state.transferSelectedIdx.has(i);
    });
    renderTransferBulkUI();
  }

  // "담기" 버튼: 선택한 자재들의 수량을 한 번에 입력받는 팝업. 각 자재는 현재고를 초과할 수 없다.
  // 확인하면 장바구니에 일괄 추가하고 선택을 초기화한다(재고 목록/조회 결과는 그대로 둔다).
  function openTransferBulkQuantityModal() {
    const items = state.transferStockRows
      .map((r, i) => ({ ...r, idx: i }))
      .filter((r) => state.transferSelectedIdx.has(r.idx));
    if (!items.length) return;

    const html = `
      <div class="modal-sheet">
        <h3>선택한 자재 수량 입력 (${items.length}개)</h3>
        <div class="list">
          ${items.map((r) => `
            <div class="bulk-qty-row" data-idx="${r.idx}">
              <div class="row-main">
                <span class="primary">${escapeHtml(r.itemName)}</span>
                <span class="secondary">${escapeHtml(r.itemId)}${r.spec ? ' · ' + escapeHtml(r.spec) : ''} · 현재고 ${Number(r.quantity).toLocaleString()}</span>
              </div>
              <input type="number" class="input bulk-qty-input" data-idx="${r.idx}" min="1" max="${Number(r.quantity) || 0}" step="1" placeholder="수량" inputmode="numeric" />
            </div>
          `).join('')}
        </div>
        <div class="modal-actions">
          <button class="btn btn-secondary" id="transfer-bulk-qty-cancel">취소</button>
          <button class="btn btn-primary" id="transfer-bulk-qty-confirm">확인</button>
        </div>
      </div>
    `;
    openModal(html);
    $('#transfer-bulk-qty-cancel').addEventListener('click', closeModal);
    $$('.bulk-qty-input').forEach((el) => {
      el.addEventListener('input', () => {
        const max = Number(el.max) || 0;
        if (max > 0 && Number(el.value) > max) {
          el.value = max;
          toast(`현재고 ${max.toLocaleString()}개까지 가능합니다.`, 'error');
        }
      });
    });
    $('#transfer-bulk-qty-confirm').addEventListener('click', () => {
      const picked = [];
      for (const el of $$('.bulk-qty-input')) {
        const idx = Number(el.dataset.idx);
        const row = state.transferStockRows[idx];
        const qty = Number(el.value);
        const max = Number(row.quantity) || 0;
        if (!qty || qty <= 0) {
          toast(`${row.itemName}의 수량을 입력하세요.`, 'error');
          return;
        }
        if (qty > max) {
          toast(`${row.itemName}: 현재고(${max.toLocaleString()})를 초과할 수 없습니다.`, 'error');
          return;
        }
        picked.push({ row, qty });
      }

      picked.forEach(({ row, qty }) => {
        state.transferCart.push({
          uid: 't' + Date.now() + Math.floor(Math.random() * 1000) + row.itemId,
          itemId: row.itemId,
          itemName: row.itemName,
          spec: row.spec,
          quantity: qty
        });
      });
      renderTransferCart();
      closeModal();
      toast(`${picked.length}개 자재를 담았습니다.`, 'success');

      state.transferSelectedIdx = new Set();
      $$('.transfer-item-checkbox', $('#transfer-search-results')).forEach((cb) => (cb.checked = false));
      renderTransferBulkUI();
    });
  }

  function selectTransferStock(row) {
    const stock = Number(row.quantity) || 0;
    state.currentTransferItem = {
      itemId: row.itemId,
      itemName: row.itemName,
      spec: row.spec,
      unit: row.unit || '',
      stock
    };
    $('#transfer-result-card').classList.remove('hidden');
    $('#transfer-item-code').textContent = row.itemId;
    $('#transfer-item-name').textContent = row.itemName;
    $('#transfer-item-spec').textContent = row.spec || '-';
    $('#transfer-item-stock').textContent = `${stock.toLocaleString()}${row.unit ? ' ' + row.unit : ''}`;
    $('#transfer-quantity').value = '';
    $('#transfer-quantity').max = stock;
  }

  function cancelTransferSelection() {
    state.currentTransferItem = null;
    $('#transfer-result-card').classList.add('hidden');
    $('#transfer-quantity').value = '';
  }

  function addToTransferCart() {
    if (!state.currentTransferItem) return;
    const item = state.currentTransferItem;
    const quantity = Number($('#transfer-quantity').value);
    if (!quantity || quantity <= 0) {
      toast('올바른 수량을 입력하세요.', 'error');
      return;
    }
    if (item.stock != null && quantity > item.stock) {
      toast(`현재고(${Number(item.stock).toLocaleString()})를 초과할 수 없습니다.`, 'error');
      return;
    }

    state.transferCart.push({
      uid: 't' + Date.now() + Math.floor(Math.random() * 1000),
      itemId: item.itemId,
      itemName: item.itemName,
      spec: item.spec,
      quantity
    });
    renderTransferCart();
    toast(`${item.itemName} 담았습니다.`, 'success');

    // 목록은 그대로 두어 같은 조회 결과에서 다른 자재를 이어서 담을 수 있게 한다.
    state.currentTransferItem = null;
    $('#transfer-result-card').classList.add('hidden');
    $('#transfer-quantity').value = '';
  }

  function renderTransferCart() {
    const cart = state.transferCart;
    $('#transfer-cart-count').textContent = cart.length;
    $('#transfer-submit-count').textContent = cart.length;

    $('#transfer-cart-section').classList.toggle('hidden', cart.length === 0);
    $('#transfer-cart-footer').classList.toggle('hidden', cart.length === 0);
    $('#view-container').classList.toggle('has-cart-footer',
      cart.length > 0 || state.cart.length > 0 || state.purchaseCart.length > 0 || state.returnCart.length > 0);

    const listEl = $('#transfer-cart-list');
    listEl.innerHTML = cart.map((c) => `
      <div class="cart-row" data-uid="${c.uid}">
        <div class="row-main">
          <span class="primary">${escapeHtml(c.itemName)}${c.spec ? ' / ' + escapeHtml(c.spec) : ''}</span>
          <span class="secondary">${escapeHtml(c.itemId)} · 수량 ${Number(c.quantity).toLocaleString()}</span>
        </div>
        <button class="cart-delete-btn" data-uid="${c.uid}" aria-label="삭제">🗑️</button>
      </div>
    `).join('');
    $$('.cart-delete-btn', listEl).forEach((btn) => {
      btn.addEventListener('click', () => removeFromTransferCart(btn.dataset.uid));
    });
  }

  function removeFromTransferCart(uid) {
    state.transferCart = state.transferCart.filter((c) => c.uid !== uid);
    renderTransferCart();
  }

  async function submitTransferCart() {
    if (!state.transferCart.length) return;
    const supplySite = $('#transfer-supply-select').value;
    if (!supplySite) { toast('공급사이트를 선택하세요.', 'error'); return; }
    if (supplySite === state.site) { toast('현재 사이트는 공급사이트로 선택할 수 없습니다.', 'error'); return; }
    const returnDate = $('#transfer-return-date').value;
    if (!returnDate) { toast('반납예정일을 입력하세요.', 'error'); return; }

    const btn = $('#transfer-submit-btn');
    btn.disabled = true;
    try {
      const payload = {
        site: state.site,
        supplySite,
        pin: state.user.pin,
        returnDate,
        items: state.transferCart.map((c) => ({
          itemId: c.itemId, itemName: c.itemName, spec: c.spec, quantity: c.quantity
        }))
      };
      const result = await Api.postWithQueue('requestTransfer', payload);
      if (result.queued) {
        toast('오프라인 상태입니다. 온라인 복귀 시 자동으로 등록됩니다.', '');
      } else {
        const no = result.data && result.data.transferNo ? ` (${result.data.transferNo})` : '';
        toast(`이관 요청 ${state.transferCart.length}건이 등록되었습니다.${no}`, 'success');
      }
      state.transferCart = [];
      $('#transfer-return-date').value = '';
      renderTransferCart();
      updateOfflineBadge();
    } catch (err) {
      toast(err.message || '이관 요청 처리 중 오류가 발생했습니다.', 'error');
    } finally {
      btn.disabled = false;
    }
  }

  // ----- 이관 요청 확인 (공급사이트 담당자 + 반납) -----

  function goToTransferConfirm() {
    switchView('transfer-confirm');
    $('#transfer-confirm-context-label').textContent = `${state.site} · 이관 요청 확인`;
    loadTransferList();
  }

  async function loadTransferList() {
    if (!state.site) return;
    const incomingEl = $('#transfer-incoming-list');
    incomingEl.innerHTML = `<div class="empty-state">불러오는 중...</div>`;
    $('#transfer-approved-list').innerHTML = '';
    $('#transfer-returnable-list').innerHTML = '';
    try {
      const data = await Api.get('transferList', { site: state.site });
      state.transferListData = data || { incoming: [], approvedOutgoing: [], returnable: [] };
      renderTransferConfirm();
    } catch (err) {
      renderApiError_(incomingEl, err, loadTransferList);
    }
  }

  // 승인/거절은 관리자·자재담당자만(canManageInbound 재사용). 반납은 빌린 사이트의 누구나 가능.
  function renderTransferConfirm() {
    const data = state.transferListData || {};
    const incoming = data.incoming || [];
    const approvedOutgoing = data.approvedOutgoing || [];
    const returnable = data.returnable || [];
    const canManage = canManageInbound();

    $('#transfer-incoming-list').innerHTML = incoming.length
      ? incoming.map((r) => `
        <div class="card transfer-card" data-row-index="${r.rowIndex}">
          <div class="inbound-card-top">
            <div class="row-main">
              <span class="primary">${escapeHtml(r.itemName)}</span>
              <span class="secondary">${escapeHtml(r.itemId)}${r.spec ? ' · ' + escapeHtml(r.spec) : ''}</span>
            </div>
            <span class="po-status-tag po-status-waiting">요청</span>
          </div>
          <div class="transfer-card-meta">
            <span>이관번호 ${escapeHtml(r.transferNo)}</span>
            <span>· 요청사이트 ${escapeHtml(r.reqSite)}</span>
            <span>· 수량 ${Number(r.quantity).toLocaleString()}${r.unit ? ' ' + escapeHtml(r.unit) : ''}</span>
            ${r.returnDate ? `<span>· 반납예정 ${escapeHtml(r.returnDate)}</span>` : ''}
          </div>
          ${canManage ? `
            <div class="inbound-card-actions" style="grid-template-columns: repeat(2, 1fr);">
              <button type="button" class="btn btn-small btn-primary transfer-approve-btn" data-row-index="${r.rowIndex}">승인</button>
              <button type="button" class="btn btn-small btn-danger transfer-reject-btn" data-row-index="${r.rowIndex}">거절</button>
            </div>
          ` : `<div class="muted">승인 / 거절은 관리자·자재담당자만 가능합니다.</div>`}
        </div>
      `).join('')
      : `<div class="empty-state">들어온 이관 요청이 없습니다.</div>`;

    $('#transfer-approved-list').innerHTML = approvedOutgoing.length
      ? approvedOutgoing.map((r) => {
        const returned = r.status === '반납';
        return `
        <div class="card transfer-card">
          <div class="inbound-card-top">
            <div class="row-main">
              <span class="primary">${escapeHtml(r.itemName)}</span>
              <span class="secondary">${escapeHtml(r.itemId)}${r.spec ? ' · ' + escapeHtml(r.spec) : ''}</span>
            </div>
            <span class="po-status-tag ${returned ? 'po-status-done' : 'po-status-applied'}">${returned ? '반납완료' : '승인'}</span>
          </div>
          <div class="transfer-card-meta">
            <span>이관번호 ${escapeHtml(r.transferNo)}</span>
            <span>· 요청사이트 ${escapeHtml(r.reqSite)}</span>
            <span>· 수량 ${Number(r.quantity).toLocaleString()}</span>
            ${r.approvedDate ? `<span>· 승인일 ${escapeHtml(r.approvedDate)}</span>` : ''}
            ${r.returnDate ? `<span>· 반납예정 ${escapeHtml(r.returnDate)}</span>` : ''}
            ${returned && r.returnedDate ? `<span>· 반납일 ${escapeHtml(r.returnedDate)}</span>` : ''}
          </div>
        </div>
      `;
      }).join('')
      : `<div class="empty-state">승인된 건이 없습니다.</div>`;

    $('#transfer-returnable-list').innerHTML = returnable.length
      ? returnable.map((r) => `
        <div class="card transfer-card" data-row-index="${r.rowIndex}">
          <div class="inbound-card-top">
            <div class="row-main">
              <span class="primary">${escapeHtml(r.itemName)}</span>
              <span class="secondary">${escapeHtml(r.itemId)}${r.spec ? ' · ' + escapeHtml(r.spec) : ''}</span>
            </div>
            <span class="po-status-tag po-status-applied">승인</span>
          </div>
          <div class="transfer-card-meta">
            <span>이관번호 ${escapeHtml(r.transferNo)}</span>
            <span>· 공급사이트 ${escapeHtml(r.supplySite)}</span>
            <span>· 수량 ${Number(r.quantity).toLocaleString()}</span>
            ${r.returnDate ? `<span>· 반납예정 ${escapeHtml(r.returnDate)}</span>` : ''}
          </div>
          <div class="inbound-card-actions" style="grid-template-columns: 1fr;">
            <button type="button" class="btn btn-small btn-primary transfer-return-btn" data-row-index="${r.rowIndex}">반납</button>
          </div>
        </div>
      `).join('')
      : `<div class="empty-state">반납할 이관 건이 없습니다.</div>`;

    $$('.transfer-approve-btn').forEach((b) => b.addEventListener('click', onTransferApprove));
    $$('.transfer-reject-btn').forEach((b) => b.addEventListener('click', onTransferReject));
    $$('.transfer-return-btn').forEach((b) => b.addEventListener('click', onTransferReturn));
  }

  async function onTransferApprove(e) {
    const rowIndex = Number(e.currentTarget.dataset.rowIndex);
    if (!confirm('이관 요청을 승인하시겠습니까? 공급사이트 재고가 줄고 요청사이트 재고가 늘어납니다.')) return;
    e.currentTarget.disabled = true;
    try {
      const data = await Api.post('approveTransfer', { site: state.site, rowIndex, pin: state.user.pin });
      state.transferListData = data;
      renderTransferConfirm();
      toast('승인되었습니다.', 'success');
    } catch (err) {
      toast(err.message || '승인 중 오류가 발생했습니다.', 'error');
      loadTransferList();
    }
  }

  async function onTransferReject(e) {
    const rowIndex = Number(e.currentTarget.dataset.rowIndex);
    if (!confirm('이관 요청을 거절하시겠습니까?')) return;
    e.currentTarget.disabled = true;
    try {
      const data = await Api.post('rejectTransfer', { site: state.site, rowIndex, pin: state.user.pin });
      state.transferListData = data;
      renderTransferConfirm();
      toast('거절되었습니다.', 'success');
    } catch (err) {
      toast(err.message || '거절 중 오류가 발생했습니다.', 'error');
      loadTransferList();
    }
  }

  function onTransferReturn(e) {
    const rowIndex = Number(e.currentTarget.dataset.rowIndex);
    const row = (state.transferListData.returnable || []).find((r) => r.rowIndex === rowIndex);
    if (row) openTransferReturnModal(row);
  }

  // "반납" 버튼: 반납 수량 입력 팝업. 확인 시 요청사이트(빌린 곳) 재고가 줄고 공급사이트 재고가
  // 늘어난다. 기본값은 이관수량 전체이며, 이관수량을 넘겨 입력할 수 없다.
  function openTransferReturnModal(row) {
    const maxQty = Math.max(0, Number(row.quantity) || 0);
    const html = `
      <div class="modal-sheet">
        <h3>반납 처리</h3>
        <p class="muted">${escapeHtml(row.itemName)} (${escapeHtml(row.itemId)})</p>
        <p class="muted">이관번호 ${escapeHtml(row.transferNo)} · 공급사이트 ${escapeHtml(row.supplySite)} · 이관수량 ${maxQty.toLocaleString()}</p>
        <label class="field-label">반납 수량</label>
        <input type="number" id="transfer-return-qty" class="input" min="1" max="${maxQty}" step="1" inputmode="numeric" value="${maxQty}" />
        <div class="modal-actions">
          <button class="btn btn-secondary" id="transfer-return-cancel">취소</button>
          <button class="btn btn-primary" id="transfer-return-confirm">확인</button>
        </div>
      </div>
    `;
    openModal(html);
    const qtyInput = $('#transfer-return-qty');
    const confirmBtn = $('#transfer-return-confirm');
    let submitting = false;
    $('#transfer-return-cancel').addEventListener('click', closeModal);
    qtyInput.addEventListener('input', () => {
      const val = Number(qtyInput.value);
      if (val > maxQty) {
        qtyInput.value = maxQty;
        toast(`최대 ${maxQty.toLocaleString()}개까지 반납 가능합니다.`, 'error');
      }
    });
    confirmBtn.addEventListener('click', async () => {
      if (submitting) return;
      let qty = Number(qtyInput.value);
      if (!qty || qty <= 0) {
        toast('올바른 수량을 입력하세요.', 'error');
        return;
      }
      if (qty > maxQty) {
        qty = maxQty;
        qtyInput.value = maxQty;
        toast(`최대 ${maxQty.toLocaleString()}개까지 반납 가능합니다.`, 'error');
      }
      submitting = true;
      confirmBtn.disabled = true;
      try {
        const data = await Api.post('returnTransfer', { site: state.site, rowIndex: row.rowIndex, quantity: qty, pin: state.user.pin });
        state.transferListData = data;
        renderTransferConfirm();
        toast('반납 처리되었습니다.', 'success');
        closeModal();
      } catch (err) {
        toast(err.message || '반납 처리 중 오류가 발생했습니다.', 'error');
      } finally {
        submitting = false;
        confirmBtn.disabled = false;
      }
    });
  }

  // ------------------------- 자재 목록 -------------------------

  function bindItems() {
    $('#items-search').addEventListener('input', debounce(loadItems, 300));
    $('#new-item-btn').addEventListener('click', openNewItemModal);
  }

  async function loadItems() {
    const listEl = $('#items-list');
    listEl.innerHTML = `<div class="empty-state">불러오는 중...</div>`;
    try {
      const items = await Api.get('items', { q: $('#items-search').value });
      if (!items.length) {
        listEl.innerHTML = `<div class="empty-state">등록된 자재가 없습니다.</div>`;
        return;
      }
      listEl.innerHTML = items.map((it) => `
        <div class="item-row" data-id="${escapeHtml(it.ItemID)}" data-name="${escapeHtml(it.ItemName)}">
          <div class="row-main">
            <span class="primary">${escapeHtml(it.ItemName)}</span>
            <span class="secondary">${escapeHtml(it.ItemID)}${it.Spec ? ' · ' + escapeHtml(it.Spec) : ''}${it.Category ? ' · ' + escapeHtml(it.Category) : ''}</span>
          </div>
          <button class="btn btn-secondary btn-small qr-view-btn">QR 라벨</button>
        </div>
      `).join('');
      $$('.qr-view-btn', listEl).forEach((btn) => {
        btn.addEventListener('click', (e) => {
          const row = e.target.closest('.item-row');
          openQrLabelModal(row.dataset.id, row.dataset.name);
        });
      });
    } catch (err) {
      renderApiError_(listEl, err, loadItems);
    }
  }

  function openNewItemModal() {
    const html = `
      <div class="modal-sheet">
        <h3>신규 자재 등록</h3>
        <label class="field-label">자재명 *</label>
        <input type="text" id="ni-name" class="input" placeholder="예: 6mm 볼트" />
        <label class="field-label">규격</label>
        <input type="text" id="ni-spec" class="input" placeholder="예: M6x20" />
        <label class="field-label">단위</label>
        <input type="text" id="ni-unit" class="input" placeholder="예: EA, box, kg" />
        <label class="field-label">분류</label>
        <input type="text" id="ni-category" class="input" placeholder="예: 볼트류" />
        <div class="modal-actions">
          <button class="btn btn-secondary" id="ni-cancel">취소</button>
          <button class="btn btn-primary" id="ni-save">등록</button>
        </div>
      </div>
    `;
    const overlay = openModal(html);
    $('#ni-cancel').addEventListener('click', closeModal);
    $('#ni-save').addEventListener('click', async () => {
      const itemName = $('#ni-name').value.trim();
      if (!itemName) { toast('자재명을 입력하세요.', 'error'); return; }
      const payload = {
        itemName,
        spec: $('#ni-spec').value.trim(),
        unit: $('#ni-unit').value.trim(),
        category: $('#ni-category').value.trim(),
        pin: state.user.pin
      };
      try {
        const { itemId } = await Api.post('addItem', payload);
        closeModal();
        toast('자재가 등록되었습니다.', 'success');
        loadItems();
        openQrLabelModal(itemId, itemName);
      } catch (err) {
        toast(err.message, 'error');
      }
    });
  }

  function openQrLabelModal(itemId, itemName) {
    const html = `
      <div class="modal-sheet">
        <h3>QR 라벨</h3>
        <div class="qr-label-preview">
          <canvas id="qr-canvas"></canvas>
          <div class="qr-item-name">${escapeHtml(itemName)}</div>
          <div class="qr-item-id">${escapeHtml(itemId)}</div>
        </div>
        <div class="modal-actions">
          <button class="btn btn-secondary" id="qr-download">다운로드</button>
          <button class="btn btn-secondary" id="qr-print">인쇄</button>
        </div>
        <div class="modal-actions">
          <button class="btn btn-primary btn-block" id="qr-close">닫기</button>
        </div>
      </div>
    `;
    openModal(html);
    const canvas = $('#qr-canvas');
    QRCode.toCanvas(canvas, itemId, { width: 220, margin: 1 }, (err) => {
      if (err) toast('QR 생성 실패: ' + err, 'error');
    });
    $('#qr-close').addEventListener('click', closeModal);
    $('#qr-download').addEventListener('click', () => {
      const link = document.createElement('a');
      link.download = `qr-${itemId}.png`;
      link.href = canvas.toDataURL('image/png');
      link.click();
    });
    $('#qr-print').addEventListener('click', () => {
      const dataUrl = canvas.toDataURL('image/png');
      const w = window.open('', '_blank');
      w.document.write(`
        <html><head><title>${escapeHtml(itemId)}</title></head>
        <body style="text-align:center;font-family:sans-serif;padding:20px;">
          <img src="${dataUrl}" style="width:220px;" />
          <p style="font-weight:bold;">${escapeHtml(itemName)}</p>
          <p style="font-family:monospace;">${escapeHtml(itemId)}</p>
          <script>window.onload = () => window.print();</script>
        </body></html>
      `);
      w.document.close();
    });
  }

  // ------------------------- 입고확인 -------------------------

  // 상단 건수 표시 순서 + 각 상태의 배지/타일 색상 접미사(css의 po-status-*, summary-* 클래스와 대응).
  // 하이닉스 5단계: 구매보류는 없앴다. 키는 서버(Code.gs computeInboundStatus_)의 내부 값이고,
  // 화면·다운로드에는 INBOUND_STATUS_LABELS의 이름으로 보인다('재고확인중' → '입고 요청', '재고사용' → '출고 가능').
  const INBOUND_STATUS_KEYS = ['재고확인중', '취합대기', '재고사용', '부분출고', '구매대기', '구매완료', '부분입고', '입고완료', '출고완료', '보충안함'];
  const INBOUND_STATUS_LABELS = {
    '재고확인중': '입고 요청',
    '재고사용': '출고 가능',
    '보충안함': '보충 안 함'
  };
  const INBOUND_STATUS_SUFFIX = {
    '재고확인중': 'checking',
    '취합대기': 'collect',
    '구매대기': 'waiting',
    '구매완료': 'applied',
    '부분입고': 'partial',
    '입고완료': 'done',
    '재고사용': 'stock',
    '부분출고': 'partial-out',
    '출고완료': 'shipped',
    '보충안함': 'hold',
    '취소': 'cancelled'
  };
  // 상태 내부 값 → 화면 표시 이름.
  function statusLabel_(status) {
    return INBOUND_STATUS_LABELS[status] || status || '';
  }
  // 카드 배지 문구: [출고+보충] 행은 "출고 가능 · 구매대기"처럼 출고 단계와 구매 단계를 함께,
  // 직접출고·재고보충 행의 구매 안 함(O)은 '보충 안 함'.
  function inboundStatusText_(r) {
    if (r.refill && r.status !== '취소') return `${statusLabel_(r.outStatus || '재고사용')} · ${statusLabel_(r.status)}`;
    if (r.category === '보충안함') return statusLabel_('보충안함');
    return statusLabel_(r.status);
  }
  // 판정 버튼(updateStockUsage value) 표시 이름. REFILL = 출고+보충(재고사용 X + 보충 Y).
  const INBOUND_STOCK_ACTION_LABELS = { REFILL: '출고+보충', O: '출고만', X: '구매필요' };
  // 구매요청번호가 등록되어(구매완료 계열) 이후로 넘어간 상태에서는 판정 버튼을 모두 잠근다 —
  // 서버(updateStockUsage_)도 같은 목록으로 한 번 더 검증한다. 출고가 시작된 건(출고수량 > 0)도 잠근다.
  const STOCK_USAGE_LOCKED_STATUSES = ['구매완료', '부분입고', '입고완료', '부분출고', '출고완료', '구매만완료'];
  // ERP 청구서가 등록된(대기/등록중/완료) 행은 판정을 바꾸지 않는다(서버 ERP_LOCKED_STATUSES).
  const ERP_LOCKED_STATUSES_VIEW = ['대기', '등록중', '완료'];

  function canManageInbound() {
    return !!(state.user && (state.user.role === '자재담당자' || state.user.role === '관리자' || state.user.role === '자재관리자'));
  }

  // 청구서 관리 메뉴: 관리자(전체 사이트) / 자재관리자(Users 시트 '사이트' 열의 사이트). 서버(Erp.gs erpAccess_)가 다시 검증한다.
  function canUseErp() {
    return !!(state.user && (state.user.role === '관리자' || state.user.role === '자재관리자'));
  }

  // 입고/출고 2단계 처리에서 백그라운드 저장(inboundByManager/outboundComplete)이 아직 끝나지 않은
  // 행(rowIndex). 화면은 이미 낙관적으로 바뀌었지만 시트는 그대로라, 그 사이 수정/입고/출고를 누르면
  // 서버가 저장 전 상태로 판단한다 — 저장이 끝날 때까지 해당 카드의 버튼을 잠근다.
  const inboundSavingRows = new Set();

  // '최종입고일'/'최종출고일'이 오늘 날짜와 같은지 로컬 기준으로 확인한다.
  // 입고완료/부분출고/출고완료 건의 "수정" 버튼은 당일 건에서만 활성화한다(서버에서도 다시 검증).
  // 서버는 'yyyy-MM-dd' 문자열로 보내지만, 시트 Date가 JSON ISO 문자열(2026-11-01T15:00:00.000Z)로
  // 오는 경우도 로컬 날짜로 바꿔 비교한다.
  function isTodayDateStr_(dateStr) {
    if (!dateStr) return false;
    const s = String(dateStr).trim();
    if (s.indexOf('T') !== -1) {
      const d = new Date(s);
      if (!isNaN(d.getTime())) return localDateStr_(d) === todayDateStr_();
    }
    return s === todayDateStr_();
  }

  function localDateStr_(d) {
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  }

  // 출고 가능 수량(누적 상한 - 누적출고수량). 서버 값이 없으면(구버전 응답) 같은 규칙으로 계산한다:
  // 출고 가능(O)·출고+보충 건은 요청수량, 그 외는 누적입고수량이 상한이다.
  function shipLimitOf_(r) {
    if (r.shipLimitQty != null) return Number(r.shipLimitQty) || 0;
    const requested = Number(r.requestedQty) || 0;
    if (String(r.stockUse || '').trim().toUpperCase() === 'O' || r.refill) return requested;
    return Math.max(0, Math.min(Number(r.cumulativeQty) || 0, requested));
  }

  function shippableOf_(r) {
    return Math.max(0, shipLimitOf_(r) - (Number(r.shippedQty) || 0));
  }

  // 오늘 날짜를 서버(Utilities.formatDate(..., 'yyyy-MM-dd'))와 같은 형식으로 반환한다.
  // 입고/출고완료 낙관적 업데이트에서 최종입고일/최종출고일을 미리 채워 넣는 데 쓴다.
  function todayDateStr_() {
    const d = new Date();
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  }

  function bindInboundCheck() {
    $('#inbound-search-btn').addEventListener('click', loadInboundCheck);
    ['#inbound-search-input', '#inbound-date-start', '#inbound-date-end', '#inbound-material-input'].forEach((sel) => {
      $(sel).addEventListener('keydown', (e) => {
        if (e.key === 'Enter') loadInboundCheck();
      });
    });
    $$('.inbound-view-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const mode = btn.dataset.mode;
        if (state.inboundViewMode === mode) return;
        state.inboundViewMode = mode;
        state.inboundLineOrderFilter = null;
        state.inboundPurchaseReqFilter = null;
        state.inboundZoneFilter = null;
        updateInboundViewToggleUi();
        renderInboundView();
      });
    });
  }

  // [요약]/[상세] 전환 버튼의 활성 표시만 갱신한다 (데이터는 그대로, 렌더링은 renderInboundView가 담당).
  function updateInboundViewToggleUi() {
    $$('.inbound-view-btn').forEach((btn) => {
      btn.classList.toggle('is-active', btn.dataset.mode === state.inboundViewMode);
    });
  }

  // 요약 표/상세 카드 목록 중 state.inboundViewMode에 해당하는 쪽만 보이게 전환한다 (내용은 건드리지 않음).
  function setInboundViewVisibility() {
    const isSummary = state.inboundViewMode === 'summary';
    $('#inbound-summary-table').classList.toggle('hidden', !isSummary);
    $('#inbound-summary').classList.toggle('hidden', isSummary);
    $('#inbound-list').classList.toggle('hidden', isSummary);
  }

  // 현재 state.inboundViewMode에 맞춰 요약 표/상세 카드 목록 중 하나만 보이게 하고 그 내용을 그린다.
  // 검색 결과(state.inboundRows/inboundSummaryRows)는 요약/상세 모두 fetchInboundRows()가 한 번에
  // 채워두므로, 전환 버튼을 누를 때는 재조회 없이 이 함수만 다시 호출하면 된다.
  function renderInboundView() {
    setInboundViewVisibility();
    if (state.inboundViewMode === 'summary') {
      renderInboundSummaryTable();
    } else {
      renderInboundSummary();
      renderInboundList();
    }
  }

  // 라인 드롭다운은 사이트마다 목록이 달라서, 입고확인 화면에 들어갈 때마다(사이트가 바뀌었을
  // 수 있으므로) 현재 사이트 기준으로 다시 채운다.
  // 안전용품 옵션은 모든 역할에게(라인담당자도 안전용품구매를 하므로), 안전재고 옵션은
  // 관리자/자재담당자에게만 보인다 — 전체 라인(빈 값) 선택 시에는 서버가 라인으로 필터링하지
  // 않으므로 권한과 무관하게 안전재고/안전용품 건이 이미 포함되어 있다.
  // 하이닉스: 라인 대신 '구분'(구매경로) 필터 — 직접출고/재고보충/세정/수리/안전용품(+안전재고: 켜 둔 경우만).
  // 하이닉스 6단계: 라인이 있는 사이트(청주)는 같은 선택칸 맨 앞에 라인(M11/M15)이 들어간다 — 전체/M11/M15/직접출고/…
  //   (서버 poRowMatchesZone_: 라인 값은 '라인' 열, 구분 값은 구매경로 열로 거른다.)
  function populateInboundZoneOptions() {
    const sel = $('#inbound-zone-select');
    if (!sel) return;
    const zones = (ZONES[state.site] || []).slice();
    const label = $('#inbound-zone-label');
    if (label) label.textContent = zones.length ? '라인 / 구분 (선택)' : '구분 (선택)';
    zones.push(ROUTE_REPLENISH, ROUTE_STOCK_REFILL, ROUTE_CLEANING, ROUTE_REPAIR, SAFETY_SUPPLY_ZONE, ROUTE_SUB_CODE);
    if (SAFETY_STOCK_ENABLED && canManageInbound()) zones.push(SAFETY_STOCK_ZONE);
    const current = sel.value;
    sel.innerHTML = `<option value="">전체</option>` +
      zones.map((z) => `<option value="${escapeHtml(z)}">${escapeHtml(z)}</option>`).join('');
    sel.value = zones.includes(current) ? current : '';
  }

  // 검색 버튼/Enter로 호출: 새 검색이므로 상태 필터를 초기화한다.
  async function loadInboundCheck() {
    if (!state.site) return;
    state.inboundFilter = null;
    state.inboundLineOrderFilter = null;
    state.inboundPurchaseReqFilter = null;
    state.inboundZoneFilter = null;
    await fetchInboundRows();
  }

  // 라인담당자는 본인이 신청한 건만 보면 되므로 이름을 자동으로 채워 주고,
  // 그 외 역할(관리자/자재담당자 등)은 여러 사람의 신청을 함께 봐야 하므로 공란으로 둔다.
  function fillInboundNameByRole() {
    const input = $('#inbound-search-input');
    if (!input) return;
    input.value = (state.user && state.user.role === '라인담당자') ? (state.user.name || '') : '';
  }

  // 입고확인 탭 진입 시 호출된다. 자동 조회는 하지 않고 검색 버튼을 눌러야만 조회한다.
  // 라인 드롭다운은 매번 현재 사이트 기준으로 다시 채우고, 이름 입력란은 역할에 따라 채우거나 비운다.
  // 마지막으로 데이터를 불러온 사이트와 현재 사이트가 다르면(= 그 사이 사이트가 바뀌었으면)
  // 이전 사이트의 검색 조건/결과가 남아있지 않도록 검색창/목록을 초기화한다.
  async function enterInboundCheck() {
    if (state.site && state.inboundLoadedSite !== state.site) {
      $('#inbound-date-start').value = '';
      $('#inbound-date-end').value = '';
      $('#inbound-zone-select').value = '';
      $('#inbound-material-input').value = '';
      state.inboundLoadedSite = state.site;
      state.inboundRows = [];
      state.inboundSummaryRows = [];
      state.inboundFilter = null;
      state.inboundLineOrderFilter = null;
      state.inboundPurchaseReqFilter = null;
      state.inboundZoneFilter = null;
      state.inboundViewMode = 'summary';
      updateInboundViewToggleUi();
      $('#inbound-summary').classList.add('hidden');
      $('#inbound-summary').innerHTML = '';
      $('#inbound-summary-table').innerHTML = `<div class="empty-state">검색 버튼을 눌러 조회하세요.</div>`;
      $('#inbound-list').innerHTML = `<div class="empty-state">검색 버튼을 눌러 조회하세요.</div>`;
      setInboundViewVisibility();
    }
    populateInboundZoneOptions();
    fillInboundNameByRole();
  }

  // 서버에서 다시 불러와 현재 상태 필터를 유지한 채 화면을 갱신한다.
  // 재고사용/구매필요/입고/출고완료/취소 처리 직후에도 이 함수로 최신 상태를 반영한다.
  // 이름/날짜/라인을 모두 비워두면(= 전체 라인) 조건 없이 전체 데이터를 검색하며,
  // 서버는 상태별로 각각 최근 100건까지만 반환한다(전체 합산 제한은 없음).
  async function fetchInboundRows() {
    if (!state.site) return;
    const name = $('#inbound-search-input').value.trim();
    const startDate = $('#inbound-date-start').value;
    const endDate = $('#inbound-date-end').value;
    const zone = $('#inbound-zone-select').value;
    const materialQuery = $('#inbound-material-input').value.trim();
    const listEl = $('#inbound-list');
    const tableEl = $('#inbound-summary-table');
    listEl.innerHTML = `<div class="empty-state">불러오는 중...</div>`;
    tableEl.innerHTML = `<div class="empty-state">불러오는 중...</div>`;
    $('#inbound-summary').classList.add('hidden');
    try {
      const result = await Api.get('checkInbound', { site: state.site, name, startDate, endDate, zone, materialQuery });
      state.inboundRows = result.detail || [];
      state.inboundSummaryRows = result.summary || [];
      state.inboundSetGroups = result.setGroups || {};
      renderInboundView();
    } catch (err) {
      state.inboundRows = [];
      state.inboundSummaryRows = [];
      renderApiError_(state.inboundViewMode === 'summary' ? tableEl : listEl, err, fetchInboundRows);
    }
  }

  // 라인/라인구매번호/구매요청번호로 필터링 중이면 그 범위에 속한 행만, 아니면 전체 행을 돌려준다.
  // 상태별 건수(renderInboundSummary)와 상세 목록(renderInboundList)이 같은 기준으로 세도록 공용으로 쓴다.
  function getInboundFilteredBaseRows_() {
    let rows = state.inboundRows;
    if (state.inboundLineOrderFilter) {
      rows = rows.filter((r) => r.lineOrderNo === state.inboundLineOrderFilter);
    } else if (state.inboundPurchaseReqFilter) {
      rows = rows.filter((r) => r.purchaseReqNo === state.inboundPurchaseReqFilter);
    } else if (state.inboundZoneFilter) {
      rows = rows.filter((r) => (r.route || r.zone) === state.inboundZoneFilter);
    }
    return rows;
  }

  function renderInboundSummary() {
    const summaryEl = $('#inbound-summary');
    if (!state.inboundRows.length) {
      summaryEl.classList.add('hidden');
      summaryEl.innerHTML = '';
      return;
    }
    // 라인/라인구매번호/구매요청번호로 필터링된 상태라면 상태별 건수도 그 범위 안에서만 센다
    // (예: "11LINE 건만 표시 중"일 때는 재고확인중/구매대기/구매완료 등도 11LINE 건수만 표시).
    const rows = getInboundFilteredBaseRows_();

    const counts = {};
    INBOUND_STATUS_KEYS.forEach((k) => (counts[k] = 0));
    rows.forEach((r) => { if (counts[r.category] !== undefined) counts[r.category]++; });

    summaryEl.innerHTML = INBOUND_STATUS_KEYS.map((key) => {
      const suffix = INBOUND_STATUS_SUFFIX[key] || 'none';
      const active = state.inboundFilter === key ? ' is-active' : '';
      return `
        <button type="button" class="inbound-summary-item summary-${suffix}${active}" data-status="${escapeHtml(key)}">
          <span class="label">${escapeHtml(statusLabel_(key))}</span><span class="value">${counts[key]}건</span>
        </button>
      `;
    }).join('');
    summaryEl.classList.remove('hidden');

    // 라인/라인구매번호/구매요청번호 필터가 걸려 있어도 그대로 둔 채 상태 필터만 얹는다(교집합).
    // 이 필터를 지우는 방법은 "전체 보기" 버튼 또는 요약/상세 전환("뒤로가기")뿐이다.
    $$('.inbound-summary-item', summaryEl).forEach((btn) => {
      btn.addEventListener('click', () => {
        const key = btn.dataset.status;
        state.inboundFilter = state.inboundFilter === key ? null : key;
        renderInboundSummary();
        renderInboundList();
      });
    });
  }

  // 요약 표에서 라인/라인구매번호/구매요청번호를 클릭했을 때 공통으로 쓴다: 상세 보기로 전환하고
  // 그 값에 속한 자재 행만 보여준다(입고/출고 처리 참고용). 서로 다른 종류의 필터는 동시에
  // 적용하면 혼란스러우므로 다른 필터와 상태 필터(재고확인중/구매완료 등)를 모두 초기화한다.
  function onInboundLineOrderClick(e) {
    const no = e.currentTarget.dataset.lineOrderNo;
    if (!no) return;
    state.inboundViewMode = 'detail';
    state.inboundLineOrderFilter = no;
    state.inboundPurchaseReqFilter = null;
    state.inboundZoneFilter = null;
    state.inboundFilter = null;
    updateInboundViewToggleUi();
    renderInboundView();
  }

  function onInboundPurchaseReqClick(e) {
    const no = e.currentTarget.dataset.purchaseReqNo;
    if (!no) return;
    state.inboundViewMode = 'detail';
    state.inboundPurchaseReqFilter = no;
    state.inboundLineOrderFilter = null;
    state.inboundZoneFilter = null;
    state.inboundFilter = null;
    updateInboundViewToggleUi();
    renderInboundView();
  }

  function onInboundZoneClick(e) {
    const zone = e.currentTarget.dataset.zone;
    if (!zone) return;
    state.inboundViewMode = 'detail';
    state.inboundZoneFilter = zone;
    state.inboundLineOrderFilter = null;
    state.inboundPurchaseReqFilter = null;
    state.inboundFilter = null;
    updateInboundViewToggleUi();
    renderInboundView();
  }

  // 라인/라인구매번호/구매요청번호 필터와 상태 필터는 서로 배타적이지 않고 교집합으로 적용된다
  // (예: 11LINE 필터 + 구매완료 클릭 → 11LINE의 구매완료 건만). 필터를 지우는 방법은
  // "전체 보기" 버튼 또는 요약/상세 전환("뒤로가기")뿐이다.
  function renderInboundList() {
    const listEl = $('#inbound-list');
    let filterLabel = '';
    let filterValue = '';
    if (state.inboundLineOrderFilter) {
      filterLabel = '라인구매번호';
      filterValue = state.inboundLineOrderFilter;
    } else if (state.inboundPurchaseReqFilter) {
      filterLabel = '구매요청번호';
      filterValue = state.inboundPurchaseReqFilter;
    } else if (state.inboundZoneFilter) {
      filterLabel = '구분';
      filterValue = state.inboundZoneFilter;
    }

    let rows = getInboundFilteredBaseRows_();
    if (state.inboundFilter) {
      rows = rows.filter((r) => r.category === state.inboundFilter);
    }

    const bannerText = filterLabel
      ? `${filterLabel} <strong>${escapeHtml(filterValue)}</strong>${state.inboundFilter ? ` · <strong>${escapeHtml(statusLabel_(state.inboundFilter))}</strong>` : ''} 건만 표시 중`
      : '';
    const filterBannerHtml = filterLabel ? `
      <div class="inbound-line-filter-banner">
        <span>${bannerText}</span>
        <button type="button" class="btn btn-small btn-secondary" id="inbound-line-filter-clear">전체 보기</button>
      </div>
    ` : '';

    if (!rows.length) {
      const emptyMsg = !state.inboundRows.length
        ? '검색 결과가 없습니다.'
        : (filterLabel ? `해당 ${filterLabel}의 요청이 없습니다.` : '해당 상태의 요청이 없습니다.');
      listEl.innerHTML = filterBannerHtml + `<div class="empty-state">${emptyMsg}</div>`;
      bindInboundLineFilterClear();
      return;
    }

    listEl.innerHTML = filterBannerHtml + renderInboundCards_(rows);
    bindInboundCardActions(listEl);
    bindInboundSetActions(listEl);
    bindInboundLineFilterClear();
  }

  function bindInboundLineFilterClear() {
    const btn = $('#inbound-line-filter-clear');
    if (btn) btn.addEventListener('click', () => {
      state.inboundLineOrderFilter = null;
      state.inboundPurchaseReqFilter = null;
      state.inboundZoneFilter = null;
      state.inboundFilter = null;
      renderInboundSummary();
      renderInboundList();
    });
  }

  // 요약 보기: 자재 1건 = 1행, 가로 스크롤 가능한 표. 라인/라인구매번호/구매요청번호를 클릭하면
  // 상세 보기로 전환되어 그 값에 속한 자재만 보여준다(onInboundZoneClick/onInboundLineOrderClick/onInboundPurchaseReqClick).
  function renderInboundSummaryTable() {
    const wrap = $('#inbound-summary-table');
    const rows = state.inboundSummaryRows || [];
    if (!rows.length) {
      wrap.innerHTML = `<div class="empty-state">검색 결과가 없습니다.</div>`;
      return;
    }

    wrap.innerHTML = `
      <div class="inbound-summary-table-scroll">
        <table class="inbound-summary-table-el">
          <thead>
            <tr>
              <th>구분</th>
              <th>라인구매번호</th>
              <th>구매요청번호</th>
              <th>자재코드</th>
              <th>품명</th>
              <th>규격</th>
              <th>요청수량</th>
              <th>특이사항1</th>
              <th>특이사항2</th>
            </tr>
          </thead>
          <tbody>
            ${rows.map((r, i) => `
              <tr class="${i % 2 === 0 ? 'row-even' : 'row-odd'}">
                <td>${(r.route || r.zone)
                  ? `<button type="button" class="inbound-line-link" data-zone="${escapeHtml(r.route || r.zone)}">${escapeHtml(r.route || r.zone)}</button>`
                  : '일반'}</td>
                <td>${r.lineOrderNo
                  ? `<button type="button" class="inbound-line-link" data-line-order-no="${escapeHtml(r.lineOrderNo)}">${escapeHtml(r.lineOrderNo)}</button>`
                  : '-'}</td>
                <td>${r.purchaseReqNo
                  ? `<button type="button" class="inbound-line-link" data-purchase-req-no="${escapeHtml(r.purchaseReqNo)}">${escapeHtml(r.purchaseReqNo)}</button>`
                  : '-'}</td>
                <td>${escapeHtml(r.itemId)}</td>
                <td>${escapeHtml(r.itemName)}${r.setTag ? ` <span class="bto-tag">${escapeHtml(r.setTag)}</span>` : ''}</td>
                <td>${escapeHtml(r.spec)}</td>
                <td>${Number(r.requestedQty || 0).toLocaleString()}</td>
                <td>${escapeHtml(r.note1)}</td>
                <td>${escapeHtml(r.note2)}</td>
              </tr>
            `).join('')}
          </tbody>
        </table>
      </div>
    `;

    $$('.inbound-line-link[data-zone]', wrap).forEach((btn) => btn.addEventListener('click', onInboundZoneClick));
    $$('.inbound-line-link[data-line-order-no]', wrap).forEach((btn) => btn.addEventListener('click', onInboundLineOrderClick));
    $$('.inbound-line-link[data-purchase-req-no]', wrap).forEach((btn) => btn.addEventListener('click', onInboundPurchaseReqClick));
  }

  // 카드(들)에 담긴 관리 버튼에 이벤트를 연결한다. 목록 전체를 새로 그릴 때뿐 아니라
  // updateInboundRowInPlace()가 카드 하나만 다시 그릴 때도 재사용한다.
  function bindInboundCardActions(container) {
    $$('.inbound-stock-btn', container).forEach((btn) => btn.addEventListener('click', onInboundStockUsageClick));
    $$('.inbound-receive-btn', container).forEach((btn) => btn.addEventListener('click', onInboundReceiveClick));
    $$('.inbound-outbound-btn', container).forEach((btn) => btn.addEventListener('click', onInboundOutboundClick));
    $$('.inbound-cancel-btn', container).forEach((btn) => btn.addEventListener('click', onInboundCancelClick));
    $$('.inbound-edit-btn', container).forEach((btn) => btn.addEventListener('click', onInboundEditClick));
    $$('.inbound-qty-edit-btn', container).forEach((btn) => btn.addEventListener('click', onInboundQtyEditClick));
  }

  // ---- 세트 묶음 ----
  // 같은 세트에서 나온 행은 처음 나온 자리에 한 묶음으로 모은다(접으면 요약만). 판정·출고·취소 버튼은 세트 전체에 적용된다.
  function renderInboundCards_(rows) {
    const done = new Set();
    return rows.map((r) => {
      if (!r.setKey) return renderInboundCard(r);
      if (done.has(r.setKey)) return '';
      done.add(r.setKey);
      return renderInboundSet_(r.setKey, rows.filter((x) => x.setKey === r.setKey));
    }).join('');
  }

  // 버튼을 켤지는 화면 필터와 관계없이 조회된 세트 행 전체로 판단한다(최종 검증은 서버).
  function inboundSetState_(key) {
    const rows = state.inboundRows.filter((r) => r.setKey === key);
    const info = state.inboundSetGroups[key] || { extras: [], error: '' };
    const extras = (info.extras || []).filter((x) => x.remaining > 0);
    const replenish = rows.some((r) => r.route === ROUTE_REPLENISH);
    const busy = state.inboundSetBusy.has(key) || rows.some((r) => inboundSavingRows.has(r.rowIndex));
    const locked = busy || rows.some((r) => (Number(r.shippedQty) || 0) > 0 || !!r.collectNo ||
      STOCK_USAGE_LOCKED_STATUSES.indexOf(r.status) !== -1 ||
      ERP_LOCKED_STATUSES_VIEW.indexOf(String(r.erpStatus || '').trim()) !== -1);
    const short = replenish ? [] : rows
      .filter((r) => r.shipManaged && !r.stockExempt && (Number(r.stockQty) || 0) < (Number(r.requestedQty) || 0))
      .map((r) => `${r.itemName} ${r.stockQty}/${r.requestedQty}`)
      .concat(extras.filter((x) => x.stockManaged && (Number(x.stock) || 0) < x.remaining).map((x) => `${x.itemName} ${x.stock}/${x.remaining}`));
    const shipRows = rows.filter((r) => r.shipManaged && !r.buyOnly && !r.outboundDone);
    const canShip = !replenish && !busy && !info.error && (shipRows.length > 0 || extras.length > 0) &&
      shipRows.every((r) => shippableOf_(r) >= (Number(r.requestedQty) || 0) - (Number(r.shippedQty) || 0));
    return { rows, info, extras, replenish, busy, locked, short, canShip };
  }

  function renderInboundSet_(key, visible) {
    const s = inboundSetState_(key);
    const first = visible[0];
    const counts = {};
    s.rows.forEach((r) => { const t = inboundStatusText_(r); counts[t] = (counts[t] || 0) + 1; });
    const statusText = Object.keys(counts).map((t) => `${t} ${counts[t]}`).join(' · ');
    const allOf = (fn) => s.rows.length > 0 && s.rows.every(fn);
    const btn = (value, label, disabled) =>
      `<button type="button" class="btn btn-small btn-secondary inbound-set-judge-btn" data-set-key="${escapeHtml(key)}" data-value="${value}" ${disabled ? 'disabled' : ''}>${label}</button>`;
    let buttons = '';
    if (canManageInbound()) {
      const isO = allOf((r) => String(r.stockUse).toUpperCase() === 'O');
      const cannotStock = s.locked || s.short.length > 0 || !!s.info.error;
      buttons = s.replenish
        ? btn('O', '구매 안 함', s.locked || isO) + btn('X', '구매필요', s.locked)
        : btn('REFILL', '출고+보충', cannotStock) + btn('O', '출고만', cannotStock || isO) + btn('X', '구매필요', s.locked) +
          `<button type="button" class="btn btn-small btn-primary inbound-set-ship-btn" data-set-key="${escapeHtml(key)}" ${s.canShip ? '' : 'disabled'}>세트 출고</button>`;
    }
    if (!s.busy && allOf(canCancelInbound)) {
      buttons += `<button type="button" class="btn btn-small btn-danger inbound-set-cancel-btn" data-set-key="${escapeHtml(key)}">세트 취소</button>`;
    }
    const extrasText = (s.info.extras || []).map((x) =>
      `${x.itemName}(${x.itemId}) ${x.need}개 · ${x.stockManaged ? `현재고 ${x.stock}` : '재고 제외'}${x.shipped ? ` · 출고 ${x.shipped}` : ''}`).join(', ');
    return `
      <div class="inbound-set${state.inboundOpenSets.has(key) ? ' is-open' : ''}" data-set-key="${escapeHtml(key)}">
        <button type="button" class="inbound-set-head" data-set-key="${escapeHtml(key)}">
          <span class="primary">${escapeHtml(first.setName)} × ${Number(first.setQty).toLocaleString()}</span>
          <span class="secondary">${escapeHtml(first.lineOrderNo)}${first.requester ? ' · ' + escapeHtml(first.requester) : ''} · 구성 ${s.rows.length}행</span>
          <span class="secondary">${escapeHtml(statusText)}</span>
        </button>
        ${extrasText ? `<div class="inbound-edit-hint muted">재고에서만 출고(구매 없음): ${escapeHtml(extrasText)}</div>` : ''}
        ${s.info.error ? `<div class="inbound-card-note">${escapeHtml(s.info.error)}</div>` : ''}
        ${s.short.length && !s.locked ? `<div class="inbound-edit-hint muted">재고 부족(현재고/필요): ${escapeHtml(s.short.join(', '))}</div>` : ''}
        ${buttons ? `<div class="inbound-card-actions inbound-card-actions-row2">${buttons}</div>` : ''}
        <div class="inbound-set-rows">${visible.map((r) => renderInboundCard(r)).join('')}</div>
      </div>
    `;
  }

  function bindInboundSetActions(container) {
    $$('.inbound-set-head', container).forEach((el) => el.addEventListener('click', () => {
      const key = el.dataset.setKey;
      if (!state.inboundOpenSets.delete(key)) state.inboundOpenSets.add(key);
      el.parentElement.classList.toggle('is-open', state.inboundOpenSets.has(key));
    }));
    $$('.inbound-set-judge-btn', container).forEach((el) => el.addEventListener('click', () => {
      const s = inboundSetState_(el.dataset.setKey);
      const value = el.dataset.value;
      const label = s.replenish && value === 'O' ? '구매 안 함' : INBOUND_STOCK_ACTION_LABELS[value];
      runInboundSetAction_(el.dataset.setKey, 'setJudge', { value }, `세트 전체 ${s.rows.length}행: ${label} 처리할까요?`, `세트 ${label} 처리되었습니다.`);
    }));
    $$('.inbound-set-ship-btn', container).forEach((el) => el.addEventListener('click', () => {
      const s = inboundSetState_(el.dataset.setKey);
      const extra = s.extras.length ? `\n재고에서만 나가는 자재: ${s.extras.map((x) => `${x.itemName} ${x.remaining}개`).join(', ')}` : '';
      runInboundSetAction_(el.dataset.setKey, 'setShip', {}, `세트의 남은 자재를 모두 출고할까요?${extra}`, '세트 출고 처리되었습니다.');
    }));
    $$('.inbound-set-cancel-btn', container).forEach((el) => el.addEventListener('click', () => {
      runInboundSetAction_(el.dataset.setKey, 'setCancel', {}, '세트 요청 전체를 취소할까요?', '세트 요청이 취소되었습니다.');
    }));
  }

  // 세트는 여러 행이 함께 바뀌므로 미리 바꿔 보여 주지 않고, 서버 처리가 끝난 뒤 목록을 다시 읽는다.
  async function runInboundSetAction_(key, action, extra, question, doneText) {
    if (state.inboundSetBusy.has(key)) return;
    const row = state.inboundRows.find((r) => r.setKey === key);
    if (!row || !confirm(`${row.setName} × ${row.setQty}\n${question}`)) return;
    state.inboundSetBusy.add(key);
    renderInboundList();
    toast('세트 처리 중입니다...', '');
    try {
      await Api.post(action, Object.assign({ site: state.site, pin: state.user.pin, setKey: key }, extra));
      toast(doneText, 'success');
    } catch (err) {
      toast(err.message || '세트 처리 중 오류가 발생했습니다.', 'error');
    } finally {
      state.inboundSetBusy.delete(key);
      await fetchInboundRows();
    }
  }

  // 카드 상단 표시: KEY-FOUNDRY / 재고 전환됨(3단계 데이터) / [출고+보충] 안내.
  function inboundTagsHtml_(r) {
    const parts = [];
    if (r.setKind) parts.push(`<span class="bto-tag">${escapeHtml(r.setKind)}</span>`);
    if (r.setTag) parts.push(`<span class="bto-tag bto-waiting">${escapeHtml(r.setTag)}</span>`);
    if (r.receiveOnly && r.status === '구매대기') parts.push(`<span class="bto-tag">구매코드 ${escapeHtml(r.setLink)} ERP 등록 대기</span>`);
    if (r.refill && r.status !== '취소') parts.push('<span class="bto-tag">출고+보충 · 입고분은 재고로</span>');
    if (r.stockRefill) parts.push('<span class="bto-tag">재고보충 · 출고 대상 아님</span>');
    if (r.converted) parts.push(`<span class="bto-tag bto-converted">재고 전환됨${r.convertInfo ? ' · ' + escapeHtml(r.convertInfo) : ''}</span>`);
    if (r.keyFoundry) parts.push('<span class="bto-tag bto-kf">KEY-FOUNDRY</span>');
    return parts.length ? `<div class="bto-tags">${parts.join('')}</div>` : '';
  }

  function statusBadgeClass(status) {
    return 'po-status-' + (INBOUND_STATUS_SUFFIX[status] || 'none');
  }

  // 라인담당자/작업자: 본인이 신청했고 아직 입고 요청(판정 전)·취합대기 상태인 건만 취소할 수 있다.
  // 관리자/자재담당자: 입고 요청/취합대기/구매대기/출고 가능 건까지 취소할 수 있고, 구매완료 이후·출고가 시작된 건은 취소할 수 없다.
  // 세트 행은 [세트 취소]에서도 이 조건을 쓴다. 하위코드는 카드에서 따로 취소하지 않는다(구매코드와 함께).
  function canCancelInbound(r) {
    if ((Number(r.shippedQty) || 0) > 0) return false;
    if (canManageInbound()) {
      return r.status === '재고확인중' || r.status === ENV_COLLECT_WAITING || r.status === '구매대기' || r.status === '재고사용';
    }
    const isOwner = !!(state.user && r.requester && String(state.user.name).trim() === String(r.requester).trim());
    return isOwner && (r.status === '재고확인중' || r.status === ENV_COLLECT_WAITING);
  }

  // "수량 변경" 버튼: 아직 구매요청번호가 등록되지 않은(입고 요청/구매대기/취합대기) 요청에만 표시하고,
  // 신청자 본인 또는 자재담당자/관리자에게만 보여준다. 출고가 시작된 건(출고+보충)은 바꾸지 않는다.
  function canEditRequestedQty(r) {
    if (r.setLink) return false; // 세트 구매코드·하위코드는 수량을 따로 바꾸지 않는다
    if (r.status !== '재고확인중' && r.status !== '구매대기' && r.status !== ENV_COLLECT_WAITING) return false;
    if ((Number(r.shippedQty) || 0) > 0) return false;
    const isOwner = !!(state.user && r.requester && String(state.user.name).trim() === String(r.requester).trim());
    return isOwner || canManageInbound();
  }

  // 입고확인 카드의 "수정" 대상: 'inbound'(입고수량) / 'outbound'(출고수량) / ''(수정 없음).
  // 일반 건은 상태로 정하고(입고완료 → 입고, 부분출고·출고완료 → 출고), [출고+보충] 건은 출고와 입고가 따로라
  // 오늘 한 쪽(출고 우선)을 고른다.
  function inboundEditTarget_(r) {
    if (r.refill) {
      if ((Number(r.shippedQty) || 0) > 0 && isTodayDateStr_(r.lastOutboundDate)) return 'outbound';
      if (r.status === '입고완료' && isTodayDateStr_(r.lastInboundDate)) return 'inbound';
      if ((Number(r.shippedQty) || 0) > 0) return 'outbound';
      return r.status === '입고완료' ? 'inbound' : '';
    }
    if (r.status === '입고완료') return 'inbound';
    if (r.status === '부분출고' || r.status === '출고완료') return 'outbound';
    return '';
  }

  function renderInboundCard(r) {
    const stockUseUpper = String(r.stockUse || '').trim().toUpperCase();
    const isStockUsed = stockUseUpper === 'O';
    const isRefill = !!r.refill;
    const isPurchaseNeeded = stockUseUpper === 'X' && !isRefill;
    // 안전재고 건: 판정/출고 버튼은 비활성화하고 입고/수량변경/취소 버튼은 활성화한다.
    const isSafetyStock = r.route === SAFETY_STOCK_ZONE || String(r.zone || '').trim() === SAFETY_STOCK_ZONE;
    // 직접출고(예전 출고보충)·재고보충 건: 재고를 채우는 구매라 [출고] 버튼은 쓰지 않는다.
    const isReplenish = !!r.replenish;
    const isStockRefill = !!r.stockRefill;
    const shipped = Number(r.shippedQty) || 0;
    // 입고 버튼은 구매완료(구매요청번호 등록) 상태 중 구매완료/부분입고일 때만 활성화한다.
    // 단, 안전재고 건은 구매요청번호 없이(구매대기 상태) 바로 입고하므로, 잔여수량이 남아 있으면 활성화한다.
    // 백그라운드 저장 중인 카드는 입고/출고/수정을 모두 잠근다(inboundSavingRows 참고).
    const isSaving = inboundSavingRows.has(r.rowIndex) || (!!r.setKey && state.inboundSetBusy.has(r.setKey));
    const canReceive = !isSaving && !r.buyOnly && (isSafetyStock
      ? (r.requestedQty - r.cumulativeQty) > 0 && !r.outboundDone
      : (r.status === '구매완료' || r.status === '부분입고'));
    // [출고]: 출고 가능(O)·출고+보충 건은 재고로(요청수량까지), 구매필요 건은 입고된 수량까지 요청자에게 출고한다.
    const hasInboundQty = r.cumulativeQty > 0;
    const canShipOut = !isSaving && !isSafetyStock && !isReplenish && !r.converted && !r.outboundDone &&
      (isStockUsed || isRefill || hasInboundQty) && shippableOf_(r) > 0;

    // "수정" 버튼: 입고완료/부분출고/출고완료 건(출고+보충은 출고·입고 단계 각각)에 표시하고, 당일에만 활성화한다.
    const editTarget = inboundEditTarget_(r);
    const isEditableStatus = !!editTarget;
    const editDateStr = editTarget === 'inbound' ? r.lastInboundDate : r.lastOutboundDate;
    const isEditableToday = isEditableStatus && isTodayDateStr_(editDateStr);
    const canEdit = isEditableToday && !isSaving;

    // 판정 버튼(하이닉스 5단계, 자재담당자·관리자):
    //  - 일반 요청: [출고+보충] [출고만] [구매필요]. 재고가 요청수량보다 적으면 앞의 둘은 비활성("재고 부족 — 구매필요").
    //  - 직접출고 행: [구매 안 함](O) [구매필요](X) — 지금처럼 담당자 O/X.
    //  - 재고보충·안전재고·환경안전 취합 건: 판정 버튼 없음/잠금.
    //  - 구매완료 이후·출고 시작·ERP 청구서 등록 후에는 모두 잠근다. 그 전에는 다른 판정으로 바꿀 수 있다(되돌리기).
    //    이미 고른 [출고+보충]/[출고만]은 그 버튼만 잠그고, [구매필요]는 추가 구매 수량을 바꾸려고 다시 누를 수 있다.
    // 환경안전 취합 건(취합번호가 붙었거나, [안전용품구매]로 들어온 취합대기)은 [환경안전 취합] 화면에서 처리한다.
    const isEnvCollectLocked = !!r.collectNo || (r.status === ENV_COLLECT_WAITING && r.envSupplyRequest);
    const erpLocked = ERP_LOCKED_STATUSES_VIEW.indexOf(String(r.erpStatus || '').trim()) !== -1;
    const stockActionsLocked = isSaving || isSafetyStock || isEnvCollectLocked || erpLocked || shipped > 0 ||
      r.status === '취소' || STOCK_USAGE_LOCKED_STATUSES.indexOf(r.status) !== -1;
    const stockShort = !(r.stockExempt || isEnvSafetyCode_(r.itemId)) && (Number(r.stockQty) || 0) < (Number(r.requestedQty) || 0);
    let stockButtonsHtml = '';
    let stockHintHtml = '';
    if (canManageInbound() && !isStockRefill && !isSafetyStock && !r.receiveOnly) {
      const btn = (value, label, selected, disabled) =>
        `<button type="button" class="btn btn-small btn-secondary inbound-stock-btn${selected ? ' is-selected' : ''}" data-row-index="${r.rowIndex}" data-value="${value}" ${disabled ? 'disabled' : ''}>${label}${selected ? ' ✓' : ''}</button>`;
      if (isReplenish) {
        stockButtonsHtml = btn('O', '구매 안 함', isStockUsed, stockActionsLocked || isStockUsed) +
          btn('X', '구매필요', stockUseUpper === 'X', stockActionsLocked);
      } else {
        stockButtonsHtml = btn('REFILL', '출고+보충', isRefill, stockActionsLocked || isRefill || stockShort) +
          btn('O', '출고만', isStockUsed, stockActionsLocked || isStockUsed || stockShort) +
          btn('X', '구매필요', isPurchaseNeeded, stockActionsLocked);
        if (stockShort && !stockActionsLocked) {
          // TODO(부분출고): 재고가 요청수량보다 적을 때 있는 만큼 먼저 줄지는 현장 확인 중. 지금은 구매필요만.
          stockHintHtml = `<div class="inbound-edit-hint muted">재고 부족 — 구매필요 (현재고 ${Number(r.stockQty).toLocaleString()} / 요청 ${Number(r.requestedQty).toLocaleString()})</div>`;
        }
      }
    }

    const qtyEditHtml = canEditRequestedQty(r)
      ? `<button type="button" class="btn btn-small btn-secondary inbound-qty-edit-btn" data-row-index="${r.rowIndex}">수량변경</button>`
      : '';

    const receiveShipEditHtml = canManageInbound() ? `
      <button type="button" class="btn btn-small btn-secondary inbound-receive-btn" data-row-index="${r.rowIndex}" ${canReceive ? '' : 'disabled'}>입고</button>
      <button type="button" class="btn btn-small btn-primary inbound-outbound-btn" data-row-index="${r.rowIndex}" ${canShipOut ? '' : 'disabled'}>출고</button>
      ${isEditableStatus ? `<button type="button" class="btn btn-small btn-secondary inbound-edit-btn" data-row-index="${r.rowIndex}" ${canEdit ? '' : 'disabled'} title="${isEditableToday ? '' : '당일 건만 수정 가능합니다'}">수정</button>` : ''}
    ` : '';

    const cancelHtml = canCancelInbound(r) && !r.receiveOnly
      ? `<button type="button" class="btn btn-small inbound-cancel-btn btn-danger" data-row-index="${r.rowIndex}">취소</button>`
      : '';

    const editHintHtml = isSaving
      ? `<div class="inbound-edit-hint muted">저장 중입니다. 잠시 후 다시 시도하세요</div>`
      : ((isEditableStatus && !isEditableToday)
        ? `<div class="inbound-edit-hint muted">당일 건만 수정 가능합니다</div>`
        : '');

    const row1Html = (stockButtonsHtml || qtyEditHtml)
      ? `<div class="inbound-card-actions inbound-card-actions-row1">${stockButtonsHtml}${qtyEditHtml}</div>`
      : '';
    const row2Html = (receiveShipEditHtml || cancelHtml)
      ? `<div class="inbound-card-actions inbound-card-actions-row2">${receiveShipEditHtml}${cancelHtml}</div>`
      : '';

    const actionsHtml = (row1Html || row2Html) ? `${row1Html}${stockHintHtml}${row2Html}${editHintHtml}` : '';
    const badgeKey = r.category || r.status;

    return `
      <div class="card inbound-card" data-row-index="${r.rowIndex}">
        ${inboundTagsHtml_(r)}
        <div class="inbound-card-meta">
          ${r.requestDate ? `<span>요청일자 ${formatPoDate(r.requestDate)}</span>` : ''}
          ${(r.route || r.zone) ? `<span>· ${escapeHtml(r.route || r.zone)}</span>` : ''}
          ${r.requester ? `<span>· ${escapeHtml(r.requester)}</span>` : ''}
          ${r.collectNo ? `<span>· ${escapeHtml(r.collectNo)}</span>` : ''}
        </div>
        <div class="inbound-card-top">
          <div class="row-main">
            <span class="primary">${escapeHtml(r.itemName)}</span>
            <span class="secondary">${escapeHtml(r.itemId)}${r.spec ? ' · ' + escapeHtml(r.spec) : ''}</span>
            ${r.note1 ? `<span class="inbound-card-note">${escapeHtml(r.note1)}</span>` : ''}
            ${r.note2 ? `<span class="inbound-card-note">${escapeHtml(r.note2)}</span>` : ''}
          </div>
          <span class="po-status-tag ${statusBadgeClass(badgeKey)}">${escapeHtml(inboundStatusText_(r))}</span>
        </div>
        ${r.note ? `<div class="inbound-card-set-tag">${escapeHtml(r.note)}</div>` : ''}
        <div class="inbound-card-qty">
          <div class="iq-item"><span class="iq-label">요청수량</span><span class="iq-value">${Number(r.requestedQty).toLocaleString()}</span></div>
          <div class="iq-item"><span class="iq-label">재고수량</span><span class="iq-value">${(r.stockExempt || isEnvSafetyCode_(r.itemId)) ? '관리 제외' : Number(r.stockQty).toLocaleString()}</span></div>
          <div class="iq-item"><span class="iq-label">입고대기</span><span class="iq-value">${Number(r.pendingQty).toLocaleString()}</span></div>
          <div class="iq-item"><span class="iq-label">입고수량</span><span class="iq-value">${Number(r.cumulativeQty).toLocaleString()}</span></div>
          <div class="iq-item"><span class="iq-label">출고수량</span><span class="iq-value">${Number(r.shippedQty).toLocaleString()}</span></div>
        </div>
        ${actionsHtml}
      </div>
    `;
  }

  // 판정 버튼([출고+보충]/[출고만]/[구매필요], 직접출고 행은 [구매 안 함]/[구매필요]).
  // [구매필요](일반 요청)는 '추가 구매 수량'(선택, 기본 0)을 입력받는다 — 0보다 크면 서버가 같은 자재의 재고보충 행을 따로 만든다.
  // 낙관적 업데이트: API 응답을 기다리지 않고 화면을 즉시 갱신한 뒤, 백그라운드에서 Sheet를
  // 갱신한다. 실패하면 클릭 전 원래 행 데이터로 되돌리고 오류 메시지를 띄운다.
  function onInboundStockUsageClick(e) {
    const btn = e.currentTarget;
    const rowIndex = Number(btn.dataset.rowIndex);
    const value = btn.dataset.value;
    const original = state.inboundRows.find((r) => r.rowIndex === rowIndex);
    if (!original) return;
    const label = original.replenish && value === 'O' ? '구매 안 함' : (INBOUND_STOCK_ACTION_LABELS[value] || value);
    if (value === 'X' && !original.replenish && !original.setLink) {
      openPurchaseNeededModal_(original);
      return;
    }
    const desc = value === 'REFILL'
      ? '재고로 출고하고, 같은 수량을 구매해 재고를 채웁니다.'
      : (value === 'O' && !original.replenish ? '재고로 출고하고 끝납니다(구매 없음).' : '');
    if (!confirm(`${original.itemName} ${Number(original.requestedQty).toLocaleString()}개\n${label}(으)로 처리하시겠습니까?${desc ? '\n' + desc : ''}${original.setLink ? '\n딸린 하위코드도 함께 처리됩니다.' : ''}`)) return;
    submitStockUsage_(original, value, 0, label);
  }

  // [구매필요] 확인 창: 추가 구매 수량(재고용, 선택). 요청 행의 요청수량은 바뀌지 않는다.
  function openPurchaseNeededModal_(row) {
    const html = `
      <div class="modal-sheet">
        <h3>구매필요</h3>
        <p class="muted">${escapeHtml(row.itemName)} (${escapeHtml(row.itemId)}) · 요청 ${escapeHtml(row.requester || '-')} ${Number(row.requestedQty).toLocaleString()}개</p>
        <p class="muted">구매 → 입고 → [출고]로 요청자에게 출고합니다.</p>
        <label class="field-label">추가 구매 수량 (선택, 재고용)</label>
        <input type="number" id="purchase-needed-extra" class="input" min="0" step="1" inputmode="numeric" value="0" />
        <p class="muted">0보다 크면 같은 자재를 재고용으로 따로 구매합니다(재고보충, 입고되면 재고로만). 다시 판정하면 아직 구매 전인 이전 추가 구매는 취소됩니다.</p>
        <div class="modal-actions">
          <button class="btn btn-secondary" id="purchase-needed-cancel">취소</button>
          <button class="btn btn-primary" id="purchase-needed-confirm">구매필요</button>
        </div>
      </div>
    `;
    openModal(html);
    $('#purchase-needed-cancel').addEventListener('click', closeModal);
    $('#purchase-needed-confirm').addEventListener('click', () => {
      const raw = $('#purchase-needed-extra').value.trim();
      const extra = raw === '' ? 0 : Number(raw);
      if (!Number.isInteger(extra) || extra < 0) {
        toast('추가 구매 수량은 0 이상의 정수로 입력하세요.', 'error');
        return;
      }
      closeModal();
      submitStockUsage_(row, 'X', extra, '구매필요');
    });
  }

  async function submitStockUsage_(original, value, extraQty, label) {
    updateInboundRowInPlace(buildOptimisticStockUsageRow_(original, value));
    try {
      const updatedRow = await Api.post('updateStockUsage', {
        site: state.site, rowIndex: original.rowIndex, value, extraQty, pin: state.user.pin
      });
      const parts = [`${label} 처리되었습니다.`];
      if (updatedRow && updatedRow.status === ENV_COLLECT_WAITING) parts.push('환경안전 자재라 취합대기로 보냈습니다([환경안전 취합] 화면에서 확정).');
      if (updatedRow && updatedRow.extraCreated) parts.push(`재고보충 ${updatedRow.extraCreated}개를 따로 구매 요청했습니다.`);
      if (updatedRow && updatedRow.extraCancelled) parts.push(`이전 추가 구매 ${updatedRow.extraCancelled}건은 취소했습니다.`);
      if (updatedRow && updatedRow.extraKept) parts.push(`이미 구매가 진행된 추가 구매 ${updatedRow.extraKept}건은 그대로 두었습니다.`);
      toast(parts.join(' '), 'success');
      updateInboundRowInPlace(updatedRow);
      if (updatedRow && (updatedRow.extraCreated || updatedRow.extraCancelled || updatedRow.linkedCount)) fetchInboundRows();
    } catch (err) {
      updateInboundRowInPlace(original);
      toast(err.message || '처리 중 오류가 발생했습니다.', 'error');
    }
  }

  // updateStockUsage 낙관적 업데이트용: 서버 응답 없이도 새 상태/카테고리를 미리 계산한다(서버 computeInboundStatus_와 같은 규칙).
  function buildOptimisticStockUsageRow_(row, value) {
    const clone = Object.assign({}, row, { stockUse: value === 'O' ? 'O' : 'X', refill: value === 'REFILL', outStatus: '' });
    if (value === 'O') {
      clone.status = '재고사용';
      clone.category = row.replenish ? '보충안함' : '재고사용';
      clone.shipLimitQty = Number(row.requestedQty) || 0;
    } else if (value === 'REFILL') {
      clone.status = '구매대기';
      clone.outStatus = '재고사용';
      clone.category = '재고사용';
      clone.shipLimitQty = Number(row.requestedQty) || 0;
    } else {
      clone.status = '구매대기';
      clone.category = '구매대기';
      clone.shipLimitQty = 0;
    }
    clone.shippableQty = Math.max(0, clone.shipLimitQty - (Number(row.shippedQty) || 0));
    return clone;
  }

  // "입고" 처리 낙관적 업데이트용: checkInboundQty(1단계)가 돌려준 결과로 새 상태/수량을 미리
  // 계산한다. 실제 반영(재고 증가/입고여부 갱신)은 이어서 백그라운드로 부르는 inboundByManager_
  // (2단계)가 처리하며, 그 결과로 이 값은 다시 한 번 갱신된다.
  function buildOptimisticInboundRow_(row, check) {
    const next = Object.assign({}, row, {
      cumulativeQty: check.cumulativeAfter,
      remainingQty: Math.max(0, check.requestedQty - check.cumulativeAfter),
      status: check.status,
      category: check.status,
      lastInboundDate: todayDateStr_(),
      shipLimitQty: undefined // 누적입고수량이 바뀌었으므로 shipLimitOf_가 새 값으로 다시 계산하게 한다
    });
    // [출고+보충] 건: 집계 칸은 출고 단계가 남았으면 그대로, 다 내보냈으면 구매 단계(입고완료면 출고완료).
    if (row.refill && row.outStatus !== '출고완료') next.category = row.category;
    else if (row.refill) next.category = check.status === '입고완료' ? '출고완료' : check.status;
    return next;
  }

  // "출고완료" 처리 낙관적 업데이트용: checkOutboundQty(1단계)가 돌려준 결과로 새 상태/수량을
  // 미리 계산한다. 실제 반영(출고 이력 기록/재고 차감/출고수량 갱신)은 이어서 백그라운드로 부르는
  // outboundComplete_(2단계)가 처리하며, 그 결과로 이 값은 다시 한 번 갱신된다.
  function buildOptimisticOutboundRow_(row, check) {
    // [출고+보충] 건은 status가 구매 단계라 그대로 두고 출고 단계(outStatus)와 집계 칸만 바꾼다.
    if (row.refill) {
      return Object.assign({}, row, {
        shippedQty: check.shippedCumulative,
        remainingShipQty: Math.max(0, check.requestedQty - check.shippedCumulative),
        shipLimitQty: check.shipLimitQty,
        shippableQty: check.shippableQty,
        outStatus: check.status,
        category: check.status === '출고완료' ? (row.status === '입고완료' ? '출고완료' : row.status) : check.status,
        outboundDone: check.status === '출고완료',
        outboundPartial: check.status === '부분출고',
        lastOutboundDate: todayDateStr_()
      });
    }
    return Object.assign({}, row, {
      shippedQty: check.shippedCumulative,
      remainingShipQty: Math.max(0, check.requestedQty - check.shippedCumulative),
      shipLimitQty: check.shipLimitQty,
      shippableQty: check.shippableQty,
      status: check.status,
      category: check.status,
      outboundDone: check.status === '출고완료',
      outboundPartial: check.status === '부분출고',
      lastOutboundDate: todayDateStr_()
    });
  }

  // updateStockUsage 처리 직후 서버가 돌려준 최신 행 하나로 state.inboundRows와 화면(요약 건수 +
  // 그 카드)만 갱신한다. 필터에 더 이상 맞지 않게 된 경우 카드를 제거하고, 목록이 비면
  // (검색 결과 없음 메시지 등을 위해) renderInboundList()로 전체를 다시 그린다.
  function updateInboundRowInPlace(updatedRow) {
    const idx = state.inboundRows.findIndex((r) => r.rowIndex === updatedRow.rowIndex);
    if (idx !== -1) state.inboundRows[idx] = updatedRow;
    renderInboundSummary();
    // 세트 행은 묶음 머리(상태 요약·버튼)도 바뀌므로 목록을 다시 그린다(펼침 상태는 유지됨).
    if (updatedRow.setKey) {
      renderInboundList();
      return;
    }

    const listEl = $('#inbound-list');
    const cardEl = listEl.querySelector(`.inbound-card[data-row-index="${updatedRow.rowIndex}"]`);
    if (!cardEl) {
      renderInboundList();
      return;
    }

    const matchesIdentityFilter = state.inboundLineOrderFilter
      ? updatedRow.lineOrderNo === state.inboundLineOrderFilter
      : (state.inboundPurchaseReqFilter
        ? updatedRow.purchaseReqNo === state.inboundPurchaseReqFilter
        : (state.inboundZoneFilter ? (updatedRow.route || updatedRow.zone) === state.inboundZoneFilter : true));
    const stillVisible = matchesIdentityFilter && (!state.inboundFilter || updatedRow.category === state.inboundFilter);
    if (!stillVisible) {
      cardEl.remove();
      if (!listEl.querySelector('.inbound-card')) renderInboundList();
      return;
    }

    const temp = document.createElement('div');
    temp.innerHTML = renderInboundCard(updatedRow);
    const newCardEl = temp.firstElementChild;
    cardEl.replaceWith(newCardEl);
    bindInboundCardActions(newCardEl);
  }

  function onInboundReceiveClick(e) {
    const rowIndex = Number(e.currentTarget.dataset.rowIndex);
    const row = state.inboundRows.find((r) => r.rowIndex === rowIndex);
    if (row) openInboundReceiveModal(row);
  }

  // "입고" 버튼: 수량 입력 팝업을 띄우고, 확인 시 2단계로 처리한다.
  // 1단계(즉시): checkInboundQty로 요청수량/누적입고수량만 빠르게 확인해 잔여수량을 넘지 않는지
  //   검증하고, 통과하면 실제 반영을 기다리지 않고 화면을 먼저 입고완료/부분입고로 낙관적 갱신한다.
  // 2단계(백그라운드): inboundByManager로 실제 반영(입고수량 갱신 + 재고 증가)을 진행하고,
  //   실패하면 화면을 원래 상태로 되돌리고 오류 메시지를 띄운다.
  // 입력 가능한 최대 수량은 요청수량-누적입고수량(잔여수량)으로 제한해 초과 입력 시 잔여수량이
  // 마이너스가 되는 것을 막는다. 확인 버튼은 1단계 요청이 끝날 때까지 비활성화해 중복 클릭(연타)으로
  // 같은 건에 두 번 요청이 나가 두 번째 요청이 이미 바뀐 상태 때문에 실패하는 것을 막는다.
  function openInboundReceiveModal(row) {
    const maxQty = Math.max(0, Number(row.remainingQty) || 0);
    const html = `
      <div class="modal-sheet">
        <h3>입고 처리</h3>
        <p class="muted">${escapeHtml(row.itemName)} (${escapeHtml(row.itemId)})</p>
        <p class="muted">요청수량 ${Number(row.requestedQty).toLocaleString()} · 잔여수량 ${Number(row.remainingQty).toLocaleString()}</p>
        <label class="field-label">입고 수량</label>
        <input type="number" id="inbound-receive-qty" class="input" min="1" max="${maxQty}" step="1" inputmode="numeric" placeholder="수량" />
        <div class="modal-actions">
          <button class="btn btn-secondary" id="inbound-receive-cancel">취소</button>
          <button class="btn btn-primary" id="inbound-receive-confirm">확인</button>
        </div>
      </div>
    `;
    openModal(html);
    const qtyInput = $('#inbound-receive-qty');
    const confirmBtn = $('#inbound-receive-confirm');
    let submitting = false;
    $('#inbound-receive-cancel').addEventListener('click', closeModal);
    qtyInput.addEventListener('input', () => {
      if (maxQty <= 0) return;
      const val = Number(qtyInput.value);
      if (val > maxQty) {
        qtyInput.value = maxQty;
        toast(`최대 ${maxQty.toLocaleString()}개까지 입고 가능합니다.`, 'error');
      }
    });
    confirmBtn.addEventListener('click', async () => {
      if (submitting) return;
      let qty = Number(qtyInput.value);
      if (!qty || qty <= 0) {
        toast('올바른 수량을 입력하세요.', 'error');
        return;
      }
      if (maxQty > 0 && qty > maxQty) {
        qty = maxQty;
        qtyInput.value = maxQty;
        toast(`최대 ${maxQty.toLocaleString()}개까지 입고 가능합니다.`, 'error');
      }
      submitting = true;
      confirmBtn.disabled = true;
      try {
        // 1단계(즉시): 요청수량/누적입고수량만 빠르게 확인해 잔여수량을 넘는지 검증한다.
        // 여기서 통과하면 실제 반영을 기다리지 않고 화면을 먼저 입고완료/부분입고로 갱신한다.
        const check = await Api.post('checkInboundQty', { site: state.site, rowIndex: row.rowIndex, quantity: qty, pin: state.user.pin });
        closeModal();
        // 하이닉스 5단계: 입고 후 "바로 출고" 창은 없앴다. 구매필요 건은 입고 뒤 [출고]로 요청자에게 내보내고,
        // 출고+보충·직접출고·재고보충 건의 입고분은 재고로만 들어간다.
        const original = state.inboundRows.find((r) => r.rowIndex === row.rowIndex);
        inboundSavingRows.add(row.rowIndex);
        if (original) updateInboundRowInPlace(buildOptimisticInboundRow_(original, check));
        toast(row.refill || row.replenish ? '입고 처리되었습니다(재고로).' : '입고 처리되었습니다.', 'success');

        // 2단계(백그라운드): 실제 반영(입고수량 갱신 + 재고 증가)은 화면 갱신 뒤에 진행하고,
        // 실패하면 방금 바꾼 카드를 원래 상태로 되돌린다. 끝날 때까지 카드 버튼은 잠겨 있다.
        Api.post('inboundByManager', { site: state.site, rowIndex: row.rowIndex, quantity: qty, pin: state.user.pin })
          .then((updatedRow) => {
            inboundSavingRows.delete(row.rowIndex);
            updateInboundRowInPlace(updatedRow);
          })
          .catch((err) => {
            inboundSavingRows.delete(row.rowIndex);
            if (original) updateInboundRowInPlace(original);
            toast(err.message || '입고 처리 중 오류가 발생했습니다.', 'error');
          });
      } catch (err) {
        toast(err.message || '입고 처리 중 오류가 발생했습니다.', 'error');
      } finally {
        submitting = false;
        confirmBtn.disabled = false;
      }
    });
  }

  function onInboundOutboundClick(e) {
    const rowIndex = Number(e.currentTarget.dataset.rowIndex);
    const row = state.inboundRows.find((r) => r.rowIndex === rowIndex);
    if (row) openInboundShipModal(row);
  }

  // "출고완료" 버튼: 수량 입력 팝업을 띄우고, 확인 시 2단계로 처리한다.
  // 1단계(즉시): checkOutboundQty로 재고 시트 현재고만 빠르게 확인해 출고 수량이 재고를 넘지
  //   않는지 검증하고, 통과하면 실제 반영을 기다리지 않고 화면을 먼저 출고완료/부분출고로
  //   낙관적 갱신한다.
  // 2단계(백그라운드): outboundComplete로 실제 반영(출고 이력 기록 + 재고 차감 + 출고수량 갱신)을
  //   진행하고, 실패하면 화면을 원래 상태로 되돌리고 오류 메시지를 띄운다.
  // 그 요청 건에만(다른 건은 건드리지 않고) 입력한 수량만큼 누적출고수량을 더한다. 선입선출은
  // 적용하지 않는다(QR 스캔 출고 전용 로직). 출고 수량은 출고 가능 수량(일반 건: 누적입고수량 -
  // 누적출고수량, 재고사용 건: 요청수량 - 누적출고수량)과 실제 재고수량을 둘 다 넘을 수 없다 —
  // 넘으면 확인을 막고, 서버도 1·2단계에서 같은 기준으로 다시 거부한다(부분 출고로 조용히 줄이지 않음).
  function openInboundShipModal(row) {
    const available = shippableOf_(row);
    const stockExempt = !!row.stockExempt || isEnvSafetyCode_(row.itemId);
    const stockQty = Math.max(0, Number(row.stockQty) || 0);
    // 재고 관리 제외 품목(자재코드 환경안전용품)은 재고와 관계없이 출고 가능 수량까지 출고한다.
    const shippable = stockExempt ? available : Math.min(available, stockQty);
    const isStockUse = String(row.stockUse || '').trim().toUpperCase() === 'O' || !!row.refill;
    const basis = isStockUse
      ? `요청 ${Number(row.requestedQty).toLocaleString()}`
      : `입고 ${Number(row.cumulativeQty).toLocaleString()}`;
    const html = `
      <div class="modal-sheet">
        <h3>출고 (요청출고 · ${escapeHtml(row.requester || '-')})</h3>
        <p class="muted">${escapeHtml(row.itemName)} (${escapeHtml(row.itemId)})</p>
        <p class="muted">요청수량 ${Number(row.requestedQty).toLocaleString()} · 입고수량 ${Number(row.cumulativeQty).toLocaleString()} · 재고수량 ${stockExempt ? '관리 제외' : stockQty.toLocaleString()} · 출고수량 ${Number(row.shippedQty).toLocaleString()}</p>
        <p class="muted">출고 가능 수량: ${shippable.toLocaleString()} (${basis} − 기출고 ${Number(row.shippedQty).toLocaleString()}${shippable < available ? ', 재고 부족으로 재고수량까지만' : ''})</p>
        <label class="field-label">출고 수량</label>
        <input type="number" id="inbound-ship-qty" class="input" min="1" max="${shippable}" step="1" inputmode="numeric" placeholder="수량" ${shippable > 0 ? '' : 'disabled'} />
        <div class="modal-actions">
          <button class="btn btn-secondary" id="inbound-ship-cancel">취소</button>
          <button class="btn btn-primary" id="inbound-ship-confirm" ${shippable > 0 ? '' : 'disabled'}>확인</button>
        </div>
      </div>
    `;
    openModal(html);
    const shipQtyInput = $('#inbound-ship-qty');
    const shipConfirmBtn = $('#inbound-ship-confirm');
    let shipSubmitting = false;
    $('#inbound-ship-cancel').addEventListener('click', closeModal);
    shipQtyInput.addEventListener('input', () => {
      if (Number(shipQtyInput.value) > shippable) {
        shipQtyInput.value = shippable;
        toast(`출고 가능 수량: ${shippable.toLocaleString()}`, 'error');
      }
    });
    shipConfirmBtn.addEventListener('click', async () => {
      if (shipSubmitting) return;
      const raw = shipQtyInput.value.trim();
      const qty = Number(raw);
      if (raw === '' || !isFinite(qty) || qty <= 0) {
        toast('올바른 수량을 입력하세요.', 'error');
        return;
      }
      if (qty > shippable) {
        toast(`출고 가능 수량(${shippable.toLocaleString()})을 넘어 출고할 수 없습니다.`, 'error');
        return;
      }
      shipSubmitting = true;
      shipConfirmBtn.disabled = true;
      try {
        // 1단계(즉시): 재고 시트 현재고만 빠르게 확인해 출고 수량이 재고를 넘는지 검증한다.
        // 여기서 통과하면 실제 반영을 기다리지 않고 화면을 먼저 출고완료/부분출고로 갱신한다.
        const check = await Api.post('checkOutboundQty', { site: state.site, rowIndex: row.rowIndex, quantity: qty, pin: state.user.pin });
        closeModal();
        const original = state.inboundRows.find((r) => r.rowIndex === row.rowIndex);
        inboundSavingRows.add(row.rowIndex);
        if (original) updateInboundRowInPlace(buildOptimisticOutboundRow_(original, check));
        toast('출고완료 처리되었습니다.', 'success');

        // 2단계(백그라운드): 실제 반영(출고 이력 기록 + 재고 차감 + 출고수량 갱신)은 화면 갱신
        // 뒤에 진행하고, 실패하면 방금 바꾼 카드를 원래 상태로 되돌린다. 끝날 때까지 카드 버튼은
        // 잠겨 있다 — 저장 전에 수정을 누르면 서버가 아직 출고 전 상태로 판단하기 때문.
        Api.post('outboundComplete', { site: state.site, rowIndex: row.rowIndex, quantity: qty, pin: state.user.pin })
          .then((updatedRow) => {
            inboundSavingRows.delete(row.rowIndex);
            updateInboundRowInPlace(updatedRow);
          })
          .catch((err) => {
            inboundSavingRows.delete(row.rowIndex);
            if (original) updateInboundRowInPlace(original);
            toast(err.message || '출고완료 처리 중 오류가 발생했습니다.', 'error');
          });
      } catch (err) {
        toast(err.message || '출고완료 처리 중 오류가 발생했습니다.', 'error');
      } finally {
        shipSubmitting = false;
        shipConfirmBtn.disabled = false;
      }
    });
  }

  function onInboundEditClick(e) {
    const rowIndex = Number(e.currentTarget.dataset.rowIndex);
    const row = state.inboundRows.find((r) => r.rowIndex === rowIndex);
    if (row) openInboundEditModal(row);
  }

  // "수정" 버튼: 입고완료 건은 입고수량(누적입고수량), 부분출고/출고완료 건은 출고수량(누적출고수량)을
  // 새 값으로 통째로 고친다(기존 값에 더하는 것이 아님). 입고는 요청수량, 출고는 출고 상한(일반 건:
  // 누적입고수량, 재고사용 건: 요청수량)과 "현재 출고수량 + 재고수량"을 넘지 않아야 한다. 서버에서
  // 입고여부/출고여부를 새 값 기준으로 다시 판정하고, 현재고는 수정 전후 차이만큼 직접 증감한다.
  function openInboundEditModal(row) {
    const isInboundEdit = inboundEditTarget_(row) === 'inbound';
    const requested = Math.max(0, Number(row.requestedQty) || 0);
    const currentQty = isInboundEdit ? Number(row.cumulativeQty) || 0 : Number(row.shippedQty) || 0;
    const label = isInboundEdit ? '입고 수량' : '출고 수량';
    const maxQty = isInboundEdit
      ? requested
      : ((row.stockExempt || isEnvSafetyCode_(row.itemId))
        ? shipLimitOf_(row) // 재고 관리 제외 품목은 재고수량 제한 없음
        : Math.min(shipLimitOf_(row), currentQty + Math.max(0, Number(row.stockQty) || 0)));
    const limitHint = isInboundEdit
      ? `요청수량 ${requested.toLocaleString()}`
      : `요청수량 ${requested.toLocaleString()} · 입고수량 ${Number(row.cumulativeQty).toLocaleString()} · 출고 가능 수량(누적): ${maxQty.toLocaleString()}`;
    const html = `
      <div class="modal-sheet">
        <h3>${isInboundEdit ? '입고수량 수정' : '출고수량 수정'}</h3>
        <p class="muted">${escapeHtml(row.itemName)} (${escapeHtml(row.itemId)})</p>
        <p class="muted">${limitHint}</p>
        <label class="field-label">${label}</label>
        <input type="number" id="inbound-edit-qty" class="input" min="0" max="${maxQty}" step="1" inputmode="numeric" value="${currentQty}" />
        <div class="modal-actions">
          <button class="btn btn-secondary" id="inbound-edit-cancel">취소</button>
          <button class="btn btn-primary" id="inbound-edit-confirm">확인</button>
        </div>
      </div>
    `;
    openModal(html);
    const qtyInput = $('#inbound-edit-qty');
    const confirmBtn = $('#inbound-edit-confirm');
    let submitting = false;
    $('#inbound-edit-cancel').addEventListener('click', closeModal);
    qtyInput.addEventListener('input', () => {
      const val = Number(qtyInput.value);
      if (val > maxQty) {
        qtyInput.value = maxQty;
        toast(`최대 ${maxQty.toLocaleString()}개까지 입력 가능합니다.`, 'error');
      }
    });
    confirmBtn.addEventListener('click', async () => {
      if (submitting) return;
      const raw = qtyInput.value.trim();
      const qty = Number(raw);
      if (raw === '' || !isFinite(qty) || qty < 0) {
        toast('올바른 수량을 입력하세요.', 'error');
        return;
      }
      if (qty > maxQty) {
        toast(isInboundEdit
          ? `최대 ${maxQty.toLocaleString()}개까지 입력 가능합니다.`
          : `출고 가능 수량(${maxQty.toLocaleString()})을 넘어 수정할 수 없습니다.`, 'error');
        return;
      }
      submitting = true;
      confirmBtn.disabled = true;
      try {
        await Api.post('editInboundQty', {
          site: state.site, rowIndex: row.rowIndex, quantity: qty, pin: state.user.pin,
          target: isInboundEdit ? 'inbound' : 'outbound'
        });
        toast('수정되었습니다.', 'success');
        closeModal();
        await fetchInboundRows();
      } catch (err) {
        toast(err.message || '수정 중 오류가 발생했습니다.', 'error');
      } finally {
        submitting = false;
        confirmBtn.disabled = false;
      }
    });
  }

  // 취소된 요청은 checkInbound_ 조회 결과에서 아예 빠지므로(요약/상세 공통), 화면에서도 "취소"
  // 배지로 바꿔 보여주는 대신 목록에서 즉시 제거한다(낙관적 업데이트). 실패하면 서버에서 다시
  // 불러와 실제 상태로 되돌린다.
  async function onInboundCancelClick(e) {
    const rowIndex = Number(e.currentTarget.dataset.rowIndex);
    const original = state.inboundRows.find((r) => r.rowIndex === rowIndex);
    if (!original) return;
    if (!confirm(`구매 요청을 취소하시겠습니까?${original.setLink ? '\n딸린 하위코드도 함께 취소됩니다.' : ''}`)) return;

    removeInboundRowFromView_(rowIndex);

    try {
      const result = await Api.post('cancelPurchase', { site: state.site, rowIndex, pin: state.user.pin });
      toast('구매 요청이 취소되었습니다.', 'success');
      if (result && result.linkedCount) await fetchInboundRows();
    } catch (err) {
      toast(err.message || '취소 처리 중 오류가 발생했습니다.', 'error');
      await fetchInboundRows();
    }
  }

  // 목록/요약에서 한 건을 rowIndex로 찾아 제거하고 다시 그린다. 취소된 요청처럼 조회 결과에서
  // 아예 빠져야 하는 건에 쓴다(카드를 다른 상태로 바꿔 보여주는 updateInboundRowInPlace와 다름).
  function removeInboundRowFromView_(rowIndex) {
    state.inboundRows = state.inboundRows.filter((r) => r.rowIndex !== rowIndex);
    state.inboundSummaryRows = state.inboundSummaryRows.filter((r) => r.rowIndex !== rowIndex);
    renderInboundSummary();
    if (state.inboundViewMode === 'summary') {
      renderInboundSummaryTable();
    } else {
      renderInboundList();
    }
  }

  function onInboundQtyEditClick(e) {
    const rowIndex = Number(e.currentTarget.dataset.rowIndex);
    const row = state.inboundRows.find((r) => r.rowIndex === rowIndex);
    if (row) openInboundQtyEditModal(row);
  }

  // "수량 변경" 버튼: 요청수량 값 자체를 고친다(재고확인중/구매대기 건에서만 표시됨).
  // 확인 시 서버에 반영하고, 취소를 누르면 아무것도 바뀌지 않는다.
  function openInboundQtyEditModal(row) {
    const currentQty = Number(row.requestedQty) || 0;
    const html = `
      <div class="modal-sheet">
        <h3>수량 변경</h3>
        <p class="muted">${escapeHtml(row.itemName)} (${escapeHtml(row.itemId)})</p>
        <label class="field-label">요청수량</label>
        <input type="number" id="inbound-qty-edit-input" class="input" min="1" step="1" inputmode="numeric" value="${currentQty}" />
        <div class="modal-actions">
          <button class="btn btn-secondary" id="inbound-qty-edit-cancel">취소</button>
          <button class="btn btn-primary" id="inbound-qty-edit-confirm">확인</button>
        </div>
      </div>
    `;
    openModal(html);
    const qtyInput = $('#inbound-qty-edit-input');
    const confirmBtn = $('#inbound-qty-edit-confirm');
    let submitting = false;
    $('#inbound-qty-edit-cancel').addEventListener('click', closeModal);
    confirmBtn.addEventListener('click', async () => {
      if (submitting) return;
      const qty = Number(qtyInput.value);
      if (!qty || qty <= 0) {
        toast('올바른 수량을 입력하세요.', 'error');
        return;
      }
      submitting = true;
      confirmBtn.disabled = true;
      try {
        await Api.post('updateRequestedQty', { site: state.site, rowIndex: row.rowIndex, quantity: qty, pin: state.user.pin });
        toast('요청수량이 변경되었습니다.', 'success');
        closeModal();
        await fetchInboundRows();
      } catch (err) {
        toast(err.message || '수량 변경 중 오류가 발생했습니다.', 'error');
      } finally {
        submitting = false;
        confirmBtn.disabled = false;
      }
    });
  }

  // ------------------------- 이력 -------------------------

  function bindHistory() {
    $('#history-type-filter').addEventListener('change', loadHistory);
  }

  async function loadHistory() {
    if (!state.site) return;
    const listEl = $('#history-list');
    listEl.innerHTML = `<div class="empty-state">불러오는 중...</div>`;
    try {
      const rows = await Api.get('transactions', {
        site: state.site,
        type: $('#history-type-filter').value,
        limit: 50
      });
      if (!rows.length) {
        listEl.innerHTML = `<div class="empty-state">이력이 없습니다.</div>`;
        return;
      }
      const typeMeta = {
        IN: { label: '입고', tag: 'tag-in', qty: 'qty-in', sign: '+' },
        OUT: { label: '출고', tag: 'tag-out', qty: 'qty-out', sign: '-' }
      };
      listEl.innerHTML = rows.map((r) => {
        const meta = typeMeta[r.Type] || typeMeta.IN;
        return `
          <div class="tx-row">
            <div class="row-main">
              <span class="primary"><span class="tag ${meta.tag}">${meta.label}</span> ${escapeHtml(r.ItemName)}</span>
              <span class="secondary">${r.Zone ? escapeHtml(r.Zone) + ' · ' : ''}${escapeHtml(r.Worker)} · ${formatDateTime(r.Timestamp)}${r.Note ? ' · ' + escapeHtml(r.Note) : ''}</span>
            </div>
            <div class="row-qty ${meta.qty}">${meta.sign}${Number(r.Quantity).toLocaleString()}</div>
          </div>
        `;
      }).join('');
    } catch (err) {
      renderApiError_(listEl, err, loadHistory);
    }
  }

  // ------------------------- 다운로드 -------------------------

  function bindDownload() {
    $('#download-search-btn').addEventListener('click', searchDownload);
    $('#download-purchase-btn').addEventListener('click', () => exportDownloadFiles('purchase'));
    $('#download-outbound-btn').addEventListener('click', () => exportDownloadFiles('outbound'));
    $('#download-transaction-btn').addEventListener('click', () => exportDownloadFiles('transaction'));
    $('#download-transfer-btn').addEventListener('click', exportTransferDownload);
  }

  // 라인 드롭다운은 사이트마다 목록이 달라서, 다운로드 화면에 들어갈 때마다 현재 사이트 기준으로 다시 채운다.
  // 안전용품/안전재고 건만 따로 받을 수 있도록 라인 목록 끝에 안전용품(모든 역할)과
  // 안전재고(관리자/자재담당자만 — 입고확인 라인 필터와 같은 규칙)를 덧붙인다
  // (파일명은 buildDownloadFilename_에서 예: 구매_20261007_안전용품.xlsx).
  function populateDownloadZoneOptions() {
    const sel = $('#download-zone-select');
    if (!sel) return;
    const zones = (ZONES[state.site] || []).slice();
    // 하이닉스: 라인이 없으면 라인 선택칸 자체를 숨긴다(전체만).
    const hideSelect = !zones.length;
    sel.classList.toggle('hidden', hideSelect);
    const label = $('#download-zone-label');
    if (label) label.classList.toggle('hidden', hideSelect);
    // 하이닉스 6단계: 청주는 전체 라인/M11/M15만. 안전용품 옵션은 넣지 않는다(하이닉스 출고 시트 라인 열에는 '안전용품'이
    // 없어 출고·거래명세서 파일이 비고, 안전용품 구분은 입고확인 화면의 구분 필터로 본다).
    const current = sel.value;
    sel.innerHTML = `<option value="">전체 라인</option>` +
      zones.map((z) => `<option value="${escapeHtml(z)}">${escapeHtml(z)}</option>`).join('');
    sel.value = zones.includes(current) ? current : '';
  }

  // 다운로드 탭 진입 시 호출된다. 사이트가 바뀌었으면 이전 검색 조건/결과를 초기화한다.
  function enterDownloadView() {
    if (state.site && state.downloadLoadedSite !== state.site) {
      $('#download-date-start').value = '';
      $('#download-date-end').value = '';
      $('#download-zone-select').value = '';
      state.downloadLoadedSite = state.site;
      state.downloadRows = { purchase: [], outbound: [], transaction: [] };
      $('#download-summary').classList.add('hidden');
      $('#download-summary').innerHTML = '';
      $('#download-buttons').classList.add('hidden');
      state.downloadZone = '';
      state.transactionSafety = { excluded: 0, equipmentCheck: [] };
      clearDownloadResult_();
    }
    populateDownloadZoneOptions();
    populateDownloadTransferSupplyOptions();
  }

  // 이관 다운로드용 공급사이트 드롭다운 (전체 사이트 + "전체 공급사이트"). 현재 사이트와 무관하게
  // 어느 사이트가 공급했는지로 필터하므로 3개 사이트 전부 선택 가능하다.
  function populateDownloadTransferSupplyOptions() {
    const sel = $('#download-transfer-supply-select');
    if (!sel) return;
    const current = sel.value;
    sel.innerHTML = `<option value="">전체 공급사이트</option>` +
      SITES.map((s) => `<option value="${escapeHtml(s)}">${escapeHtml(s)}</option>`).join('');
    sel.value = SITES.includes(current) ? current : '';
  }

  // 이관 다운로드: 위쪽 기간(승인일 기준) + 공급사이트 조건으로 승인된 이관 건만 조회해 바로 엑셀로 만든다.
  // 파일명: 이관_YYYYMMDD_공급사이트.xlsx (오늘 날짜 기준, 공급사이트 미선택 시 "전체").
  async function exportTransferDownload() {
    const startDate = $('#download-date-start').value;
    const endDate = $('#download-date-end').value;
    const supplySite = $('#download-transfer-supply-select').value;
    const btn = $('#download-transfer-btn');
    btn.disabled = true;
    try {
      const rows = await Api.get('getTransferDownload', { startDate, endDate, supplySite });
      if (!rows.length) {
        toast('다운로드할 이관 데이터가 없습니다.', 'error');
        return;
      }
      const columns = ['자재코드', '자재명', '규격', '단위', '출고수량'];
      const aoa = [columns].concat(rows.map((r) => [r.itemId, r.itemName, r.spec, r.unit, r.qty]));
      const ws = XLSX.utils.aoa_to_sheet(aoa);
      const wb = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(wb, ws, '이관');
      const now = new Date();
      const y = now.getFullYear();
      const m = String(now.getMonth() + 1).padStart(2, '0');
      const d = String(now.getDate()).padStart(2, '0');
      const label = supplySite || '전체';
      XLSX.writeFile(wb, `이관_${y}${m}${d}_${label}.xlsx`);
    } catch (err) {
      toast(err.message || '이관 다운로드 중 오류가 발생했습니다.', 'error');
    } finally {
      btn.disabled = false;
    }
  }

  // 검색 버튼: 구매/출고/거래명세서 세 가지 다운로드 데이터를 한 번에 조회해 두었다가,
  // 아래 버튼을 누르면 다시 서버를 조회하지 않고 바로 엑셀로 만든다.
  async function searchDownload() {
    if (!state.site) return;
    const startDate = $('#download-date-start').value;
    const endDate = $('#download-date-end').value;
    const zone = $('#download-zone-select').value;
    const summaryEl = $('#download-summary');
    const buttonsEl = $('#download-buttons');

    buttonsEl.classList.add('hidden');
    clearDownloadResult_();
    summaryEl.classList.remove('hidden');
    summaryEl.innerHTML = `<div class="empty-state">검색 중...</div>`;

    // 라인 '전체'면 서버가 라인별로 따로 합산하고 행마다 fileZone을 붙여 준다(라인별 파일 만들기용).
    // 하이닉스는 라인별 파일로 나누지 않는다(byZone 끔, 파일 이름은 _전체). 6단계 청주도 같다 — '전체'면 한 파일에
    // 라인 열(M11, M15를 콤마로)이 들어가고, 라인 하나만 받으려면 라인 선택칸에서 고른다.
    const params = { site: state.site, startDate, endDate, zone, byZone: '' };
    try {
      // 거래명세서는 안전용품을 뺀 행 + 뺀 건수·사용설비 확인 필요 목록(withExcluded=1 → { rows, safetyExcluded, equipmentCheck }).
      const [purchase, outbound, txRes] = await Promise.all([
        Api.get('getPurchaseDownload', params),
        Api.get('getOutboundDownload', params),
        Api.get('getTransactionDownload', Object.assign({ withExcluded: '1' }, params))
      ]);
      const transaction = Array.isArray(txRes) ? txRes : (txRes.rows || []);
      state.transactionSafety = Array.isArray(txRes) ? { excluded: 0, equipmentCheck: [] }
        : { excluded: Number(txRes.safetyExcluded) || 0, equipmentCheck: txRes.equipmentCheck || [] };
      state.downloadRows = { purchase, outbound, transaction };
      state.downloadZone = zone;
      renderDownloadSummary();
      buttonsEl.classList.remove('hidden');
    } catch (err) {
      state.downloadRows = { purchase: [], outbound: [], transaction: [] };
      state.downloadZone = '';
      state.transactionSafety = { excluded: 0, equipmentCheck: [] };
      renderApiError_(summaryEl, err, searchDownload);
    }
  }

  function renderDownloadSummary() {
    const summaryEl = $('#download-summary');
    const { purchase, outbound, transaction } = state.downloadRows;
    const safetyExcluded = (state.transactionSafety && state.transactionSafety.excluded) || 0;
    const envNote = safetyExcluded ? ` <span class="muted">(안전용품 ${safetyExcluded}건 제외)</span>` : '';
    summaryEl.innerHTML = `
      <div class="download-summary-row"><span>구매</span><span class="value">${purchase.length}건</span></div>
      <div class="download-summary-row"><span>출고</span><span class="value">${outbound.length}건</span></div>
      <div class="download-summary-row"><span>거래명세서</span><span class="value">${transaction.length}건${envNote}</span></div>
    `;
    summaryEl.classList.remove('hidden');
  }

  const DOWNLOAD_KIND_META = {
    purchase: {
      label: '구매',
      columns: ['자재코드', '자재명', '규격', '단위', '필요일자', '요청수량', '라인'],
      toRow: (r) => [r.itemId, r.itemName, r.spec, r.unit, r.dueDate, r.qty, r.zone]
    },
    outbound: {
      label: '출고',
      columns: ['자재코드', '자재명', '규격', '단위', '출고수량', '라인'],
      toRow: (r) => [r.itemId, r.itemName, r.spec, r.unit, r.qty, r.zone]
    },
    transaction: {
      label: '거래명세서',
      columns: ['S/N 관리여부', 'F CODE', 'S/N', '수량', '라인', '층', '', '자재코드', '품명', '규격', '단위'],
      toRow: (r) => [r.snManaged ? 'Y' : 'N', r.bqms, r.sn, r.qty, r.zone, r.floor, '', r.itemId, r.itemName, r.spec, r.unit]
    }
  };

  // 파일명: {구분}_{YYYYMMDD}{suffix}_{라인명 또는 전체}{ext} (오늘 날짜 기준).
  // 거래명세서는 suffix에 '-1', '-2' … 를 넣어 날짜 바로 뒤에 붙인다. zoneLabel을 주면 그 라인 이름을 쓴다.
  function buildDownloadFilename_(label, suffix = '', ext = '.xlsx', zoneLabel = '') {
    const now = new Date();
    const y = now.getFullYear();
    const m = String(now.getMonth() + 1).padStart(2, '0');
    const d = String(now.getDate()).padStart(2, '0');
    const zoneName = zoneLabel || $('#download-zone-select').value.trim() || '전체';
    return `${label}_${y}${m}${d}${suffix}_${zoneName}${ext}`;
  }

  // ---- 거래명세서: S/N 품목 1개씩 줄 나누기 + 파일당 최대 10줄 ----
  const TRANSACTION_MAX_LINES = 10;

  // 출고 행 1개 → 엑셀 줄 묶음. S/N 관리 품목은 수량만큼 수량 1짜리 줄로 나눈다.
  // 수량이 정수가 아니거나 0 이하인 S/N 품목은 나누지 않고 한 줄(안내 대상).
  function expandTransactionRow_(r, notes) {
    if (!r.snManaged) return [r];
    const q = Number(r.qty);
    if (!Number.isInteger(q) || q <= 0) {
      notes.qtyCheck.add(r.itemId);
      return [r];
    }
    const out = [];
    for (let i = 0; i < q; i++) out.push(Object.assign({}, r, { qty: 1 }));
    return out;
  }

  // 줄 묶음을 순서대로 파일에 담는다. 다음 묶음이 남은 칸보다 크면 새 파일에서 시작하고,
  // 묶음 하나가 10줄을 넘을 때만 새 파일에서 시작해 10줄씩 나눈다(남은 줄은 다음 파일 맨 앞).
  function splitTransactionFiles_(rows) {
    const notes = { qtyCheck: new Set(), overflow: new Set() };
    const files = [];
    let cur = [];
    rows.forEach((r) => {
      const group = expandTransactionRow_(r, notes);
      if (cur.length && cur.length + group.length > TRANSACTION_MAX_LINES) {
        files.push(cur);
        cur = [];
      }
      if (group.length > TRANSACTION_MAX_LINES) {
        notes.overflow.add(r.itemId);
        for (let i = 0; i < group.length; i += TRANSACTION_MAX_LINES) {
          const chunk = group.slice(i, i + TRANSACTION_MAX_LINES);
          if (chunk.length === TRANSACTION_MAX_LINES) files.push(chunk);
          else cur = chunk;
        }
      } else {
        cur = cur.concat(group);
      }
    });
    if (cur.length) files.push(cur);
    return { files, notes };
  }

  function buildWorkbookBytes_(kind, lines) {
    const meta = DOWNLOAD_KIND_META[kind];
    const ws = XLSX.utils.aoa_to_sheet([meta.columns].concat(lines.map(meta.toRow)));
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, meta.label);
    return new Uint8Array(XLSX.write(wb, { bookType: 'xlsx', type: 'array' }));
  }

  function saveBlob_(blob, filename) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
  }

  // 압축 없이(STORE) 묶는 최소 zip 작성기. 파일명은 UTF-8(플래그 0x0800)로 넣는다.
  let crcTable_ = null;
  function crc32_(bytes) {
    if (!crcTable_) {
      crcTable_ = new Uint32Array(256);
      for (let n = 0; n < 256; n++) {
        let c = n;
        for (let k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
        crcTable_[n] = c >>> 0;
      }
    }
    let crc = 0xFFFFFFFF;
    for (let i = 0; i < bytes.length; i++) crc = crcTable_[(crc ^ bytes[i]) & 0xFF] ^ (crc >>> 8);
    return (crc ^ 0xFFFFFFFF) >>> 0;
  }

  function buildZip_(entries) {
    const enc = new TextEncoder();
    const now = new Date();
    const dosTime = (now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1);
    const dosDate = ((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate();
    const parts = [];
    const central = [];
    let offset = 0;
    entries.forEach(({ name, data }) => {
      const nameBytes = enc.encode(name);
      const crc = crc32_(data);
      const local = new DataView(new ArrayBuffer(30));
      local.setUint32(0, 0x04034b50, true);
      local.setUint16(4, 20, true);
      local.setUint16(6, 0x0800, true);
      local.setUint16(10, dosTime, true);
      local.setUint16(12, dosDate, true);
      local.setUint32(14, crc, true);
      local.setUint32(18, data.length, true);
      local.setUint32(22, data.length, true);
      local.setUint16(26, nameBytes.length, true);
      parts.push(new Uint8Array(local.buffer), nameBytes, data);

      const cd = new DataView(new ArrayBuffer(46));
      cd.setUint32(0, 0x02014b50, true);
      cd.setUint16(4, 20, true);
      cd.setUint16(6, 20, true);
      cd.setUint16(8, 0x0800, true);
      cd.setUint16(12, dosTime, true);
      cd.setUint16(14, dosDate, true);
      cd.setUint32(16, crc, true);
      cd.setUint32(20, data.length, true);
      cd.setUint32(24, data.length, true);
      cd.setUint16(28, nameBytes.length, true);
      cd.setUint32(42, offset, true);
      central.push(new Uint8Array(cd.buffer), nameBytes);
      offset += 30 + nameBytes.length + data.length;
    });
    const cdSize = central.reduce((n, p) => n + p.length, 0);
    const end = new DataView(new ArrayBuffer(22));
    end.setUint32(0, 0x06054b50, true);
    end.setUint16(8, entries.length, true);
    end.setUint16(10, entries.length, true);
    end.setUint32(12, cdSize, true);
    end.setUint32(16, offset, true);
    return new Blob(parts.concat(central, [new Uint8Array(end.buffer)]), { type: 'application/zip' });
  }

  const delay_ = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  const DOWNLOAD_NO_ZONE = '라인없음'; // 서버(Code.gs DOWNLOAD_NO_ZONE)와 같은 값

  // 라인 '전체' 검색 결과(서버 byZone=1, 행마다 fileZone)를 라인별 묶음으로 나눈다.
  // 순서: 라인 선택 목록 순서(사이트 라인 → 안전용품 → 안전재고), 목록에 없는 값은 이름순, 라인없음은 맨 뒤.
  function groupRowsByFileZone_(rows) {
    const groups = new Map();
    rows.forEach((r) => {
      const name = String(r.fileZone || '').trim() || DOWNLOAD_NO_ZONE;
      if (!groups.has(name)) groups.set(name, []);
      groups.get(name).push(r);
    });
    const known = (ZONES[state.site] || []).concat([SAFETY_SUPPLY_ZONE, SAFETY_STOCK_ZONE]);
    const rank = (name) => {
      if (name === DOWNLOAD_NO_ZONE) return [2, ''];
      const i = known.indexOf(name);
      return i === -1 ? [1, name] : [0, String(i).padStart(3, '0')];
    };
    return Array.from(groups.keys())
      .sort((a, b) => {
        const ra = rank(a), rb = rank(b);
        return ra[0] - rb[0] || ra[1].localeCompare(rb[1], 'ko');
      })
      .map((name) => ({ zone: name, rows: groups.get(name) }));
  }

  // 다운로드할 파일 목록. 라인 하나면 그 라인 한 묶음, '전체'면 라인별 묶음.
  // 거래명세서는 묶음마다 10줄 규칙으로 나누고 -1, -2 번호를 라인마다 1부터 붙인다.
  function buildDownloadEntries_(kind, rows, zone) {
    const meta = DOWNLOAD_KIND_META[kind];
    // byZone을 끈 검색(하이닉스)은 행에 fileZone이 없다 → '라인없음'이 아니라 '전체' 한 묶음.
    const groups = zone ? [{ zone, rows }]
      : (rows.some((r) => r.fileZone) ? groupRowsByFileZone_(rows) : [{ zone: '전체', rows }]);
    const notes = { qtyCheck: new Set(), overflow: new Set() };
    const perZone = [];
    const entries = [];
    groups.forEach((g) => {
      let files = [g.rows];
      if (kind === 'transaction') {
        const split = splitTransactionFiles_(g.rows);
        files = split.files;
        split.notes.qtyCheck.forEach((v) => notes.qtyCheck.add(v));
        split.notes.overflow.forEach((v) => notes.overflow.add(v));
      }
      files.forEach((lines, i) => {
        const suffix = kind === 'transaction' ? '-' + (i + 1) : '';
        entries.push({ name: buildDownloadFilename_(meta.label, suffix, '.xlsx', g.zone), data: buildWorkbookBytes_(kind, lines) });
      });
      perZone.push({ zone: g.zone, lineCounts: files.map((f) => f.length) });
    });
    return { entries, perZone, notes };
  }

  // 거래명세서 안전용품 안내: "안전용품 N건 제외", "사용설비 확인 필요: 자재코드 목록"(경고, 제외는 안 함).
  function transactionSafetyMessages_(safety) {
    const msgs = [];
    if (safety && safety.excluded) msgs.push(`안전용품 ${safety.excluded}건 제외`);
    if (safety && safety.equipmentCheck && safety.equipmentCheck.length) msgs.push('사용설비 확인 필요: ' + safety.equipmentCheck.join(', '));
    return msgs;
  }

  function buildDownloadResultMessages_(kind, zone, built, safety = null) {
    const { entries, perZone, notes } = built;
    const lines = (counts) => (kind === 'transaction' ? `(${counts.join('·')}줄)` : '');
    const msgs = [];
    if (zone) {
      msgs.push(`파일 ${entries.length}개${lines(perZone[0].lineCounts)} 생성`);
    } else {
      msgs.push(perZone.map((z) => `${z.zone} ${z.lineCounts.length}개${lines(z.lineCounts)}`).join(', ') + ` (총 ${entries.length}개 파일)`);
    }
    transactionSafetyMessages_(safety).forEach((m) => msgs.push(m));
    if (entries.length > 1) msgs.push('브라우저가 "여러 파일 다운로드 허용"을 물으면 허용을 눌러 주세요. 막히면 아래 zip 버튼을 쓰세요.');
    if (notes.qtyCheck.size) msgs.push('S/N 품목 수량 확인 필요: ' + Array.from(notes.qtyCheck).join(', '));
    if (notes.overflow.size) msgs.push('S/N 품목 수량이 10개를 넘어 여러 파일로 나뉨: ' + Array.from(notes.overflow).join(', '));
    return msgs;
  }

  // 구매/출고/거래명세서 다운로드 버튼.
  // - 구매·출고 + 라인 하나: 지금처럼 파일 1개를 바로 저장한다.
  // - 그 외(거래명세서, 또는 라인 '전체'): 파일을 차례로(0.5초 간격) 내려받고, 결과/안내와 '모두 zip으로 받기' 버튼을 보여 준다.
  async function exportDownloadFiles(kind) {
    const meta = DOWNLOAD_KIND_META[kind];
    const rows = state.downloadRows[kind] || [];
    const safety = kind === 'transaction' ? state.transactionSafety : null;
    clearDownloadResult_();
    if (!rows.length) {
      if (safety && safety.excluded) {
        const msg = `안전용품 ${safety.excluded}건 제외 — 남은 품목이 없어 거래명세서 파일을 만들지 않았습니다.`;
        const resultEl = $('#download-result');
        resultEl.innerHTML = `<p class="download-result-title">${escapeHtml(meta.label)}</p><p class="download-result-note">${escapeHtml(msg)}</p>`;
        resultEl.classList.remove('hidden');
        toast(msg, 'error');
      } else {
        toast(`다운로드할 ${meta.label} 데이터가 없습니다.`, 'error');
      }
      return;
    }
    const zone = state.downloadZone || '';
    if (zone && kind !== 'transaction') {
      const ws = XLSX.utils.aoa_to_sheet([meta.columns].concat(rows.map(meta.toRow)));
      const wb = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(wb, ws, meta.label);
      XLSX.writeFile(wb, buildDownloadFilename_(meta.label, '', '.xlsx', zone));
      return;
    }

    const built = buildDownloadEntries_(kind, rows, zone);
    const entries = built.entries;
    state.downloadZip = { entries, name: buildDownloadFilename_(meta.label, '', '.zip', zone || '전체') };

    const msgs = buildDownloadResultMessages_(kind, zone, built, safety);
    const resultEl = $('#download-result');
    resultEl.innerHTML = `<p class="download-result-title">${escapeHtml(meta.label)}</p>` +
      msgs.map((m, i) => `<p class="${i === 0 ? 'download-result-main' : 'download-result-note'}">${escapeHtml(m)}</p>`).join('') +
      `<button type="button" id="download-zip-btn" class="btn btn-secondary btn-block">모두 zip으로 받기</button>`;
    resultEl.classList.remove('hidden');
    $('#download-zip-btn').addEventListener('click', downloadResultZip);

    const btns = $$('#download-buttons button');
    btns.forEach((b) => { b.disabled = true; });
    try {
      for (let i = 0; i < entries.length; i++) {
        if (i) await delay_(500);
        saveBlob_(new Blob([entries[i].data], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }), entries[i].name);
      }
    } finally {
      btns.forEach((b) => { b.disabled = false; });
    }
  }

  function clearDownloadResult_() {
    state.downloadZip = null;
    const el = $('#download-result');
    el.innerHTML = '';
    el.classList.add('hidden');
  }

  function downloadResultZip() {
    const z = state.downloadZip;
    if (!z || !z.entries.length) return;
    saveBlob_(buildZip_(z.entries), z.name);
  }

  // ------------------------- 청구서 관리 (구매유형 · ERP 청구서/긴급 등록) -------------------------
  // 자재담당자/관리자 전용. 구매대기(구매필요 확정) 건에 구매유형을 지정한다. 일반 건은 버튼 없이
  // 사무실 PC의 청구서등록 실행 때 서버가 바로 대상으로 잡는다(Erp.gs pending scope=auto).
  // [긴급 등록]은 ERP상태=대기+긴급(부재중 대기모드 PC가 바로 가져감), ERP 실패 행은 [다시 등록]으로 빈칸으로 되돌린다.

  // ------------------------- 환경안전 취합 -------------------------
  // [안전용품구매]로 들어온 요청(취합대기)을 자재별로 묶어 보여 주고, 고른 요청을 한 번에 [취합 구매 확정]한다.
  // 확정하면 서버가 취합번호(취합-이천-261217-1)를 넣고 구매대기로 바꾼다 → 청구서 관리에서 취합번호 하나 = 청구서 1건.
  //  - [제외]: 이번 취합에서 빼고 다음 취합으로 넘긴다(시트는 그대로 취합대기, 이 화면에서만 표시 — 새로고침하면 다시 후보).
  //  - [취소]: 요청 자체를 취소한다(cancelPurchase, 입고확인 화면의 취소와 같음).
  const ENV_KIND_LABEL = { safety: '환경안전용품', consumable: '소모품', mixed: '환경안전용품+소모품' };

  function bindEnvCollect() {
    $('#action-env-collect-btn').addEventListener('click', () => switchView('env-collect'));
    $('#env-collect-back-btn').addEventListener('click', () => switchView('actions'));
    $('#env-collect-refresh-btn').addEventListener('click', () => loadEnvCollect(true));
    $('#env-collect-select-all').addEventListener('change', (e) => {
      envCollectRows().forEach((r) => {
        if (state.envCollect.excluded.has(r.rowIndex)) return;
        if (e.target.checked) state.envCollect.selected.add(r.rowIndex);
        else state.envCollect.selected.delete(r.rowIndex);
      });
      renderEnvCollect();
    });
    $('#env-collect-confirm-btn').addEventListener('click', confirmEnvCollect);
    const list = $('#env-collect-list');
    list.addEventListener('change', (e) => {
      const ec = state.envCollect;
      const groupCb = e.target.closest('.env-group-check');
      if (groupCb) {
        envCollectGroupRows(groupCb.dataset.item).forEach((r) => {
          if (ec.excluded.has(r.rowIndex)) return;
          if (groupCb.checked) ec.selected.add(r.rowIndex);
          else ec.selected.delete(r.rowIndex);
        });
        renderEnvCollect();
        return;
      }
      const reqCb = e.target.closest('.env-req-check');
      if (reqCb) {
        const idx = Number(reqCb.dataset.row);
        if (reqCb.checked) ec.selected.add(idx);
        else ec.selected.delete(idx);
        renderEnvCollect();
        return;
      }
      const qtyInput = e.target.closest('.env-req-qty');
      if (qtyInput) {
        const idx = Number(qtyInput.dataset.row);
        const v = Number(qtyInput.value);
        if (!v || v <= 0) {
          toast('수량은 0보다 커야 합니다.', 'error');
          delete ec.qty[idx];
        } else {
          ec.qty[idx] = v;
        }
        renderEnvCollect();
      }
    });
    list.addEventListener('click', (e) => {
      const ec = state.envCollect;
      const toggle = e.target.closest('.env-group-toggle');
      if (toggle) {
        const item = toggle.dataset.item;
        if (ec.expanded.has(item)) ec.expanded.delete(item);
        else ec.expanded.add(item);
        renderEnvCollect();
        return;
      }
      const ex = e.target.closest('.env-req-exclude');
      if (ex) {
        const idx = Number(ex.dataset.row);
        if (ec.excluded.has(idx)) {
          ec.excluded.delete(idx);
        } else {
          ec.excluded.add(idx);
          ec.selected.delete(idx);
        }
        renderEnvCollect();
        return;
      }
      const cancel = e.target.closest('.env-req-cancel');
      if (cancel) cancelEnvCollectRow(Number(cancel.dataset.row));
    });
  }

  function enterEnvCollect() {
    if (!canManageInbound()) {
      $('#env-collect-list').innerHTML = `<div class="empty-state">자재담당자·관리자만 사용할 수 있습니다.</div>`;
      $('#env-collect-footer').classList.add('hidden');
      return;
    }
    // 사이트가 바뀌었으면 선택·제외·수량 조정을 비운다(같은 사이트로 다시 들어오면 제외 표시는 유지).
    if (state.envCollect.site !== state.site) {
      state.envCollect = { site: state.site, data: null, selected: new Set(), excluded: new Set(), qty: {}, expanded: new Set(), busy: false, loadSeq: state.envCollect.loadSeq };
    }
    $('#env-collect-context').textContent = `${state.site} · [안전용품구매] 취합대기 요청 — 고른 요청을 한 번에 구매(취합번호 하나 = 청구서 1건)합니다. 입고되면 요청자에게 바로 출고합니다.`;
    renderEnvCollect();
    loadEnvCollect(false);
  }

  async function loadEnvCollect(manual) {
    if (!state.user || !state.site) return;
    const ec = state.envCollect;
    const seq = ++ec.loadSeq;
    const site = state.site;
    if (!ec.data) $('#env-collect-list').innerHTML = `<div class="empty-state">불러오는 중...</div>`;
    try {
      const data = await Api.post('envCollectList', { site, pin: state.user.pin });
      if (seq !== state.envCollect.loadSeq || state.site !== site) return;
      const firstLoad = !ec.data;
      ec.data = data;
      const valid = new Set(data.rows.map((r) => r.rowIndex));
      ec.selected = new Set([...ec.selected].filter((i) => valid.has(i)));
      ec.excluded = new Set([...ec.excluded].filter((i) => valid.has(i)));
      Object.keys(ec.qty).forEach((k) => { if (!valid.has(Number(k))) delete ec.qty[k]; });
      // 처음 열면 (제외하지 않은) 모든 요청을 골라 둔다.
      if (firstLoad) data.rows.forEach((r) => { if (!ec.excluded.has(r.rowIndex)) ec.selected.add(r.rowIndex); });
      renderEnvCollect();
      if (manual) toast('새로고침했습니다.', '');
    } catch (err) {
      if (seq !== state.envCollect.loadSeq) return;
      renderApiError_($('#env-collect-list'), err, () => loadEnvCollect(true));
      $('#env-collect-footer').classList.add('hidden');
    }
  }

  function envCollectRows() {
    return (state.envCollect.data && state.envCollect.data.rows) || [];
  }

  function envCollectGroupRows(itemId) {
    return envCollectRows().filter((r) => r.itemId === itemId);
  }

  function envCollectQty(r) {
    const v = state.envCollect.qty[r.rowIndex];
    return v != null ? v : r.qty;
  }

  // 사이트마다 한 유형: 이천 I-05, 청주 C-04 — 환경안전용품·소모품을 구분하지 않는다
  // (서버 Erp.gs envCollectTypeCode_와 같은 규칙, 확정은 서버가 정한다).
  function envCollectTypePreview(rows) {
    const data = state.envCollect.data;
    const code = data && (data.typeCode || (data.typeCodes && data.typeCodes.safety));
    if (!code || !rows.length || !rows.some((r) => r.kind)) return null;
    const t = (data.types || []).find((x) => x.code === code);
    return { code, name: t ? t.name : '', missing: !t, incomplete: !!(t && t.incomplete) };
  }

  function renderEnvCollect() {
    const ec = state.envCollect;
    const listEl = $('#env-collect-list');
    const rows = envCollectRows();
    const selectable = rows.filter((r) => !ec.excluded.has(r.rowIndex));
    $('#env-collect-select-all').checked = selectable.length > 0 && selectable.every((r) => ec.selected.has(r.rowIndex));
    if (!ec.data) {
      $('#env-collect-count').textContent = '';
      $('#env-collect-footer').classList.add('hidden');
      return;
    }
    // 자재별 묶음(처음 요청한 순서).
    const groups = [];
    const byItem = {};
    rows.forEach((r) => {
      if (!byItem[r.itemId]) {
        byItem[r.itemId] = { itemId: r.itemId, itemName: r.itemName, spec: r.spec, equipment: r.equipment, kind: r.kind, rows: [] };
        groups.push(byItem[r.itemId]);
      }
      byItem[r.itemId].rows.push(r);
    });
    $('#env-collect-count').textContent = `자재 ${groups.length}종 · 요청 ${rows.length}건` +
      (ec.excluded.size ? ` · 제외 ${ec.excluded.size}건` : '');
    if (!rows.length) {
      listEl.innerHTML = `<div class="empty-state">취합대기 요청이 없습니다.</div>`;
      $('#env-collect-footer').classList.add('hidden');
      return;
    }
    listEl.innerHTML = groups.map((g) => {
      const active = g.rows.filter((r) => !ec.excluded.has(r.rowIndex));
      const picked = active.filter((r) => ec.selected.has(r.rowIndex));
      const total = picked.reduce((n, r) => n + Number(envCollectQty(r)), 0);
      const allQty = g.rows.reduce((n, r) => n + Number(envCollectQty(r)), 0);
      const requesters = [...new Set(g.rows.map((r) => r.requester).filter(Boolean))];
      const dates = g.rows.map((r) => r.requestDate).filter(Boolean).sort();
      const dateText = dates.length ? (dates[0] === dates[dates.length - 1] ? dates[0] : `${dates[0]} ~ ${dates[dates.length - 1]}`) : '';
      const open = ec.expanded.has(g.itemId);
      const checked = active.length > 0 && active.every((r) => ec.selected.has(r.rowIndex));
      const reqs = open ? `<div class="env-req-list">${g.rows.map((r) => {
        const excluded = ec.excluded.has(r.rowIndex);
        const notes = [r.note1, r.note2].filter(Boolean).join(' / ');
        return `
          <div class="env-req${excluded ? ' is-excluded' : ''}">
            <input type="checkbox" class="env-req-check" data-row="${r.rowIndex}" ${ec.selected.has(r.rowIndex) ? 'checked' : ''} ${excluded ? 'disabled' : ''} />
            <div class="env-req-main">
              ${escapeHtml(r.requester || '-')} · ${escapeHtml(r.requestDate || '')}${r.dueDate ? ' · 필요 ' + escapeHtml(r.dueDate) : ''}
              ${r.forRequester ? '' : ' · <span class="muted">재고 채우기</span>'}
              ${notes ? `<div class="env-req-note">${escapeHtml(notes)}</div>` : ''}
              ${excluded ? '<div class="muted">다음 취합으로 넘김</div>' : ''}
            </div>
            <input type="number" min="1" inputmode="numeric" class="input env-req-qty" data-row="${r.rowIndex}" value="${escapeHtml(envCollectQty(r))}" ${excluded ? 'disabled' : ''} />
            <button type="button" class="btn btn-small btn-secondary env-req-exclude" data-row="${r.rowIndex}">${excluded ? '되돌리기' : '제외'}</button>
            <button type="button" class="btn btn-small btn-danger env-req-cancel" data-row="${r.rowIndex}">취소</button>
          </div>`;
      }).join('')}</div>` : '';
      return `
        <div class="card env-group${picked.length ? ' is-selected' : ''}">
          <div class="env-group-head">
            <input type="checkbox" class="env-group-check" data-item="${escapeHtml(g.itemId)}" ${checked ? 'checked' : ''} ${active.length ? '' : 'disabled'} />
            <div class="env-group-main">
              <div class="env-group-title">${escapeHtml(g.itemName || g.itemId)}</div>
              <div class="env-group-sub">${escapeHtml(g.itemId)}${g.spec ? ' · ' + escapeHtml(g.spec) : ''}${g.equipment ? ' · ' + escapeHtml(g.equipment) : ''}</div>
              <div class="env-group-sub">요청 ${g.rows.length}건${picked.length !== g.rows.length ? ` (선택 ${picked.length})` : ''} · ${escapeHtml(requesters.join(', ') || '-')}${dateText ? ' · ' + escapeHtml(dateText) : ''}</div>
              <button type="button" class="btn-link env-group-toggle" data-item="${escapeHtml(g.itemId)}">${open ? '▲ 접기' : '▼ 개별 요청 보기 · 수량 조정'}</button>
            </div>
            <div class="env-group-total" title="선택한 요청 합계 / 전체">${total.toLocaleString()}${total !== allQty ? `<span class="muted"> / ${allQty.toLocaleString()}</span>` : ''}</div>
          </div>
          ${reqs}
        </div>`;
    }).join('');

    const pickedRows = rows.filter((r) => ec.selected.has(r.rowIndex) && !ec.excluded.has(r.rowIndex));
    const footer = $('#env-collect-footer');
    footer.classList.remove('hidden');
    const preview = envCollectTypePreview(pickedRows);
    const itemCount = new Set(pickedRows.map((r) => r.itemId)).size;
    const sumEl = $('#env-collect-summary');
    const warn = preview && (preview.missing || preview.incomplete);
    sumEl.classList.toggle('is-warn', !!warn);
    sumEl.innerHTML = pickedRows.length
      ? `선택 ${pickedRows.length}건 (자재 ${itemCount}종) · 구매유형 ${preview ? escapeHtml(preview.code + (preview.name ? ' ' + preview.name : '')) : '정할 수 없음(사용설비 확인)'}` +
        (preview && preview.missing ? ' — 구매유형 시트에 없음' : '') + (preview && preview.incomplete ? ' — 조건 미완성(구매유형 시트 확인)' : '')
      : '확정할 요청을 고르세요.';
    $('#env-collect-confirm-btn').disabled = !pickedRows.length || ec.busy;
  }

  async function confirmEnvCollect() {
    const ec = state.envCollect;
    if (ec.busy) return;
    const rows = envCollectRows().filter((r) => ec.selected.has(r.rowIndex) && !ec.excluded.has(r.rowIndex));
    if (!rows.length) { toast('확정할 요청을 고르세요.', 'error'); return; }
    const bad = rows.find((r) => !(Number(envCollectQty(r)) > 0));
    if (bad) { toast(`수량을 확인하세요: ${bad.itemName || bad.itemId}`, 'error'); return; }
    const preview = envCollectTypePreview(rows);
    const itemCount = new Set(rows.map((r) => r.itemId)).size;
    const left = envCollectRows().length - rows.length;
    if (!confirm(`${state.site} 환경안전 취합 구매를 확정할까요?\n\n요청 ${rows.length}건 · 자재 ${itemCount}종` +
      (preview ? `\n구매유형: ${preview.code} ${preview.name || ''}` : '') +
      (left > 0 ? `\n고르지 않은 ${left}건은 취합대기로 남습니다.` : '') +
      '\n\n확정하면 청구서 관리에 구매대기로 올라갑니다(취합번호 하나 = 청구서 1건).')) return;
    ec.busy = true;
    renderEnvCollect();
    try {
      const res = await Api.post('envCollectConfirm', {
        site: state.site, pin: state.user.pin,
        items: rows.map((r) => ({ rowIndex: r.rowIndex, itemId: r.itemId, qty: Number(envCollectQty(r)) }))
      });
      toast(`취합 확정: ${res.collectNo} · ${res.typeCode} ${res.typeName || ''} · ${res.count}건. 청구서 관리에서 등록하세요.` +
        (res.typeIncomplete ? ' (구매유형 조건 미완성 — 구매유형 시트 확인)' : ''), 'success');
      rows.forEach((r) => { ec.selected.delete(r.rowIndex); delete ec.qty[r.rowIndex]; });
    } catch (err) {
      toast(err.message || '취합 확정 중 오류가 발생했습니다.', 'error');
    } finally {
      ec.busy = false;
      loadEnvCollect(false);
    }
  }

  async function cancelEnvCollectRow(rowIndex) {
    const r = envCollectRows().find((x) => x.rowIndex === rowIndex);
    if (!r) return;
    if (!confirm(`이 요청을 취소할까요?\n\n${r.itemName || r.itemId} ${envCollectQty(r)}개 · ${r.requester || ''}`)) return;
    try {
      await Api.post('cancelPurchase', { site: state.site, rowIndex, pin: state.user.pin });
      toast('요청을 취소했습니다.', 'success');
      state.envCollect.selected.delete(rowIndex);
      state.envCollect.excluded.delete(rowIndex);
    } catch (err) {
      toast(err.message || '취소 중 오류가 발생했습니다.', 'error');
    }
    loadEnvCollect(false);
  }

  const ERP_STATUS_CLASS = { '대기': 'wait', '등록중': 'run', '완료': 'done', '실패': 'fail' };
  const ERP_PR_PATTERN = /^PR\d{2}-\d{4}-\d{4}$/;
  const ERP_PR_CHECK_MESSAGE = '구매요청번호 확인 필요';

  function bindErp() {
    $('#action-erp-btn').addEventListener('click', () => switchView('erp'));
    $('#erp-back-btn').addEventListener('click', () => switchView('actions'));
    $('#erp-refresh-btn').addEventListener('click', () => loadErpList());
    $('#erp-repropose-btn').addEventListener('click', reproposeErp);
    $('#erp-site-tabs').addEventListener('click', (e) => {
      const btn = e.target.closest('.erp-site-btn');
      if (btn) switchErpSite(btn.dataset.site);
    });
    $('#erp-state-filter').addEventListener('change', renderErp);
    $('#erp-urgent-filter').addEventListener('change', renderErp);
    $$('.erp-tab-btn').forEach((btn) => btn.addEventListener('click', () => {
      state.erp.tab = btn.dataset.tab;
      renderErp();
    }));
    $('#erp-select-all').addEventListener('change', (e) => {
      erpVisibleRows().forEach((r) => {
        if (e.target.checked) state.erp.selected.add(r.rowIndex);
        else state.erp.selected.delete(r.rowIndex);
      });
      renderErp();
    });
    // 행의 구매유형을 누르면 그 사이트 유형 목록을 띄우고, 고르면 바로 저장(유형상태=확정)한다.
    $('#erp-list').addEventListener('click', (e) => {
      const prBtn = e.target.closest('.erp-pr-save');
      if (prBtn) {
        saveErpPurchaseNo(Number(prBtn.dataset.row));
        return;
      }
      const retryBtn = e.target.closest('.erp-retry-btn');
      if (retryBtn) {
        e.preventDefault();
        retryErpRow(Number(retryBtn.dataset.row));
        return;
      }
      const btn = e.target.closest('.erp-type-btn');
      if (!btn) return;
      e.preventDefault();
      openErpRowTypePicker(Number(btn.dataset.row));
    });
    $('#erp-list').addEventListener('change', (e) => {
      const cb = e.target.closest('.erp-row-check');
      if (!cb) return;
      const rowIndex = Number(cb.dataset.row);
      if (cb.checked) state.erp.selected.add(rowIndex);
      else state.erp.selected.delete(rowIndex);
      cb.closest('.erp-row').classList.toggle('is-selected', cb.checked);
      renderErpSelectRow();
      renderErpFooter();
    });
    $('#erp-type-select').addEventListener('change', (e) => {
      state.erp.typeCode = e.target.value;
      renderErpFooter();
    });
    $('#erp-vars').addEventListener('input', (e) => {
      const input = e.target.closest('.erp-var-input');
      if (input) state.erp.varsDraft[input.dataset.var] = input.value;
    });
    $('#erp-weekly-select-btn').addEventListener('click', () => {
      erpWeeklyCandidates().forEach((r) => state.erp.selected.add(r.rowIndex));
      renderErp();
    });
    $('#erp-save-btn').addEventListener('click', () => submitErp('save'));
    $('#erp-urgent-btn').addEventListener('click', () => submitErp('urgent'));
  }

  function resetErpSelection() {
    state.erp.selected = new Set();
    state.erp.typeCode = '';
    state.erp.varsDraft = {};
  }

  // 사이트를 바꾸면 이전 사이트의 목록/구매유형/필터/PC 상태를 모두 비우고 새로 읽는다.
  // loadSeq를 올려 두므로 늦게 도착한 이전 사이트 응답은 버려진다.
  function switchErpSite(site) {
    if (!site || site === state.erp.site || state.erp.busy) return;
    state.erp.site = site;
    state.erp.data = null;
    state.erp.loadSeq++;
    resetErpSelection();
    $('#erp-state-filter').value = '';
    $('#erp-urgent-filter').value = '';
    renderErp();
    loadErpList();
  }

  function enterErp() {
    if (!canUseErp()) {
      $('#erp-list').innerHTML = `<div class="empty-state">관리자와 자재관리자만 사용할 수 있습니다.</div>`;
      hideErpFooter();
      return;
    }
    // 청구서 관리의 사이트는 화면 상단에서 고른 사이트가 아니라 Users 시트의 담당 사이트로 서버가 정한다.
    // 다른 사용자로 다시 로그인했으면 처음부터 다시 불러온다.
    // 처음 들어오거나 상단에서 사이트를 바꾼 뒤 들어오면 그 사이트로 연다(관리자에게만 적용되고,
    // 자재관리자는 서버가 담당 사이트로 바꿔 돌려준다).
    if (state.erp.pin !== state.user.pin || state.erp.appSite !== state.site) {
      state.erp.pin = state.user.pin;
      state.erp.appSite = state.site;
      state.erp.site = state.site || null;
      state.erp.siteList = null;
      state.erp.data = null;
      state.erp.loadSeq++;
      resetErpSelection();
      $('#erp-state-filter').value = '';
      $('#erp-urgent-filter').value = '';
    }
    renderErp();
    loadErpList();
  }

  async function loadErpList() {
    if (!state.user) return;
    const listEl = $('#erp-list');
    const seq = ++state.erp.loadSeq;
    const requested = state.erp.site || '';
    if (!state.erp.data) listEl.innerHTML = `<div class="empty-state">불러오는 중...</div>`;
    try {
      const data = await Api.post('erpRequestList', { site: requested, pin: state.user.pin });
      // 그 사이 다시 불러왔거나(사이트 변경·저장 등) 사이트가 바뀐 경우 늦게 온 응답은 버린다.
      if (seq !== state.erp.loadSeq || (state.erp.site || '') !== requested) return;
      state.erp.site = data.site;
      state.erp.data = data;
      const valid = new Set(data.rows.map((r) => r.rowIndex));
      state.erp.selected = new Set([...state.erp.selected].filter((i) => valid.has(i)));
      renderErp();
    } catch (err) {
      if (seq !== state.erp.loadSeq) return;
      state.erp.data = null;
      renderApiError_(listEl, err, loadErpList);
      renderErpBot();
      renderErpFooter();
    }
  }

  function erpTypes() {
    return (state.erp.data && state.erp.data.types) || [];
  }

  function erpTypeByCode(code) {
    return erpTypes().find((t) => t.code === code) || null;
  }

  function erpTypeLabel(t) {
    if (!t) return '';
    const cond = [t.fields['유무상'], t.fields['사유1']].filter((v) => v && v.indexOf('확인필요') === -1).join('/');
    return `${t.code} ${t.name}${cond ? ' · ' + cond : ''}${t.incomplete ? ' (조건 미완성)' : ''}`;
  }

  function erpIsUrgentView(r) {
    return r.urgentNote || r.urgent;
  }

  function erpVisibleRows() {
    const data = state.erp.data;
    if (!data) return [];
    const typeState = $('#erp-state-filter').value;
    const urgent = $('#erp-urgent-filter').value;
    const rows = state.erp.tab === 'pending' ? data.rows : data.progress;
    return rows.filter((r) => {
      if (typeState === '__check') {
        if (!erpNeedsReview(r)) return false;
      } else if (typeState && r.typeState !== typeState) return false;
      if (urgent === 'Y' && !erpIsUrgentView(r)) return false;
      if (urgent === 'N' && erpIsUrgentView(r)) return false;
      return true;
    });
  }

  function erpSelectedRows() {
    const data = state.erp.data;
    if (!data) return [];
    return data.rows.filter((r) => state.erp.selected.has(r.rowIndex));
  }

  // 자재관리자가 확인해야 하는 행: 확인필요, 또는 아직 확정 전인데 근거가 '기본값'인 행.
  function erpNeedsReview(r) {
    return r.typeState === '확인필요' || (r.typeState === '제안' && r.typeReason === '기본값');
  }

  function renderErp() {
    const data = state.erp.data;
    // 사이트 탭: 사이트를 고를 수 있는 사용자(관리자)만. 다른 사이트를 불러오는 중에도 탭은 그대로 둔다.
    if (data) state.erp.siteList = data.canSelectSite ? (data.sites || []) : null;
    const sites = state.erp.siteList || [];
    const siteTabs = $('#erp-site-tabs');
    siteTabs.classList.toggle('hidden', sites.length < 2);
    siteTabs.innerHTML = sites.map((s) =>
      `<button type="button" class="erp-site-btn${s === state.erp.site ? ' is-active' : ''}" data-site="${escapeHtml(s)}">${escapeHtml(s)}</button>`).join('');
    $('#erp-repropose-btn').classList.toggle('hidden', !(data && data.canRepropose && state.erp.tab === 'pending'));
    $$('.erp-tab-btn').forEach((b) => b.classList.toggle('is-active', b.dataset.tab === state.erp.tab));
    renderErpBot();
    if (data) renderErpList();
    else $('#erp-list').innerHTML = `<div class="empty-state">${escapeHtml(state.erp.site || '')} 불러오는 중...</div>`;
    renderErpSelectRow();
    renderErpFooter();
  }

  function erpBotIsBad(b) {
    return !!(b.never || b.offline || b.state === '로그인필요');
  }

  // 예: "이천PC 15:22 정상". 10분 이상 끊겼거나 로그인필요면 빨간색.
  function erpBotText(b) {
    const name = b.pc || `${b.site}PC`;
    if (b.never) return `${name} 확인 기록 없음`;
    const d = new Date(b.at);
    const hhmm = String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
    const sameDay = d.toDateString() === new Date().toDateString();
    const when = sameDay ? hhmm : `${d.getMonth() + 1}/${d.getDate()} ${hhmm}`;
    return `${name} ${when} ${b.state || ''}`.trim();
  }

  // 자재관리자: 자기 사이트 PC 1대 / 관리자: 모든 사이트 PC를 " / "로 이어 표시.
  function renderErpBot() {
    const el = $('#erp-bot-status');
    const data = state.erp.data;
    const bots = (data && (data.bots || (data.bot ? [data.bot] : []))) || [];
    if (!bots.length) { el.innerHTML = ''; el.classList.remove('is-offline'); return; }
    el.innerHTML = '자동등록 PC: ' + bots.map((b) =>
      `<span class="erp-bot-item${erpBotIsBad(b) ? ' is-offline' : ''}">${escapeHtml(erpBotText(b))}</span>`).join(' / ');
    el.classList.toggle('is-offline', bots.some(erpBotIsBad));
  }

  function renderErpSelectRow() {
    const pendingTab = state.erp.tab === 'pending';
    $('#erp-select-row').classList.toggle('hidden', !pendingTab || !state.erp.data);
    if (!pendingTab) return;
    const visible = erpVisibleRows();
    const all = $('#erp-select-all');
    all.checked = visible.length > 0 && visible.every((r) => state.erp.selected.has(r.rowIndex));
    const n = state.erp.selected.size;
    $('#erp-selected-count').textContent = n ? `${n}건 선택` : `${visible.length}건`;
  }

  function renderErpList() {
    const listEl = $('#erp-list');
    const rows = erpVisibleRows();
    const pendingTab = state.erp.tab === 'pending';
    if (!rows.length) {
      const msg = pendingTab ? '미등록 구매대기 건이 없습니다.' : '진행 중이거나 최근 완료된 건이 없습니다.';
      const noTypes = !erpTypes().length ? '<br>이 사이트에 등록된 구매유형이 없습니다(구매유형 시트 확인).' : '';
      listEl.innerHTML = `<div class="empty-state">${msg}${noTypes}</div>`;
      return;
    }
    listEl.innerHTML = rows.map((r) => {
      const t = erpTypeByCode(r.typeCode);
      const typeText = r.typeCode ? (t ? `${t.code} ${t.name}` : `${r.typeCode} (삭제된 유형)`) : '유형 미지정';
      const chipCls = r.typeState === '확정' ? 'fixed' : (r.typeState === '확인필요' ? 'check' : 'proposed');
      const typeChip = r.typeState ? `<span class="erp-chip erp-chip-${chipCls}">${escapeHtml(r.typeState)}</span>` : '';
      const review = pendingTab && erpNeedsReview(r);
      const reasonText = r.typeReason ? `<span class="erp-reason${review ? ' is-review' : ''}">${escapeHtml(r.typeReason)}</span>` : '';
      // 미등록 탭(ERP상태 빈값/실패 행)에서는 유형을 눌러 바로 바꿀 수 있다.
      const typeHtml = pendingTab
        ? `<button type="button" class="erp-type-btn" data-row="${r.rowIndex}">${escapeHtml(typeText)} ▾</button>`
        : escapeHtml(typeText);
      const incompleteChip = t && t.incomplete ? `<span class="erp-chip erp-chip-warn">조건 미완성</span>` : '';
      const statusCls = ERP_STATUS_CLASS[r.erpStatus] || '';
      const statusDetail = r.erpStatus === '완료' ? r.erpTitle : (r.erpStatus === '실패' ? r.erpMessage : '');
      const statusChip = r.erpStatus
        ? `<div class="erp-status erp-status-${statusCls}">${escapeHtml(r.erpStatus)}${r.urgent ? ' (긴급)' : ''}${statusDetail ? ' · ' + escapeHtml(statusDetail) : ''}${r.erpAt ? ` <span class="muted">${escapeHtml(r.erpAt)}</span>` : ''}</div>`
        : '';
      const prHtml = r.erpStatus === '완료' ? erpPurchaseNoHtml(r) : '';
      // ERP 실패 행: 원인을 고친 뒤 [다시 등록] → ERP상태 빈칸(다음 청구서등록 실행 때 자동 대상).
      const retryHtml = pendingTab && r.erpStatus === '실패'
        ? `<div class="erp-retry-row"><button type="button" class="btn btn-secondary btn-small erp-retry-btn" data-row="${r.rowIndex}">다시 등록</button></div>`
        : '';
      const notes = [r.note1, r.note2].filter(Boolean).join(' / ');
      const checked = state.erp.selected.has(r.rowIndex);
      return `
        <div class="card erp-row${erpIsUrgentView(r) ? ' is-urgent' : ''}${checked ? ' is-selected' : ''}${review ? ' is-review' : ''}${r.needsPurchaseReqNo ? ' is-pr-missing' : ''}">
          <label class="erp-row-head">
            ${pendingTab ? `<input type="checkbox" class="erp-row-check" data-row="${r.rowIndex}" ${checked ? 'checked' : ''} />` : ''}
            <span class="erp-row-title">${erpIsUrgentView(r) ? '<span class="erp-urgent-badge">긴급</span>' : ''}${escapeHtml(r.itemName || r.itemId)}</span>
          </label>
          <div class="erp-row-sub">${escapeHtml(r.itemId)}${r.spec ? ' · ' + escapeHtml(r.spec) : ''}</div>
          <div class="erp-row-sub">${escapeHtml(r.requestDate)} · ${escapeHtml(r.zone)} · 수량 <strong>${escapeHtml(r.qty)}</strong> · ${escapeHtml(r.requester)}${r.collectNo ? ` · <span class="erp-chip erp-chip-fixed">${escapeHtml(r.collectNo)}</span>` : ''}</div>
          ${notes ? `<div class="erp-row-note">특이사항: ${escapeHtml(notes)}</div>` : ''}
          <div class="erp-row-type">${typeHtml} ${typeChip}${incompleteChip}${reasonText}</div>
          ${statusChip}
          ${prHtml}
          ${retryHtml}
        </div>
      `;
    }).join('');
  }

  // [다시 등록]: ERP 실패 행의 ERP상태를 빈칸으로 되돌린다(서버 mode 'retry'). 다음 청구서등록 실행 때 자동으로 올라간다.
  async function retryErpRow(rowIndex) {
    if (state.erp.busy || !state.erp.data) return;
    const row = state.erp.data.rows.find((r) => r.rowIndex === rowIndex);
    if (!row || row.erpStatus !== '실패') return;
    const site = state.erp.site;
    state.erp.busy = true;
    state.erp.loadSeq++;
    try {
      await Api.post('erpUpdateRequests', {
        site, pin: state.user.pin, mode: 'retry', items: [{ rowIndex: row.rowIndex, itemId: row.itemId }]
      });
      toast('다시 등록 대상으로 되돌렸습니다. 다음 청구서등록 실행 때 등록됩니다.', 'success');
      state.erp.selected.delete(rowIndex);
    } catch (err) {
      toast(err.message || '처리 중 오류가 발생했습니다.', 'error');
    } finally {
      state.erp.busy = false;
    }
    if (state.erp.site === site) await loadErpList();
  }

  // 완료 행의 구매요청번호. 비어 있으면 노란색 경고 + 직접 입력칸(같은 배치ID 행 전체에 기록).
  function erpPurchaseNoHtml(r) {
    if (!r.needsPurchaseReqNo) {
      const msg = r.erpMessage && r.erpMessage.indexOf('기존 번호 있음') !== -1
        ? `<div class="erp-row-note">${escapeHtml(r.erpMessage)}</div>` : '';
      return `<div class="erp-pr">구매요청번호 <strong>${escapeHtml(r.purchaseReqNo)}</strong></div>${msg}`;
    }
    const msg = r.erpMessage && r.erpMessage !== ERP_PR_CHECK_MESSAGE ? ` · ${escapeHtml(r.erpMessage)}` : '';
    return `
      <div class="erp-pr-missing">
        <div class="erp-pr-missing-title">${ERP_PR_CHECK_MESSAGE}${msg}</div>
        <div class="erp-pr-form">
          <input type="text" class="input erp-pr-input" data-row="${r.rowIndex}" placeholder="PR26-1113-0041"
            maxlength="14" autocapitalize="characters" autocomplete="off" />
          <button type="button" class="btn btn-primary erp-pr-save" data-row="${r.rowIndex}">저장</button>
        </div>
      </div>`;
  }

  async function saveErpPurchaseNo(rowIndex) {
    if (state.erp.busy || !state.erp.data) return;
    const row = state.erp.data.progress.find((r) => r.rowIndex === rowIndex);
    const input = $(`.erp-pr-input[data-row="${rowIndex}"]`);
    if (!row || !input) return;
    const purchaseNo = input.value.trim().toUpperCase();
    if (!ERP_PR_PATTERN.test(purchaseNo)) {
      toast('구매요청번호 형식: PR00-0000-0000', 'error');
      input.focus();
      return;
    }
    const site = state.erp.site;
    state.erp.busy = true;
    state.erp.loadSeq++;
    try {
      const res = await Api.post('erpSetPurchaseNo', {
        site, pin: state.user.pin, rowIndex: row.rowIndex, itemId: row.itemId, purchaseNo
      });
      toast(`${res.purchaseNo} 기록: ${res.count}행${res.conflicts ? ` (기존 번호 있는 ${res.conflicts}행 제외)` : ''}`, 'success');
    } catch (err) {
      toast(err.message || '처리 중 오류가 발생했습니다.', 'error');
    } finally {
      state.erp.busy = false;
    }
    if (state.erp.site === site) await loadErpList();
  }

  // 선택 행마다 실제로 적용될 유형코드(드롭다운에서 고르면 그 유형, 아니면 각 행의 현재 유형).
  function erpEffectiveCodes(rows) {
    return rows.map((r) => state.erp.typeCode || r.typeCode || '');
  }

  // 선택 행 전체에 같은 유형 하나가 적용되면 그 유형(입력칸 표시/명칭 미리보기 대상), 아니면 null.
  function erpSingleType(rows) {
    const codes = [...new Set(erpEffectiveCodes(rows))];
    return codes.length === 1 && codes[0] ? erpTypeByCode(codes[0]) : null;
  }

  function erpWeekStart(d) {
    const s = new Date(d.getFullYear(), d.getMonth(), d.getDate());
    s.setDate(s.getDate() - ((s.getDay() + 6) % 7));
    return s;
  }

  function erpDateKey(d) {
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  }

  // 주간묶음 유형을 고른 경우: 이번 주(월~일) 요청 중 같은 유형인데 아직 선택하지 않은 미등록 건.
  function erpWeeklyCandidates() {
    const rows = erpSelectedRows();
    const type = erpSingleType(rows);
    if (!type || !type.weekly || !state.erp.data) return [];
    const start = erpWeekStart(new Date());
    const end = new Date(start);
    end.setDate(end.getDate() + 6);
    const from = erpDateKey(start);
    const to = erpDateKey(end);
    return state.erp.data.rows.filter((r) => !state.erp.selected.has(r.rowIndex) &&
      r.typeCode === type.code && r.requestDate >= from && r.requestDate <= to);
  }

  function erpWeekOfMonth(d) {
    const offset = (new Date(d.getFullYear(), d.getMonth(), 1).getDay() + 6) % 7;
    return Math.floor((d.getDate() - 1 + offset) / 7) + 1;
  }

  // ISO 주차(서버 isoWeek_와 같은 규칙).
  function erpIsoWeek(date) {
    const t = new Date(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()));
    t.setUTCDate(t.getUTCDate() + 3 - ((t.getUTCDay() + 6) % 7));
    return Math.floor((t - Date.UTC(t.getUTCFullYear(), 0, 1)) / 86400000 / 7) + 1;
  }

  // 서버 erpTemplateValues_(Erp.gs)와 같은 규칙의 템플릿 값.
  // {라인}/{SITE}는 서버가 붙여 준 청구서표기(zoneLabel, 구매라인 시트의 청구서표기)를 쓴다.
  function erpTemplateValues(rows, vars, date) {
    const lines = [...new Set(rows.map((r) => String(r.zoneLabel || r.zone || '').trim()).filter(Boolean))].join(', ');
    const values = Object.assign({}, vars, {
      SITE: lines, '라인': lines, MM: String(date.getMonth() + 1), N: String(erpWeekOfMonth(date)),
      NN: String(erpIsoWeek(date)).padStart(2, '0'),
      YYMMDD: String(date.getFullYear()).slice(-2) + String(date.getMonth() + 1).padStart(2, '0') + String(date.getDate()).padStart(2, '0')
    });
    // {PART} 비어 있으면: 서로 다른 자재코드 1개 → 그 자재명(“{PART} 등”의 “ 등” 제거) / 2개 이상 → 'PART'
    if (!String(values.PART == null ? '' : values.PART).trim() && rows.length) {
      const codes = new Set(rows.map((r) => String(r.itemId || r.itemName || '').replace(/\s+/g, '').toUpperCase()));
      if (codes.size === 1) {
        values.PART = String(rows[0].itemName || rows[0].itemId || '').trim();
        values.__partSingle = true;
      } else {
        values.PART = 'PART';
      }
    }
    return values;
  }

  function erpFillTemplate(template, values) {
    const val = (n) => String(values[n.trim()] == null ? '' : values[n.trim()]).trim();
    let tpl = String(template || '');
    if (values.__partSingle) tpl = tpl.replace(/\{\s*PART\s*\}\s*등(?=\s|$)/g, '{PART}');
    return tpl
      .replace(/\(\s*\{([^}]+)\}\s*\)/g, (m, v) => (val(v) ? `(${val(v)})` : ''))
      .replace(/\{([^}]+)\}/g, (m, v) => val(v))
      .replace(/\s{2,}/g, ' ')
      .trim();
  }

  // 서버 buildErpTitle / buildErpReason(Erp.gs)과 같은 규칙의 미리보기.
  function erpBuildTitle(type, rows, vars, date) {
    return erpFillTemplate(type.template, erpTemplateValues(rows, vars, date));
  }

  function erpBuildReason(type, rows, vars, date, title, urgent) {
    const values = Object.assign(erpTemplateValues(rows, vars, date), { '명칭과 동일': title });
    const reason = erpFillTemplate(type.reasonTemplate, values);
    return urgent && reason ? reason + ' 긴급요망' : reason;
  }

  function erpVarValue(name, rows) {
    if (state.erp.varsDraft[name] !== undefined) return state.erp.varsDraft[name];
    const stored = rows.map((r) => r.vars && r.vars[name]).find(Boolean);
    if (stored) return stored;
    // {PART}는 특이사항2에 적혀 있으면 그 값으로 미리 채운다(조건표 '입력 항목 정의').
    if (name === 'PART') return (rows.map((r) => r.note2).find(Boolean)) || '';
    return '';
  }

  function erpCollectVars(type, rows) {
    const vars = {};
    type.inputVars.forEach((v) => {
      const val = String(erpVarValue(v, rows) || '').trim();
      if (val) vars[v] = val;
    });
    return vars;
  }

  // 등록(청구서/긴급)을 막아야 하는 이유. 없으면 ''.
  function erpRegisterBlockReason(rows) {
    if (!state.erp.typeCode && rows.some((r) => r.typeState === '확인필요' && !r.typeCode)) {
      return '확인필요 행이 있습니다. 행의 유형을 눌러 먼저 고르세요.';
    }
    const codes = erpEffectiveCodes(rows);
    if (codes.some((c) => !c)) return '구매유형이 지정되지 않은 행이 있습니다. 유형을 선택하세요.';
    const bad = [...new Set(codes)].map(erpTypeByCode);
    if (bad.some((t) => !t)) return '구매유형 시트에 없는 유형이 있습니다. 유형을 다시 선택하세요.';
    const disabled = bad.filter((t) => !t.enabled);
    if (disabled.length) return `사용하지 않는 유형입니다: ${disabled.map((t) => t.code).join(', ')}`;
    const incomplete = bad.filter((t) => t.incomplete);
    if (incomplete.length) {
      return '구매유형 시트에서 조건을 채워주세요: ' + incomplete.map((t) => `${t.code}(${t.missing.join(', ')})`).join(', ');
    }
    return '';
  }

  function hideErpFooter() {
    const footer = $('#erp-footer');
    if (!footer || footer.classList.contains('hidden')) return;
    footer.classList.add('hidden');
    $('#view-container').style.paddingBottom = '';
  }

  function renderErpFooter() {
    const footer = $('#erp-footer');
    const rows = erpSelectedRows();
    const show = state.currentView === 'erp' && state.erp.tab === 'pending' && rows.length > 0;
    if (!show) { hideErpFooter(); return; }
    footer.classList.remove('hidden');

    // 구매유형 드롭다운: 이 사이트의 사용 중인 유형만. 첫 항목은 "각 행 현재 유형 유지".
    const types = erpTypes().filter((t) => t.enabled);
    if (state.erp.typeCode && !types.some((t) => t.code === state.erp.typeCode)) state.erp.typeCode = '';
    const rowCodes = [...new Set(rows.map((r) => r.typeCode || ''))];
    const keepLabel = rowCodes.length === 1 && rowCodes[0]
      ? `현재 유형 유지 (${(erpTypeByCode(rowCodes[0]) || { name: rowCodes[0] }).name})`
      : '각 행의 현재 유형 유지';
    const sel = $('#erp-type-select');
    sel.innerHTML = `<option value="">${escapeHtml(keepLabel)}</option>` +
      types.map((t) => `<option value="${escapeHtml(t.code)}">${escapeHtml(erpTypeLabel(t))}</option>`).join('');
    sel.value = state.erp.typeCode;

    // 입력칸: 선택 행 전체에 같은 유형이 적용될 때만 그 유형의 입력항목을 보여 준다({SITE}/{MM}/{N}은 자동).
    const single = erpSingleType(rows);
    const varsEl = $('#erp-vars');
    if (single && single.inputVars.length) {
      varsEl.innerHTML = single.inputVars.map((v) => `
        <label class="erp-var">
          <span>${escapeHtml(v)}</span>
          <input type="text" class="input erp-var-input" data-var="${escapeHtml(v)}" value="${escapeHtml(erpVarValue(v, rows))}" />
        </label>`).join('');
    } else if (!single && rowCodes.length > 1 && !state.erp.typeCode) {
      varsEl.innerHTML = `<div class="muted">유형이 섞여 있어 각 행에 저장된 명칭 변수를 그대로 씁니다.</div>`;
    } else {
      varsEl.innerHTML = '';
    }

    // 주간묶음 안내
    const weekly = erpWeeklyCandidates();
    $('#erp-weekly-hint').classList.toggle('hidden', !weekly.length);
    if (weekly.length) $('#erp-weekly-text').textContent = `이번 주 같은 유형 미등록 ${weekly.length}건이 더 있습니다`;

    const block = erpRegisterBlockReason(rows);
    const warn = $('#erp-footer-warn');
    warn.classList.toggle('hidden', !block);
    warn.textContent = block;
    $('#erp-save-btn').disabled = state.erp.busy;
    $('#erp-urgent-btn').disabled = state.erp.busy || !!block;

    // 하단 고정 패널에 목록 끝이 가려지지 않게 스크롤 여백을 패널 높이만큼 늘린다.
    $('#view-container').style.paddingBottom = (footer.offsetHeight + 80) + 'px';
  }

  function erpConfirm(mode, rows, bot) {
    return new Promise((resolve) => {
      const site = state.erp.site;
      const codes = [...new Set(erpEffectiveCodes(rows))];
      const types = codes.map(erpTypeByCode).filter(Boolean);
      const typeLabel = types.length === 1 ? types[0].name : `${types[0].name} 외 ${types.length - 1}개 유형`;
      const single = erpSingleType(rows);
      const vars = single ? erpCollectVars(single, rows) : {};
      const title = single ? erpBuildTitle(single, rows, vars, new Date()) : '';
      const reason = single ? erpBuildReason(single, rows, vars, new Date(), title, mode === 'urgent') : '';
      let botLine = '';
      if (bot) {
        const offline = bot.never || bot.offline;
        botLine = `<div class="erp-confirm-bot${offline || bot.state === '로그인필요' ? ' is-offline' : ''}">자동등록 PC: ${bot.never ? '확인 기록 없음' : '마지막 확인 ' + escapeHtml(bot.time)}${bot.state && bot.state !== '정상' ? ' · ' + escapeHtml(bot.state) : ''}</div>`;
        if (mode === 'urgent' && offline) {
          botLine += `<div class="erp-footer-warn">${escapeHtml(site)} 대기 모드 PC가 꺼져 있어 바로 등록되지 않을 수 있습니다.</div>`;
        } else if (bot.state === '로그인필요') {
          botLine += `<div class="erp-footer-warn">${escapeHtml(site)} 자동등록 PC가 ERP 로그인을 기다리고 있습니다.</div>`;
        }
      }
      openModal(`
        <div class="modal-sheet">
          <h3>${mode === 'urgent' ? '긴급 등록' : '청구서 등록'}</h3>
          <p class="erp-confirm-main">${escapeHtml(site)} / ${escapeHtml(typeLabel)} / ${rows.length}품목 / ${mode === 'urgent' ? '긴급 — ' : ''}즉시 ERP 등록합니다</p>
          ${title ? `<p class="muted">명칭 미리보기: ${escapeHtml(title)}</p>` : ''}
          ${reason ? `<p class="muted">기타요청사유: ${escapeHtml(reason)}</p>` : ''}
          ${botLine}
          <div class="modal-actions">
            <button class="btn btn-secondary" id="erp-confirm-cancel">취소</button>
            <button class="btn ${mode === 'urgent' ? 'btn-danger' : 'btn-primary'}" id="erp-confirm-ok">등록</button>
          </div>
        </div>
      `);
      $('#erp-confirm-cancel').addEventListener('click', () => { closeModal(); resolve(false); });
      $('#erp-confirm-ok').addEventListener('click', () => { closeModal(); resolve(true); });
      $('#modal-overlay').addEventListener('click', (e) => { if (e.target.id === 'modal-overlay') resolve(false); });
    });
  }

  async function submitErp(mode) {
    if (state.erp.busy) return;
    const rows = erpSelectedRows();
    if (!rows.length) { toast('행을 선택하세요.', 'error'); return; }
    if (mode !== 'save') {
      const block = erpRegisterBlockReason(rows);
      if (block) { toast(block, 'error'); return; }
      let bot = state.erp.data && state.erp.data.bot;
      try {
        bot = await Api.get('erpBotStatus', { site: state.erp.site });
        state.erp.data.bot = bot;
        if (state.erp.data.bots) state.erp.data.bots = state.erp.data.bots.map((b) => (b.site === bot.site ? bot : b));
        renderErpBot();
      } catch (_) { /* 마지막으로 받은 상태로 표시 */ }
      if (!(await erpConfirm(mode, rows, bot))) return;
    } else if (rows.some((r) => !(state.erp.typeCode || r.typeCode))) {
      toast('구매유형을 선택하세요.', 'error');
      return;
    }

    const body = {
      site: state.erp.site,
      pin: state.user.pin,
      mode,
      items: rows.map((r) => ({ rowIndex: r.rowIndex, itemId: r.itemId }))
    };
    if (state.erp.typeCode) body.typeCode = state.erp.typeCode;
    const single = erpSingleType(rows);
    if (single) body.vars = erpCollectVars(single, rows);

    state.erp.busy = true;
    state.erp.loadSeq++; // 저장 전에 보낸 목록 요청의 (이전 값) 응답은 버린다
    renderErpFooter();
    try {
      const res = await Api.post('erpUpdateRequests', body);
      const label = mode === 'save' ? '유형 저장' : (mode === 'urgent' ? '긴급 등록 대기' : '청구서 등록 대기');
      toast(`${res.count}건 ${label} 완료`, 'success');
      resetErpSelection();
      if (mode !== 'save') state.erp.tab = 'progress';
      await loadErpList();
    } catch (err) {
      toast(err.message || '처리 중 오류가 발생했습니다.', 'error');
    } finally {
      state.erp.busy = false;
      renderErpFooter();
    }
  }

  // 행 하나의 유형 즉시 변경: 사이트 유형 목록에서 고르면 그 행만 유형 저장(유형상태=확정) 후
  // 시트의 최신 값으로 목록을 다시 읽는다.
  function openErpRowTypePicker(rowIndex) {
    const data = state.erp.data;
    const row = data && data.rows.find((r) => r.rowIndex === rowIndex);
    if (!row || state.erp.busy) return;
    const types = erpTypes().filter((t) => t.enabled);
    if (!types.length) { toast('이 사이트에 사용 중인 구매유형이 없습니다.', 'error'); return; }
    openModal(`
      <div class="modal-sheet">
        <h3>구매유형 변경</h3>
        <p class="muted">${escapeHtml(row.itemName || row.itemId)} · ${escapeHtml(row.zone)} · 수량 ${escapeHtml(row.qty)}</p>
        ${row.typeReason ? `<p class="muted">제안 근거: ${escapeHtml(row.typeReason)}</p>` : ''}
        <div class="erp-type-pick-list">
          ${types.map((t) => `<button type="button" class="erp-type-pick${t.code === row.typeCode ? ' is-current' : ''}" data-code="${escapeHtml(t.code)}">${escapeHtml(erpTypeLabel(t))}</button>`).join('')}
        </div>
        <div class="modal-actions">
          <button class="btn btn-secondary" id="erp-type-pick-cancel">취소</button>
        </div>
      </div>
    `);
    $('#erp-type-pick-cancel').addEventListener('click', closeModal);
    $$('.erp-type-pick').forEach((b) => b.addEventListener('click', () => {
      closeModal();
      saveErpRowType(row, b.dataset.code);
    }));
  }

  async function saveErpRowType(row, typeCode) {
    if (state.erp.busy) return;
    const site = state.erp.site;
    state.erp.busy = true;
    state.erp.loadSeq++; // 저장 전에 보낸 목록 요청의 (이전 값) 응답은 버린다
    renderErpFooter();
    try {
      const res = await Api.post('erpUpdateRequests', {
        site, pin: state.user.pin, mode: 'save', typeCode,
        items: [{ rowIndex: row.rowIndex, itemId: row.itemId }]
      });
      // 서버가 돌려준(시트에 쓴) 값으로 먼저 바꿔 보여 주고, 이어서 목록 전체를 다시 읽는다.
      const saved = (res.rows || []).find((r) => r.rowIndex === row.rowIndex);
      if (saved && state.erp.site === site && state.erp.data) {
        state.erp.data.rows = state.erp.data.rows.map((r) => (r.rowIndex === saved.rowIndex ? saved : r));
        renderErp();
      }
      toast(`${typeCode} 저장 완료`, 'success');
    } catch (err) {
      toast(err.message || '처리 중 오류가 발생했습니다.', 'error');
    } finally {
      state.erp.busy = false;
      renderErpFooter();
    }
    if (state.erp.site === site) await loadErpList();
  }

  // 관리자: 유형상태가 제안/확인필요인 미등록 행에 유형제안규칙을 다시 적용한다.
  async function reproposeErp() {
    if (state.erp.busy || !state.erp.site) return;
    if (!confirm(`${state.erp.site}: 유형상태가 제안/확인필요인 미등록 행에 제안 규칙을 다시 적용할까요? (확정 행은 바뀌지 않습니다)`)) return;
    const site = state.erp.site;
    state.erp.busy = true;
    state.erp.loadSeq++;
    try {
      const res = await Api.post('erpRepropose', { site, pin: state.user.pin });
      toast(`${res.site} 제안 다시 계산: ${res.count}건 변경${res.hqCount ? ` · 환경안전팀 지급 ${res.hqCount}건 재고사용 처리` : ''}`, 'success');
    } catch (err) {
      toast(err.message || '처리 중 오류가 발생했습니다.', 'error');
    } finally {
      state.erp.busy = false;
    }
    if (state.erp.site === site) await loadErpList();
  }

  // ------------------------- 모달 -------------------------

  function openModal(innerHtml) {
    const root = $('#modal-root');
    root.innerHTML = `<div class="modal-overlay" id="modal-overlay">${innerHtml}</div>`;
    $('#modal-overlay').addEventListener('click', (e) => {
      if (e.target.id === 'modal-overlay') closeModal();
    });
    return root;
  }

  function closeModal() {
    $('#modal-root').innerHTML = '';
  }

  // ------------------------- 오프라인 큐 -------------------------

  function updateOfflineBadge() {
    const count = OfflineQueue.count();
    const badge = $('#offline-badge');
    if (count > 0) {
      badge.textContent = `오프라인 대기 ${count}건`;
      badge.classList.remove('hidden');
    } else {
      badge.classList.add('hidden');
    }
  }

  async function flushQueue(notify) {
    if (!navigator.onLine) return;
    if (OfflineQueue.count() === 0) return;
    const results = await OfflineQueue.flush();
    updateOfflineBadge();
    const succeeded = results.filter((r) => r.success).length;
    const failed = results.length - succeeded;
    if (notify && results.length) {
      if (succeeded) toast(`대기 중이던 ${succeeded}건이 처리되었습니다.`, 'success');
      if (failed) toast(`${failed}건 처리 실패 (재고 확인 필요)`, 'error');
    }
    if (succeeded && !$('#view-home').classList.contains('hidden')) loadStock();
  }

  // ------------------------- OCR 자재코드 스캔 -------------------------
  // QR 스캔과 완전히 동일한 인라인 박스(#ocr-reader-viewport / #return-ocr-reader-viewport)에서
  // 카메라를 켜고, 화면 정중앙의 빨간 중심선을 기준으로 위아래 일정 영역만 지속적으로 잘라내
  // Tesseract.js로 문자 인식을 돌린다. "XXXX-XXX-XXX" 형태의 자재코드 패턴이 감지되면 자동으로
  // 스캔을 멈추고 확인 팝업을 띄운다(QR 스캔과 동일한 자동 인식 방식). 인식 결과는 QR 스캔과
  // 동일하게 handleScannedCode(입고/출고)/handleReturnScannedCode(반납)로 넘겨 조회를 이어간다.
  //
  // 여러 줄의 자재코드가 있을 때 사용자가 원하는 줄에 중심선을 맞추기 전에 다른 줄이 잡히지 않도록
  // 인식 타이밍을 완화한다:
  //  - 카메라를 켠 직후(재인식 포함) OCR_START_DELAY_MS 동안은 인식을 시도하지 않는다.
  //  - 인식 시도는 OCR_SCAN_INTERVAL_MS 간격(시도 시작~다음 시도 시작 기준)으로만 한다.
  //  - 같은 코드가 연속으로 OCR_STABLE_MIN_HITS회 이상, OCR_STABLE_MIN_MS 이상 반복 인식돼야 확정한다.
  //    다른 코드가 섞여 나오면 즉시 초기화하고, 코드가 안 잡힌 프레임은 OCR_STABLE_MAX_MISSES회까지만
  //    봐준다(손떨림 등으로 한 프레임 놓치는 경우).
  //  - 확정되면 "고정 중..." 표시를 OCR_LOCK_FEEDBACK_MS 동안 보여준 뒤 확인 팝업으로 넘어간다.

  const OCR_GUIDE_TOP_FRAC = 0.40;
  const OCR_GUIDE_BOTTOM_FRAC = 0.60;
  const OCR_SCAN_INTERVAL_MS = 400;
  const OCR_START_DELAY_MS = 500;
  const OCR_STABLE_MIN_HITS = 2;
  const OCR_STABLE_MIN_MS = 700;
  const OCR_STABLE_MAX_MISSES = 1;
  const OCR_LOCK_FEEDBACK_MS = 600;

  // 입고/출고 통합 스캔 화면과 반납 화면은 서로 다른 DOM(비디오/버튼/에러 표시줄)을 쓰므로,
  // 화면별 설정을 한 곳에 모아두고 state.ocrTarget으로 어느 쪽을 쓸지 고른다.
  const OCR_UI = {
    scan: {
      viewport: '#ocr-reader-viewport',
      video: '#ocr-camera-video',
      indicator: '#ocr-scan-indicator',
      toggleBtn: '#ocr-scan-btn',
      titleEl: '#scan-view-title',
      idleTitle: 'QR 스캔',
      activeTitle: 'OCR 스캔',
      showError: (msg) => showScanError(msg),
      clearError: () => clearScanError(),
      stopQr: () => stopScanning(),
      manualInput: '#manual-code-input',
      onDetected: (code) => handleScannedCode(code)
    },
    return: {
      viewport: '#return-ocr-reader-viewport',
      video: '#return-ocr-camera-video',
      indicator: '#return-ocr-scan-indicator',
      toggleBtn: '#return-ocr-scan-btn',
      titleEl: null,
      idleTitle: null,
      activeTitle: null,
      showError: (msg) => showReturnScanError(msg),
      clearError: () => clearReturnScanError(),
      stopQr: () => stopReturnScanning(),
      manualInput: '#return-manual-code-input',
      onDetected: (code) => handleReturnScannedCode(code)
    }
  };

  function ocrCfg_() {
    return OCR_UI[state.ocrTarget] || OCR_UI.scan;
  }

  function setOcrTitle_(cfg, active) {
    if (!cfg.titleEl) return;
    $(cfg.titleEl).textContent = active ? cfg.activeTitle : cfg.idleTitle;
  }

  function bindOcr() {
    $('#ocr-scan-btn').addEventListener('click', () => toggleOcrScanning('scan'));
    $('#return-ocr-scan-btn').addEventListener('click', () => toggleOcrScanning('return'));
    $('#ocr-confirm-ok-btn').addEventListener('click', confirmOcrCode);
    $('#ocr-confirm-retry-btn').addEventListener('click', retryOcrCapture);
    $('#ocr-confirm-manual-btn').addEventListener('click', switchOcrToManualInput);
  }

  // QR 스캔의 "QR 스캔 시작 / 스캔 중지" 토글 버튼과 동일한 동작:
  // 꺼져 있으면 켜고, 이 화면에서 이미 켜져 있으면(또는 켜는 중이면) 끈다.
  function toggleOcrScanning(target) {
    const active = state.ocrTarget === target && !$(OCR_UI[target].viewport).classList.contains('hidden');
    if (active) {
      closeOcrCamera();
    } else {
      openOcrCamera(target);
    }
  }

  function showOcrCameraError(message) {
    const cfg = ocrCfg_();
    if (message) cfg.showError(message); else cfg.clearError();
  }

  // 인디케이터는 평소엔 "인식 중...", 안정화 중엔 "확인 중 · 코드", 확정 직전엔 "고정 중... 코드"를 보여준다.
  function showOcrScanIndicator(show, text, locked) {
    const el = $(ocrCfg_().indicator);
    el.classList.toggle('hidden', !show);
    el.classList.toggle('locked', !!locked);
    el.querySelector('span').textContent = text || '인식 중...';
  }

  async function openOcrCamera(target) {
    const cfg = OCR_UI[target];
    cfg.stopQr(); // QR 스캔과 같은 박스를 공유하므로, 켜기 전에 QR 스캔이 켜져 있으면 먼저 끈다.

    state.ocrTarget = target;
    state.ocrStartAt = Date.now(); // 진입/재인식 직후 최소 대기시간 기준점
    state.ocrCandidate = null;
    cfg.clearError();
    showOcrScanIndicator(false);
    $(cfg.viewport).classList.remove('hidden');
    $(cfg.toggleBtn).textContent = '스캔 중지';
    setOcrTitle_(cfg, true);

    if (typeof Tesseract === 'undefined') {
      showOcrCameraError('OCR 라이브러리를 불러오지 못했습니다. 앱을 새로고침해 주세요.');
      toast('OCR 라이브러리를 불러오지 못했습니다.', 'error');
      closeOcrCamera();
      return;
    }

    const isSecureContext = window.isSecureContext || ['localhost', '127.0.0.1'].includes(location.hostname);
    if (!isSecureContext || !navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      showOcrCameraError('카메라를 사용하려면 HTTPS 주소로 접속해야 합니다.');
      toast('보안 연결(HTTPS)이 아니어서 카메라를 사용할 수 없습니다.', 'error');
      closeOcrCamera();
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
      state.ocrStream = stream;
      const video = $(cfg.video);
      video.srcObject = stream;
      await video.play();
      startOcrAutoScan();
    } catch (err) {
      const message = String((err && err.message) || err || '');
      let friendly = '카메라를 시작할 수 없습니다.';
      if (/NotAllowedError|Permission/i.test(message)) {
        friendly = '카메라 권한이 거부되었습니다. 브라우저 설정에서 카메라 접근을 허용해 주세요.';
      } else if (/NotFoundError|no camera/i.test(message)) {
        friendly = '사용 가능한 카메라를 찾을 수 없습니다.';
      } else if (/NotReadableError/i.test(message)) {
        friendly = '카메라가 다른 앱에서 사용 중입니다. 다른 앱을 종료한 후 다시 시도해 주세요.';
      }
      showOcrCameraError(friendly + ' 자재코드를 직접 입력해도 됩니다.');
      toast(friendly, 'error');
      closeOcrCamera();
    }
  }

  function closeOcrCamera() {
    const cfg = ocrCfg_();
    stopOcrAutoScan();
    if (state.ocrStream) {
      state.ocrStream.getTracks().forEach((t) => t.stop());
      state.ocrStream = null;
    }
    $(cfg.viewport).classList.add('hidden');
    $(cfg.toggleBtn).textContent = 'OCR 스캔';
    setOcrTitle_(cfg, false);
  }

  // 가이드 중심선이 표시된 컨테이너(object-fit: cover) 좌표를, 실제 영상(video) 픽셀 좌표로 환산한다.
  // 가로는 전체 폭을 그대로 쓰고(자재코드가 좌우로 잘리지 않게), 세로만 중심선 기준 상하 영역으로 자른다.
  // QR 스캔과 동일한 크기로 축소된 박스에서도 viewport의 실제 렌더링 크기를 그대로 쓰기 때문에
  // 별도 보정 없이 항상 올바른 좌표가 나온다.
  function computeOcrCropRect_(video, viewport) {
    const vw = video.videoWidth;
    const vh = video.videoHeight;
    const cw = viewport.clientWidth;
    const ch = viewport.clientHeight;
    const scale = Math.max(cw / vw, ch / vh);
    const dispH = vh * scale;
    const offsetY = (dispH - ch) / 2;

    let sy = (ch * OCR_GUIDE_TOP_FRAC + offsetY) / scale;
    let sh = (ch * (OCR_GUIDE_BOTTOM_FRAC - OCR_GUIDE_TOP_FRAC)) / scale;
    sy = Math.max(0, Math.min(sy, vh - 1));
    sh = Math.max(1, Math.min(sh, vh - sy));
    return { sx: 0, sy, sw: vw, sh };
  }

  // 카메라가 열려 있는 동안 Tesseract 워커 하나를 재사용하며 중심선 영역을 주기적으로 인식한다.
  // 매 프레임마다 워커를 새로 만들면 느리므로, 스캔이 끝날 때(성공/닫기)까지 워커를 유지한다.
  async function startOcrAutoScan() {
    if (state.ocrScanning) return;
    state.ocrScanning = true;
    try {
      state.ocrWorker = await Tesseract.createWorker('eng');
      await state.ocrWorker.setParameters({ tessedit_char_whitelist: '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ-' });
    } catch (err) {
      state.ocrScanning = false;
      showOcrCameraError('OCR 엔진을 초기화하지 못했습니다.');
      return;
    }
    ocrScanLoop();
  }

  function stopOcrAutoScan() {
    state.ocrScanning = false;
    state.ocrCandidate = null;
    if (state.ocrScanTimer) {
      clearTimeout(state.ocrScanTimer);
      state.ocrScanTimer = null;
    }
    showOcrScanIndicator(false);
    const worker = state.ocrWorker;
    state.ocrWorker = null;
    if (worker) worker.terminate().catch(() => {});
  }

  async function ocrScanLoop() {
    if (!state.ocrScanning) return;
    const cfg = ocrCfg_();
    const video = $(cfg.video);
    const viewport = $(cfg.viewport);
    if (!video.videoWidth) {
      state.ocrScanTimer = setTimeout(ocrScanLoop, OCR_SCAN_INTERVAL_MS);
      return;
    }
    // 화면 진입/재인식 직후에는 사용자가 중심선을 맞출 시간을 준다.
    const sinceStart = Date.now() - state.ocrStartAt;
    if (sinceStart < OCR_START_DELAY_MS) {
      state.ocrScanTimer = setTimeout(ocrScanLoop, OCR_START_DELAY_MS - sinceStart);
      return;
    }
    const attemptAt = Date.now();

    const rect = computeOcrCropRect_(video, viewport);
    const canvas = $('#ocr-capture-canvas');
    canvas.width = rect.sw;
    canvas.height = rect.sh;
    canvas.getContext('2d').drawImage(video, rect.sx, rect.sy, rect.sw, rect.sh, 0, 0, rect.sw, rect.sh);

    const pending = state.ocrCandidate;
    showOcrScanIndicator(true, pending ? `확인 중 · ${pending.code}` : '');
    let code = null;
    try {
      const { data } = await state.ocrWorker.recognize(canvas);
      code = extractMaterialCode_(data && data.text);
    } catch (err) {
      // 한 프레임 인식 실패는 무시하고 다음 프레임에서 다시 시도한다.
    }

    if (!state.ocrScanning) return; // 인식 도중 카메라가 닫혔으면 여기서 중단
    if (updateOcrCandidate_(code, attemptAt)) {
      lockOcrCode_(code);
      return;
    }
    if (!state.ocrCandidate) showOcrScanIndicator(false);
    // 인식에 걸린 시간을 빼서, 시도 시작 시점 기준으로 OCR_SCAN_INTERVAL_MS 간격을 유지한다.
    const wait = Math.max(0, OCR_SCAN_INTERVAL_MS - (Date.now() - attemptAt));
    state.ocrScanTimer = setTimeout(ocrScanLoop, wait);
  }

  // 이번 프레임 인식 결과로 안정화 후보를 갱신하고, 확정 조건을 만족하면 true를 돌려준다.
  function updateOcrCandidate_(code, at) {
    const cand = state.ocrCandidate;
    if (!code) {
      if (cand && ++cand.misses > OCR_STABLE_MAX_MISSES) state.ocrCandidate = null;
      return false;
    }
    if (!cand || cand.code !== code) {
      // 처음 잡혔거나 다른 줄의 코드가 섞여 나오면 카운트를 새로 시작한다.
      state.ocrCandidate = { code, firstAt: at, hits: 1, misses: 0 };
      return false;
    }
    cand.hits++;
    cand.misses = 0;
    return cand.hits >= OCR_STABLE_MIN_HITS && at - cand.firstAt >= OCR_STABLE_MIN_MS;
  }

  // 확정된 코드를 "고정 중..."으로 잠깐 보여준 뒤 카메라를 닫고 확인 팝업을 띄운다.
  // 그 사이 사용자가 스캔 중지/화면 이동을 하면 stopOcrAutoScan이 타이머를 지우므로 팝업은 뜨지 않는다.
  function lockOcrCode_(code) {
    showOcrScanIndicator(true, `고정 중... ${code}`, true);
    state.ocrScanTimer = setTimeout(() => {
      state.ocrScanTimer = null;
      if (!state.ocrScanning) return;
      closeOcrCamera();
      showOcrConfirm(code);
    }, OCR_LOCK_FEEDBACK_MS);
  }

  // 인식된 문자열에서 "XXXX-XXX-XXX" 형태의 자재코드를 찾아낸다. 앞/뒤 블록(4자리·마지막 3자리)은
  // 항상 숫자이므로 O→0, I→1로 보정하고, 가운데 블록(3자리)은 문자가 섞일 수 있어 그대로 둔다.
  function extractMaterialCode_(rawText) {
    if (!rawText) return null;
    const cleaned = String(rawText).toUpperCase().replace(/[^0-9A-Z\n\r \-_.]/g, ' ');
    const re = /([0-9OI]{4})[\s\-_.]{0,3}([0-9A-Z]{3})[\s\-_.]{0,3}([0-9OI]{3})/;
    const m = cleaned.match(re);
    if (!m) return null;
    return `${fixOcrDigits_(m[1])}-${m[2]}-${fixOcrDigits_(m[3])}`;
  }

  function fixOcrDigits_(seg) {
    return seg.replace(/O/g, '0').replace(/I/g, '1');
  }

  function showOcrConfirm(code) {
    state.ocrLastCode = code;
    $('#ocr-confirm-code').textContent = `인식된 코드: ${code}`;
    $('#ocr-confirm-overlay').classList.remove('hidden');
  }

  function hideOcrConfirm() {
    $('#ocr-confirm-overlay').classList.add('hidden');
  }

  function confirmOcrCode() {
    const code = state.ocrLastCode;
    const cfg = ocrCfg_();
    hideOcrConfirm();
    cfg.onDetected(code);
  }

  function retryOcrCapture() {
    hideOcrConfirm();
    openOcrCamera(state.ocrTarget);
  }

  function switchOcrToManualInput() {
    hideOcrConfirm();
    $(ocrCfg_().manualInput).focus();
  }

})();
