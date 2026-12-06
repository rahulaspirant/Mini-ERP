/**
 * Mini ERP - Phase 1
 * StatusAudit.gs - Shared status-transition rules and audit logging.
 *
 * Status set: Open, Approved, Completed, Cancelled.
 * Transition graph:
 *   Open      -> Approved | Cancelled
 *   Approved  -> Completed | Cancelled
 *   Completed -> (terminal)
 *   Cancelled -> (terminal)  -- reopen not allowed (documented business rule)
 */

var STATUS_GRAPH = {
  Open: ['Approved', 'Cancelled'],
  Approved: ['Completed', 'Cancelled'],
  Completed: [],
  Cancelled: []
};

function isAllowedTransition_(from, to) {
  var allowed = STATUS_GRAPH[from];
  return Array.isArray(allowed) && allowed.indexOf(to) !== -1;
}

/** Appends one audit row. Details may be a string or a JSON-serialisable object. */
function appendAudit_(module, action, recordId, details) {
  var sheet = getSheet_(SHEETS.AUDIT_LOG);
  var user;
  try {
    user = (Session.getActiveUser() && Session.getActiveUser().getEmail()) ||
           (Session.getEffectiveUser() && Session.getEffectiveUser().getEmail()) ||
           'unknown';
  } catch (e) {
    user = 'unknown';
  }
  appendRecord_(sheet, {
    Timestamp: new Date(),
    User: user,
    Module: module,
    Action: action,
    RecordID: recordId,
    Details: (typeof details === 'string') ? details : JSON.stringify(details)
  });
}

/** Returns audit rows for a record id (used by the order details view). */
function getStatusHistory_(recordId) {
  var sheet = getSheet_(SHEETS.AUDIT_LOG);
  return readAll_(sheet)
    .filter(function (r) { return String(r.RecordID) === String(recordId); })
    .map(function (r) {
      return {
        timestamp: fmtDateTime_(r.Timestamp),
        user: r.User,
        module: r.Module,
        action: r.Action,
        details: r.Details
      };
    });
}

/**
 * Shared, lock-protected status change used by both Sales and Purchase.
 *  ordersSheetName: SHEETS.SALES_ORDERS or SHEETS.PURCHASE_ORDERS
 *  module:          MODULE.SALES or MODULE.PURCHASE
 * Validates the transition, writes Status, and appends audit rows.
 * Cancellation is just a transition to Cancelled - the header + item rows are
 * never deleted, so transaction history is preserved.
 */
function changeOrderStatus_(ordersSheetName, module, orderId, newStatus) {
  var lock = LockService.getScriptLock();
  try {
    if (!lock.tryLock(CONFIG.LOCK_TIMEOUT_MS)) {
      return { ok: false, error: 'Server busy, please retry.', code: 'LOCK_BUSY' };
    }
    var sheet = getSheet_(ordersSheetName);
    var rowIdx = findRowIndexBy_(sheet, 'OrderID', orderId);
    if (rowIdx < 0) return { ok: false, error: 'Order not found: ' + orderId, code: 'NOT_FOUND' };

    var current = readCell_(sheet, rowIdx, 'Status');
    if (!isAllowedTransition_(current, newStatus)) {
      return {
        ok: false,
        error: 'Status transition not allowed: ' + current + ' -> ' + newStatus + '.',
        code: 'BAD_TRANSITION',
        from: current,
        to: newStatus
      };
    }
    updateCell_(sheet, rowIdx, 'Status', newStatus);
    appendAudit_(module, 'STATUS_CHANGE', orderId, { from: current, to: newStatus });
    if (newStatus === STATUS.CANCELLED) {
      appendAudit_(module, 'CANCEL', orderId, { from: current });
    }
    return { ok: true, orderId: orderId, status: newStatus, from: current };
  } finally {
    try { lock.releaseLock(); } catch (e) { /* ignore */ }
  }
}

/** Reads a single cell by header (helper, mirrors updateCell_). */
function readCell_(sheet, rowIndex, header) {
  var hi = getHeaderIndex_(sheet);
  var col = hi.index[header];
  if (col === undefined) throw new Error('Unknown column header: ' + header);
  return sheet.getRange(rowIndex, col + 1).getValue();
}
