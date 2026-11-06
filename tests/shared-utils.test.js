const test = require('node:test');
const assert = require('node:assert/strict');
const Utils = require('../shared-utils.js');

test('escapeHtml 覆盖文本与属性上下文的危险字符', () => {
  assert.equal(Utils.escapeHtml('<img src=x onerror=alert(1)>'), '&lt;img src=x onerror=alert(1)&gt;');
  assert.equal(Utils.escapeHtml('CAWD-958 "特别版"'), 'CAWD-958 &quot;特别版&quot;');
  assert.equal(Utils.escapeHtml("O'Neill & Co"), 'O&#39;Neill &amp; Co');
  assert.equal(Utils.escapeHtml(null), '');
  assert.equal(Utils.escapeHtml(undefined), '');
  assert.equal(Utils.escapeHtml(123), '123');
});

test('sanitizeImportedVideos 拒绝非数组输入', () => {
  assert.throws(() => Utils.sanitizeImportedVideos({}), /数组/);
  assert.throws(() => Utils.sanitizeImportedVideos('[]'), /数组/);
});

test('jable 导入要求 videoId，missav 导入要求 url', () => {
  const jable = Utils.sanitizeImportedVideos([{ videoId: 'CAWD-958', title: '测试' }], { site: 'jable' });
  assert.equal(jable.videos.length, 1);
  assert.equal(jable.rejectedCount, 0);

  const jableMissingId = Utils.sanitizeImportedVideos([{ url: 'https://jable.tv/videos/x/' }], { site: 'jable' });
  assert.equal(jableMissingId.videos.length, 0);
  assert.equal(jableMissingId.rejectedCount, 1);

  const missav = Utils.sanitizeImportedVideos([{ url: 'https://missav.ai/cn/hmdnv-727' }], { site: 'missav' });
  assert.equal(missav.videos.length, 1);

  const missavMissingUrl = Utils.sanitizeImportedVideos([{ videoId: 'HMDNV-727' }], { site: 'missav' });
  assert.equal(missavMissingUrl.videos.length, 0);
  assert.equal(missavMissingUrl.rejectedCount, 1);
});

test('非白名单字段与原型污染键全部被剥离', () => {
  // 用 JSON.parse 模拟真实导入：__proto__ 会成为自有属性而非设置原型
  const evil = JSON.parse('{"videoId":"CAWD-958","title":"正常标题","__proto__":{"polluted":true},"constructor":"bad","isAdmin":true,"extra":{"nested":"object"}}');
  const result = Utils.sanitizeImportedVideos([evil], { site: 'jable' });
  assert.equal(result.videos.length, 1);
  const record = result.videos[0];
  assert.equal(record.title, '正常标题');
  assert.equal(record.isAdmin, undefined);
  assert.equal(record.extra, undefined);
  assert.equal(Object.prototype.hasOwnProperty.call(record, 'constructor'), false);
  assert.equal(Object.prototype.hasOwnProperty.call(record, '__proto__'), false);
  assert.equal(Object.getPrototypeOf(record), Object.prototype);
  assert.equal({}.polluted, undefined);
});

test('带非标准原型的对象直接拒绝', () => {
  const evil = { videoId: 'CAWD-958' };
  Object.setPrototypeOf(evil, { polluted: true });
  const result = Utils.sanitizeImportedVideos([evil, JSON.parse('{"videoId":"IPX-001"}')], { site: 'jable' });
  assert.equal(result.videos.length, 1);
  assert.equal(result.rejectedCount, 1);
});

test('数字与布尔字段做类型收敛，非法值被丢弃', () => {
  const result = Utils.sanitizeImportedVideos([{
    videoId: 'CAWD-958',
    favOrder: '12',
    watchLaterOrder: Number.NaN,
    inFavorites: true,
    inWatchLater: 'false'
  }], { site: 'jable' });

  const record = result.videos[0];
  assert.equal(record.favOrder, 12);
  assert.equal(record.watchLaterOrder, undefined);
  assert.equal(record.inFavorites, true);
  assert.equal(record.inWatchLater, undefined);
});

test('超长字符串被截断，防止存储与渲染异常', () => {
  const result = Utils.sanitizeImportedVideos([{
    videoId: 'CAWD-958',
    title: 'x'.repeat(10000)
  }], { site: 'jable' });
  assert.equal(result.videos[0].title.length, 512);
});

test('非对象元素被计为拒绝项', () => {
  const result = Utils.sanitizeImportedVideos(['string', 42, null, [], { videoId: 'CAWD-958' }], { site: 'jable' });
  assert.equal(result.videos.length, 1);
  assert.equal(result.rejectedCount, 4);
});

