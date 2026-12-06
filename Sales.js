/**
 * Mini ERP - Phase 1
 * Sales.gs - Sales Order module: create / register / details / status / cancel.
 *
 * Reuses Validation.gs (payload + totals), Database.gs (header-driven IO),
 * StatusAudit.gs (transitions + audit). Shares changeOrderStatus_ with Purchase.
 */

var SALES_PREFIX = 'SO';

/**
 * createSalesOrder(payload)
 * payload: { requestId, partyId (customerId), orderDate?, items:[{itemId,quantity,rate}] }
 *
 * Concurrency / atomicity notes (see README for full detail):
 *  - Whole create runs under a ScriptLock so concurrent submissions are serialised.
 *  - Duplicate request id => idempotent: returns the original OrderID, no new rows.
 *  - Header is appended first, then item lines. If item writing throws, the just
 *    appended header row is deleted as a best-effort compensating action and a
 *    CREATE_FAILED audit row is written. Google Sheets has no cross-sheet
 *    transaction, so a crash between header write and the compensating action can
 *    leave an orphan header - this residual is documented.
 */
function createSalesOrder(payload) {
  var lock = LockService.getScriptLock();
  try {
     
    if (!lock.tryLock(CONFIG.LOCK_TIMEOUT_MS)) {
      return { ok: false, error: 'Server busy, please retry.', code: 'LOCK_BUSY' };
    }

    // Idempotency: a repeat of the same RequestID returns the existing order.
    if (payload && payload.requestId) {
      var existing = findRecordBy_(getSheet_(SHEETS.SALES_ORDERS), 'RequestID', payload.requestId);
      if (existing) {
        return {
          ok: true,
          orderId: existing.OrderID,
          duplicate: true,
          message: 'Order already created for this request.'
        };
      }
    }

    var partyIndex = buildMasterIndex_(readAll_(getSheet_(SHEETS.CUSTOMERS)), 'CustomerID');
    var itemIndex = buildMasterIndex_(readAll_(getSheet_(SHEETS.ITEMS)), 'ItemID');
    var v = validateOrderPayload_(payload, partyIndex, itemIndex);
    if (!v.valid) {
      return { ok: false, error: 'Validation failed: ' + v.errors.join(' '), code: 'VALIDATION', errors: v.errors };
    }

    var c = v.cleaned;
    var now = new Date();
    var orderDate = c.orderDate || todayStr_();

    var ordersSheet = getSheet_(SHEETS.SALES_ORDERS);
    var itemsSheet = getSheet_(SHEETS.SALES_ORDER_ITEMS);
    var orderId = generateOrderId_(SALES_PREFIX, ordersSheet);

    var headerRow = appendRecord_(ordersSheet, {
      OrderID: orderId,
      RequestID: c.requestId,
      OrderDate: orderDate,
      CustomerID: c.partyId,
      OrderTotal: c.orderTotal,
      Status: STATUS.OPEN,
      CreatedAt: now
    });

    try {
      // One batched write for all lines (a single setValues call).
      appendRecords_(itemsSheet, c.items.map(function (it, idx) {
        return {
          OrderItemID: generateOrderItemId_(orderId, idx + 1),
          OrderID: orderId,
          ItemID: it.itemId,
          Quantity: it.quantity,
          Rate: it.rate,
          LineAmount: it.lineAmount,
          CreatedAt: now
        };
      }));
    } catch (e) {
      // Compensating action: remove the orphan header row, log, and surface error.
      try { ordersSheet.deleteRow(headerRow); } catch (ignore) {}
      appendAudit_(MODULE.SALES, 'CREATE_FAILED', orderId, {
        error: String(e),
        requestId: c.requestId,
        customer: c.partyId
      });
      return { ok: false, error: 'Failed to write order items: ' + e, code: 'ITEM_WRITE' };
    }

    appendAudit_(MODULE.SALES, 'CREATE', orderId, {
      customer: c.partyId,
      total: c.orderTotal,
      lines: c.items.length
    });
    return { ok: true, orderId: orderId, orderTotal: c.orderTotal, status: STATUS.OPEN };
  } finally {
    try { lock.releaseLock(); } catch (e) { /* ignore */ }
  }
}

/** Sales Order register (newest first). */
function getSalesOrders() {
  var orders = readAll_(getSheet_(SHEETS.SALES_ORDERS));
  var customerIdx = buildMasterIndex_(readAll_(getSheet_(SHEETS.CUSTOMERS)), 'CustomerID');
  var out = orders.map(function (o) {
    var cust = customerIdx[String(o.CustomerID)];
    return {
      orderId: o.OrderID,
      orderDate: fmtDate_(o.OrderDate),
      customerId: o.CustomerID,
      customerName: cust ? cust.CustomerName : '',
      orderTotal: o.OrderTotal,
      status: o.Status,
      createdAt: fmtDate_(o.CreatedAt)
    };
  });
  return out.reverse();
}

/** Full order detail: header + item lines + audit history. */
function getSalesOrder(orderId) {
  var o = findRecordBy_(getSheet_(SHEETS.SALES_ORDERS), 'OrderID', orderId);
  if (!o) return { ok: false, error: 'Order not found: ' + orderId, code: 'NOT_FOUND' };
  var customerIdx = buildMasterIndex_(readAll_(getSheet_(SHEETS.CUSTOMERS)), 'CustomerID');
  var itemIdx = buildMasterIndex_(readAll_(getSheet_(SHEETS.ITEMS)), 'ItemID');
  var cust = customerIdx[String(o.CustomerID)];
  var items = readAll_(getSheet_(SHEETS.SALES_ORDER_ITEMS))
    .filter(function (i) { return String(i.OrderID) === String(orderId); })
    .map(function (i) {
      var it = itemIdx[String(i.ItemID)];
      return {
        orderItemId: i.OrderItemID,
        itemId: i.ItemID,
        itemName: it ? it.ItemName : '',
        unit: it ? it.Unit : '',
        quantity: i.Quantity,
        rate: i.Rate,
        lineAmount: i.LineAmount
      };
    });
  return {
    ok: true,
    order: {
      orderId: o.OrderID,
      request: o.RequestID,
      orderDate: fmtDate_(o.OrderDate),
      customerId: o.CustomerID,
      customerName: cust ? cust.CustomerName : '',
      orderTotal: o.OrderTotal,
      status: o.Status,
      createdAt: fmtDateTime_(o.CreatedAt)
    },
    items: items,
    history: getStatusHistory_(orderId)
  };
}

function updateSalesOrderStatus(payload) {
  payload = payload || {};
  return changeOrderStatus_(SHEETS.SALES_ORDERS, MODULE.SALES, payload.orderId, payload.newStatus);
}

function cancelSalesOrder(orderId) {
  return changeOrderStatus_(SHEETS.SALES_ORDERS, MODULE.SALES, orderId, STATUS.CANCELLED);
}
