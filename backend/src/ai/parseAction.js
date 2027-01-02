/**
 * Local-model trading text is untrusted. Anything other than a clear
 * buy / sell / hold becomes hold. This is paper replay only, not advice.
 *
 * When requireSize is true, buy needs a money amount and sell needs a quantity
 * or an explicit all. Missing or invalid size becomes hold.
 */
export function parseModelAction(text, { requireSize = false } = {}) {
  const raw = String(text || '').trim();
  if (!raw) {
    return { action: 'hold', reason: 'Model không trả nội dung, giữ nguyên.', valid: false };
  }

  const jsonAction = readJsonAction(raw, { requireSize });
  if (jsonAction) return jsonAction;

  const token = raw
    .split(/\s+/)[0]
    .toLowerCase()
    .replace(/[^a-z]/g, '');
  if (token === 'buy' || token === 'sell' || token === 'hold') {
    if (requireSize && token !== 'hold') {
      return {
        action: 'hold',
        reason: 'Model không nêu số tiền mua hoặc số lượng bán, giữ nguyên.',
        valid: false,
      };
    }
    return { action: token, reason: 'Model trả về hành động.', valid: true };
  }

  return {
    action: 'hold',
    reason: 'Phản hồi model không hợp lệ, giữ nguyên.',
    valid: false,
  };
}

function readJsonAction(raw, { requireSize }) {
  const start = raw.indexOf('{');
  const end = raw.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    const parsed = JSON.parse(raw.slice(start, end + 1));
    const action = String(parsed.action || '').toLowerCase();
    if (action === 'buy' || action === 'sell' || action === 'hold') {
      const size = readSize(parsed, action);
      if (requireSize && action !== 'hold' && !size.ok) {
        return {
          action: 'hold',
          reason: size.reason,
          valid: false,
        };
      }
      return {
        action,
        reason: parsed.reason ? String(parsed.reason) : 'Model trả JSON.',
        valid: true,
        amount: size.amount,
        quantity: size.quantity,
        amountAll: size.amountAll,
      };
    }
    return {
      action: 'hold',
      reason: 'JSON của model không có hành động hợp lệ, giữ nguyên.',
      valid: false,
    };
  } catch {
    return null;
  }
}

function readSize(parsed, action) {
  const allFlag =
    parsed.all === true ||
    String(parsed.amount || '').trim().toLowerCase() === 'all' ||
    String(parsed.size || '').trim().toLowerCase() === 'all' ||
    String(parsed.quantity || '').trim().toLowerCase() === 'all';
  if (allFlag) {
    return { ok: true, amountAll: true, amount: null, quantity: null };
  }

  const amount = firstNumber(parsed.amount, parsed.notional, parsed.money);
  const quantity = firstNumber(parsed.quantity, parsed.qty);

  if (action === 'buy') {
    if (amount != null && amount > 0) {
      return { ok: true, amount, quantity: quantity != null && quantity > 0 ? quantity : null, amountAll: false };
    }
    if (quantity != null && quantity > 0) {
      return { ok: true, amount: null, quantity, amountAll: false };
    }
    return {
      ok: false,
      amount: null,
      quantity: null,
      amountAll: false,
      reason: 'Mua cần số tiền lớn hơn 0, hoặc all nếu muốn dùng hết tiền mặt. Giữ nguyên.',
    };
  }

  if (action === 'sell') {
    if (quantity != null && quantity > 0) {
      return { ok: true, amount: amount != null && amount > 0 ? amount : null, quantity, amountAll: false };
    }
    if (amount != null && amount > 0) {
      return { ok: true, amount, quantity: null, amountAll: false };
    }
    return {
      ok: false,
      amount: null,
      quantity: null,
      amountAll: false,
      reason: 'Bán cần số lượng coin lớn hơn 0, hoặc all nếu muốn bán hết. Giữ nguyên.',
    };
  }

  return { ok: true, amount: null, quantity: null, amountAll: false };
}

function firstNumber(...values) {
  for (const value of values) {
    if (value == null || value === '') continue;
    const amount = Number(value);
    if (Number.isFinite(amount)) return amount;
  }
  return null;
}
