/**
 * Mini ERP - Phase 1
 * Debug.gs - Monitoring, tracing, health checks and smoke tests.
 *
 * MENTAL MODEL (read this first)
 * ------------------------------
 *  1. GATEWAY   Every browser call goes through ONE function, api(fnName, args).
 *               It looks the function up in a whitelist (API_ALLOWED), runs it,
 *               times it, catches any crash and gives it a TRACE ID.
 *  2. DEBUGLOG  What the gateway records goes to a sheet called "DebugLog".
 *               Level is switchable from the menu: OFF / ERRORS / ALL.
 *  3. HEALTH    "Run health check" scans your data sheets for broken data
 *               (orphan lines, wrong totals, duplicate IDs, missing headers...).
 *  4. TESTS     "Run smoke tests" checks the pure logic (validation, totals,
 *               status rules) without touching any sheet. Run after every change.
 *  5. INSPECT   "Inspect order" shows one order across all sheets at once.
 *
 * ADDING A NEW MODULE LATER
 * -------------------------
 *  - Add its public function names to API_ALLOWED.
 *  - Add one checkOrderModule_(...) line in runHealthCheck_ (if it is order-like).
 *  - Add a test or two in runSmokeTests_.
 *
 * Debug code never takes the script lock and never throws into business code:
 * if logging itself fails, the failure is swallowed (and written to Logger).
 */

var GLOBAL_ = (typeof globalThis !== 'undefined') ? globalThis : this;

var DEBUG_SHEET_NAME = 'DebugLog';
var DEBUG_HEADERS = ['Timestamp', 'TraceID', 'Level', 'Function', 'DurationMs', 'User',
                     'Input', 'Output', 'Steps', 'Stack'];
var DEBUG_MAX_ROWS = 2000;     // oldest rows are trimmed beyond this
var DEBUG_SLOW_MS = 5000;      // calls slower than this are flagged SLOW
var DEBUG_CELL_MAX = 1500;     // text stored per cell is cut to this length
var DEBUG_MAX_STEPS = 50;

/** Functions the browser may call through api(). Add new module functions here. */
var API_ALLOWED = [
  'getActiveCustomers', 'getActiveSuppliers', 'getActiveItems',
  'createSalesOrder', 'getSalesOrders', 'getSalesOrder',
  'updateSalesOrderStatus', 'cancelSalesOrder',
  'createPurchaseOrder', 'getPurchaseOrders', 'getPurchaseOrder',
  'updatePurchaseOrderStatus', 'cancelPurchaseOrder'
];

var DEBUG_CTX_ = null;   // context of the call currently running

/* =====================================================================
 * 1. GATEWAY
 * ===================================================================== */

/**
 * Single entry point for the browser: google.script.run.api(fnName, args).
 * (Public on purpose - names ending in "_" cannot be called from the browser.)
 * On a crash it logs the full stack and throws a SHORT message ending in
 * "[trace xxxxxxxx]" so the user can quote the trace ID back to you.
 */
function api(fnName, args) {
  var fn = (API_ALLOWED.indexOf(fnName) !== -1) ? GLOBAL_[fnName] : null;
  if (typeof fn !== 'function') {
    throw new Error('Unknown API function: ' + fnName);
  }
  var ctx = dbgStart_(fnName, args);
  try {
    var result = (args === undefined) ? fn() : fn(args);
    var bad = findUnsafeValue_(result, 'result', 0);
    if (bad) {
      throw new Error(fnName + ' returned a value the browser cannot receive (' + bad +
        '). Convert Dates to text before returning.');
    }
    dbgFinish_(ctx, result, null);
    return result;
  } catch (e) {
    dbgFinish_(ctx, null, e);
    throw new Error((e && e.message ? e.message : String(e)) + ' [trace ' + ctx.traceId + ']');
  }
}

/**
 * Optional: call inside any function to leave breadcrumbs for the current trace.
 *   dbgStep_('after validation', { valid: v.valid });
 * Steps appear in the DebugLog "Steps" column when the call is logged.
 * Does nothing when no gateway call is running (e.g. when run from the editor).
 */
function dbgStep_(label, data) {
  if (!DEBUG_CTX_ || DEBUG_CTX_.steps.length >= DEBUG_MAX_STEPS) return;
  DEBUG_CTX_.steps.push({
    ms: Date.now() - DEBUG_CTX_.start,
    step: label,
    data: (data === undefined) ? undefined : dbgStr_(data, 200)
  });
}

