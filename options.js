const SharedUtils = globalThis.SharedUtils;

function getSiteLabel(site = 'jable') {
  if (site === 'missav') return 'MissAV';
  if (site === 'all') return '全部站点';
  return 'Jable';
}

function isMergedView(site) {
  return site === 'all';
}

function hasSource(video, source, site = 'jable') {
  if (site === 'missav') {
    return source === 'all' || source === 'favorites';
  }

  if (site === 'all') {
    if (source === 'favorites') return video.inJableFavorites || video.inMissav;
    if (source === 'watchLater') return video.inJableWatchLater;
    return true;
  }

  if (source === 'favorites') return video.inFavorites;
  if (source === 'watchLater') return video.inWatchLater;
  return true;
}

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

async function getAllVideosFromDB(site) {
  const response = await sendToBackground('getAllVideos', { site });
  if (!response.success) throw new Error(response.error);
  return response.videos;
}

async function deleteVideoFromDB(url, site) {
  const response = await sendToBackground('deleteVideo', { url, site });
  if (!response.success) throw new Error(response.error);
}

async function removeJableVideoSourceRemotely(url, pageType) {
  const response = await sendToBackground('removeJableVideoSourceRemotely', {
    url,
    pageType,
    site: 'jable'
  });
  if (!response.success) throw new Error(response.error);
  return response;
}

async function removeMissavFavoriteRemotely(url) {
  const response = await sendToBackground('removeMissavFavoriteRemotely', { url, site: 'missav' });
  if (!response.success) throw new Error(response.error);
  return response;
}

async function clearAllVideosFromDB(site) {
  const response = await sendToBackground('clearAllVideos', { site });
  if (!response.success) throw new Error(response.error);
}

async function importVideosToDB(videos, site) {
  const response = await sendToBackground('saveVideos', {
    videos,
    site,
    pageType: site === 'jable' ? 'favorites' : 'favorites'
  });
  if (!response.success) throw new Error(response.error);
  return response.count;
}

class OptionsManager {
  constructor() {
    this.activeSite = 'jable';
    this.allVideos = [];
    this.filteredVideos = [];
    this.currentPage = 1;
    this.pageSize = 24;
    this.sortField = 'original';
    this.sortOrder = 'asc';
    this.searchKeyword = '';
    this.sourceFilter = 'all';
    this.pendingRemovals = new Set();
    this.missavReloadTimer = null;

    this.init();
  }

  async init() {
    this.cacheElements();
    this.bindEvents();
    this.renderSiteState();
    await this.loadVideos();
  }

  cacheElements() {
    this.totalCountEl = document.getElementById('total-count');
    this.totalCountLabelEl = document.getElementById('total-count-label');
    this.displayCountEl = document.getElementById('display-count');
    this.videoListEl = document.getElementById('video-list');
    this.pageInfoEl = document.getElementById('page-info');
    this.prevBtnEl = document.getElementById('prev-btn');
    this.nextBtnEl = document.getElementById('next-btn');
    this.pageSizeEl = document.getElementById('page-size');
    this.searchInputEl = document.getElementById('search-input');
    this.sortSelectEl = document.getElementById('sort-select');
    this.siteTabsEl = document.getElementById('site-tabs');
    this.sourceTabsEl = document.getElementById('source-tabs');
    this.importFileEl = document.getElementById('import-file');
    this.toastEl = document.getElementById('toast');
  }

  async loadVideos() {
    try {
      this.showLoading();
      this.allVideos = await getAllVideosFromDB(this.activeSite);
      this.applyFiltersAndSort();
      this.renderVideoList();
      this.updateStats();
    } catch (error) {
      console.error('加载视频失败:', error);
      this.videoListEl.innerHTML = `
        <div class="empty-state">
          <svg class="empty-state-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5">
            <path d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z"/>
          </svg>
          <h3>加载失败</h3>
          <p>${SharedUtils.escapeHtml(error.message)}</p>
        </div>
      `;
    }
  }

  scheduleMissavReload() {
    if (this.activeSite !== 'missav') return;
    clearTimeout(this.missavReloadTimer);
    this.missavReloadTimer = setTimeout(() => {
      this.loadVideos();
    }, 100);
  }

  handleRuntimeMessage(request) {
    if (request?.action !== 'missavFavoritesChanged' || request.site !== 'missav') return;
    this.scheduleMissavReload();
  }