test('mergeCrossSiteVideos 同番号合并且字段择优', () => {
  const jable = [{
    videoId: 'CAWD-958',
    url: 'https://jable.tv/videos/cawd-958/',
    title: 'Jable 短标题',
    coverImg: 'https://jable.tv/cover.jpg',
    inFavorites: true,
    inWatchLater: false,
    favOrder: 10
  }];
  const missav = [{
    videoId: 'cawd-958',
    url: 'https://missav.ai/cn/cawd-958',
    detailTitle: 'MissAV 更长的详情标题内容',
    imgDataSrc: 'https://missav.ai/cover.jpg',
    previewUrl: 'https://missav.ai/preview.mp4',
    order: 5
  }];

  const merged = Utils.mergeCrossSiteVideos(jable, missav);
  assert.equal(merged.length, 1);
  const record = merged[0];
  assert.equal(record.videoId, 'CAWD-958');
  assert.equal(record.title, 'MissAV 更长的详情标题内容');
  assert.equal(record.coverImg, 'https://missav.ai/cover.jpg');
  assert.equal(record.previewUrl, 'https://missav.ai/preview.mp4');
  assert.equal(record.primaryUrl, 'https://missav.ai/cn/cawd-958');
  assert.equal(record.jableUrl, 'https://jable.tv/videos/cawd-958/');
  assert.equal(record.inJableFavorites, true);
  assert.equal(record.inJableWatchLater, false);
  assert.equal(record.inMissav, true);
  assert.deepEqual(record.sources, ['jable', 'missav']);
  assert.equal(record.order, 5);
});

test('mergeCrossSiteVideos 单站记录与无番号 MissAV 记录处理', () => {
  const jable = [{ videoId: 'IPX-001', url: 'https://jable.tv/videos/ipx-001/', inFavorites: true, favOrder: 3 }];
  const missav = [{ url: 'https://missav.ai/cn/odd', videoId: null, title: '无番号' }];

  const merged = Utils.mergeCrossSiteVideos(jable, missav);
  assert.equal(merged.length, 1);
  assert.equal(merged[0].videoId, 'IPX-001');
  assert.equal(merged[0].inMissav, false);
  assert.equal(merged[0].primaryUrl, 'https://jable.tv/videos/ipx-001/');
});

test('mergeCrossSiteVideos 空输入返回空数组', () => {
  assert.deepEqual(Utils.mergeCrossSiteVideos([], []), []);
});

test('scanIncremental 连续 2 页全部已见即提前停止', async () => {
  const pages = {
    1: [{ id: 'A-1' }, { id: 'NEW-1' }],
    2: [{ id: 'A-2' }],
    3: [{ id: 'A-3' }],
    4: [{ id: 'A-4' }]
  };
  const known = new Set(['A-1', 'A-2', 'A-3', 'A-4']);
  const fetched = [];
  const result = await Utils.scanIncremental({
    totalPage: 4,
    fetchPage: async (page) => {
      fetched.push(page);
      return pages[page];
    },
    isKnown: (video) => known.has(video.id)
  });

  assert.deepEqual(fetched, [1, 2, 3]);
  assert.equal(result.stoppedEarly, true);
  assert.equal(result.scannedPages, 3);
  assert.equal(result.videos.length, 4);
});

test('scanIncremental 无新内容时只扫 2 页', async () => {
  const known = new Set(['A-1']);
  const fetched = [];
  const result = await Utils.scanIncremental({
    totalPage: 10,
    fetchPage: async (page) => {
      fetched.push(page);
      return [{ id: 'A-1' }];
    },
    isKnown: (video) => known.has(video.id)
  });

  assert.deepEqual(fetched, [1, 2]);
  assert.equal(result.stoppedEarly, true);
});

test('scanIncremental 全新收藏时扫完全部页', async () => {
  const known = new Set();
  const result = await Utils.scanIncremental({
    totalPage: 3,
    fetchPage: async (page) => [{ id: `NEW-${page}` }],
    isKnown: () => false
  });

  assert.equal(result.scannedPages, 3);
  assert.equal(result.stoppedEarly, false);
  assert.equal(result.videos.length, 3);
});

test('scanIncremental 空页不打断连续已见计数但也不累计', async () => {
  const known = new Set(['A-1']);
  const fetched = [];
  const result = await Utils.scanIncremental({
    totalPage: 5,
    fetchPage: async (page) => {
      fetched.push(page);
      if (page === 3) return [];
      return [{ id: 'A-1' }];
    },
    isKnown: (video) => known.has(video.id)
  });

  // 页1已见(1) → 页2已见(2)→停止，到不了空页
  assert.deepEqual(fetched, [1, 2]);
  assert.equal(result.stoppedEarly, true);
});

test('appendSyncHistoryEntry 新条目置顶、超限截断、不改入参', () => {
  const first = Utils.appendSyncHistoryEntry([], { state: 'success', count: 1 });
  assert.equal(first.length, 1);
  assert.equal(first[0].count, 1);
  assert.ok(first[0].recordedAt > 0);

  const second = Utils.appendSyncHistoryEntry(first, { state: 'success', count: 2 });
  assert.equal(second.length, 2);
  assert.equal(second[0].count, 2);
  assert.equal(first.length, 1, '入参不应被修改');

  const seeded = Array.from({ length: 20 }, (_, i) => ({ state: 'success', count: i }));
  const overflow = Utils.appendSyncHistoryEntry(seeded, { state: 'success', count: 99 }, 20);
  assert.equal(overflow.length, 20);
  assert.equal(overflow[0].count, 99);
  assert.equal(overflow[19].count, 18);
});

test('appendSyncHistoryEntry 容忍非数组历史输入', () => {
  const result = Utils.appendSyncHistoryEntry(null, { state: 'success', count: 1 });
  assert.equal(result.length, 1);
});