/** Finds Dates / functions that google.script.run cannot return. Returns a path or ''. */
function findUnsafeValue_(v, path, depth) {
  if (v === null || v === undefined || depth > 8) return '';
  if (v instanceof Date) return path + ' is a Date';
  if (typeof v === 'function') return path + ' is a function';
  if (Array.isArray(v)) {
    for (var i = 0; i < v.length; i++) {
      var r = findUnsafeValue_(v[i], path + '[' + i + ']', depth + 1);
      if (r) return r;
    }
    return '';
  }
  if (typeof v === 'object') {
    var keys = Object.keys(v);
    for (var k = 0; k < keys.length; k++) {
      var r2 = findUnsafeValue_(v[keys[k]], path + '.' + keys[k], depth + 1);
      if (r2) return r2;
    }
  }
  return '';
}

/* =====================================================================
 * 2. DEBUG LOG
 * ===================================================================== */

function dbgLevel_() {
  try {
    return PropertiesService.getScriptProperties().getProperty('DEBUG_LEVEL') || 'ERRORS';
  } catch (e) { return 'ERRORS'; }
}

function dbgStart_(fnName, args) {
  var ctx = {
    traceId: Utilities.getUuid().slice(0, 8),
    fn: fnName,
    start: Date.now(),
    input: args,
    steps: []
  };
  DEBUG_CTX_ = ctx;
  return ctx;
}

function dbgFinish_(ctx, result, err) {
  var ms = Date.now() - ctx.start;
  var level = err ? 'ERROR'
    : (result && typeof result === 'object' && result.ok === false) ? 'WARN'
    : (ms > DEBUG_SLOW_MS ? 'SLOW' : 'INFO');
  DEBUG_CTX_ = null;

  try {
    Logger.log('[' + ctx.traceId + '] ' + level + ' ' + ctx.fn + ' ' + ms + 'ms' +
               (err ? ' :: ' + err : ''));
  } catch (e) { /* ignore */ }

  var mode = dbgLevel_();
  var write = (mode === 'ALL') || (mode === 'ERRORS' && level !== 'INFO');
  if (!write) return;

  dbgWriteRow_([
    new Date(),
    ctx.traceId,
    level,
    ctx.fn,
    ms,
    dbgUser_(),
    dbgStr_(ctx.input),
    err ? ('ERROR: ' + (err.message || err)) : dbgStr_(result),
    ctx.steps.length ? dbgStr_(ctx.steps) : '',
    err && err.stack ? dbgStr_(err.stack) : ''
  ]);
}

function dbgUser_() {
  try {
    return (Session.getActiveUser() && Session.getActiveUser().getEmail()) ||
           (Session.getEffectiveUser() && Session.getEffectiveUser().getEmail()) || 'unknown';
  } catch (e) { return 'unknown'; }
}

/** Safe, shortened text for a log cell. Arrays are summarised, not dumped. */
function dbgStr_(v, max) {
  max = max || DEBUG_CELL_MAX;
  var s;
  try {
    if (v === undefined || v === null) s = '';
    else if (typeof v === 'string') s = v;
    else if (Array.isArray(v) && v.length > 5 && typeof v[0] !== 'object') s = 'Array(' + v.length + ')';
    else s = JSON.stringify(v);
  } catch (e) { s = String(v); }
  if (s === undefined) s = '';
  return s.length > max ? s.slice(0, max) + '...[+' + (s.length - max) + ' chars]' : s;
}

/** Appends a row to DebugLog (creating it on demand) and trims old rows. Never throws. */
function dbgWriteRow_(row) {
  try {
    var ss = getSpreadsheet_();
    var sh = ss.getSheetByName(DEBUG_SHEET_NAME);
    if (!sh) {
      sh = ss.insertSheet(DEBUG_SHEET_NAME);
      sh.getRange(1, 1, 1, DEBUG_HEADERS.length).setValues([DEBUG_HEADERS]).setFontWeight('bold');
      sh.setFrozenRows(1);
    }
    sh.appendRow(row);
    var last = sh.getLastRow();
    if (last > DEBUG_MAX_ROWS + 200) sh.deleteRows(2, last - DEBUG_MAX_ROWS - 1);
  } catch (e) {
    try { Logger.log('DebugLog write failed: ' + e); } catch (ignore) { /* ignore */ }
  }
}

