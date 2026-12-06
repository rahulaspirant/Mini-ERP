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
    .setTitle('Mini ERP - Phase 1')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1');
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
  var menu = SpreadsheetApp.getUi()
    .createMenu('Mini ERP')
    .addItem('Open Mini ERP', 'showApp')
    .addItem('Initialize / Repair Schema', 'setupSchema');
  addDebugMenu_(menu);   // Debug.js
  menu.addToUi();
}

/** Shows the single-page frontend. Modeless so the user can still see the sheet. */
function showApp() {
  var html = HtmlService.createHtmlOutputFromFile('Index')
    .setTitle('Mini ERP - Phase 1');
  html.setWidth(1100).setHeight(720);
  SpreadsheetApp.getUi().showModelessDialog(html, 'Mini ERP - Phase 1');
}

/** Resolves the configured spreadsheet (by ID if set, else the bound one). */
function getSpreadsheet_() {
  var id = (CONFIG.SPREADSHEET_ID || '').trim();
  return id ? SpreadsheetApp.openById(id) : SpreadsheetApp.getActiveSpreadsheet();
}

/**
 * Idempotent schema setup. For each sheet declared in SHEETS:
 *   - creates the sheet if missing (new sheets get bold, frozen header row)
 *   - fills header cells ONLY where they are empty; never overwrites a non-empty cell
 *   - verifies the final headers against SCHEMA and reports mismatches
 * Never deletes sheets or data.
 * Returns { ok, created:[sheetNames], warnings:[...] }.
 */
function setupSchema() {
  var ss = getSpreadsheet_();
  var warnings = [];
  var created = [];

  Object.keys(SHEETS).forEach(function (key) {
    var sheetName = SHEETS[key];            // e.g. 'SalesOrders'
    var expected = SCHEMA[sheetName];       // SCHEMA is keyed by sheet NAME
    if (!expected || !expected.length) return;

    var sheet = ss.getSheetByName(sheetName);
    var isNew = false;
    if (!sheet) {
      sheet = ss.insertSheet(sheetName);
      isNew = true;
      created.push(sheetName);
      Logger.log('Created sheet: ' + sheetName);
    }

    var width = Math.max(sheet.getLastColumn(), expected.length);
    var headerRange = sheet.getRange(1, 1, 1, width);
    var current = headerRange.getValues()[0];

    var patched = false;
    for (var i = 0; i < expected.length; i++) {
      var cell = current[i];
      var existing = (cell === null || cell === undefined) ? '' : String(cell).trim();
      if (!existing) {
        current[i] = expected[i];
        patched = true;
      }
    }
    if (patched) {
      headerRange.setValues([current]);
      Logger.log('Patched missing headers on: ' + sheetName);
    }
    if (isNew) {
      sheet.getRange(1, 1, 1, expected.length).setFontWeight('bold');
      sheet.setFrozenRows(1);
    }

    for (var j = 0; j < expected.length; j++) {
      var actual = String(current[j] || '').trim();
      if (actual && actual !== expected[j]) {
        warnings.push({ sheet: sheetName, column: j + 1, expected: expected[j], actual: actual });
      }
    }
  });

  if (warnings.length) {
    Logger.log('SCHEMA MISMATCH WARNINGS:');
    warnings.forEach(function (w) {
      Logger.log('  ' + w.sheet + ' col ' + w.column + ': expected "' + w.expected + '", found "' + w.actual + '"');
    });
  } else {
    Logger.log('Schema verification: all headers match expected.');
  }

  // Visible feedback when run from the spreadsheet menu (harmless if unavailable).
  try {
    ss.toast(created.length + ' sheet(s) created, ' + warnings.length + ' header warning(s). See Logs.', 'Mini ERP', 6);
  } catch (e) { /* ignore */ }

  return { ok: true, created: created, warnings: warnings };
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