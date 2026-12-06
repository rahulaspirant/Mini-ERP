/**
 * Mini ERP - Phase 1
 * Purchase.gs - Purchase Order module: create / register / details / status / cancel.
 *
 * Mirrors Sales.gs exactly, swapping CustomerID for SupplierID and the SALES_*
 * sheets/prefixes for PURCHASE_* ones. All shared logic (validation, totals,
 * header-driven IO, status transitions, audit, locking) is reused unchanged.
 */

var PURCHASE_PREFIX = 'PO';

/**
 * createPurchaseOrder(payload)
 * payload: { requestId, partyId (supplierId), orderDate?, items:[{itemId,quantity,rate}] }
 * Same idempotency, locking and compensating-action guarantees as createSalesOrder.
 */
function createPurchaseOrder(payload) {
  var lock = LockService.getScriptLock();
  try {
    if (!lock.tryLock(CONFIG.LOCK_TIMEOUT_MS)) {
      return { ok: false, error: 'Server busy, please retry.', code: 'LOCK_BUSY' };
    }

    if (payload && payload.requestId) {
      var existing = findRecordBy_(getSheet_(SHEETS.PURCHASE_ORDERS), 'RequestID', payload.requestId);
      if (existing) {
        return {
          ok: true,
          orderId: existing.OrderID,
          duplicate: true,
          message: 'Order already created for this request.'
        };
      }
    }

    var partyIndex = buildMasterIndex_(readAll_(getSheet_(SHEETS.SUPPLIERS)), 'SupplierID');
    var itemIndex = buildMasterIndex_(readAll_(getSheet_(SHEETS.ITEMS)), 'ItemID');
    var v = validateOrderPayload_(payload, partyIndex, itemIndex);
    if (!v.valid) {
      return { ok: false, error: 'Validation failed: ' + v.errors.join(' '), code: 'VALIDATION', errors: v.errors };
    }

    var c = v.cleaned;
    var now = new Date();
    var orderDate = c.orderDate || todayStr_();

    var ordersSheet = getSheet_(SHEETS.PURCHASE_ORDERS);
    var itemsSheet = getSheet_(SHEETS.PURCHASE_ORDER_ITEMS);
    var orderId = generateOrderId_(PURCHASE_PREFIX, ordersSheet);

    var headerRow = appendRecord_(ordersSheet, {
      OrderID: orderId,
      RequestID: c.requestId,
      OrderDate: orderDate,
      SupplierID: c.partyId,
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
      try { ordersSheet.deleteRow(headerRow); } catch (ignore) {}
      appendAudit_(MODULE.PURCHASE, 'CREATE_FAILED', orderId, {
        error: String(e),
        requestId: c.requestId,
        supplier: c.partyId
      });
      return { ok: false, error: 'Failed to write order items: ' + e, code: 'ITEM_WRITE' };
    }

    appendAudit_(MODULE.PURCHASE, 'CREATE', orderId, {
      supplier: c.partyId,
      total: c.orderTotal,
      lines: c.items.length
    });
    return { ok: true, orderId: orderId, orderTotal: c.orderTotal, status: STATUS.OPEN };
  } finally {
    try { lock.releaseLock(); } catch (e) { /* ignore */ }
  }
}

/** Purchase Order register (newest first). */
function getPurchaseOrders() {
  var orders = readAll_(getSheet_(SHEETS.PURCHASE_ORDERS));
  var supplierIdx = buildMasterIndex_(readAll_(getSheet_(SHEETS.SUPPLIERS)), 'SupplierID');
  var out = orders.map(function (o) {
    var sup = supplierIdx[String(o.SupplierID)];
    return {
      orderId: o.OrderID,
      orderDate: fmtDate_(o.OrderDate),
      supplierId: o.SupplierID,
      supplierName: sup ? sup.SupplierName : '',
      orderTotal: o.OrderTotal,
      status: o.Status,
      createdAt: fmtDate_(o.CreatedAt)
    };
  });
  return out.reverse();
}

/** Full purchase order detail: header + item lines + audit history. */
function getPurchaseOrder(orderId) {
  var o = findRecordBy_(getSheet_(SHEETS.PURCHASE_ORDERS), 'OrderID', orderId);
  if (!o) return { ok: false, error: 'Order not found: ' + orderId, code: 'NOT_FOUND' };
  var supplierIdx = buildMasterIndex_(readAll_(getSheet_(SHEETS.SUPPLIERS)), 'SupplierID');
  var itemIdx = buildMasterIndex_(readAll_(getSheet_(SHEETS.ITEMS)), 'ItemID');
  var sup = supplierIdx[String(o.SupplierID)];
  var items = readAll_(getSheet_(SHEETS.PURCHASE_ORDER_ITEMS))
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
      supplierId: o.SupplierID,
      supplierName: sup ? sup.SupplierName : '',
      orderTotal: o.OrderTotal,
      status: o.Status,
      createdAt: fmtDateTime_(o.CreatedAt)
    },
    items: items,
    history: getStatusHistory_(orderId)
  };
}

function updatePurchaseOrderStatus(payload) {
  payload = payload || {};
  return changeOrderStatus_(SHEETS.PURCHASE_ORDERS, MODULE.PURCHASE, payload.orderId, payload.newStatus);
}

function cancelPurchaseOrder(orderId) {
  return changeOrderStatus_(SHEETS.PURCHASE_ORDERS, MODULE.PURCHASE, orderId, STATUS.CANCELLED);
}
