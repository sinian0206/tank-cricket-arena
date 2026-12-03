/**
 * @fileoverview Accessible roving-tabindex / focusgroup tabs controller with
 * `hidden="until-found"` and Find-in-Page (`beforematch`) support.
 *
 * Follows WAI-ARIA APG Tabs with automatic activation (selection-follows-focus)
 * and omits `aria-controls` in favor of `aria-labelledby` panel matching.
 */

const FOCUSABLE_SELECTOR =
  'a[href], button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])';

/**
 * Resolves all `[role="tabpanel"]` elements reachable from `tablistEl` and pairs
 * them to tabs via `panel.getAttribute('aria-labelledby') === tab.id`.
 *
 * @param {HTMLElement} tablistEl
 * @param {Array<HTMLElement>} tabs
 * @returns {Map<HTMLElement, HTMLElement>}
 */
function matchPanelsToTabs(tablistEl, tabs) {
  const panelByTab = new Map();
  const tabById = new Map();
  for (let i = 0; i < tabs.length; i += 1) {
    const tab = tabs[i];
    if (tab && tab.id) {
      tabById.set(tab.id, tab);
    }
  }
  if (tabById.size === 0) {
    return panelByTab;
  }

  const candidateRoots = [];
  if (tablistEl.ownerDocument && typeof tablistEl.ownerDocument.querySelectorAll === 'function') {
    candidateRoots.push(tablistEl.ownerDocument);
  }
  if (typeof tablistEl.getRootNode === 'function') {
    const rootNode = tablistEl.getRootNode();
    if (rootNode && typeof rootNode.querySelectorAll === 'function' && !candidateRoots.includes(rootNode)) {
      candidateRoots.push(rootNode);
    }
  }
  if (tablistEl.parentElement && typeof tablistEl.parentElement.querySelectorAll === 'function') {
    candidateRoots.push(tablistEl.parentElement);
  }
  if (typeof document !== 'undefined' && typeof document.querySelectorAll === 'function' && !candidateRoots.includes(document)) {
    candidateRoots.push(document);
  }

  for (let r = 0; r < candidateRoots.length; r += 1) {
    const panels = candidateRoots[r].querySelectorAll('[role="tabpanel"]');
    if (!panels) continue;
    for (let i = 0; i < panels.length; i += 1) {
      const panel = panels[i];
      const labelledBy = panel?.getAttribute?.('aria-labelledby');
      if (!labelledBy) continue;
      const matchedTab = tabById.get(labelledBy);
      if (matchedTab && !panelByTab.has(matchedTab)) {
        panelByTab.set(matchedTab, panel);
      }
    }
    if (panelByTab.size === tabById.size) {
      break;
    }
  }

  return panelByTab;
}

/**
 * Hides an inactive panel using `hidden="until-found"` so native Find-in-Page
 * can discover collapsed content and trigger `beforematch`.
 *
 * @param {HTMLElement | undefined} panel
 */
function hidePanelUntilFound(panel) {
  if (!panel) return;
  panel.hidden = 'until-found';
  if (typeof panel.getAttribute === 'function' && panel.getAttribute('hidden') !== 'until-found') {
    panel.setAttribute?.('hidden', 'until-found');
  }
  panel.removeAttribute?.('tabindex');
}

/**
 * Reveals an active panel and assigns `tabindex="0"` only when it contains no
 * naturally focusable descendant controls.
 *
 * @param {HTMLElement | undefined} panel
 */
function revealActivePanel(panel) {
  if (!panel) return;
  panel.hidden = false;
  panel.removeAttribute?.('hidden');
  const hasFocusable =
    typeof panel.querySelector === 'function' ? Boolean(panel.querySelector(FOCUSABLE_SELECTOR)) : false;
  if (hasFocusable) {
    panel.removeAttribute?.('tabindex');
  } else {
    panel.setAttribute?.('tabindex', '0');
  }
}

/**
 * Checks whether a tab element is disabled.
 *
 * @param {HTMLElement} tab
 * @returns {boolean}
 */
function isTabDisabled(tab) {
  return Boolean(tab?.disabled || tab?.hasAttribute?.('disabled') || tab?.getAttribute?.('aria-disabled') === 'true');
}

/**
 * Initializes accessible tabs on a `[role="tablist"]` container.
 *
 * @param {HTMLElement} tablistEl
 * @returns {{
 *   selectTab: (idOrEl: string | HTMLElement, options?: { focus?: boolean }) => HTMLElement | null,
 *   getSelectedTab: () => HTMLElement | null,
 *   destroy: () => void
 * }}
 */
