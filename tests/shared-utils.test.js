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
