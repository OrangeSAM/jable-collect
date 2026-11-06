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

async function getVideoStats(site = 'jable') {
  const response = await sendToBackground('getVideoStats', { site });
  if (!response.success) throw new Error(response.error);
  return response.stats;
}

function getActiveTab() {
  return new Promise((resolve, reject) => {
    chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
      if (chrome.runtime.lastError) {
        reject(new Error(chrome.runtime.lastError.message));
        return;
      }
      resolve(tabs[0] || null);
    });
  });
}

function sendMessageToTab(tabId, message) {
  return new Promise((resolve, reject) => {
    chrome.tabs.sendMessage(tabId, message, (response) => {
      if (chrome.runtime.lastError) {
        reject(new Error(chrome.runtime.lastError.message));
      } else {
        resolve(response);
      }
    });
  });
}

function formatSyncTime(timestamp) {
  if (!timestamp) return '未知时间';
  return new Date(timestamp).toLocaleString('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit'
  });
}

function normalizePathname(pathname = '') {
  return pathname.replace(/\/+$/, '') || '/';
}

function getSiteLabel(site = 'jable') {
  return site === 'missav' ? 'MissAV' : 'Jable';
}

function getSourceLabel(pageType = 'favorites') {
  return pageType === 'watchLater' ? '稍后观看' : '收藏';
}

function getPageContext(url = '') {
  try {
    const parsedUrl = new URL(url);
    const pathname = normalizePathname(parsedUrl.pathname);

    if (parsedUrl.hostname === 'jable.tv') {
      if (pathname.startsWith('/my/favourites/videos-watch-later')) {
        return {
          supported: true,
          site: 'jable',
          type: 'watchLater',
          pageType: 'watchLater',
          title: '已检测到：稍后观看页',
          description: '可以直接同步当前稍后观看数据到本地数据库。',
          buttonText: '同步稍后观看'
        };
      }

      if (pathname.startsWith('/my/favourites/videos')) {
        return {
          supported: true,
          site: 'jable',
          type: 'favorites',
          pageType: 'favorites',
          title: '已检测到：收藏页',
          description: '可以直接同步当前收藏数据到本地数据库。',
          buttonText: '同步收藏'
        };
      }

      return {
        supported: false,
        site: 'jable',
        type: 'unsupported-jable',
        pageType: null,
        title: '当前不在可同步页面',
        description: '请前往 Jable 收藏页或稍后观看页，再从这里发起同步。',
        buttonText: '同步当前页面'
      };
    }

    if (parsedUrl.hostname === 'missav.ws' || parsedUrl.hostname === 'missav.ai' || parsedUrl.hostname === 'missav.live') {
      const segments = pathname.split('/').filter(Boolean);
      const isSavedPage = segments[segments.length - 1] === 'saved';

      if (isSavedPage) {
        return {
          supported: true,
          site: 'missav',
          type: 'missav-favorites',
          pageType: 'favorites',
          title: '已检测到：MissAV 收藏页',
          description: '可以直接同步当前 MissAV 收藏到本地数据库。',
          buttonText: '同步 MissAV 收藏'
        };
      }

      return {
        supported: false,
        site: 'missav',
        type: 'unsupported-missav',
        pageType: null,
        title: '当前不在 MissAV 收藏页',
        description: '请前往 MissAV 的 /saved 页面，再从这里发起同步。',
        buttonText: '同步当前页面'
      };
    }
  } catch (error) {
    return {
      supported: false,
      site: null,
      type: 'outside-supported-sites',
      pageType: null,
      title: '当前标签页不是支持站点',
      description: '请先打开 Jable 或 MissAV 的目标页面。',
      buttonText: '同步当前页面'
    };
  }

  return {
    supported: false,
    site: null,
    type: 'outside-supported-sites',
    pageType: null,
    title: '当前标签页不是支持站点',
    description: '请先打开 Jable 或 MissAV 的目标页面。',
    buttonText: '同步当前页面'
  };
}

class PopupManager {
  constructor() {
    this.activeTab = null;
    this.pageContext = getPageContext('');
    this.lastSyncStatus = null;
    this.isSyncing = false;
    this.init();
  }

  async init() {
    this.cacheElements();
    this.bindEvents();
    await this.detectActiveTab();
    await this.loadLastSyncStatus();
    await this.acknowledgeSyncResult();
    await this.loadStats();
  }

  async acknowledgeSyncResult() {
    try {
      await sendToBackground('acknowledgeSyncBadge');
    } catch (error) {
      // Popup 已经展示结果，角标清理失败不影响其他功能。
    }
  }

