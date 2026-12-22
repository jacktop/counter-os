const terminalsRepo = require('../repositories/terminals');

let drawerFailForTest = false;

function setDrawerFailForTest(value) {
  drawerFailForTest = Boolean(value);
}

async function findStorePrinter(storeId, pool) {
  const listed = await terminalsRepo.listTerminals({ page: 1, pageSize: 50, storeId }, pool);
  const match = (listed.items || []).find((row) => row.printer_name);
  return match || null;
}

async function openCashDrawer({ storeId }, pool) {
  const terminal = await findStorePrinter(storeId, pool);
  const printerName = terminal ? terminal.printer_name : null;
  if (drawerFailForTest || process.env.COUNTEROS_DRAWER_FAIL === '1' || !printerName) {
    return { opened: false, printer_name: printerName };
  }
  return { opened: true, printer_name: printerName };
}

module.exports = {
  setDrawerFailForTest,
  openCashDrawer,
  findStorePrinter
};
