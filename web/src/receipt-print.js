export function printReceiptPayload(payload) {
  const rootId = 'receipt-print-root';
  let root = document.getElementById(rootId);
  if (!root) {
    root = document.createElement('div');
    root.id = rootId;
    document.body.appendChild(root);
  }
  const lines = (payload.lines || []).map((line) => {
    const notes = [line.cooking_note ? `做法:${line.cooking_note}` : '', line.avoid_note ? `忌口:${line.avoid_note}` : '']
      .filter(Boolean)
      .join(' ');
    return `<div class="r-line"><span>${line.item_name} × ${line.quantity}</span><span>${Number(line.line_amount).toFixed(2)}</span></div>${notes ? `<div class="r-note">${notes}</div>` : ''}`;
  }).join('');
  const pays = (payload.payments || []).map((pay) => (
    `<div class="r-line"><span>${pay.method}</span><span>${Number(pay.amount).toFixed(2)}</span></div>`
  )).join('');
  root.innerHTML = `
    <div class="receipt-sheet">
      <h1>结账小票</h1>
      <p>${payload.store_name || ''}</p>
      <p>桌号 ${payload.table_no || '—'} · ${payload.order_no || ''}</p>
      ${payload.member_code ? `<p>会员 ${payload.member_code}${payload.member_name ? ` · ${payload.member_name}` : ''}</p>` : ''}
      <hr />
      ${lines}
      <hr />
      <div class="r-line"><span>原价</span><span>${Number(payload.gross || 0).toFixed(2)}</span></div>
      <div class="r-line"><span>优惠 ${payload.discount_type || ''}</span><span>${Number(payload.discount || 0).toFixed(2)}</span></div>
      <div class="r-line"><span>抹零</span><span>${Number(payload.rounding || 0).toFixed(2)}</span></div>
      <div class="r-line"><span>应收</span><span>${Number(payload.receivable || 0).toFixed(2)}</span></div>
      <div class="r-line"><span>实收</span><span>${Number(payload.paid || 0).toFixed(2)}</span></div>
      ${payload.debt != null ? `<div class="r-line"><span>挂账</span><span>${Number(payload.debt).toFixed(2)}</span></div>` : ''}
      <hr />
      ${pays}
    </div>
  `;
  window.print();
}