/** Convenience for health-check / tool rows. */
function dbgToolRow_(level, fnName, output) {
  dbgWriteRow_([new Date(), '', level, fnName, '', dbgUser_(), '', dbgStr_(output, 5000), '', '']);
}

/* =====================================================================
 * 3. HEALTH CHECK (read-only scan of your data)
 * ===================================================================== */

/** Returns { issues:[{severity,area,message}], errors:n, warnings:n }. Writes nothing. */
function runHealthCheck_() {
  var issues = [];
  function add(sev, area, msg) { issues.push({ severity: sev, area: area, message: msg }); }
  function load(sheetName, area) {
    try { return readAll_(getSheet_(sheetName)); }
    catch (e) { add('ERROR', area, String(e.message || e)); return null; }
  }
  function str(v) { return (v === undefined || v === null) ? '' : String(v).trim(); }

  // --- A. schema: sheets + headers --------------------------------------
  Object.keys(SHEETS).forEach(function (key) {
    var name = SHEETS[key];
    var expected = SCHEMA[name] || [];
    var sh = getSpreadsheet_().getSheetByName(name);
    if (!sh) { add('ERROR', 'Schema', 'Sheet missing: ' + name); return; }
    var hi = getHeaderIndex_(sh);
    expected.forEach(function (h) {
      if (hi.index[h] === undefined) add('ERROR', 'Schema', name + ': missing header "' + h + '"');
    });
    var seen = {};
    hi.headers.forEach(function (h) {
      if (h === '' || h === null || h === undefined) return;
      if (seen[h]) add('ERROR', 'Schema', name + ': duplicate header "' + h + '"');
      seen[h] = true;
    });
  });

  // --- B. API whitelist --------------------------------------------------
  API_ALLOWED.forEach(function (n) {
    if (typeof GLOBAL_[n] !== 'function') add('ERROR', 'API', 'API_ALLOWED lists "' + n + '" but no such function exists.');
  });

  // --- C. masters --------------------------------------------------------
  function checkMaster(sheetName, idKey) {
    var rows = load(sheetName, 'Masters');
    var ids = {};
    if (!rows) return ids;
    rows.forEach(function (r, i) {
      var id = str(r[idKey]);
      if (!id) { add('WARN', 'Masters', sheetName + ' row ' + (i + 2) + ': empty ' + idKey); return; }
      if (ids[id]) add('ERROR', 'Masters', sheetName + ': duplicate ' + idKey + ' "' + id + '"');
      ids[id] = true;
      if (str(r.Active) === '') add('WARN', 'Masters', sheetName + ' ' + id + ': blank Active (treated as inactive)');
    });
    return ids;
  }
  var customerIds = checkMaster(SHEETS.CUSTOMERS, 'CustomerID');
  var supplierIds = checkMaster(SHEETS.SUPPLIERS, 'SupplierID');
  var itemIds = checkMaster(SHEETS.ITEMS, 'ItemID');

  // --- D. order modules (header + lines + audit) ------------------------
  var audit = load(SHEETS.AUDIT_LOG, 'Audit') || [];

  function checkOrderModule_(label, ordersName, itemsName, partyKey, partyIds, moduleName) {
    var orders = load(ordersName, label);
    var lines = load(itemsName, label);
    if (!orders || !lines) return;

    var byId = {}, reqSeen = {};
    orders.forEach(function (o, i) {
      var id = str(o.OrderID);
      if (!id) { add('ERROR', label, ordersName + ' row ' + (i + 2) + ': empty OrderID'); return; }
      if (byId[id]) add('ERROR', label, 'Duplicate OrderID ' + id);
      byId[id] = { order: o, lineSum: 0, lineCount: 0 };

      var rq = str(o.RequestID);
      if (!rq) add('WARN', label, id + ': blank RequestID');
      else {
        if (reqSeen[rq]) add('ERROR', label, id + ': RequestID already used by another order (idempotency broken)');
        reqSeen[rq] = true;
      }
      if (!STATUS_GRAPH.hasOwnProperty(str(o.Status))) add('ERROR', label, id + ': unknown Status "' + o.Status + '"');
      if (!partyIds[str(o[partyKey])]) add('ERROR', label, id + ': ' + partyKey + ' "' + o[partyKey] + '" not found in master');
    });

    var lineSeen = {};
    lines.forEach(function (l, i) {
      var row = i + 2, lid = str(l.OrderItemID), oid = str(l.OrderID);
      if (lid) {
        if (lineSeen[lid]) add('ERROR', label, itemsName + ': duplicate OrderItemID ' + lid);
        lineSeen[lid] = true;
      }
      var parent = byId[oid];
      if (!parent) { add('ERROR', label, itemsName + ' row ' + row + ': orphan line - OrderID "' + oid + '" has no header'); return; }
      if (!itemIds[str(l.ItemID)]) add('ERROR', label, itemsName + ' row ' + row + ': ItemID "' + l.ItemID + '" not in Items');
      var calc = round2_(Number(l.Quantity) * Number(l.Rate));
      if (!(Math.abs(calc - Number(l.LineAmount)) <= 0.01)) {
        add('ERROR', label, itemsName + ' row ' + row + ': LineAmount ' + l.LineAmount + ' != Quantity x Rate (' + calc + ')');
      }
      parent.lineSum += Number(l.LineAmount) || 0;
      parent.lineCount++;
    });

    var createdIds = {}, failedCount = 0;
    audit.forEach(function (a) {
      if (str(a.Module) !== moduleName) return;
      if (str(a.Action) === 'CREATE') createdIds[str(a.RecordID)] = true;
      if (str(a.Action) === 'CREATE_FAILED') failedCount++;
    });

    Object.keys(byId).forEach(function (id) {
      var p = byId[id];
      if (p.lineCount === 0) add('ERROR', label, id + ': header has NO item lines (orphan header)');
      else if (!(Math.abs(round2_(p.lineSum) - Number(p.order.OrderTotal)) <= 0.01)) {
        add('ERROR', label, id + ': OrderTotal ' + p.order.OrderTotal + ' != sum of lines ' + round2_(p.lineSum));
      }
      if (!createdIds[id]) add('WARN', label, id + ': no CREATE row in AuditLog');
    });
    if (failedCount) add('WARN', label, failedCount + ' CREATE_FAILED row(s) in AuditLog (check DebugLog / AuditLog details)');
  }

  checkOrderModule_('Sales', SHEETS.SALES_ORDERS, SHEETS.SALES_ORDER_ITEMS, 'CustomerID', customerIds, MODULE.SALES);
  checkOrderModule_('Purchase', SHEETS.PURCHASE_ORDERS, SHEETS.PURCHASE_ORDER_ITEMS, 'SupplierID', supplierIds, MODULE.PURCHASE);

  var errors = issues.filter(function (x) { return x.severity === 'ERROR'; }).length;
  return { issues: issues, errors: errors, warnings: issues.length - errors };
}