  cacheElements() {
    this.totalCountEl = document.getElementById('total-count');
    this.bothCountEl = document.getElementById('both-count');
    this.favoritesCountEl = document.getElementById('favorites-count');
    this.watchLaterCountEl = document.getElementById('watch-later-count');
    this.totalLabelEl = document.getElementById('total-label');
    this.bothLabelEl = document.getElementById('both-label');
    this.favoritesLabelEl = document.getElementById('favorites-label');
    this.watchLaterLabelEl = document.getElementById('watch-later-label');
    this.statsSiteEl = document.getElementById('stats-site');
    this.pageTitleEl = document.getElementById('page-title');
    this.pageDescriptionEl = document.getElementById('page-description');
    this.syncNoteEl = document.getElementById('sync-note');
    this.syncButtonEl = document.getElementById('sync-button');
    this.openOptionsEl = document.getElementById('open-options');
    this.syncStatusEl = document.getElementById('sync-status');
    this.statusDotEl = document.getElementById('status-dot');
    this.syncHistoryEl = document.getElementById('sync-history-list');
  }

  bindEvents() {
    this.syncButtonEl.addEventListener('click', () => this.handleSync());
    this.openOptionsEl.addEventListener('click', () => chrome.runtime.openOptionsPage());
    chrome.storage.onChanged.addListener((changes, areaName) => {
      if (areaName === 'local' && changes.lastSyncStatus) {
        this.lastSyncStatus = changes.lastSyncStatus.newValue || null;
        this.renderLastSyncStatus(this.lastSyncStatus);
        this.loadStats();
      }
      if (areaName === 'local' && changes.syncHistory) {
        this.renderSyncHistory(changes.syncHistory.newValue || []);
      }
    });
  }

  getDisplaySite() {
    return this.pageContext?.site || this.lastSyncStatus?.site || 'jable';
  }

  renderStats(stats, site) {
    this.statsSiteEl.textContent = `当前统计：${getSiteLabel(site)}`;
    this.totalLabelEl.textContent = site === 'missav' ? '总收藏' : '总视频';
    this.bothLabelEl.textContent = '双来源';
    this.favoritesLabelEl.textContent = '收藏';
    this.watchLaterLabelEl.textContent = '稍后观看';

    this.totalCountEl.textContent = stats.totalCount;
    this.bothCountEl.textContent = stats.bothCount;
    this.favoritesCountEl.textContent = stats.favoritesCount;
    this.watchLaterCountEl.textContent = stats.watchLaterCount;
  }

  async loadStats() {
    const site = this.getDisplaySite();

    try {
      const stats = await getVideoStats(site);
      this.renderStats(stats, site);
    } catch (error) {
      this.statsSiteEl.textContent = `当前统计：${getSiteLabel(site)}`;
      this.totalCountEl.textContent = '-';
      this.bothCountEl.textContent = '-';
      this.favoritesCountEl.textContent = '-';
      this.watchLaterCountEl.textContent = '-';
    }
  }

  async detectActiveTab() {
    try {
      this.activeTab = await getActiveTab();
      const url = this.activeTab?.url || '';
      this.pageContext = getPageContext(url);
      this.renderPageContext();
    } catch (error) {
      this.pageContext = getPageContext('');
      this.renderPageContext();
    }
  }

  renderPageContext() {
    this.pageTitleEl.textContent = this.pageContext.title;
    this.pageDescriptionEl.textContent = this.pageContext.description;
    this.syncButtonEl.textContent = this.pageContext.buttonText;
    this.syncButtonEl.disabled = !this.pageContext.supported || this.isSyncing;

    if (this.pageContext.supported && this.pageContext.site === 'missav') {
      this.syncNoteEl.textContent = '请确认已登录 MissAV。官网为准，数据只保存在当前浏览器。';
    } else if (this.pageContext.supported) {
      this.syncNoteEl.textContent = '请确认已登录 Jable。官网为准，数据只保存在当前浏览器。';
    } else if (this.pageContext.type === 'unsupported-jable') {
      this.syncNoteEl.textContent = '可同步页面仅限 /my/favourites/videos 和 /my/favourites/videos-watch-later。';
    } else if (this.pageContext.type === 'unsupported-missav') {
      this.syncNoteEl.textContent = '可同步页面仅限 MissAV 的 /saved 页面。';
    } else {
      this.syncNoteEl.textContent = '先切到 Jable 或 MissAV 的目标页面，再打开 popup 即可一键同步。';
    }
  }

  async loadLastSyncStatus() {
    try {
      const { lastSyncStatus, syncHistory } = await chrome.storage.local.get(['lastSyncStatus', 'syncHistory']);
      this.lastSyncStatus = lastSyncStatus || null;
      this.renderLastSyncStatus(this.lastSyncStatus);
      this.renderSyncHistory(syncHistory || []);
    } catch (error) {
      this.syncStatusEl.className = 'empty';
      this.syncStatusEl.textContent = '读取同步状态失败';
      this.statusDotEl.className = 'status-dot error';
    }
  }

