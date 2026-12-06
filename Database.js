/**
 * Mini ERP - Phase 1
 * Database.gs - Shared, header-driven data-access helpers.
 *
 * Everything here works off the header row of each sheet (getHeaderIndex_), so
 * column reordering or extra columns do not break reads/writes. No function in
 * this file hard-codes a column position.
 */

function getSheet_(name) {
  return getSpreadsheet_().getSheetByName(name);
}

/** Returns { headers:[...], index:{ headerName: zeroBasedCol } }. */
function getHeaderIndex_(sheet) {
  if (!sheet) return { headers: [], index: {} };
  var lastCol = sheet.getLastColumn();
  if (lastCol < 1) return { headers: [], index: {} };
  var values = sheet.getRange(1, 1, 1, lastCol).getValues()[0];
  var index = {};
  for (var i = 0; i < values.length; i++) {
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

/** Today's date as yyyy-MM-dd in the script timezone. */
function todayStr_() {
  return Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyy-MM-dd');
}

/** Formats a Date or raw cell value as yyyy-MM-dd HH:mm; passthrough for strings. */
function fmtDate_(v) {
  if (v instanceof Date) {
    return Utilities.formatDate(v, Session.getScriptTimeZone(), 'yyyy-MM-dd HH:mm');
  }
  return (v === null || v === undefined) ? '' : String(v);
}

/**
 * Order ID generator. Prefix + yyyyMMddHHmmss + 3 random digits.
 * Created inside a LockService lock, so same-second concurrency is serialised;
 * the random suffix makes collisions vanishingly unlikely. See README for the
 * residual (non-zero) collision note and the deterministic alternative.
 */
function generateOrderId_(prefix) {
  var ts = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyyMMddHHmmss');
  var rand = Math.floor(Math.random() * 900) + 100;
  return prefix + '-' + ts + '-' + rand;
}

function generateOrderItemId_(prefix) {
  var ts = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyyMMddHHmmssSSS');
  var rand = Math.floor(Math.random() * 900) + 100;
  return prefix + '-' + ts + '-' + rand;
}
