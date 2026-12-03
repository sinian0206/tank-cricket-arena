/**
 * Numeric parameter input guards enforcing User Rule #8:
 * - Mouse wheel scrolling must never alter parameter values.
 * - Units stay outside `<input>` so the field holds pure digits only.
 * - Clicking or focusing without an active drag selection selects all digits.
 * - Blur validates an integer within [min, max]; input clears transient errors.
 */

const guardedInputs = new WeakSet();

/**
 * Resolves a finite numeric option from explicit args, data attributes, or fallback.
 *
 * @param {unknown} explicit
 * @param {unknown} attrValue
 * @param {number} fallback
 * @returns {number}
 */
function resolveBound(explicit, attrValue, fallback) {
  if (explicit !== undefined && explicit !== null && explicit !== '') {
    const parsed = Number(explicit);
    if (Number.isFinite(parsed)) {
      return parsed;
    }
  }
  if (attrValue !== undefined && attrValue !== null && attrValue !== '') {
    const parsed = Number(attrValue);
    if (Number.isFinite(parsed)) {
      return parsed;
    }
  }
  return fallback;
}

/**
 * Validates that an input contains an integer inside [min, max].
 *
 * @param {HTMLInputElement} inputEl
 * @param {{ min: number, max: number, label: string }} config
 * @returns {boolean}
 */
export function validateNumericParamInput(inputEl, { min = 1, max = 9999, label = '参数' } = {}) {
  if (!inputEl) {
    return false;
  }
  const raw = String(inputEl.value ?? '').trim();
  const isIntegerText = /^-?\d+$/.test(raw);
  const numericValue = isIntegerText ? Number(raw) : NaN;

  if (!isIntegerText || !Number.isSafeInteger(numericValue) || numericValue < min || numericValue > max) {
    const message = `${label}必须是 ${min} 到 ${max} 之间的整数`;
    inputEl.setCustomValidity?.(message);
    inputEl.setAttribute?.('aria-invalid', 'true');
    return false;
  }

  if (raw !== String(inputEl.value)) {
    inputEl.value = raw;
  }
  inputEl.setCustomValidity?.('');
  inputEl.removeAttribute?.('aria-invalid');
  return true;
}

/**
 * Attaches mouse-wheel, digit-selection, and integer-range validation guards to a numeric input.
 *
 * @param {HTMLInputElement} inputEl
 * @param {{ min?: number, max?: number, label?: string }} [options]
 * @returns {{ validate: () => boolean, destroy: () => void } | null}
 */
export function attachNumericParamGuard(inputEl, options = {}) {
  if (!inputEl || typeof inputEl.addEventListener !== 'function') {
    return null;
  }

  const dataset = inputEl.dataset ?? {};
  const minAttr = typeof inputEl.getAttribute === 'function' ? inputEl.getAttribute('min') : undefined;
  const maxAttr = typeof inputEl.getAttribute === 'function' ? inputEl.getAttribute('max') : undefined;
  const labelAttr = typeof inputEl.getAttribute === 'function' ? inputEl.getAttribute('data-label') : undefined;

  const min = resolveBound(options.min, dataset.min ?? minAttr, 1);
  const max = resolveBound(options.max, dataset.max ?? maxAttr, 9999);
  const label = options.label ?? dataset.label ?? labelAttr ?? '参数';

  if (guardedInputs.has(inputEl)) {
    return {
      validate: () => validateNumericParamInput(inputEl, { min, max, label }),
      destroy: () => {},
    };
  }
  guardedInputs.add(inputEl);

  // Prevent browser native text-drag / drag-to-search from launching a new HTML search tab
  // when dragging across a selected numeric value.
  inputEl.draggable = false;
  inputEl.setAttribute?.('draggable', 'false');

  let pointerInteracting = false;

  const onWheel = (event) => {
    event?.preventDefault?.();
  };

  const onDragStart = (event) => {
    event?.preventDefault?.();
    event?.stopPropagation?.();
  };

  const onDrop = (event) => {
    event?.preventDefault?.();
    event?.stopPropagation?.();
  };

  const onMouseDown = (event) => {
    if (event && typeof event.button === 'number' && event.button !== 0) {
      return;
    }
    pointerInteracting = true;
    // If all digits are already selected on single-press mousedown, collapse selection before
    // drag begins so browsers start normal range-selection instead of HTML5 text drag-to-search.
    const detail = typeof event?.detail === 'number' ? event.detail : 1;
    const len = String(inputEl.value ?? '').length;
    const start = inputEl.selectionStart;
    const end = inputEl.selectionEnd;
    if (detail === 1 && len > 0 && start === 0 && end === len) {
      inputEl.setSelectionRange?.(len, len);
    }
  };

  const onMouseUp = () => {
    pointerInteracting = false;
  };

  const onFocus = () => {
    if (!pointerInteracting) {
      inputEl.select?.();
    }
  };

  const onClick = () => {
    pointerInteracting = false;
    const start = inputEl.selectionStart;
    const end = inputEl.selectionEnd;
    const hasDragSelection = typeof start === 'number' && typeof end === 'number' && start !== end;
    if (!hasDragSelection) {
      inputEl.select?.();
    }
  };

  const onBlur = () => {
    pointerInteracting = false;
    validateNumericParamInput(inputEl, { min, max, label });
  };

  const onInput = () => {
    inputEl.setCustomValidity?.('');
    inputEl.removeAttribute?.('aria-invalid');
  };

  // Non-passive listener is required so browsers honor preventDefault() on wheel events.
  inputEl.addEventListener('wheel', onWheel, { passive: false });
  inputEl.addEventListener('dragstart', onDragStart);
  inputEl.addEventListener('drop', onDrop);
  inputEl.addEventListener('mousedown', onMouseDown);
  inputEl.addEventListener('mouseup', onMouseUp);
  inputEl.addEventListener('focus', onFocus);
  inputEl.addEventListener('click', onClick);
  inputEl.addEventListener('blur', onBlur);
  inputEl.addEventListener('input', onInput);

  return {
    validate: () => validateNumericParamInput(inputEl, { min, max, label }),
    destroy: () => {
      inputEl.removeEventListener?.('wheel', onWheel, { passive: false });
      inputEl.removeEventListener?.('dragstart', onDragStart);
      inputEl.removeEventListener?.('drop', onDrop);
      inputEl.removeEventListener?.('mousedown', onMouseDown);
      inputEl.removeEventListener?.('mouseup', onMouseUp);
      inputEl.removeEventListener?.('focus', onFocus);
      inputEl.removeEventListener?.('click', onClick);
      inputEl.removeEventListener?.('blur', onBlur);
      inputEl.removeEventListener?.('input', onInput);
      guardedInputs.delete(inputEl);
    },
  };
}

/**
 * Discovers all numeric parameter inputs within a root element and attaches guards.
 *
 * @param {ParentNode} [root=document]
 * @returns {Array<{ validate: () => boolean, destroy: () => void }>}
 */
export function initAllNumericParamGuards(root = document) {
  if (!root || typeof root.querySelectorAll !== 'function') {
    return [];
  }
  const inputs = root.querySelectorAll('input.param-numeric-input, input[data-numeric-param]');
  const controllers = [];
  for (const inputEl of inputs) {
    const ctrl = attachNumericParamGuard(inputEl);
    if (ctrl) {
      controllers.push(ctrl);
    }
  }
  return controllers;
}
