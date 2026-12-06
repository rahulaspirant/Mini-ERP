/**
 * Mini ERP - Phase 1
 * Database.gs - Shared, header-driven data-access helpers.
 *
 * Everything here works off the header row of each sheet (getHeaderIndex_), so
 * column reordering or extra columns do not break reads/writes. No function in
 * this file hard-codes a column position.
 */

/** Returns the sheet, or THROWS a clear error if it does not exist. */
function getSheet_(name) {
  var sheet = getSpreadsheet_().getSheetByName(name);
  if (!sheet) {
    throw new Error('Sheet not found: "' + name + '". Run Mini ERP > Initialize / Repair Schema.');
  }
  return sheet;
}

/** Returns { headers:[...], index:{ headerName: zeroBasedCol } }. Header text is trimmed. */
function getHeaderIndex_(sheet) {
  if (!sheet) return { headers: [], index: {} };
  var lastCol = sheet.getLastColumn();
  if (lastCol < 1) return { headers: [], index: {} };
  var values = sheet.getRange(1, 1, 1, lastCol).getValues()[0];
  var index = {};
  for (var i = 0; i < values.length; i++) {
    if (typeof values[i] === 'string') values[i] = values[i].trim();
    var h = values[i];
    if (h !== '' && h !== null && h !== undefined && index[h] === undefined) {
      index[h] = i;
    }
  }
  return { headers: values, index: index };
}

/** Reads every data row (skipping the header) as an object keyed by header name. */
function readAll_(sheet) {
  if (!sheet) return [];
  var lastRow = sheet.getLastRow();
  if (lastRow < 2) return [];
  var lastCol = sheet.getLastColumn();
  if (lastCol < 1) return [];
  var hi = getHeaderIndex_(sheet);
  var rows = sheet.getRange(2, 1, lastRow - 1, lastCol).getValues();
  var out = [];
  for (var i = 0; i < rows.length; i++) {
    var obj = {};
    for (var c = 0; c < hi.headers.length; c++) {
      obj[hi.headers[c]] = rows[i][c];
    }
    out.push(obj);
  }
  return out;
}

/** Builds a row array in header order from a record object. */
function recordToRow_(record, headers) {
  var row = [];
  for (var i = 0; i < headers.length; i++) {
    var v = record[headers[i]];
    row.push(v === undefined || v === null ? '' : v);
  }
  return row;
}

/** Appends a record (object keyed by header) and returns the 1-based sheet row. */
function appendRecord_(sheet, record) {
  var hi = getHeaderIndex_(sheet);
  var row = recordToRow_(record, hi.headers);
  sheet.appendRow(row);
  return sheet.getLastRow();
}

/**
 * Appends many records in ONE write (single setValues call).
 * Faster than looping appendRecord_, and the write succeeds or fails as a unit.
 * Returns the 1-based first row written, or -1 if records is empty.
 */
function appendRecords_(sheet, records) {
  if (!records || !records.length) return -1;
  var hi = getHeaderIndex_(sheet);
  var rows = records.map(function (r) { return recordToRow_(r, hi.headers); });
  var startRow = sheet.getLastRow() + 1;
  var lastNeeded = startRow + rows.length - 1;
  var maxRows = sheet.getMaxRows();
  if (lastNeeded > maxRows) sheet.insertRowsAfter(maxRows, lastNeeded - maxRows);
  sheet.getRange(startRow, 1, rows.length, hi.headers.length).setValues(rows);
  return startRow;
}

/** First record object whose `key` field equals `value`, or null. */
function findRecordBy_(sheet, key, value) {
  var all = readAll_(sheet);
  for (var i = 0; i < all.length; i++) {
    if (String(all[i][key]) === String(value)) return all[i];
  }
  return null;
}

/** 1-based sheet row index (incl. header) of the first row where key==value, or -1. */
function findRowIndexBy_(sheet, key, value) {
  if (!sheet) return -1;
  var lastRow = sheet.getLastRow();
  if (lastRow < 2) return -1;
  var hi = getHeaderIndex_(sheet);
  var col = hi.index[key];
  if (col === undefined) return -1;
  var values = sheet.getRange(2, col + 1, lastRow - 1, 1).getValues();
  for (var i = 0; i < values.length; i++) {
    if (String(values[i][0]) === String(value)) return i + 2;
  }
  return -1;
}

/** Sets a single cell identified by (row, headerName). */
function updateCell_(sheet, rowIndex, header, value) {
  var hi = getHeaderIndex_(sheet);
  var col = hi.index[header];
  if (col === undefined) throw new Error('Unknown column header: ' + header);
  sheet.getRange(rowIndex, col + 1).setValue(value);
}

/* ---------- dates ---------- */

var TZ_CACHE_ = null;

/** Spreadsheet time zone (what Sheets uses when it parses typed dates). Cached per run. */
function getTz_() {
  if (!TZ_CACHE_) {
    TZ_CACHE_ = getSpreadsheet_().getSpreadsheetTimeZone() || Session.getScriptTimeZone();
  }
  return TZ_CACHE_;
}

/** Today's date as yyyy-MM-dd in the spreadsheet time zone. */
function todayStr_() {
  return Utilities.formatDate(new Date(), getTz_(), 'yyyy-MM-dd');
}

function toDate_(v) {
  if (!v) return null;
  var d = (v instanceof Date) ? v : new Date(v);
  return isNaN(d.getTime()) ? null : d;
}

/** Date or raw cell value -> yyyy-MM-dd; unparseable values pass through as text. */
function fmtDate_(v) {
  if (!v) return '';
  var d = toDate_(v);
  return d ? Utilities.formatDate(d, getTz_(), 'yyyy-MM-dd') : String(v);
}

/** Date or raw cell value -> yyyy-MM-dd HH:mm (used for audit timestamps / CreatedAt). */
function fmtDateTime_(v) {
  if (!v) return '';
  var d = toDate_(v);
  return d ? Utilities.formatDate(d, getTz_(), 'yyyy-MM-dd HH:mm') : String(v);
}

/* ---------- IDs ---------- */

/**
 * Order ID: prefix + yyyyMMddHHmmss + 3 random digits.
 * Runs inside the LockService lock. If the orders sheet is passed, the generated
 * ID is checked against it and regenerated on a clash, so duplicates cannot occur.
 */
function generateOrderId_(prefix, ordersSheet) {
  var ts = Utilities.formatDate(new Date(), getTz_(), 'yyyyMMddHHmmss');
  for (var attempt = 0; attempt < 10; attempt++) {
    var rand = Math.floor(Math.random() * 900) + 100;
    var id = prefix + '-' + ts + '-' + rand;
    if (!ordersSheet || findRowIndexBy_(ordersSheet, 'OrderID', id) < 0) return id;
  }
  throw new Error('Could not generate a unique order ID.');
}

/** Line ID derived from its order, e.g. SO-20261206101500-123-01. Unique by construction. */
function generateOrderItemId_(orderId, lineNo) {
  return orderId + '-' + String(lineNo).padStart(2, '0');
}