/* =====================================================================
 * 4. SMOKE TESTS (pure logic only - no sheet access)
 * ===================================================================== */

/** Returns { passed, failed, failures:[string] }. Safe to run any time. */
function runSmokeTests_() {
  var passed = 0, failures = [];
  function test(name, fn) {
    try {
      var ok = fn();
      if (ok === true) passed++; else failures.push(name + ' -> returned ' + ok);
    } catch (e) { failures.push(name + ' -> threw ' + e); }
  }

  var parties = buildMasterIndex_([
    { CustomerID: 'C1', Active: true }, { CustomerID: 'C2', Active: false }], 'CustomerID');
  var items = buildMasterIndex_([
    { ItemID: 'I1', Active: 'TRUE' }, { ItemID: 'I2', Active: 'yes' }, { ItemID: 'I3', Active: false }], 'ItemID');

  function payload(over) {
    var p = { requestId: 'R1', partyId: 'C1', orderDate: '2026-12-06',
              items: [{ itemId: 'I1', quantity: 2, rate: 10.5 }] };
    Object.keys(over || {}).forEach(function (k) { p[k] = over[k]; });
    return p;
  }
  function check(p) { return validateOrderPayload_(p, parties, items); }

  // validation
  test('valid payload passes', function () { var r = check(payload()); return r.valid && r.cleaned.orderTotal === 21; });
  test('client total is ignored', function () { return check(payload({ orderTotal: 999 })).cleaned.orderTotal === 21; });
  test('empty date allowed', function () { return check(payload({ orderDate: '' })).valid === true; });
  test('bad date rejected', function () { return check(payload({ orderDate: 'not-a-date' })).valid === false; });
  test('null payload rejected', function () { return check(null).valid === false; });
  test('missing requestId rejected', function () { return check(payload({ requestId: '' })).valid === false; });
  test('missing party rejected', function () { return check(payload({ partyId: '' })).valid === false; });
  test('unknown party rejected', function () { return check(payload({ partyId: 'ZZ' })).valid === false; });
  test('inactive party rejected', function () { return check(payload({ partyId: 'C2' })).valid === false; });
  test('empty items rejected', function () { return check(payload({ items: [] })).valid === false; });
  test('items as string does not throw', function () { return check(payload({ items: 'abc' })).valid === false; });
  test('duplicate item rejected', function () {
    return check(payload({ items: [{ itemId: 'I1', quantity: 1, rate: 1 }, { itemId: 'I1', quantity: 1, rate: 1 }] })).valid === false;
  });
  test('unknown item rejected', function () { return check(payload({ items: [{ itemId: 'XX', quantity: 1, rate: 1 }] })).valid === false; });
  test('inactive item rejected', function () { return check(payload({ items: [{ itemId: 'I3', quantity: 1, rate: 1 }] })).valid === false; });
  test('zero quantity rejected', function () { return check(payload({ items: [{ itemId: 'I1', quantity: 0, rate: 1 }] })).valid === false; });
  test('negative rate rejected', function () { return check(payload({ items: [{ itemId: 'I1', quantity: 1, rate: -1 }] })).valid === false; });
  test('zero rate allowed', function () { return check(payload({ items: [{ itemId: 'I1', quantity: 1, rate: 0 }] })).valid === true; });
  test('customerId alias works', function () { return check({ requestId: 'R', customerId: 'C1', items: [{ itemId: 'I1', quantity: 1, rate: 1 }] }).valid === true; });

  // totals
  test('round2_ float safety', function () { return round2_(0.1 + 0.2) === 0.3; });
  test('totals add up', function () {
    return computeTotals_([{ itemId: 'a', quantity: 3, rate: 0.1 }, { itemId: 'b', quantity: 1, rate: 0.2 }]).orderTotal === 0.5;
  });

  // masters + helpers
  test('toBooleanActive_', function () {
    return toBooleanActive_(true) && toBooleanActive_('TRUE') && toBooleanActive_(' yes ') && toBooleanActive_(1) &&
           !toBooleanActive_('') && !toBooleanActive_(false) && !toBooleanActive_(null) && !toBooleanActive_('no');
  });
  test('buildMasterIndex_ skips blank ids', function () {
    var idx = buildMasterIndex_([{ ID: 'a' }, { ID: '' }, { ID: 5 }], 'ID');
    return !!idx.a && !!idx['5'] && Object.keys(idx).length === 2;
  });
  test('recordToRow_ follows header order', function () {
    var r = recordToRow_({ b: 2, a: 1 }, ['a', 'b', 'c']);
    return r.length === 3 && r[0] === 1 && r[1] === 2 && r[2] === '';
  });
  test('generateOrderItemId_ format', function () { return generateOrderItemId_('SO-1-123', 3) === 'SO-1-123-03'; });

  // status graph
  var allowed = [['Open', 'Approved'], ['Open', 'Cancelled'], ['Approved', 'Completed'], ['Approved', 'Cancelled']];
  var denied = [['Open', 'Completed'], ['Open', 'Open'], ['Approved', 'Open'], ['Completed', 'Cancelled'],
                ['Cancelled', 'Open'], ['Cancelled', 'Approved'], ['Bogus', 'Open'], ['Open', undefined]];
  allowed.forEach(function (t) { test('allow ' + t.join('->'), function () { return isAllowedTransition_(t[0], t[1]) === true; }); });
  denied.forEach(function (t) { test('deny ' + t.join('->'), function () { return isAllowedTransition_(t[0], t[1]) === false; }); });
  test('every STATUS value is in STATUS_GRAPH', function () {
    return Object.keys(STATUS).every(function (k) { return STATUS_GRAPH.hasOwnProperty(STATUS[k]); });
  });
  test('every SHEETS entry has a SCHEMA', function () {
    return Object.keys(SHEETS).every(function (k) { return Array.isArray(SCHEMA[SHEETS[k]]); });
  });
  test('findUnsafeValue_ catches Date', function () {
    return findUnsafeValue_({ a: [{ d: new Date() }] }, 'r', 0).indexOf('Date') !== -1 && findUnsafeValue_({ a: 1 }, 'r', 0) === '';
  });

  return { passed: passed, failed: failures.length, failures: failures };
}

