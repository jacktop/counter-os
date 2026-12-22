let printFailForTest = false;

function setPrintFailForTest(value) {
  printFailForTest = Boolean(value);
}

async function executePrint(_job) {
  if (printFailForTest || process.env.COUNTEROS_PRINT_FAIL === '1') {
    const err = new Error('printer unavailable');
    err.code = 'PRINT_FAILED';
    throw err;
  }
  return { ok: true };
}

module.exports = {
  executePrint,
  setPrintFailForTest
};
