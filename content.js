// 先获取总共有多少页，页数需要作为接口的参数
let totalPage = 0;
function getTotalPage() {
  // 收藏页：data-parameters 含 from_my_fav_videos
  const paramLinks = document.querySelectorAll('a.page-link[data-parameters*="from_my_fav_videos"]');
  const lastParamLink = Array.from(paramLinks).find(link => link.textContent.includes('最後'));
  if (lastParamLink) {
    const match = lastParamLink.getAttribute('data-parameters').match(/from_my_fav_videos:(\d+)/);
    if (match) {
      totalPage = parseInt(match[1]);
      console.log('提取到的总页数（data-parameters）:', totalPage);
      return;
    }
  }

  // 稍后观看页：普通 href 分页，找最后一页
  const allPageLinks = Array.from(document.querySelectorAll('a.page-link'));
  const lastHrefLink = allPageLinks.find(link => link.textContent.includes('最後'));
  if (lastHrefLink) {
    const m = (lastHrefLink.href || '').match(/[?&]page=(\d+)/);
    if (m) {
      totalPage = parseInt(m[1]);
      console.log('提取到的总页数（href page=）:', totalPage);
      return;
    }
  }

  // fallback：取页码链接中的最大数字
  const nums = allPageLinks.map(l => parseInt(l.textContent.trim())).filter(n => !isNaN(n));
  if (nums.length) {
    totalPage = Math.max(...nums);
    console.log('提取到的总页数（fallback max）:', totalPage);
    return;
  }

  totalPage = 1;
  console.log('无法识别分页，默认 totalPage = 1');
}

// 共享分页抓取：返回解析后的视频数组（不写全局数组，供增量与全量复用）
async function fetchJablePage(page) {
  const favType = isWatchLaterPage ? 1 : 0;
  const path = isWatchLaterPage ? 'videos-watch-later' : 'videos';
  const response = await fetch(`https://jable.tv/my/favourites/${path}/?mode=async&function=get_block&block_id=list_videos_my_favourite_videos&fav_type=${favType}&playlist_id=0&sort_by=&from_my_fav_videos=${page}&_=${Date.now()}`, {
    "headers": {
      "accept": "*/*",
      "accept-language": "zh-CN,zh;q=0.9,zh-TW;q=0.8",
      "x-requested-with": "XMLHttpRequest"
    },
    "method": "GET",
    "mode": "cors",
    "credentials": "include"
  });

  if (response.status === 401 || response.status === 403) {
    throw new Error(`第 ${page} 页需要重新登录 Jable，登录后再试`);
  }
  if (response.status === 429) {
    throw new Error(`第 ${page} 页请求过于频繁，请稍候几分钟再试`);
  }
  if (!response.ok) throw new Error(`请求第 ${page} 页失败：${response.status}`);
  const html = await response.text();
  return parseJableDomData(html);
}

// jable 影片收藏
let favVideoData = [];
function getJableFavVideo(page) {
  return fetchJablePage(page).then(data => {
    favVideoData.push(...data);
    console.log(`第${page}页收藏数据获取完成，共${data.length}条`);
  });
}

// jable 稍后观看
let laterData = [];
function getJableWatchLater(page) {
  return fetchJablePage(page).then(data => {
    laterData.push(...data);
    console.log(`第${page}页稍后观看数据获取完成，共${data.length}条`);
  });
}

// 解析 DOM 数据
function parseJableDomData(html) {
  const parser = new DOMParser();
  const doc = parser.parseFromString(html, 'text/html');
  const videoImgBoxes = doc.querySelectorAll('.video-img-box');
  const data = [];
  videoImgBoxes.forEach(box => {
    const img = box.querySelector('img');
    const titleAnchor = box.querySelector('.detail .title a');
    if (!img || !titleAnchor) return;
    const url = titleAnchor.href;
    const preview = img.dataset.preview || '';
    const video = {
      imgSrc: img.dataset.src || img.src || '',
      preview,
      coverImg: deriveCoverImgFromPreview(preview),
      title: (box.querySelector('.detail .title')?.textContent || '').trim(),
      url,
      videoId: extractVideoId(url),
      numericId: extractNumericIdFromPreview(preview),
    };
    data.push(video);
  });
  return data;
}

// 从 URL 提取番号
function extractVideoId(url) {
  const match = url.match(/\/videos\/([^\/]+)\/?$/i);
  return match ? match[1].toUpperCase() : null;
}

// 从 preview URL 提取 Jable 内部纯数字 ID
function extractNumericIdFromPreview(previewUrl) {
  if (!previewUrl) return null;
  const match = previewUrl.match(/\/(\d+)\/\1_preview\.mp4/i);
  return match ? match[1] : null;
}