/* =====================================================================
 * 5. INSPECT ONE ORDER (read-only)
 * ===================================================================== */

/** Gathers header + lines + audit rows for an order id across modules. Dates as text. */
function inspectOrder_(orderId) {
  var id = String(orderId || '').trim();
  if (!id) return { ok: false, error: 'No order id given.' };
  var modules = [
    { name: MODULE.SALES, orders: SHEETS.SALES_ORDERS, lines: SHEETS.SALES_ORDER_ITEMS },
    { name: MODULE.PURCHASE, orders: SHEETS.PURCHASE_ORDERS, lines: SHEETS.PURCHASE_ORDER_ITEMS }
  ];
  function plain(rec) {
    var o = {};
    Object.keys(rec).forEach(function (k) { o[k] = (rec[k] instanceof Date) ? fmtDateTime_(rec[k]) : rec[k]; });
    return o;
  }
  for (var i = 0; i < modules.length; i++) {
    var m = modules[i];
    var header = findRecordBy_(getSheet_(m.orders), 'OrderID', id);
    if (!header) continue;
    var lines = readAll_(getSheet_(m.lines)).filter(function (l) { return String(l.OrderID) === id; }).map(plain);
    var audit = readAll_(getSheet_(SHEETS.AUDIT_LOG)).filter(function (a) { return String(a.RecordID) === id; }).map(plain);
    var sum = lines.reduce(function (t, l) { return t + (Number(l.LineAmount) || 0); }, 0);
    return {
      ok: true, module: m.name, header: plain(header), lines: lines, audit: audit,
      checks: { lineCount: lines.length, sumOfLines: round2_(sum), headerTotal: header.OrderTotal,
                totalMatches: Math.abs(round2_(sum) - Number(header.OrderTotal)) <= 0.01 }
    };
  }
  return { ok: false, error: 'Order not found in any module: ' + id };
}

