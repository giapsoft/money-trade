/**
 * Local-model trading text is untrusted. Anything other than a clear
 * buy / sell / hold becomes hold. This is paper replay only, not advice.
 */
export function parseModelAction(text) {
  const raw = String(text || '').trim();
  if (!raw) {
    return { action: 'hold', reason: 'Model không trả nội dung, giữ nguyên.', valid: false };
  }

  const jsonAction = readJsonAction(raw);
  if (jsonAction) return jsonAction;

  const token = raw
    .split(/\s+/)[0]
    .toLowerCase()
    .replace(/[^a-z]/g, '');
  if (token === 'buy' || token === 'sell' || token === 'hold') {
    return { action: token, reason: 'Model trả về hành động.', valid: true };
  }

  return {
    action: 'hold',
    reason: 'Phản hồi model không hợp lệ, giữ nguyên.',
    valid: false,
  };
}

function readJsonAction(raw) {
  const start = raw.indexOf('{');
  const end = raw.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    const parsed = JSON.parse(raw.slice(start, end + 1));
    const action = String(parsed.action || '').toLowerCase();
    if (action === 'buy' || action === 'sell' || action === 'hold') {
      return {
        action,
        reason: parsed.reason ? String(parsed.reason) : 'Model trả JSON.',
        valid: true,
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
