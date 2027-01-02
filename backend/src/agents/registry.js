import { AppError } from '../errors.js';
import { MovingAverageSchool } from './MovingAverageSchool.js';

const schools = {
  'ma-cross': () => new MovingAverageSchool(),
};

export function getStrategy(id = 'ma-cross') {
  const key = String(id || 'ma-cross').trim().toLowerCase();
  if (!schools[key]) {
    throw new AppError(`Không có trường chiến lược "${id}".`, {
      status: 400,
      code: 'UNKNOWN_STRATEGY',
    });
  }
  return schools[key]();
}

export function listStrategies() {
  return [
    {
      id: 'ma-cross',
      name: 'Trường mẫu: cắt trung bình động',
      note: 'Chỉ để minh họa. Không phải khuyến nghị mua bán.',
    },
  ];
}
