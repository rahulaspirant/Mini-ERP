/**
 * Mini ERP - Phase 1
 * Masters.gs - Loaders for active master records (customers, suppliers, items).
 * Inactive rows are filtered out so the frontend only offers valid choices.
 * Field names returned to the frontend use camelCase (the documented contract).
 */

function getActiveCustomers() {
  var sheet = getSheet_(SHEETS.CUSTOMERS);
  return readAll_(sheet)
    .filter(function (c) { return toBooleanActive_(c.Active); })
    .map(function (c) {
      return {
        customerId: c.CustomerID,
        customerName: c.CustomerName,
        phone: c.Phone,
        email: c.Email
      };
    });
}

function getActiveSuppliers() {
  var sheet = getSheet_(SHEETS.SUPPLIERS);
  return readAll_(sheet)
    .filter(function (s) { return toBooleanActive_(s.Active); })
    .map(function (s) {
      return {
        supplierId: s.SupplierID,
        supplierName: s.SupplierName,
        phone: s.Phone,
        email: s.Email
      };
    });
}

function getActiveItems() {
  var sheet = getSheet_(SHEETS.ITEMS);
  return readAll_(sheet)
    .filter(function (i) { return toBooleanActive_(i.Active); })
    .map(function (i) {
      return {
        itemId: i.ItemID,
        itemName: i.ItemName,
        unit: i.Unit,
        defaultRate: Number(i.DefaultRate) || 0
      };
    });
}
