(function initSharedUtils(root) {
  // HTML 转义：同时覆盖文本节点与双引号/单引号属性上下文
  function escapeHtml(value) {
    const text = value === null || value === undefined ? '' : String(value);
    return text
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  const MAX_VIDEOS_PER_IMPORT = 100000;

  // 字符串字段：名称 → 最大长度
  const STRING_FIELDS = {
    url: 2048,
    detailHref: 2048,
    videoId: 128,
    title: 512,
    detailTitle: 512,
    imgSrc: 2048,
    imgDataSrc: 2048,
    coverImg: 2048,
    coverUrl: 2048,
    preview: 2048,
    previewUrl: 2048,
    pageType: 32,
    site: 32,
    from: 32
  };

  const NUMBER_FIELDS = ['order', 'favOrder', 'watchLaterOrder', 'addedTime', 'syncedAt'];
  const BOOLEAN_FIELDS = ['inFavorites', 'inWatchLater'];

  function isPlainObject(value) {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
    const proto = Object.getPrototypeOf(value);
    return proto === Object.prototype || proto === null;
  }

  function sanitizeString(value, maxLength) {
    if (typeof value !== 'string') return '';
    return value.slice(0, maxLength);
  }

  function sanitizeNumber(value) {
    if (typeof value === 'number' && Number.isFinite(value)) return value;
    if (typeof value === 'string' && value.trim() !== '' && Number.isFinite(Number(value))) {
      return Number(value);
    }
    return undefined;
  }

  // 只保留白名单字段，杜绝 __proto__/constructor 与未知字段进入存储
  function sanitizeVideoRecord(video) {
    const record = {};

    Object.keys(STRING_FIELDS).forEach((field) => {
      if (video[field] !== undefined && video[field] !== null) {
        const sanitized = sanitizeString(video[field], STRING_FIELDS[field]);
        if (sanitized !== '') record[field] = sanitized;
      }
    });

    NUMBER_FIELDS.forEach((field) => {
      const sanitized = sanitizeNumber(video[field]);
      if (sanitized !== undefined) record[field] = sanitized;
    });

    BOOLEAN_FIELDS.forEach((field) => {
      if (video[field] === true) record[field] = true;
    });

    return record;
  }

  // 校验并清洗导入的收藏数据，返回 { videos, rejectedCount }
  // site 决定必填字段：jable 以 videoId 为主键，missav 以 url 为主键
  function sanitizeImportedVideos(raw, { site = 'jable' } = {}) {
    if (!Array.isArray(raw)) {
      throw new Error('数据格式不正确，应为 JSON 数组');
    }
    if (raw.length > MAX_VIDEOS_PER_IMPORT) {
      throw new Error(`单次导入不能超过 ${MAX_VIDEOS_PER_IMPORT} 条`);
    }

    const videos = [];
    let rejectedCount = 0;

    raw.forEach((item) => {
      if (!isPlainObject(item)) {
        rejectedCount += 1;
        return;
      }

      const record = sanitizeVideoRecord(item);

      const hasRequiredField = site === 'missav'
        ? Boolean(record.url)
        : Boolean(record.videoId);

      if (!hasRequiredField) {
        rejectedCount += 1;
        return;
      }

      videos.push(record);
    });

    return { videos, rejectedCount };
  }

  const api = { escapeHtml, sanitizeImportedVideos, sanitizeVideoRecord };
  root.SharedUtils = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