// 从 preview URL 推导封面原图 URL
function deriveCoverImgFromPreview(previewUrl) {
  if (!previewUrl) return '';
  return previewUrl.replace(/\/(\d+)\/\1_preview\.mp4/i, '/$1/preview.jpg');
}

// ========== 与 background.js 通信 ==========

// 判断当前页面类型
const isWatchLaterPage = window.location.pathname.includes('watch-later');
const pageType = isWatchLaterPage ? '稍后观看' : '收藏';
const pageTypeKey = isWatchLaterPage ? 'watchLater' : 'favorites';
const INCREMENTAL_BUTTON_ID = 'fetch-fav-incremental-btn';
const Utils = globalThis.SharedUtils;
let syncStatusPanel = null;
let activeSyncStartedAt = null;

// 发送消息到 background.js
function sendToBackground(action, data = {}) {
  return new Promise((resolve, reject) => {
    chrome.runtime.sendMessage({ action, ...data }, (response) => {
      if (chrome.runtime.lastError) {
        reject(new Error(chrome.runtime.lastError.message));
      } else {
        resolve(response);
      }
    });
  });
}

chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
  if (request.action !== 'triggerSyncFromPopup') return;

  const button = document.getElementById('fetch-fav-videos-btn');
  if (!button) {
    sendResponse({ success: false, error: '同步按钮未初始化' });
    return;
  }

  if (button.disabled) {
    sendResponse({ success: false, error: '当前已有同步任务正在运行' });
    return;
  }

  handleFetchClick();
  sendResponse({ success: true });
});

// 保存视频到 IndexedDB（通过 background.js）
async function saveVideosToDB(videos) {
  const response = await sendToBackground('syncFavorites', {
    videos,
    pageType: pageTypeKey,
    site: 'jable'
  });
  if (!response.success) {
    throw new Error(response.error);
  }
  return response.count;
}

function setSyncStatus(status) {
  const nextStatus = {
    ...status,
    site: 'jable',
    pageType: pageTypeKey,
    updatedAt: Date.now()
  };
  syncStatusPanel?.render(nextStatus);

  try {
    if (typeof chrome === 'undefined' || !chrome.storage?.local?.set) {
      console.warn('[jable] 无法写入同步状态：storage API 不可用');
      return;
    }
    const pending = chrome.storage.local.set({ lastSyncStatus: nextStatus });
    if (pending && typeof pending.catch === 'function') {
      pending.catch((error) => console.warn('[jable] 写入同步状态失败:', error));
    }
  } catch (error) {
    console.warn('[jable] 写入同步状态失败:', error);
  }
}

// 开始执行
console.log(`已初始化收藏插件 - ${pageType}页面`);
getTotalPage();
console.log(`总共有${totalPage}页${pageType}数据`);

// 创建按钮
function createFetchButton() {
  const button = document.createElement('button');
  button.textContent = `📥 获取${pageType}数据`;
  button.id = 'fetch-fav-videos-btn';

  button.style.cssText = `
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 8px 16px;
    background: linear-gradient(135deg, #e85d04 0%, #dc2f02 100%);
    color: #fff;
    border: none;
    border-radius: 20px;
    cursor: pointer;
    font-size: 13px;
    font-weight: 500;
    transition: all 0.25s ease;
    box-shadow: 0 2px 8px rgba(220, 47, 2, 0.35);
  `;

  button.addEventListener('mouseenter', () => {
    button.style.transform = 'translateY(-1px)';
    button.style.boxShadow = '0 4px 12px rgba(220, 47, 2, 0.5)';
    button.style.filter = 'brightness(1.1)';
  });

  button.addEventListener('mouseleave', () => {
    button.style.transform = 'translateY(0)';
    button.style.boxShadow = '0 2px 8px rgba(220, 47, 2, 0.35)';
    button.style.filter = 'brightness(1)';
  });

  button.addEventListener('click', handleFetchClick);

  const incrementalButton = document.createElement('button');
  incrementalButton.id = INCREMENTAL_BUTTON_ID;
  incrementalButton.textContent = '⚡ 增量获取（快）';
  incrementalButton.title = '从第 1 页开始抓取，连续 2 页全部已收藏即停止。只新增/更新，不删除本地记录。官网深处新增的收藏请用完整获取。';
  incrementalButton.style.cssText = `
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 6px 14px;
    background: rgba(232, 93, 4, 0.12);
    color: #e85d04;
    border: 1px solid rgba(232, 93, 4, 0.45);
    border-radius: 20px;
    cursor: pointer;
    font-size: 12px;
    font-weight: 500;
    margin-bottom: 8px;
  `;
  incrementalButton.addEventListener('click', handleIncrementalClick);

  // 插入到 profile-nav 区域内
  const profileNav = document.querySelector('.profile-nav');
  if (profileNav) {
    const container = document.createElement('div');
    container.style.cssText = 'display:inline-flex;flex-direction:column;align-items:flex-start;margin-left:12px;vertical-align:top;';
    container.appendChild(incrementalButton);
    container.appendChild(button);
    if (globalThis.SyncStatusUI) {
      syncStatusPanel = globalThis.SyncStatusUI.createPanel({
        site: 'jable',
        pageType: pageTypeKey,
        siteLabel: 'Jable',
        sourceLabel: pageType,
        container
      });
    }
    profileNav.appendChild(container);
  } else {
    const container = document.createElement('div');
    container.style.cssText = 'position:fixed;top:80px;right:20px;z-index:9999;display:flex;flex-direction:column;align-items:flex-end;';
    container.appendChild(incrementalButton);
    container.appendChild(button);
    if (globalThis.SyncStatusUI) {
      syncStatusPanel = globalThis.SyncStatusUI.createPanel({
        site: 'jable',
        pageType: pageTypeKey,
        siteLabel: 'Jable',
        sourceLabel: pageType,
        container
      });
    }
    document.body.appendChild(container);
  }

  return button;
}