  showLoading() {
    this.videoListEl.innerHTML = `
      <div class="loading">
        <div class="spinner"></div>
        <p>加载中...</p>
      </div>
    `;
  }

  renderSiteState() {
    this.totalCountLabelEl.textContent = '总收藏';
    const placeholders = {
      missav: '搜索 MissAV 标题或番号...',
      all: '搜索跨站番号或标题...',
      jable: '搜索番号或标题...'
    };
    this.searchInputEl.placeholder = placeholders[this.activeSite] || placeholders.jable;
    this.sourceTabsEl.classList.toggle('hidden', this.activeSite === 'missav');

    const dataTools = ['export-data', 'import-data', 'clear-data'];
    dataTools.forEach((id) => {
      const button = document.getElementById(id);
      if (button) button.disabled = isMergedView(this.activeSite);
    });

    this.siteTabsEl.querySelectorAll('.site-tab').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.site === this.activeSite);
    });

    this.sourceTabsEl.querySelectorAll('.source-tab').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.source === this.sourceFilter);
    });
  }

  applyFiltersAndSort() {
    let base = [...this.allVideos];

    if (this.activeSite === 'jable' && this.sourceFilter !== 'all') {
      base = base.filter(video => hasSource(video, this.sourceFilter, this.activeSite));
    }

    if (this.searchKeyword) {
      const lower = this.searchKeyword.toLowerCase();
      base = base.filter(video => {
        // TODO: MissAV 旧数据用 detailTitle，待字段对齐后可删除 detailTitle 兼容
        const title = video.title || video.detailTitle || '';
        return (
          (video.videoId && video.videoId.toLowerCase().includes(lower)) ||
          title.toLowerCase().includes(lower)
        );
      });
    }

    this.filteredVideos = base;

    this.filteredVideos.sort((a, b) => {
      if (this.sortField === 'original') {
        const getOrder = (video) => {
          // TODO: MissAV 用 order 字段，Jable 用 favOrder/watchLaterOrder，待字段对齐后可统一
          if (video.order != null) return video.order;
          if (this.sourceFilter === 'watchLater') return video.watchLaterOrder || 0;
          if (this.sourceFilter === 'all') {
            // 优先用收藏顺序，其次用稍后观看顺序，都没有则 0
            if (video.favOrder != null) return video.favOrder;
            if (video.watchLaterOrder != null) return video.watchLaterOrder;
            return 0;
          }
          return video.favOrder || 0;
        };
        return getOrder(a) - getOrder(b);
      }

      if (this.sortField === 'videoId') {
        const parseId = (id) => {
          const match = (id || '').match(/^([A-Z0-9]+)-?(\d+)$/i);
          return match ? [match[1].toUpperCase(), parseInt(match[2], 10)] : [(id || '').toUpperCase(), 0];
        };

        const [prefixA, numA] = parseId(a.videoId);
        const [prefixB, numB] = parseId(b.videoId);
        const dir = this.sortOrder === 'desc' ? -1 : 1;

        if (prefixA !== prefixB) return prefixA.localeCompare(prefixB) * dir;
        return (numA - numB) * dir;
      }

      return 0;
    });

    this.currentPage = 1;
  }

  getPaginatedVideos() {
    const start = (this.currentPage - 1) * this.pageSize;
    const end = start + this.pageSize;
    return this.filteredVideos.slice(start, end);
  }

  getTotalPages() {
    return Math.ceil(this.filteredVideos.length / this.pageSize) || 1;
  }

  getSourceInfo(video) {
    if (this.activeSite === 'missav') {
      return { label: 'MissAV', className: 'favorites' };
    }

    if (isMergedView(this.activeSite)) {
      if (video.inMissav && (video.inJableFavorites || video.inJableWatchLater)) {
        return { label: '双站', className: 'both' };
      }
      if (video.inMissav) return { label: 'MissAV', className: 'favorites' };
      if (video.inJableFavorites && video.inJableWatchLater) {
        return { label: '双来源', className: 'both' };
      }
      if (video.inJableWatchLater) return { label: '稍后观看', className: 'watch-later' };
      return { label: '收藏', className: 'favorites' };
    }

    const inFavorites = hasSource(video, 'favorites', this.activeSite);
    const inWatchLater = hasSource(video, 'watchLater', this.activeSite);

    if (inFavorites && inWatchLater) {
      return { label: '双来源', className: 'both' };
    }

    if (inWatchLater) {
      return { label: '稍后观看', className: 'watch-later' };
    }

    return { label: '收藏', className: 'favorites' };
  }

  getEmptyStateDescription() {
    if (isMergedView(this.activeSite)) {
      return '请先到 Jable 或 MissAV 同步收藏数据，同番号会自动合并展示';
    }

    if (this.activeSite === 'missav') {
      return '请到 MissAV 的 /saved 页面同步数据';
    }

    if (this.sourceFilter === 'watchLater') {
      return '请到 Jable 稍后观看页面获取数据';
    }

    return '请到 Jable 收藏页面获取数据';
  }

  getSourceActionLabel(pageType = 'favorites') {
    return pageType === 'watchLater' ? '删除稍后观看' : '删除收藏';
  }

  getSourceRemovalSuccessMessage(pageType = 'favorites') {
    return pageType === 'watchLater' ? '已从 Jable 稍后观看移除' : '已从 Jable 收藏移除';
  }

  getRemovalKey(url, pageType) {
    return `${url}::${pageType}`;
  }

  isRemovalPending(url, pageType) {
    return this.pendingRemovals.has(this.getRemovalKey(url, pageType));
  }

  isVideoRemovalPending(url) {
    return this.isRemovalPending(url, 'favorites') || this.isRemovalPending(url, 'watchLater');
  }

  getJableRemovalActions(video) {
    if (this.activeSite !== 'jable') {
      return [];
    }

    const actions = [];
    if (hasSource(video, 'favorites', this.activeSite)) {
      actions.push('favorites');
    }
    if (hasSource(video, 'watchLater', this.activeSite)) {
      actions.push('watchLater');
    }
    return actions;
  }

  renderJableRemovalActions(video) {
    if (this.activeSite !== 'jable') {
      return '';
    }

    const url = video.url || '';
    const actions = this.getJableRemovalActions(video);
    if (!url || !actions.length) {
      return '';
    }

    const disableAll = this.isVideoRemovalPending(url);
    const safeUrl = SharedUtils.escapeHtml(url);
    return `
      <div class="video-actions">
        ${actions.map(pageType => {
          const pending = this.isRemovalPending(url, pageType);
          return `
            <button
              class="video-remove-btn${pending ? ' pending' : ''}"
              data-url="${safeUrl}"
              data-page-type="${pageType}"
              data-site="jable"
              ${disableAll ? 'disabled' : ''}
            >
              ${pending ? '删除中...' : this.getSourceActionLabel(pageType)}
            </button>
          `;
        }).join('')}
      </div>
    `;
  }

  // 合并视图：按各站实际来源分别渲染 Jable / MissAV 移除按钮
  renderMergedRemovalActions(video) {
    const buttons = [];

    if (video.jableUrl && video.inJableFavorites) {
      const pending = this.isRemovalPending(video.jableUrl, 'favorites');
      buttons.push(`
        <button
          class="video-remove-btn${pending ? ' pending' : ''}"
          data-url="${SharedUtils.escapeHtml(video.jableUrl)}"
          data-page-type="favorites"
          data-site="jable"
          ${pending ? 'disabled' : ''}
        >
          ${pending ? '删除中...' : '删除 Jable 收藏'}
        </button>
      `);
    }

    if (video.jableUrl && video.inJableWatchLater) {
      const pending = this.isRemovalPending(video.jableUrl, 'watchLater');
      buttons.push(`
        <button
          class="video-remove-btn${pending ? ' pending' : ''}"
          data-url="${SharedUtils.escapeHtml(video.jableUrl)}"
          data-page-type="watchLater"
          data-site="jable"
          ${pending ? 'disabled' : ''}
        >
          ${pending ? '删除中...' : '删除 Jable 稍后观看'}
        </button>
      `);
    }

    if (video.missavUrl && video.inMissav) {
      const pending = this.isRemovalPending(video.missavUrl, 'favorites');
      buttons.push(`
        <button
          class="video-remove-btn${pending ? ' pending' : ''}"
          data-url="${SharedUtils.escapeHtml(video.missavUrl)}"
          data-page-type="favorites"
          data-site="missav"
          ${pending ? 'disabled' : ''}
        >
          ${pending ? '官网确认中...' : '取消 MissAV 收藏'}
        </button>
      `);
    }

    if (!buttons.length) return '';
    return `<div class="video-actions">${buttons.join('')}</div>`;
  }

  renderMissavRemovalActions(video) {
    if (this.activeSite !== 'missav' || !video.url) return '';
    const pending = this.isRemovalPending(video.url, 'favorites');
    const safeUrl = SharedUtils.escapeHtml(video.url);
    return `
      <div class="video-actions">
        <button
          class="video-remove-btn${pending ? ' pending' : ''}"
          data-url="${safeUrl}"
          data-page-type="favorites"
          data-site="missav"
          ${pending ? 'disabled' : ''}
        >
          ${pending ? '官网确认中...' : '从 MissAV 官网取消收藏'}
        </button>
      </div>
    `;
  }

  renderRemovalActions(video) {
    if (isMergedView(this.activeSite)) {
      return this.renderMergedRemovalActions(video);
    }
    return this.activeSite === 'missav'
      ? this.renderMissavRemovalActions(video)
      : this.renderJableRemovalActions(video);
  }

  getFriendlyRemovalError(error) {
    const siteLabel = getSiteLabel(this.activeSite);
    const message = error?.message || `${siteLabel} 删除失败`;
    if (message.includes('登录') || message.toLowerCase().includes('login')) {
      return `${siteLabel} 删除失败，请确认已登录网站`;
    }
    return message;
  }

  renderVideoList() {
    const videos = this.getPaginatedVideos();

    if (this.filteredVideos.length === 0) {
      this.videoListEl.innerHTML = `
        <div class="empty-state">
          <svg class="empty-state-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5">
            <path d="M7 4v16M17 4v16M3 8h4m10 0h4M3 12h18M3 16h4m10 0h4M4 20h16a1 1 0 001-1V5a1 1 0 00-1-1H4a1 1 0 00-1 1v14a1 1 0 001 1z"/>
          </svg>
          <h3>暂无收藏</h3>
          <p>${this.getEmptyStateDescription()}</p>
        </div>
      `;
      this.updatePagination();
      return;
    }

    this.videoListEl.innerHTML = videos.map(video => {
      const source = this.getSourceInfo(video);
      const cardUrl = video.primaryUrl || video.url || '';
      const coverSrc = video.coverImg || video.imgDataSrc || video.imgSrc || '';
      const cardTitle = video.title || video.detailTitle || '';
      const previewSrc = video.previewUrl || video.preview || '';
      return `
        <div class="video-card" data-url="${SharedUtils.escapeHtml(cardUrl)}">
          <div class="video-thumb">
            <img src="${SharedUtils.escapeHtml(coverSrc)}" alt="${SharedUtils.escapeHtml(video.videoId || '')}" loading="lazy">
            ${previewSrc ? `<video class="video-preview" src="${SharedUtils.escapeHtml(previewSrc)}" muted loop preload="none"></video>` : ''}
          </div>
          <div class="video-content">
          <div class="video-title" title="${SharedUtils.escapeHtml(cardTitle)}">${SharedUtils.escapeHtml(cardTitle || '无标题')}</div>
            <div class="video-meta">
              <div class="video-tags">
                <span class="video-id-tag">${SharedUtils.escapeHtml(video.videoId || '未知')}</span>
                <span class="video-source-badge ${source.className}">${source.label}</span>
              </div>
            </div>
            ${this.renderRemovalActions(video)}
          </div>
        </div>
      `;
    }).join('');

    this.videoListEl.querySelectorAll('.video-card').forEach(card => {
      // 封面加载失败时用番号占位，避免破图
      const thumb = card.querySelector('.video-thumb');
      const img = thumb?.querySelector('img');
      if (img) {
        img.addEventListener('error', () => {
          if (!img.isConnected) return;
          const placeholder = document.createElement('div');
          placeholder.className = 'thumb-fallback';
          placeholder.textContent = card.querySelector('.video-id-tag')?.textContent || '无封面';
          img.replaceWith(placeholder);
        }, { once: true });
      }

      const preview = card.querySelector('video');
      if (preview) {
        card.addEventListener('mouseenter', () => {
          preview.play().catch(() => {});
        });

        card.addEventListener('mouseleave', () => {
          preview.pause();
          preview.currentTime = 0;
        });
      }

      card.addEventListener('click', () => {
        const url = card.dataset.url;
        if (url) window.open(url, '_blank');
      });
    });

    this.videoListEl.querySelectorAll('.video-remove-btn').forEach(button => {
      button.addEventListener('click', (event) => {
        event.preventDefault();
        event.stopPropagation();
        const buttonSite = button.dataset.site || (this.activeSite === 'missav' ? 'missav' : 'jable');
        if (buttonSite === 'missav') {
          this.removeMissavFavorite(button.dataset.url);
        } else {
          this.removeJableVideoSource(button.dataset.url, button.dataset.pageType);
        }
      });
    });

    this.updatePagination();
  }

  updatePagination() {
    const totalPages = this.getTotalPages();
    this.pageInfoEl.textContent = `${this.currentPage} / ${totalPages}`;
    this.prevBtnEl.disabled = this.currentPage <= 1;
    this.nextBtnEl.disabled = this.currentPage >= totalPages;
  }

  updateStats() {
    this.totalCountEl.textContent = this.allVideos.length;
    this.displayCountEl.textContent = this.filteredVideos.length;
  }

  refresh() {
    this.applyFiltersAndSort();
    this.renderVideoList();
    this.updateStats();
  }

  async setSite(site) {
    if (!site || site === this.activeSite) return;
    this.activeSite = site;
    clearTimeout(this.searchDebounceTimer);
    this.sourceFilter = 'all';
    this.searchKeyword = '';
    this.searchInputEl.value = '';
    this.currentPage = 1;
    this.renderSiteState();
    await this.loadVideos();
  }

  setSourceFilter(source) {
    if (this.activeSite === 'missav') return;
    this.sourceFilter = source;
    this.sourceTabsEl.querySelectorAll('.source-tab').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.source === source);
    });
    this.refresh();
  }

  async removeJableVideoSource(url, pageType) {
    if ((this.activeSite !== 'jable' && !isMergedView(this.activeSite)) || !url || !pageType) {
      return;
    }

    const key = this.getRemovalKey(url, pageType);
    if (this.pendingRemovals.has(key)) {
      return;
    }

    this.pendingRemovals.add(key);
    this.renderVideoList();

    try {
      await removeJableVideoSourceRemotely(url, pageType);
      await this.loadVideos();
      this.showToast(this.getSourceRemovalSuccessMessage(pageType), 'success');
    } catch (error) {
      console.error('Jable 官网删除失败:', error);
      this.showToast(this.getFriendlyRemovalError(error), 'error');
    } finally {
      this.pendingRemovals.delete(key);
      this.renderVideoList();
    }
  }

  async removeMissavFavorite(url) {
    if ((this.activeSite !== 'missav' && !isMergedView(this.activeSite)) || !url) return;
    const key = this.getRemovalKey(url, 'favorites');
    if (this.pendingRemovals.has(key)) return;
    if (!confirm('将同时从 MissAV 官网取消收藏。官网确认成功后，本地记录才会删除。继续吗？')) return;

    this.pendingRemovals.add(key);
    this.renderVideoList();
    try {
      await removeMissavFavoriteRemotely(url);
      await this.loadVideos();
      this.showToast('已从 MissAV 官网取消收藏', 'success');
    } catch (error) {
      console.error('MissAV 官网取消收藏失败:', error);
      this.showToast(this.getFriendlyRemovalError(error), 'error');
    } finally {
      this.pendingRemovals.delete(key);
      this.renderVideoList();
    }
  }

  setSort(field, order) {
    this.sortField = field;
    this.sortOrder = order;
    this.refresh();
  }

  setPage(page) {
    const totalPages = this.getTotalPages();
    if (page < 1) page = 1;
    if (page > totalPages) page = totalPages;
    this.currentPage = page;
    this.renderVideoList();
    this.updatePagination();
  }

  setPageSize(size) {
    this.pageSize = parseInt(size, 10);
    this.currentPage = 1;
    this.renderVideoList();
    this.updatePagination();
  }

  setSearch(keyword) {
    this.searchKeyword = keyword;
    this.refresh();
  }

  async exportData() {
    if (isMergedView(this.activeSite)) {
      this.showToast('合并视图不支持导出，请切换到具体站点后操作', 'error');
      return;
    }
    try {
      const videos = this.allVideos;
      const blob = new Blob([JSON.stringify(videos, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${this.activeSite}-favorites-${new Date().toISOString().split('T')[0]}.json`;
      a.click();
      URL.revokeObjectURL(url);
      this.showToast(`已导出 ${videos.length} 条数据`, 'success');
    } catch (error) {
      console.error('导出失败:', error);
      this.showToast('导出失败', 'error');
    }
  }

  async importData() {
    if (isMergedView(this.activeSite)) {
      this.showToast('合并视图不支持导入，请切换到具体站点后操作', 'error');
      return;
    }
    const file = this.importFileEl.files[0];
    if (!file) {
      this.showToast('请选择文件', 'error');
      return;
    }

    try {
      const text = await file.text();
      const parsed = JSON.parse(text);
      const { videos, rejectedCount } = SharedUtils.sanitizeImportedVideos(parsed, { site: this.activeSite });

      if (!videos.length) {
        throw new Error('没有可导入的有效记录');
      }

      const rejectedNote = rejectedCount > 0 ? `，跳过 ${rejectedCount} 条无效记录` : '';
      if (confirm(`将导入 ${videos.length} 条 ${getSiteLabel(this.activeSite)} 数据${rejectedNote}，确定继续吗？`)) {
        await importVideosToDB(videos, this.activeSite);
        await this.loadVideos();
        this.showToast(`成功导入 ${videos.length} 条数据${rejectedNote}`, 'success');
      }
    } catch (error) {
      console.error('导入失败:', error);
      this.showToast('导入失败: ' + error.message, 'error');
    } finally {
      this.importFileEl.value = '';
    }
  }

  async clearData() {
    if (isMergedView(this.activeSite)) {
      this.showToast('合并视图不支持清空，请切换到具体站点后操作', 'error');
      return;
    }
    const siteLabel = getSiteLabel(this.activeSite);
    if (!confirm(`确定要清空 ${siteLabel} 的所有收藏数据吗？此操作不可恢复！`)) return;
    if (!confirm(`再次确认：${siteLabel} 数据将被永久删除！`)) return;

    try {
      await clearAllVideosFromDB(this.activeSite);
      await this.loadVideos();
      this.showToast('已清空当前站点数据', 'success');
    } catch (error) {
      console.error('清空失败:', error);
      this.showToast('清空失败', 'error');
    }
  }

  bindEvents() {
    chrome.runtime.onMessage.addListener((request) => {
      this.handleRuntimeMessage(request);
    });

    window.addEventListener('focus', () => {
      this.scheduleMissavReload();
    });

    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) this.scheduleMissavReload();
    });

    this.siteTabsEl.addEventListener('click', async (event) => {
      const btn = event.target.closest('.site-tab');
      if (!btn) return;
      await this.setSite(btn.dataset.site);
    });

    this.sourceTabsEl.addEventListener('click', (event) => {
      const btn = event.target.closest('.source-tab');
      if (btn) this.setSourceFilter(btn.dataset.source);
    });

    // 搜索防抖：大数据量（数千条）下避免每次击键全量过滤+重排
    this.searchInputEl.addEventListener('input', (event) => {
      clearTimeout(this.searchDebounceTimer);
      const value = event.target.value;
      this.searchDebounceTimer = setTimeout(() => {
        this.setSearch(value);
      }, 200);
    });

    this.sortSelectEl.addEventListener('change', (event) => {
      const [field, order] = event.target.value.split('-');
      this.setSort(field, order);
    });

    this.prevBtnEl.addEventListener('click', () => {
      this.setPage(this.currentPage - 1);
    });

    this.nextBtnEl.addEventListener('click', () => {
      this.setPage(this.currentPage + 1);
    });

    this.pageSizeEl.addEventListener('change', (event) => {
      this.setPageSize(event.target.value);
    });

    document.getElementById('export-data').addEventListener('click', () => {
      this.exportData();
    });

    document.getElementById('import-data').addEventListener('click', () => {
      this.importFileEl.click();
    });

    this.importFileEl.addEventListener('change', () => {
      this.importData();
    });

    document.getElementById('clear-data').addEventListener('click', () => {
      this.clearData();
    });
  }

  showToast(message, type) {
    this.toastEl.textContent = message;
    this.toastEl.className = `toast ${type} show`;
    setTimeout(() => {
      this.toastEl.className = 'toast';
    }, 3000);
  }
}

if (typeof document !== 'undefined') {
  document.addEventListener('DOMContentLoaded', () => {
    new OptionsManager();
  });
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { OptionsManager };
}
