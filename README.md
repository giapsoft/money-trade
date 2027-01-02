# money-trade

Website cá nhân để **xem giá crypto** trên điện thoại hoặc máy tính: danh sách theo dõi, biến động 24 giờ, biểu đồ 1 / 7 / 30 ngày. Có thêm bản **xem lại một tháng** giao dịch giấy bằng tiền ảo. Không đặt lệnh thật, không nối ví hay sàn để giao dịch, không đưa khuyến nghị mua bán.

Giao diện bằng tiếng Việt. Một URL: backend phục vụ luôn frontend.

## Cài đặt

Cần Node.js 18 trở lên.

```bash
cd backend
npm install
```

Từ thư mục gốc repo cũng được:

```bash
npm run install:all
```

## Chọn nguồn giá

Giá đi qua **strategy** `PriceProvider`. Route API và giao diện không gọi thẳng CoinGecko hay Binance.

| Biến môi trường | Giá trị | Ý nghĩa |
| --- | --- | --- |
| `PRICE_PROVIDER` | `coingecko` (mặc định) hoặc `binance` | Nguồn mặc định khi mở app |
| `PORT` | số cổng, mặc định `3000` | Cổng HTTP |

```bash
PRICE_PROVIDER=coingecko npm start --prefix backend
# hoặc
PRICE_PROVIDER=binance npm start --prefix backend
```

Trên giao diện vẫn đổi nguồn được; lựa chọn gửi kèm query `provider=` tới backend.

### CoinGecko (mặc định)

- API công khai không khóa: `https://api.coingecko.com/api/v3`
- Giá hiện tại: `/simple/price` (USD và VND)
- Lịch sử: `/coins/{id}/market_chart` với `days=1|7|30`
- Bản không khóa dành cho thử nghiệm, hạn mức thấp (khoảng 5 lần gọi/phút, thay đổi theo tải). Server **cache** giá khoảng 90 giây và lịch sử khoảng 5 phút.
- Khi hiện dữ liệu CoinGecko, trang ghi nguồn: [Dữ liệu giá do CoinGecko cung cấp](https://www.coingecko.com).

### Binance

- Dữ liệu thị trường công khai, không cần khóa: `https://data-api.binance.vision`
- Giá: `/api/v3/ticker/24hr` với cặp dạng `BTCUSDT`
- Lịch sử: `/api/v3/klines` (1 ngày: nến 5 phút; 7 ngày: 1 giờ; 30 ngày: 4 giờ)
- Đây là **giá trên sàn Binance**, không phải giá trung bình toàn thị trường. Giao diện ghi rõ điều đó.
- Binance không có cặp VND cho các đồng này; đơn vị VND chỉ dùng với CoinGecko.

## Chạy

```bash
npm start --prefix backend
```

Mở [http://127.0.0.1:3000](http://127.0.0.1:3000).

Frontend nằm trong `frontend/` (HTML/CSS/JS thuần). Backend Express phục vụ file tĩnh và JSON:

- `GET /api/providers` — danh sách strategy và nguồn mặc định
- `GET /api/coins?provider=` — đồng có thể tìm/thêm
- `GET /api/quotes?provider=&ids=&vs=` — giá hiện tại
- `GET /api/history?provider=&id=&vs=&range=` — chuỗi cho biểu đồ (`1d`, `7d`, `30d`)

Danh sách theo dõi lưu trên trình duyệt (`localStorage`). Mặc định BTC và ETH; tìm thêm được SOL, BNB, XRP và một số đồng khác.

## Thêm nguồn giá mới

1. Tạo class mới trong `backend/src/providers/`, kế thừa `PriceProvider`.
2. Cài `listCoins`, `getQuotes(ids, currency)`, `getHistory(id, currency, range)`. Map mã chuẩn (`btc`, `eth`, …) sang ký hiệu của sàn trong class đó.
3. Đăng ký factory trong `backend/src/providers/registry.js`.
4. Không sửa route hay UI ngoài việc nguồn mới xuất hiện từ `GET /api/providers`.

Provider lạ trả lỗi rõ (`UNKNOWN_PROVIDER`), không làm sập trang.

## Bảng giao dịch giấy (xem từng bước)

Giao diện chính để xem quá trình trên máy đang chạy app: danh mục đồng, tải nến 5 phút về file local, tạo ví giấy, đặt giới hạn, tạo agent, bắt đầu / tạm dừng / tiếp tục / dừng. Khi tạm dừng có thể chọn giữ, mua hoặc bán bằng tay. Tháng có quyết định tay không phải bài kiểm tra thuần của agent.

Tiền ảo. Khớp ở giá mở cửa nến kế tiếp. Phí 0,10% là giả định demo. Trường mẫu và prompt/model local **không phải khuyến nghị đầu tư**. Giao dịch thật đang tắt.

Agent prompt AI local mặc định hỏi model một lần mỗi giờ mô phỏng. Nếu API local trên máy đang chạy app không kết nối được, bảng nói rõ và không giả là model đã quyết định. App không tự tải model.

Ví và agent lưu trong `backend/data/console/` (không commit).

Vốn đầu 10.000 USDT ảo. Phí 0,10% là giả định demo, không phải báo giá từ một sàn được cấp phép tại Việt Nam. Trường mẫu cắt trung bình động **không phải khuyến nghị đầu tư**. Chỉ gắn executor giấy; chế độ thật bị từ chối.

Tải lịch sử rồi chạy CLI từ `backend/`:

```bash
node src/replay/run.js --download
node src/replay/run.js --coin btc --month 2026-12
```

Sau khi tháng giấy kết thúc, nếu API AI local trên **máy đang chạy app** kết nối được, app hỏi model viết một bài học ngắn và lưu vào `backend/data/memory/` (không commit). Lần xem lại sau chỉ đọc bài học của các tháng đã kết thúc trước tháng đang chạy. Nếu API không kết nối được, tháng vẫn xem lại xong và tổng kết ghi rằng bài học bị bỏ qua. Bài học **không phải khuyến nghị đầu tư**. App không tự tải model.

Mặc định gọi Ollama tại `http://127.0.0.1:11434`, model `qwen2.5:7b`. Đổi bằng `LOCAL_AI_BASE_URL` (chỉ localhost; ví dụ LM Studio `http://127.0.0.1:1234`) và `LOCAL_AI_MODEL`.

```bash
node src/ai/status.js
node src/replay/run.js --ai-status
```

Chế độ thử nghiệm `--strategy local-hourly` hỏi model một lần mỗi giờ mô phỏng rồi giữ nguyên các nến còn lại. Tắt mặc định. Một tháng 31 ngày khoảng 744 lần gọi, chậm hơn nhiều so với trường mẫu. Phản hồi không hợp lệ thì giữ nguyên; bản trả lời thô được lưu.

Giao diện: mở `/#/replay`. Máy chủ demo có thể chạy cổng 3001:

```bash
PORT=3001 npm start --prefix backend
```

## Kiểm thử nhanh

```bash
npm test --prefix backend
```