// 处理按钮点击
async function handleFetchClick() {
  const button = document.getElementById('fetch-fav-videos-btn');

  button.disabled = true;
  button.textContent = '⏳ 获取中...';
  button.style.background = 'linear-gradient(135deg, #6c757d 0%, #495057 100%)';
  button.style.boxShadow = 'none';

  activeSyncStartedAt = Date.now();
  setSyncStatus({
    state: 'running',
    startedAt: activeSyncStartedAt,
    message: `正在同步${pageType}`
  });

  try {
    const savedCount = await fetchAllFavoriteVideos();

    setSyncStatus({
      state: 'success',
      count: savedCount,
      startedAt: activeSyncStartedAt,
      completedAt: Date.now(),
      message: `成功同步 ${savedCount} 条${pageType}`
    });

    button.textContent = '✅ 获取完成';
    button.style.background = 'linear-gradient(135deg, #2d6a4f 0%, #1b4332 100%)';
    button.style.boxShadow = '0 2px 8px rgba(27, 67, 50, 0.4)';

    setTimeout(() => {
      button.disabled = false;
      button.textContent = `📥 获取${pageType}数据`;
      button.style.background = 'linear-gradient(135deg, #e85d04 0%, #dc2f02 100%)';
      button.style.boxShadow = '0 2px 8px rgba(220, 47, 2, 0.35)';
    }, 3000);

  } catch (error) {
    console.error('获取失败:', error);

    setSyncStatus({
      state: 'error',
      startedAt: activeSyncStartedAt,
      completedAt: Date.now(),
      message: error.message || `同步${pageType}失败`
    });

    button.textContent = '❌ 获取失败';
    button.style.background = 'linear-gradient(135deg, #c92a2a 0%, #a61e1e 100%)';
    button.style.boxShadow = '0 2px 8px rgba(166, 30, 30, 0.4)';

    setTimeout(() => {
      button.disabled = false;
      button.textContent = `📥 获取${pageType}数据`;
      button.style.background = 'linear-gradient(135deg, #e85d04 0%, #dc2f02 100%)';
      button.style.boxShadow = '0 2px 8px rgba(220, 47, 2, 0.35)';
    }, 3000);
  }
  activeSyncStartedAt = null;
}

// 主要的获取数据函数
async function fetchAllFavoriteVideos() {
  const delay = (ms) => new Promise(resolve => setTimeout(resolve, ms));

  // 根据页面类型选择数据获取函数
  const fetchFunc = isWatchLaterPage ? getJableWatchLater : getJableFavVideo;
  const dataArray = isWatchLaterPage ? laterData : favVideoData;

  try {
    dataArray.length = 0; // 清空旧数据

    // 分页获取数据
    for (let i = 1; i <= totalPage; i++) {
      console.log(`📥 正在获取第 ${i}/${totalPage} 页${pageType}数据...`);

      const button = document.getElementById('fetch-fav-videos-btn');
      button.textContent = `获取中... (${i}/${totalPage})`;
      setSyncStatus({
        state: 'running',
        startedAt: activeSyncStartedAt,
        progress: { page: i, total: totalPage },
        message: `正在同步 Jable ${pageType}，第 ${i}/${totalPage} 页`
      });

      await fetchFunc(i);
      console.log(`✅ 第 ${i} 页${pageType}数据获取成功`);

      if (i < totalPage) {
        console.log(`⏳ 等待 3 秒后继续...`);
        await delay(3000);
      }
    }

    // 通过 background.js 保存到 IndexedDB
    const savedCount = await saveVideosToDB(dataArray);

    console.log(`🎉 所有${pageType}数据获取完成！共 ${savedCount} 条已保存到数据库`);
    showNotification(`已保存 ${savedCount} 条${pageType}到本地数据库`);
    return savedCount;

  } catch (error) {
    console.error(`获取${pageType}数据失败:`, error);
    throw error;
  }
}