/* =====================================================================
 * 6. MENU (spreadsheet only) - handlers must be public for menus
 * ===================================================================== */

/** Called from onOpen (Config.js). Adds a "Debug" submenu to the Mini ERP menu. */
function addDebugMenu_(menu) {
  var ui = SpreadsheetApp.getUi();
  return menu.addSeparator().addSubMenu(
    ui.createMenu('Debug')
      .addItem('Run health check', 'debugRunHealthCheck')
      .addItem('Run smoke tests', 'debugRunTests')
      .addItem('Inspect order...', 'debugInspectOrder')
      .addItem('Show recent errors', 'debugShowRecentIssues')
      .addSeparator()
      .addItem('Logging: OFF', 'debugLevelOff')
      .addItem('Logging: ERRORS only (default)', 'debugLevelErrors')
      .addItem('Logging: ALL calls', 'debugLevelAll')
      .addSeparator()
      .addItem('Open DebugLog sheet', 'debugOpenLog')
      .addItem('Clear DebugLog', 'debugClearLog'));
}

/** Debug tools must not be callable from the web app, only from the spreadsheet. */
function requireMenuContext_() {
  try { SpreadsheetApp.getUi(); }
  catch (e) { throw new Error('Debug tools can only be run from the spreadsheet menu or editor.'); }
}

function debugAlert_(title, text) {
  var ui = SpreadsheetApp.getUi();
  ui.alert(title, text.length > 1800 ? text.slice(0, 1800) + '\n...(truncated; see DebugLog / Logs)' : text, ui.ButtonSet.OK);
}

function debugRunHealthCheck() {
  requireMenuContext_();
  var r = runHealthCheck_();
  r.issues.slice(0, 150).forEach(function (x) { dbgToolRow_(x.severity, 'healthCheck:' + x.area, x.message); });
  dbgToolRow_(r.errors ? 'ERROR' : 'INFO', 'healthCheck', r.errors + ' error(s), ' + r.warnings + ' warning(s)');
  r.issues.forEach(function (x) { Logger.log(x.severity + ' [' + x.area + '] ' + x.message); });
  var head = r.errors + ' error(s), ' + r.warnings + ' warning(s).';
  var body = r.issues.length
    ? r.issues.slice(0, 15).map(function (x) { return x.severity + ' [' + x.area + '] ' + x.message; }).join('\n')
    : 'All checks passed.';
  debugAlert_('Health check', head + '\n\n' + body + (r.issues.length > 15 ? '\n\nFull list is in the DebugLog sheet.' : ''));
}

