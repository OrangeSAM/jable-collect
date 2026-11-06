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

  function pickLongest(...values) {
    return values.reduce((best, value) => (
      typeof value === 'string' && value.length > (best ? best.length : -1) ? value : best
    ), '') || '';
  }

  // 跨站合并视图：以 videoId（大写）为身份，把 Jable 与 MissAV 记录合并为一条展示记录。
  // 纯读层操作，不改动任何 store 数据。
  function mergeCrossSiteVideos(jableVideos = [], missavVideos = []) {
    const entries = new Map();

    jableVideos.forEach((video) => {
      if (!video?.videoId) return;
      entries.set(String(video.videoId).toUpperCase(), { videoId: String(video.videoId).toUpperCase(), jable: video, missav: null });
    });

    missavVideos.forEach((video) => {
      const id = String(video?.videoId || '').toUpperCase();
      if (!id) return;
      const entry = entries.get(id);
      if (entry) entry.missav = video;
      else entries.set(id, { videoId: id, jable: null, missav: video });
    });

    const result = [];
    entries.forEach(({ videoId, jable, missav }) => {
      const orders = [jable?.favOrder, missav?.order]
        .filter((value) => typeof value === 'number' && Number.isFinite(value));

      result.push({
        videoId,
        title: pickLongest(missav?.detailTitle, missav?.title, jable?.title),
        coverImg: missav?.imgDataSrc || missav?.imgSrc || missav?.coverUrl
          || jable?.coverImg || jable?.coverUrl || jable?.imgSrc || '',
        previewUrl: missav?.previewUrl || missav?.preview || jable?.previewUrl || jable?.preview || '',
        primaryUrl: missav?.url || jable?.url || '',
        missavUrl: missav?.url || '',
        jableUrl: jable?.url || '',
        inJableFavorites: jable?.inFavorites === true,
        inJableWatchLater: jable?.inWatchLater === true,
        inMissav: Boolean(missav),
        sources: [jable ? 'jable' : null, missav ? 'missav' : null].filter(Boolean),
        order: orders.length ? Math.min(...orders) : 0
      });
    });

    return result;
  }

  // 增量同步扫描：逐页抓取，连续 stopAfter 页「全部已见」即提前停止。
  // fetchPage(page) 返回该页视频数组；isKnown(video) 判断是否已在本地。
  // 纯控制流，便于单元测试；抓取与保存由调用方注入。
  async function scanIncremental({ totalPage, fetchPage, isKnown, stopAfter = 2, onPage }) {
    const collected = [];
    let consecutiveKnown = 0;
    let scannedPages = 0;

    for (let page = 1; page <= totalPage; page++) {
      const videos = await fetchPage(page);
      scannedPages = page;
      collected.push(...videos);
      if (typeof onPage === 'function') onPage(page, totalPage, collected.length);

      if (Array.isArray(videos) && videos.length > 0 && videos.every(isKnown)) {
        consecutiveKnown += 1;
        if (consecutiveKnown >= stopAfter) break;
      } else {
        consecutiveKnown = 0;
      }
    }

    return {
      videos: collected,
      scannedPages,
      stoppedEarly: scannedPages < totalPage
    };
  }

  // 同步历史：新条目插到头部，超限截断，返回新数组（不修改入参）
  function appendSyncHistoryEntry(history, entry, limit = 20) {
    const base = Array.isArray(history) ? history : [];
    const record = { ...entry, recordedAt: entry.recordedAt || Date.now() };
    return [record, ...base].slice(0, limit);
  }

  const api = {
    escapeHtml,
    sanitizeImportedVideos,
    sanitizeVideoRecord,
    mergeCrossSiteVideos,
    pickLongest,
    scanIncremental,
    appendSyncHistoryEntry
  };
  root.SharedUtils = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
