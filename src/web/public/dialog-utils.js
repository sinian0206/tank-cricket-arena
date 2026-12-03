/**
 * Native HTML `<dialog>` modal helpers with returnValue reset and light-dismiss fallback
 * for browsers that do not yet implement the `closedby` attribute.
 */

const initializedDialogs = new WeakSet();

/**
 * Checks whether a pointer event happened outside a dialog's visible border box.
 *
 * @param {PointerEvent} event
 * @param {DOMRect} rect
 * @returns {boolean}
 */
function isOutsideRect(event, rect) {
  return (
    event.clientX < rect.left ||
    event.clientX > rect.right ||
    event.clientY < rect.top ||
    event.clientY > rect.bottom
  );
}

/**
 * Initializes close-state cleanup, close button triggers, and backdrop light-dismiss fallback.
 *
 * @param {HTMLDialogElement} dialogEl
 * @returns {HTMLDialogElement | null}
 */
export function setupDialog(dialogEl) {
  if (!dialogEl || typeof dialogEl.addEventListener !== 'function') {
    return null;
  }
  if (initializedDialogs.has(dialogEl)) {
    return dialogEl;
  }
  initializedDialogs.add(dialogEl);

  dialogEl.addEventListener('close', () => {
    dialogEl.returnValue = '';
  });

  dialogEl.addEventListener('click', (event) => {
    const target = event?.target;
    if (target && typeof target.closest === 'function' && target.closest('[data-dialog-close]')) {
      if (dialogEl.open) {
        dialogEl.close();
      }
    }
  });

  const supportsClosedBy = typeof HTMLDialogElement !== 'undefined' && 'closedBy' in HTMLDialogElement.prototype;
  if (!supportsClosedBy) {
    // Track both pointerdown and pointerup on the backdrop so text-selection drags
    // starting inside the dialog and ending outside do not dismiss the modal.
    let pointerDownOnBackdrop = false;

    dialogEl.addEventListener('pointerdown', (event) => {
      const closedByMode = dialogEl.getAttribute?.('closedby') ?? 'any';
      if (closedByMode !== 'any' || event?.target !== dialogEl) {
        pointerDownOnBackdrop = false;
        return;
      }
      const rect = dialogEl.getBoundingClientRect();
      pointerDownOnBackdrop = isOutsideRect(event, rect);
    });

    dialogEl.addEventListener('pointerup', (event) => {
      const shouldClose =
        pointerDownOnBackdrop &&
        event?.target === dialogEl &&
        typeof dialogEl.getBoundingClientRect === 'function' &&
        isOutsideRect(event, dialogEl.getBoundingClientRect());
      pointerDownOnBackdrop = false;
      if (shouldClose && dialogEl.open) {
        dialogEl.close();
      }
    });

    dialogEl.addEventListener('pointercancel', () => {
      pointerDownOnBackdrop = false;
    });
  }

  return dialogEl;
}

/**
 * Ensures a dialog is wired with `setupDialog` and opens it modally.
 *
 * @param {HTMLDialogElement} dialogEl
 */
export function openModalDialog(dialogEl) {
  if (!dialogEl) {
    return;
  }
  setupDialog(dialogEl);
  if (!dialogEl.open && typeof dialogEl.showModal === 'function') {
    dialogEl.showModal();
  }
}
