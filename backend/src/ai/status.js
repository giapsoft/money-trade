#!/usr/bin/env node
import { checkLocalAi, formatLocalAiStatusText } from './client.js';
import { getLocalAiConfig } from './config.js';

const config = getLocalAiConfig();
const status = await checkLocalAi({ config });
console.log(formatLocalAiStatusText(status));
console.log(`Địa chỉ: ${status.baseUrl}`);
console.log(`Model cấu hình: ${status.model}`);
if (status.reachable) {
  console.log(`Giao thức: ${status.api}`);
  console.log(`Phiên bản: ${status.version || 'API không trả phiên bản'}`);
  console.log(`Model đã cài: ${status.models.length ? status.models.join(', ') : 'không có'}`);
} else {
  process.exitCode = 0;
}
