import { AppError } from '../errors.js';
import { MovingAverageSchool } from './MovingAverageSchool.js';
import { LOCAL_HOURLY_NOTE, LocalHourlySchool } from './LocalHourlySchool.js';
import { LOCAL_PROMPT_NOTE, LocalPromptSchool } from './LocalPromptSchool.js';

const schools = {
  'ma-cross': () => new MovingAverageSchool(),
  'local-hourly': (options) => new LocalHourlySchool(options),
  'local-ai': (options) => new LocalPromptSchool(options),
};

export function getStrategy(id = 'ma-cross', options = {}) {
  const key = String(id || 'ma-cross').trim().toLowerCase();
  if (!schools[key]) {
    throw new AppError(`Không có trường chiến lược "${id}".`, {
      status: 400,
      code: 'UNKNOWN_STRATEGY',
    });
  }
  return schools[key](options);
}

export function listStrategies() {
  return [
    {
      id: 'ma-cross',
      name: 'Trường mẫu: cắt trung bình động',
      note: 'Chỉ để minh họa. Không phải khuyến nghị mua bán. Mặc định.',
      default: true,
    },
    {
      id: 'local-hourly',
      name: 'Thử nghiệm: model local mỗi giờ mô phỏng',
      note: LOCAL_HOURLY_NOTE,
      default: false,
    },
    {
      id: 'local-ai',
      name: 'Agent prompt AI local',
      note: LOCAL_PROMPT_NOTE,
      default: false,
      decideEvery: 'hour',
    },
  ];
}