export function initTabs(tablistEl) {
  if (!tablistEl || typeof tablistEl.querySelectorAll !== 'function') {
    return {
      selectTab: () => null,
      getSelectedTab: () => null,
      destroy: () => {},
    };
  }

  const tabs = Array.from(tablistEl.querySelectorAll('[role="tab"]') || []);
  if (tabs.length === 0) {
    return {
      selectTab: () => null,
      getSelectedTab: () => null,
      destroy: () => {},
    };
  }

  const panelByTab = matchPanelsToTabs(tablistEl, tabs);
  let selectedTab =
    tabs.find((tab) => tab.getAttribute?.('aria-selected') === 'true' && !isTabDisabled(tab)) ||
    tabs.find((tab) => !isTabDisabled(tab)) ||
    tabs[0];

  const handledKeyEvents = new WeakSet();
  const cleanupFns = [];

  function resolveTab(idOrEl) {
    if (!idOrEl) return null;
    if (typeof idOrEl === 'string') {
      return tabs.find((t) => t.id === idOrEl) || null;
    }
    return tabs.includes(idOrEl) ? idOrEl : null;
  }

  function findNextEnabledIndex(startIdx, step) {
    const len = tabs.length;
    for (let offset = 1; offset <= len; offset += 1) {
      const candidateIdx = (((startIdx + step * offset) % len) + len) % len;
      if (!isTabDisabled(tabs[candidateIdx])) {
        return candidateIdx;
      }
    }
    return startIdx;
  }

  function findBoundaryEnabledIndex(fromStart) {
    if (fromStart) {
      for (let i = 0; i < tabs.length; i += 1) {
        if (!isTabDisabled(tabs[i])) return i;
      }
    } else {
      for (let i = tabs.length - 1; i >= 0; i -= 1) {
        if (!isTabDisabled(tabs[i])) return i;
      }
    }
    return 0;
  }

  /**
   * Selects a tab by element or element id, synchronizing ARIA state, focusgroupstart,
   * panel visibility (`hidden="until-found"` vs revealed), and optional focus.
   *
   * @param {string | HTMLElement} idOrEl
   * @param {{ focus?: boolean }} [opts={}]
   * @returns {HTMLElement | null}
   */
  function selectTab(idOrEl, { focus = false } = {}) {
    const targetTab = resolveTab(idOrEl);
    if (!targetTab || isTabDisabled(targetTab)) {
      return null;
    }

    const changed = selectedTab !== targetTab;
    selectedTab = targetTab;

    for (let i = 0; i < tabs.length; i += 1) {
      const tab = tabs[i];
      const isSelected = tab === targetTab;
      tab.setAttribute?.('aria-selected', isSelected ? 'true' : 'false');
      tab.setAttribute?.('tabindex', isSelected ? '0' : '-1');
      if (isSelected) {
        tab.setAttribute?.('focusgroupstart', '');
      } else {
        tab.removeAttribute?.('focusgroupstart');
      }

      const panel = panelByTab.get(tab);
      if (panel) {
        if (isSelected) {
          revealActivePanel(panel);
        } else {
          hidePanelUntilFound(panel);
        }
      }
    }

    if (focus) {
      targetTab.focus?.({ preventScroll: true });
      targetTab.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
    }

    if (changed && typeof CustomEvent === 'function' && typeof tablistEl.dispatchEvent === 'function') {
      tablistEl.dispatchEvent(
        new CustomEvent('tabchange', {
          bubbles: true,
          detail: { tab: targetTab, tabId: targetTab.id || '' },
        })
      );
    }

    return targetTab;
  }

  function handleKeyDown(event, fallbackTab = null) {
    if (!event || event.isComposing) return;
    if (typeof event === 'object') {
      if (handledKeyEvents.has(event)) return;
      handledKeyEvents.add(event);
    }

    const key = event.key;
    if (key !== 'ArrowLeft' && key !== 'ArrowRight' && key !== 'Home' && key !== 'End') {
      return;
    }

    const targetFromClosest = typeof event.target?.closest === 'function'
      ? event.target.closest('[role="tab"]')
      : null;
    const rawTarget = targetFromClosest || (tabs.includes(event.target) ? event.target : fallbackTab) || selectedTab;
    const currentIdx = Math.max(0, tabs.indexOf(rawTarget));

    let nextIdx = currentIdx;
    if (key === 'ArrowRight') {
      nextIdx = findNextEnabledIndex(currentIdx, 1);
    } else if (key === 'ArrowLeft') {
      nextIdx = findNextEnabledIndex(currentIdx, -1);
    } else if (key === 'Home') {
      nextIdx = findBoundaryEnabledIndex(true);
    } else if (key === 'End') {
      nextIdx = findBoundaryEnabledIndex(false);
    }

    event.preventDefault?.();
    selectTab(tabs[nextIdx], { focus: true });
  }

  // Initial synchronous state alignment
  selectTab(selectedTab, { focus: false });

  const onTablistKeyDown = (event) => handleKeyDown(event, selectedTab);
  tablistEl.addEventListener?.('keydown', onTablistKeyDown);
  cleanupFns.push(() => tablistEl.removeEventListener?.('keydown', onTablistKeyDown));

  const onTablistClick = (event) => {
    const clicked = typeof event?.target?.closest === 'function'
      ? event.target.closest('[role="tab"]')
      : tabs.includes(event?.target)
        ? event.target
        : null;
    if (clicked && tabs.includes(clicked)) {
      selectTab(clicked, { focus: false });
    }
  };
  tablistEl.addEventListener?.('click', onTablistClick);
  cleanupFns.push(() => tablistEl.removeEventListener?.('click', onTablistClick));

  for (let i = 0; i < tabs.length; i += 1) {
    const tab = tabs[i];
    const onTabClick = () => {
      selectTab(tab, { focus: false });
    };
    const onTabKeyDown = (event) => handleKeyDown(event, tab);
    tab.addEventListener?.('click', onTabClick);
    tab.addEventListener?.('keydown', onTabKeyDown);
    cleanupFns.push(() => {
      tab.removeEventListener?.('click', onTabClick);
      tab.removeEventListener?.('keydown', onTabKeyDown);
    });

    const panel = panelByTab.get(tab);
    if (panel && typeof panel.addEventListener === 'function') {
      const onBeforeMatch = () => {
        selectTab(tab, { focus: false });
      };
      panel.addEventListener('beforematch', onBeforeMatch);
      cleanupFns.push(() => panel.removeEventListener?.('beforematch', onBeforeMatch));
    }
  }

  return {
    selectTab,
    getSelectedTab: () => selectedTab,
    destroy: () => {
      for (let i = 0; i < cleanupFns.length; i += 1) {
        cleanupFns[i]();
      }
      cleanupFns.length = 0;
    },
  };
}