function debugRunTests() {
  requireMenuContext_();
  var r = runSmokeTests_();
  dbgToolRow_(r.failed ? 'ERROR' : 'INFO', 'smokeTests', r.passed + ' passed, ' + r.failed + ' failed' +
              (r.failed ? ': ' + r.failures.join(' | ') : ''));
  debugAlert_('Smoke tests', r.passed + ' passed, ' + r.failed + ' failed.' +
              (r.failed ? '\n\n' + r.failures.join('\n') : ''));
}

function debugInspectOrder() {
  requireMenuContext_();
  var ui = SpreadsheetApp.getUi();
  var resp = ui.prompt('Inspect order', 'Enter an OrderID (e.g. SO-20261206101500-123):', ui.ButtonSet.OK_CANCEL);
  if (resp.getSelectedButton() !== ui.Button.OK) return;
  var r = inspectOrder_(resp.getResponseText());
  var json = JSON.stringify(r, null, 2);
  Logger.log(json);
  dbgToolRow_(r.ok ? 'INFO' : 'WARN', 'inspectOrder', dbgStr_(r, 20000));
  debugAlert_('Order ' + resp.getResponseText().trim(), r.ok
    ? 'Module: ' + r.module + '\nStatus: ' + r.header.Status + '\nLines: ' + r.checks.lineCount +
      '\nHeader total: ' + r.checks.headerTotal + '\nSum of lines: ' + r.checks.sumOfLines +
      '\nTotals match: ' + r.checks.totalMatches + '\nAudit rows: ' + r.audit.length +
      '\n\nFull detail written to DebugLog.'
    : r.error);
}

function debugShowRecentIssues() {
  requireMenuContext_();
  var sh = getSpreadsheet_().getSheetByName(DEBUG_SHEET_NAME);
  if (!sh || sh.getLastRow() < 2) { debugAlert_('Recent errors', 'DebugLog is empty.'); return; }
  var rows = sh.getRange(2, 1, sh.getLastRow() - 1, DEBUG_HEADERS.length).getValues();
  var hits = rows.filter(function (r) { return r[2] === 'ERROR' || r[2] === 'WARN' || r[2] === 'SLOW'; }).slice(-10).reverse();
  if (!hits.length) { debugAlert_('Recent errors', 'No ERROR / WARN / SLOW rows found.'); return; }
  debugAlert_('Last ' + hits.length + ' issue(s)', hits.map(function (r) {
    return fmtDateTime_(r[0]) + ' | ' + r[2] + ' | ' + r[3] + (r[1] ? ' | trace ' + r[1] : '') + '\n   ' + dbgStr_(r[7], 160);
  }).join('\n'));
}

function debugSetLevel_(level) {
  requireMenuContext_();
  PropertiesService.getScriptProperties().setProperty('DEBUG_LEVEL', level);
  debugAlert_('Debug logging', 'Logging level is now: ' + level);
}
function debugLevelOff() { debugSetLevel_('OFF'); }
function debugLevelErrors() { debugSetLevel_('ERRORS'); }
function debugLevelAll() { debugSetLevel_('ALL'); }

function debugOpenLog() {
  requireMenuContext_();
  var sh = getSpreadsheet_().getSheetByName(DEBUG_SHEET_NAME);
  if (!sh) { debugAlert_('DebugLog', 'No DebugLog sheet yet. It is created on the first logged event.'); return; }
  getSpreadsheet_().setActiveSheet(sh);
}

function debugClearLog() {
  requireMenuContext_();
  var ui = SpreadsheetApp.getUi();
  if (ui.alert('Clear DebugLog', 'Delete all DebugLog rows? Business data is not touched.', ui.ButtonSet.YES_NO) !== ui.Button.YES) return;
  var sh = getSpreadsheet_().getSheetByName(DEBUG_SHEET_NAME);
  if (sh && sh.getLastRow() > 1) sh.deleteRows(2, sh.getLastRow() - 1);
}