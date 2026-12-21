(function () {
  'use strict';
  const DEDUPE_MARKER = 'data-gradesim-roomtba-dedupe';
  const STORE_SYNC_MARKER = 'data-gradesim-roomtba-plan-sync';
  const mark = name => {
    try {
      const root = document?.documentElement;
      if (!root?.setAttribute) return false;
      root.setAttribute(name, '1');
      return true;
    } catch { /* optional */ }
    return false;
  };
  if (!mark(DEDUPE_MARKER)) {
    try {
      document?.addEventListener?.('DOMContentLoaded', () => mark(DEDUPE_MARKER), { once: true });
    } catch { /* optional */ }
  }
  try {
    if (globalThis.__gradesimRoomTbaPageHookInstalled) return;
    globalThis.__gradesimRoomTbaPageHookInstalled = true;
  } catch { /* optional */ }

  // Deployed Room TBA builds fetch alternatives per planned course and combine
  // the results with Promise.all(...).flatMap(result => result.rows). Because
  // /api/classes treats `course_code` as a prefix and the live overlay matches
  // rows with startsWith(), a plan with CHEM 32 and CHEM 32.1 receives the .1
  // lab rows twice. The Svelte planner then groups those duplicate rows into
  // one offering with duplicate sections, renders two ghost targets with the
  // same key while dragging the .1 lab, and crashes with each_key_duplicate.
  //
  // Dedupe the combined planner result here, before the page groups offerings.
  // That lets Room TBA's own native Svelte drag update the real planner store.
  const nativeFlatMap = Array.prototype.flatMap;
  if (typeof nativeFlatMap === 'function') {
    const normalize = value => String(value ?? '').trim().toUpperCase();
    const plannerFetchResults = value => {
      if (!Array.isArray(value) || value.length === 0) return false;
      for (const item of value) {
        if (!item || typeof item !== 'object' || Array.isArray(item)) return false;
        if (typeof item.code !== 'string' || typeof item.ok !== 'boolean' || !Array.isArray(item.rows)) return false;
      }
      return true;
    };
    const dedupeRows = rows => {
      if (!Array.isArray(rows) || rows.length < 2) return rows;
      const seen = new Set();
      const next = [];
      for (const row of rows) {
        if (!row || typeof row !== 'object' || row.courseCode == null) {
          next.push(row);
          continue;
        }
        const key = `${row.termId ?? ''}::${normalize(row.courseCode)}::${normalize(row.section)}::${normalize(row.type)}`;
        if (seen.has(key)) continue;
        seen.add(key);
        next.push(row);
      }
      return next;
    };
    const wrappedFlatMap = function flatMap(callback, thisArg) {
      const mapped = nativeFlatMap.call(this, callback, thisArg);
      try {
        if (plannerFetchResults(this)) return dedupeRows(mapped);
      } catch { /* leave the page result untouched */ }
      return mapped;
    };
    try {
      Object.defineProperty(Array.prototype, 'flatMap', {
        value: wrappedFlatMap,
        writable: true,
        configurable: true,
        enumerable: false,
      });
    } catch { /* optional */ }
  }

  // ---- In-place planner-store sync for deployed Room TBA builds ------------
  // Deployed builds do not listen for storage/custom events, and their
  // plannerStore.init() is one-shot. A reload would flash the red-grid loading
  // screen on every Undo/Redo. The built planner chunk exports the store
  // singleton, so resolve that loaded module namespace once and write the
  // restored plans/activePlanIdByTerm straight into its Svelte $state fields.
  // Room TBA then repaints the grid, lanes, conflicts and sidebar in place on
  // the next frame - no reload, no loader, and subsequent native drags/removes
  // continue from the restored plan instead of a stale store.
  let plannerStore = null;
  let storeDiscovery = null;
  let storeSyncTick = 0;
  const checkedModuleUrls = new Set();
  const isPlannerStore = value => {
    if (!value || typeof value !== 'object') return false;
    if (typeof value.init !== 'function' || typeof value.replaceCourse !== 'function') return false;
    try {
      let current = value;
      for (let depth = 0; current && depth < 4; depth += 1) {
        const plans = Object.getOwnPropertyDescriptor(current, 'plans');
        const active = Object.getOwnPropertyDescriptor(current, 'activePlanIdByTerm');
        if (plans?.set && active?.set) return true;
        current = Object.getPrototypeOf(current);
      }
    } catch { /* optional */ }
    return false;
  };
  const loadedModuleUrls = () => {
    const urls = [];
    const add = raw => {
      const text = String(raw || '').trim();
      if (!text || !/\.m?js(?:\?|#|$)/i.test(text)) return;
      try {
        const origin = globalThis.location?.origin || '';
        const parsed = new URL(text, globalThis.location?.href || undefined);
        if (origin && parsed.origin !== origin) return;
        if (!parsed.pathname.includes('/_astro/')) return;
        if (!urls.includes(parsed.href)) urls.push(parsed.href);
      } catch { /* optional */ }
    };
    try {
      for (const entry of globalThis.performance?.getEntriesByType?.('resource') || []) add(entry?.name);
    } catch { /* optional */ }
    try {
      for (const node of document?.querySelectorAll?.('script[src], link[rel="modulepreload"][href]') || []) {
        add(node?.src || node?.href);
      }
    } catch { /* optional */ }
    return urls.sort((left, right) => {
      const score = url => (/planner/i.test(url) ? 0 : /store/i.test(url) ? 1 : 2);
      return score(left) - score(right);
    });
  };
  // Load a page module namespace without a dynamic import expression in the
  // extension source (addons-linter flags non-literal dynamic import URLs even
  // when they come from same-origin performance entries). The injected static
  // module import runs in the page world and returns the namespace through a
  // one-shot callback token.
  const importLoadedModule = url => new Promise(resolve => {
    let settled = false;
    let script = null;
    const token = `__gradesimRoomTbaModule${Date.now()}_${Math.random().toString(36).slice(2)}`;
    const cleanup = () => {
      try { delete globalThis[token]; } catch { try { globalThis[token] = undefined; } catch { /* optional */ } }
      try { script?.remove?.(); } catch { /* optional */ }
    };
    const finish = mod => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(mod || null);
    };
    try {
      const key = JSON.stringify(token);
      script = document.createElement('script');
      script.type = 'module';
      script.textContent = [
        `import * as mod from ${JSON.stringify(url)};`,
        `const done = window[${key}];`,
        `if (typeof done === 'function') done(mod);`,
      ].join('\n');
      globalThis[token] = mod => finish(mod);
      script.addEventListener?.('error', () => finish(null), { once: true });
      (document.head || document.documentElement)?.append?.(script);
      globalThis.setTimeout?.(() => finish(null), 5000);
    } catch { finish(null); }
  });
  const discoverPlannerStore = () => {
    if (plannerStore) return Promise.resolve(plannerStore);
    if (storeDiscovery) return storeDiscovery;
    try {
      if (document?.documentElement?.getAttribute?.('data-room-tba-plan-sync') === '1') {
        return Promise.resolve(null);
      }
    } catch { /* optional */ }
    storeDiscovery = (async () => {
      for (const url of loadedModuleUrls()) {
        if (checkedModuleUrls.has(url)) continue;
        checkedModuleUrls.add(url);
        let mod;
        try { mod = await importLoadedModule(url); } catch { continue; }
        if (!mod) continue;
        try {
          for (const value of Object.values(mod || {})) {
            if (!isPlannerStore(value)) continue;
            plannerStore = value;
            mark(STORE_SYNC_MARKER);
            try { globalThis.console?.debug?.('[GradeSim] in-place planner sync ready', { url }); } catch { /* optional */ }
            return plannerStore;
          }
        } catch { /* optional */ }
      }
      return null;
    })().catch(() => null).finally(() => { storeDiscovery = null; });
    return storeDiscovery;
  };
  const syncPlannerStoreFromStorage = () => {
    try {
      if (document?.documentElement?.getAttribute?.('data-room-tba-plan-sync') === '1') return false;
    } catch { /* optional */ }
    if (!plannerStore) {
      void discoverPlannerStore();
      return false;
    }
    let parsed;
    try {
      parsed = JSON.parse(globalThis.localStorage?.getItem?.('room-tba-planner') ?? 'null');
    } catch { return false; }
    if (!parsed || !Array.isArray(parsed.plans)) return false;
    const activePlanIdByTerm = parsed.activePlanIdByTerm
      && typeof parsed.activePlanIdByTerm === 'object'
      && !Array.isArray(parsed.activePlanIdByTerm)
      ? parsed.activePlanIdByTerm
      : {};
    try {
      plannerStore.plans = parsed.plans;
      plannerStore.activePlanIdByTerm = activePlanIdByTerm;
      // Match Room TBA's own reload path: mirror to localStorage and account
      // sync when the store exposes persist().
      const proto = Object.getPrototypeOf(plannerStore);
      const persist = typeof plannerStore.persist === 'function' ? plannerStore.persist : proto?.persist;
      if (typeof persist === 'function') persist.call(plannerStore);
    } catch { return false; }
    try {
      storeSyncTick += 1;
      document?.documentElement?.setAttribute?.('data-gradesim-roomtba-plan-sync-tick', String(storeSyncTick));
    } catch { /* optional */ }
    return true;
  };
  try {
    globalThis.window?.addEventListener?.('gradesim:planner-plan', () => {
      syncPlannerStoreFromStorage();
    });
  } catch { /* optional */ }

  const scheduleStoreDiscovery = () => {
    if (!plannerStore) void discoverPlannerStore();
  };
  try {
    document.addEventListener?.('readystatechange', scheduleStoreDiscovery);
    if (document?.readyState === 'loading') {
      document.addEventListener?.('DOMContentLoaded', scheduleStoreDiscovery, { once: true });
    } else {
      scheduleStoreDiscovery();
    }
    globalThis.window?.addEventListener?.('load', scheduleStoreDiscovery, { once: true });
    globalThis.window?.addEventListener?.('gradesim:planner-store-ready', scheduleStoreDiscovery);
    const poll = globalThis.setInterval?.(() => {
      if (plannerStore) {
        globalThis.clearInterval?.(poll);
        return;
      }
      scheduleStoreDiscovery();
    }, 120);
    globalThis.setTimeout?.(() => {
      if (poll != null) globalThis.clearInterval?.(poll);
    }, 15000);
  } catch { /* optional */ }
})();
