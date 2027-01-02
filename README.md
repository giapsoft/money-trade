# money-trade

Website cá nhân để **xem giá crypto**, **thử ví giấy**, và **xem lại một tháng** giao dịch giấy trên điện thoại hoặc máy tính. Ví giấy dùng tiền ảo trên máy chủ. Không đặt lệnh thật, không nối ví hay sàn để giao dịch, không đưa khuyến nghị mua bán.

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

## Ví giấy (API)

Số dư lưu trên máy chủ tại `backend/data/wallets.json` (không commit). Giao diện và tự động hóa sau này gọi cùng API.

Quy tắc lệnh: gửi **số lượng coin** (`quantity`). Mua trừ `quantity × giá hiện tại`. Bán cần đủ coin. Khớp ngay theo giá từ `PriceProvider` đã chọn; nếu không lấy được giá thì từ chối, không bịa giá.

- `POST /api/wallets` body `{ "name": "Ví 1", "currency": "vnd" }` — tạo ví giấy (`usd` hoặc `vnd`). `mode` luôn `paper`. `live` bị từ chối.
- `GET /api/wallets` — danh sách ví, tiền mặt, mode
- `GET /api/wallets/:id?provider=` — tiền mặt, holdings, giá trị hiện tại nếu có giá, tổng tài sản
- `POST /api/wallets/:id/deposits` body `{ "amount": 10000000 }` — nạp tiền ảo; số không dương bị từ chối
- `POST /api/wallets/:id/orders` body `{ "side": "buy"|"sell", "coinId": "btc", "quantity": 0.01, "provider": "coingecko" }`
- `GET /api/wallets/:id/transactions` — nạp / mua / bán, mới nhất trước

Ví VND không dùng giá Binance (sàn này không có VND). Chọn CoinGecko hoặc API trả lỗi rõ.

Khớp lệnh đi qua `OrderExecutor`. Hiện chỉ gắn `PaperExecutor`. Một executor `live` sau này phải là class riêng và **không** được nối vào bản này. Không có khóa API giao dịch, không endpoint đặt lệnh sàn.

## Thêm nguồn giá mới

1. Tạo class mới trong `backend/src/providers/`, kế thừa `PriceProvider`.
2. Cài `listCoins`, `getQuotes(ids, currency)`, `getHistory(id, currency, range)`. Map mã chuẩn (`btc`, `eth`, …) sang ký hiệu của sàn trong class đó.
3. Đăng ký factory trong `backend/src/providers/registry.js`.
4. Không sửa route hay UI ngoài việc nguồn mới xuất hiện từ `GET /api/providers`.

Provider lạ trả lỗi rõ (`UNKNOWN_PROVIDER`), không làm sập trang.

## Bảng giao dịch giấy (xem từng bước)

Giao diện chính để xem quá trình trên máy đang chạy app: menu **Dữ liệu**, **Ví giấy**, **Agent**, **Chạy** (và **Tổng kết** khi tháng đã dừng hoặc xong). Mỗi lần chỉ một mục hiện. Trong đó: danh mục đồng, tải nến 5 phút về file local, tạo ví giấy, đặt giới hạn, tạo agent với tên và prompt khởi đầu, bắt đầu / tạm dừng / tiếp tục / dừng. Khi tạm dừng có thể chọn giữ, mua hoặc bán bằng tay, kèm quy mô. Tháng có quyết định tay không phải bài kiểm tra thuần của agent.

Agent là danh tính độc lập. Tạo hoặc sửa agent chỉ lưu tên và prompt. Đồng, ví, tháng và tốc độ chọn lúc bắt đầu lần chạy, không lưu trên agent. Mỗi agent có bộ nhớ riêng theo mã agent. Đổi model hoặc nhà cung cấp local sau này không đổi prompt hay bộ nhớ của agent đó.

Mỗi khi thấy giá mới, agent được gửi nến đã lộ của đồng lần chạy, tỷ giá USD/VND nếu có lưu cho nến đó, lịch sử chơi của lần chạy, và kinh nghiệm các tháng trước của chính agent. Nếu chưa lưu tỷ giá lịch sử, ngữ cảnh nói rõ và không bịa tỷ giá. Agent quyết định mua, bán hoặc giữ, kèm số tiền mua hoặc số lượng bán. Khớp dùng quy mô đó, vẫn bị chặn bởi tiền mặt, hàng đang giữ, phí demo và giới hạn ví. Thiếu quy mô thì giữ hoặc từ chối lệnh.

Tiền ảo. Khớp ở giá mở cửa nến kế tiếp. Phí 0,10% là giả định demo. Prompt, kinh nghiệm và chữ của model local **không phải khuyến nghị đầu tư**. Giao dịch thật đang tắt.

Nếu API local trên máy đang chạy app không kết nối được, bảng nói rõ và không giả là model đã quyết định. Sau lần chạy, agent viết lại kinh nghiệm từ lãi lỗ nếu model trả lời được. Nếu không kết nối được, lần chạy vẫn được lưu và bảng nói việc viết lại không xảy ra. App không tự tải model.

Ví, agent và lịch sử lần chạy lưu trong `backend/data/console/` (không commit). Bộ nhớ agent lưu trong `backend/data/memory/`.

Vốn đầu 10.000 USDT ảo. Phí 0,10% là giả định demo, không phải báo giá từ một sàn được cấp phép tại Việt Nam. Chỉ gắn executor giấy; chế độ thật bị từ chối.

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