  // 同步历史：展示最近 5 条（时间、站点、来源、结果）
  renderSyncHistory(history) {
    if (!this.syncHistoryEl) return;
    const entries = (Array.isArray(history) ? history : []).slice(0, 5);
    this.syncHistoryEl.replaceChildren();

    if (!entries.length) {
      return;
    }

    const stateMarks = { success: '✓', error: '!', running: '…' };
    entries.forEach((entry) => {
      const row = document.createElement('div');
      row.style.cssText = 'display:flex;align-items:center;gap:8px;padding:7px 0;border-top:1px solid rgba(148,163,184,.14);font-size:12px;line-height:1.4;';

      const mark = document.createElement('span');
      mark.style.cssText = `flex:0 0 auto;width:16px;text-align:center;font-weight:700;color:${
        entry.state === 'success' ? '#22c55e' : entry.state === 'error' ? '#ef4444' : '#f59e0b'
      };`;
      mark.textContent = stateMarks[entry.state] || '·';

      const main = document.createElement('span');
      main.style.cssText = 'flex:1 1 auto;color:#e2e8f0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;';
      const siteLabel = getSiteLabel(entry.site);
      const sourceLabel = getSourceLabel(entry.pageType);
      main.textContent = entry.message
        ? `${siteLabel} · ${entry.message}`
        : `${siteLabel}${sourceLabel}同步 ${entry.count ?? 0} 条`;

      const time = document.createElement('span');
      time.style.cssText = 'flex:0 0 auto;color:#94a3b8;font-size:11px;';
      time.textContent = formatSyncTime(entry.recordedAt || entry.completedAt);

      row.append(mark, main, time);
      this.syncHistoryEl.appendChild(row);
    });
  }

  renderLastSyncStatus(status) {
    this.statusDotEl.className = 'status-dot';

    if (!status) {
      this.syncStatusEl.className = 'empty';
      this.syncStatusEl.textContent = '还没有同步记录。先登录站点并打开收藏页，再开始第一次同步。';
      return;
    }

    if (status.state) {
      this.statusDotEl.classList.add(status.state);
    }

    const siteLabel = getSiteLabel(status.site);
    const sourceLabel = getSourceLabel(status.pageType);
    const targetLabel = status.site === 'missav' ? `${siteLabel}${sourceLabel}` : sourceLabel;
    const mainText = (() => {
      if (status.state === 'running') return `正在同步${targetLabel}`;
      if (status.state === 'success') return status.message || `成功同步 ${status.count || 0} 条${targetLabel}`;
      if (status.state === 'error') return status.message || `${targetLabel}同步失败`;
      return status.message || '状态未知';
    })();

    this.syncStatusEl.className = 'status-row';
    this.syncStatusEl.replaceChildren();
    const rows = [
      ['status-main', mainText],
      ['status-meta', `站点：${siteLabel}`],
      ['status-meta', `来源：${sourceLabel}`],
      ['status-meta', `更新时间：${formatSyncTime(status.updatedAt)}`]
    ];
    if (status.state === 'error') {
      rows.push(['status-meta', '原有本地数据已保留，请检查登录或网络后重试。']);
    }
    rows.forEach(([className, text]) => {
      const row = document.createElement('div');
      row.className = className;
      row.textContent = text;
      this.syncStatusEl.appendChild(row);
    });
  }

  async handleSync() {
    if (!this.pageContext?.supported || !this.activeTab?.id || this.isSyncing) return;

    this.isSyncing = true;
    this.renderPageContext();
    this.syncButtonEl.textContent = '正在唤起同步…';

    try {
      const response = await sendMessageToTab(this.activeTab.id, { action: 'triggerSyncFromPopup' });
      if (response && response.success === false) {
        throw new Error(response.error || '触发同步失败');
      }
      this.syncButtonEl.textContent = '同步已开始';
      setTimeout(() => {
        this.isSyncing = false;
        this.renderPageContext();
      }, 800);
    } catch (error) {
      this.isSyncing = false;
      this.renderPageContext();
      this.syncStatusEl.className = 'status-row';
      this.syncStatusEl.replaceChildren();
      [
        ['status-main', '无法触发同步'],
        ['status-meta', error.message]
      ].forEach(([className, text]) => {
        const row = document.createElement('div');
        row.className = className;
        row.textContent = text;
        this.syncStatusEl.appendChild(row);
      });
      this.statusDotEl.className = 'status-dot error';
    }
  }
}

document.addEventListener('DOMContentLoaded', () => {
  new PopupManager();
});
