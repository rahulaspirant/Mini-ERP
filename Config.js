/**
 * Mini ERP - Phase 1
 * Config.gs - Configuration, schema definition, entry point and idempotent schema setup.
 *
 * Design notes:
 *  - All sheet names and header schemas live in one place (SCHEMA) so the rest of
 *    the code is header-driven, not column-position driven.
 *  - setupSchema() is idempotent: it only ADDS missing sheets/headers. It never
 *    deletes a sheet, never clears data, and never overwrites an existing non-empty
 *    header cell. This is safe to run against a spreadsheet that already has data.
 */

var CONFIG = {
  // Leave '' to use the spreadsheet this script is bound to (container-bound project).
  // For a STANDALONE project, paste the target Spreadsheet ID here.
  SPREADSHEET_ID: '',
  // How long to wait for a write lock during order creation / status change.
  LOCK_TIMEOUT_MS: 30000
};


function doGet() {
  return HtmlService.createHtmlOutputFromFile('Index')
    .setTitle('Mini ERP - Phase 1');
}

var SHEETS = {
  CUSTOMERS: 'Customers',
  SUPPLIERS: 'Suppliers',
  ITEMS: 'Items',
  SALES_ORDERS: 'SalesOrders',
  SALES_ORDER_ITEMS: 'SalesOrderItems',
  PURCHASE_ORDERS: 'PurchaseOrders',
  PURCHASE_ORDER_ITEMS: 'PurchaseOrderItems',
  AUDIT_LOG: 'AuditLog'
};

var STATUS = {
  OPEN: 'Open',
  APPROVED: 'Approved',
  COMPLETED: 'Completed',
  CANCELLED: 'Cancelled'
};

var MODULE = {
  SALES: 'Sales',
  PURCHASE: 'Purchase'
};

// Canonical header schema. Adapting to a real existing project means reconciling
// these names against the live headers (see setupSchema "fill empty only" rule).
var SCHEMA = {
  Customers: ['CustomerID', 'CustomerName', 'Phone', 'Email', 'Active'],
  Suppliers: ['SupplierID', 'SupplierName', 'Phone', 'Email', 'Active'],
  Items: ['ItemID', 'ItemName', 'Unit', 'DefaultRate', 'Active'],
  SalesOrders: ['OrderID', 'RequestID', 'OrderDate', 'CustomerID', 'OrderTotal', 'Status', 'CreatedAt'],
  SalesOrderItems: ['OrderItemID', 'OrderID', 'ItemID', 'Quantity', 'Rate', 'LineAmount', 'CreatedAt'],
  PurchaseOrders: ['OrderID', 'RequestID', 'OrderDate', 'SupplierID', 'OrderTotal', 'Status', 'CreatedAt'],
  PurchaseOrderItems: ['OrderItemID', 'OrderID', 'ItemID', 'Quantity', 'Rate', 'LineAmount', 'CreatedAt'],
  AuditLog: ['Timestamp', 'User', 'Module', 'Action', 'RecordID', 'Details']
};

/** Spreadsheet menu entry point. */
function onOpen() {
  SpreadsheetApp.getUi()
    .createMenu('Mini ERP')
    .addItem('Open Mini ERP', 'showApp')
    .addItem('Initialize / Repair Schema', 'setupSchema')
    .addToUi();
}

/** Shows the single-page frontend. Modeless so the user can still see the sheet. */
function showApp() {
  var html = HtmlService.createHtmlOutputFromFile('Index')
    .setTitle('Mini ERP - Phase 1');
  SpreadsheetApp.getUi().showModelessDialog(html, 'Mini ERP - Phase 1');
}

/** Resolves the configured spreadsheet (by ID if set, else the bound one). */
function getSpreadsheet_() {
  var id = (CONFIG.SPREADSHEET_ID || '').trim();
  return id ? SpreadsheetApp.openById(id) : SpreadsheetApp.getActiveSpreadsheet();
}

/**
 * Idempotent schema initializer.
 *  - Creates any missing sheet with the canonical headers (bold, frozen row 1).
 *  - For existing sheets, only FILLS header cells that are currently empty.
 *    It never overwrites an existing header that differs from SCHEMA, so a real
 *    project with customised headers is not silently renamed.
 * Returns a summary string.
 */
function setupSchema() {
  var ss = getSpreadsheet_();
  var existing = {};
  ss.getSheets().forEach(function (s) { existing[s.getName()] = s; });

  var created = [];
  var patched = [];

  Object.keys(SCHEMA).forEach(function (name) {
    var headers = SCHEMA[name];
    var sheet = existing[name];
    if (!sheet) {
      sheet = ss.insertSheet(name);
      sheet.getRange(1, 1, 1, headers.length).setValues([headers]).setFontWeight('bold');
      sheet.setFrozenRows(1);
      created.push(name);
      return;
    }
    var width = Math.max(headers.length, sheet.getLastColumn() || headers.length);
    if (width < headers.length) width = headers.length;
    var headerRange = sheet.getRange(1, 1, 1, width);
    var current = headerRange.getValues()[0];
    var changed = false;
    for (var i = 0; i < headers.length; i++) {
      if (current[i] !== headers[i] && !current[i]) {
        current[i] = headers[i];
        changed = true;
      }
    }
    if (changed) {
      headerRange.setValues([current]).setFontWeight('bold');
      patched.push(name);
    }
    if (sheet.getFrozenRows() === 0) sheet.setFrozenRows(1);
  });

  return 'Schema ready. Created: [' + (created.join(', ') || 'none') +
    '] Header-patched: [' + (patched.join(', ') || 'none') + ']';
}



/**
 * READ-ONLY diagnostic.
 * Compares actual sheet headers with the expected SCHEMA.
 * Does not modify spreadsheet data or headers.
 */
function diagnoseSchema() {
  var ss = getSpreadsheet_();

  var report = {
    spreadsheetName: ss.getName(),
    spreadsheetId: ss.getId(),
    sheets: []
  };

  ss.getSheets().forEach(function (sheet) {
    var lastRow = sheet.getLastRow();
    var lastCol = sheet.getLastColumn();

    var headers = lastCol > 0
      ? sheet.getRange(1, 1, 1, lastCol).getDisplayValues()[0]
      : [];

    var expectedHeaders = SCHEMA[sheet.getName()] || [];

    var missingHeaders = expectedHeaders.filter(function (header) {
      return headers.indexOf(header) === -1;
    });

    var extraHeaders = headers.filter(function (header) {
      return header !== '' && expectedHeaders.indexOf(header) === -1;
    });

    var duplicateHeaders = headers.filter(function (header, index) {
      return header !== '' && headers.indexOf(header) !== index;
    });

    report.sheets.push({
      sheetName: sheet.getName(),
      dataRows: Math.max(0, lastRow - 1),
      actualHeaders: headers,
      expectedHeaders: expectedHeaders,
      missingExpectedHeaders: missingHeaders,
      extraHeaders: extraHeaders,
      duplicateHeaders: duplicateHeaders,
      matchesExpectedSchema:
        expectedHeaders.length > 0 &&
        missingHeaders.length === 0 &&
        duplicateHeaders.length === 0
    });
  });

  var output = JSON.stringify(report, null, 2);
  Logger.log(output);

  return output;
}
