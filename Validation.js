/**
 * Mini ERP - Phase 1
 * Validation.gs - Pure validation and total-calculation helpers.
 *
 * These functions take already-loaded master records as arguments and do NOT call
 * SpreadsheetApp/Session/Utilities. That keeps them fully unit-testable outside
 * Apps Script (see scripts/test_mini_erp.js) and lets Sales/Purchase share them.
 */

/** Index an array of master records by their ID field -> { id: record }. */
function buildMasterIndex_(masters, idKey) {
  var map = {};
  (masters || []).forEach(function (m) {
    if (m && m[idKey] !== undefined && m[idKey] !== '') {
      map[String(m[idKey])] = m;
    }
  });
  return map;
}

/** Normalises various Active representations (true/"TRUE"/"yes"/1) to a boolean. */
function toBooleanActive_(value) {
  if (value === true || value === false) return value;
  if (value === null || value === undefined) return false;
  var s = String(value).trim().toLowerCase();
  return s === 'true' || s === 'yes' || s === '1' || s === 'y';
}

function round2_(n) {
  return Math.round((Number(n) + Number.EPSILON) * 100) / 100;
}

/**
 * Adds LineAmount to each line and an orderTotal. Pure.
 * Input items: [{ itemId, quantity, rate }]
 */
function computeTotals_(items) {
  var total = 0;
  var out = [];
  (items || []).forEach(function (l) {
    var qty = Number(l.quantity);
    var rate = Number(l.rate);
    var lineAmount = round2_(qty * rate);
    total += lineAmount;
    out.push({ itemId: l.itemId, quantity: qty, rate: rate, lineAmount: lineAmount });
  });
  return { items: out, orderTotal: round2_(total) };
}

/**
 * Validates an order payload for either Sales or Purchase.
 *  payload:      { requestId, partyId, orderDate?, items:[{itemId, quantity, rate}] }
 *  partyIndex:   master index built by buildMasterIndex_ (CustomerID or SupplierID)
 *  itemIndex:    master index built by buildMasterIndex_ on Items (ItemID)
 *
 * Returns { valid:boolean, errors:[string], cleaned: { requestId, partyId, orderDate, items, orderTotal } | null }
 * Backend totals ALWAYS win: client-supplied line amounts / order total are ignored.
 * orderDate may be empty (caller defaults to today); if supplied it must parse.
 */
function validateOrderPayload_(payload, partyIndex, itemIndex) {
  var errors = [];
  if (!payload || typeof payload !== 'object') {
    return { valid: false, errors: ['Payload is required.'], cleaned: null };
  }

  var requestId = String(payload.requestId || '').trim();
  if (!requestId) errors.push('Request ID is missing (required for duplicate-submission guard).');

  // partyId is the canonical contract field; customerId/supplierId kept as aliases.
  var partyId = String(payload.partyId || payload.customerId || payload.supplierId || '').trim();
  if (!partyId) errors.push('Customer/Supplier is required.');
  var party = partyId ? partyIndex[partyId] : null;
  if (partyId && !party) errors.push('Selected customer/supplier does not exist.');
  if (party && !toBooleanActive_(party.Active)) errors.push('Selected customer/supplier is not active.');

  var orderDate = String(payload.orderDate || '').trim();
  if (orderDate) {
    var parsed = new Date(orderDate);
    if (isNaN(parsed.getTime())) errors.push('Order date is invalid: ' + orderDate);
  }

  var items = payload.items || [];
  if (!Array.isArray(items) || items.length === 0) errors.push('At least one item line is required.');

  var seen = {};
  var cleanedItems = [];
  (items || []).forEach(function (line, idx) {
    var ctx = 'Line ' + (idx + 1) + ': ';
    if (!line || typeof line !== 'object') { errors.push(ctx + 'invalid line.'); return; }
    var itemId = String(line.itemId || '').trim();
    if (!itemId) { errors.push(ctx + 'item is required.'); return; }
    if (seen[itemId]) { errors.push(ctx + 'duplicate item "' + itemId + '".'); return; }
    seen[itemId] = true;
    var item = itemIndex[itemId];
    if (!item) { errors.push(ctx + 'item "' + itemId + '" does not exist.'); return; }
    if (!toBooleanActive_(item.Active)) { errors.push(ctx + 'item "' + itemId + '" is not active.'); return; }

    var qty = Number(line.quantity);
    if (!isFinite(qty) || qty <= 0) errors.push(ctx + 'quantity must be a positive number.');

    var rate = Number(line.rate);
    if (!isFinite(rate) || rate < 0) errors.push(ctx + 'rate must be a non-negative number.');

    cleanedItems.push({ itemId: itemId, quantity: qty, rate: rate });
  });

  if (errors.length) {
    return { valid: false, errors: errors, cleaned: null };
  }
  var totals = computeTotals_(cleanedItems);
  return {
    valid: true,
    errors: [],
    cleaned: {
      requestId: requestId,
      partyId: partyId,
      orderDate: orderDate, // '' allowed; caller defaults to today
      items: totals.items,
      orderTotal: totals.orderTotal
    }
  };
}
