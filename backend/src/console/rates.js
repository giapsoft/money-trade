/**
 * Replay candles store a USDT price. Historical USD/VND for that candle
 * is not saved with the month file, so the agent must be told that.
 */
export function rateContextForCandle(candle) {
  const close = Number(candle?.close);
  const usd = Number.isFinite(close) ? close : null;
  return {
    time: candle?.t ?? null,
    usd,
    vnd: null,
    usdAvailable: usd != null,
    vndAvailable: false,
    historicalVndStored: false,
    usdNote: usd == null
      ? 'Không có giá USD/USDT cho nến này.'
      : 'Giá nến lưu bằng USDT, bảng giấy hiện như USD.',
    vndNote: 'Không có tỷ giá USD/VND lịch sử lưu cho nến này. Không bịa tỷ giá.',
  };
}

export function formatRateContext(rate) {
  if (!rate) {
    return 'Tỷ giá: không có dữ liệu tỷ giá cho thời điểm này. Không bịa tỷ giá.';
  }
  const usd = rate.usdAvailable ? `USD/USDT ${rate.usd}` : 'USD: không có';
  return `${usd}. ${rate.usdNote} VND: ${rate.vndNote}`;
}