// 增量获取：从第 1 页开始，连续 2 页全部已收藏即停止；只 upsert，不删除本地记录
async function fetchIncrementalFavorites() {
  const knownResponse = await sendToBackground('getKnownIdentities', { site: 'jable' });
  const knownIds = new Set((knownResponse.ids || []).map((id) => String(id).toUpperCase()));

  const updateProgress = (page, total, collected) => {
    const button = document.getElementById(INCREMENTAL_BUTTON_ID);
    if (button) button.textContent = `⚡ 增量中 ${page}/${total}`;
    setSyncStatus({
      state: 'running',
      startedAt: activeSyncStartedAt,
      progress: { page, total },
      message: `增量同步 Jable ${pageType}，已扫描 ${page}/${total} 页，收集 ${collected} 条`
    });
  };

  getTotalPage();
  if (!totalPage || totalPage < 1) totalPage = 1;

  const result = await Utils.scanIncremental({
    totalPage,
    fetchPage: async (page) => {
      const data = await fetchJablePage(page);
      console.log(`⚡ 第${page}页增量获取 ${data.length} 条`);
      return data;
    },
    isKnown: (video) => Boolean(video.videoId && knownIds.has(String(video.videoId).toUpperCase())),
    onPage: updateProgress
  });

  const savedCount = await saveVideosToDB(result.videos);
  return {
    savedCount,
    scannedPages: result.scannedPages,
    totalPage,
    stoppedEarly: result.stoppedEarly
  };
}

// 处理增量按钮点击
async function handleIncrementalClick() {
  const button = document.getElementById(INCREMENTAL_BUTTON_ID);
  if (!button || button.disabled) return;

  button.disabled = true;
  button.textContent = '⏳ 增量同步中...';
  button.style.background = 'rgba(108, 117, 125, 0.2)';
  activeSyncStartedAt = Date.now();
  setSyncStatus({
    state: 'running',
    startedAt: activeSyncStartedAt,
    message: `正在增量同步${pageType}`
  });

  try {
    const result = await fetchIncrementalFavorites();
    const message = result.stoppedEarly
      ? `增量完成：扫描 ${result.scannedPages}/${result.totalPage} 页即命中已收藏内容，已更新 ${result.savedCount} 条`
      : `增量完成：已扫描全部 ${result.totalPage} 页，更新 ${result.savedCount} 条`;
    setSyncStatus({
      state: 'success',
      count: result.savedCount,
      startedAt: activeSyncStartedAt,
      completedAt: Date.now(),
      message
    });
    button.textContent = '✅ 增量完成';
    showNotification(message);
  } catch (error) {
    console.error('增量获取失败:', error);
    setSyncStatus({
      state: 'error',
      startedAt: activeSyncStartedAt,
      completedAt: Date.now(),
      message: error.message || `增量同步${pageType}失败`
    });
    button.textContent = '❌ 增量失败，旧数据已保留';
    showNotification(error.message || '增量同步失败，旧数据已保留');
  }

  setTimeout(() => {
    button.disabled = false;
    button.textContent = '⚡ 增量获取（快）';
    button.style.background = 'rgba(232, 93, 4, 0.12)';
  }, 3000);
  activeSyncStartedAt = null;
}

// 显示通知
function showNotification(message) {
  const notification = document.createElement('div');
  notification.textContent = message;
  notification.style.cssText = `
    position: fixed;
    top: 80px;
    right: 20px;
    z-index: 10000;
    padding: 15px 20px;
    background-color: #28a745;
    color: white;
    border-radius: 5px;
    box-shadow: 0 2px 10px rgba(0,0,0,0.2);
    font-size: 14px;
  `;
  document.body.appendChild(notification);

  setTimeout(() => {
    notification.remove();
  }, 3000);
}

// 页面加载完成后创建按钮
if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', createFetchButton);
} else {
  createFetchButton();
}
