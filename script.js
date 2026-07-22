// script.js

// --- State Management ---
const AppState = {
    currentPlaylist: null,
    videos: [],
    progress: { completed: [], favorites: [], notes: {} },
    history: [],
    filters: { search: '', status: 'all', sort: 'default' },
    
    init() {
        this.loadTheme();
        this.loadHistory();
        this.attachEventListeners();
    },

    saveProgress() {
        if (!this.currentPlaylist) return;
        localStorage.setItem(`yt_tracker_${this.currentPlaylist.id}`, JSON.stringify(this.progress));
        this.updateHistory();
    },

    loadProgress(playlistId) {
        const saved = localStorage.getItem(`yt_tracker_${playlistId}`);
        if (saved) {
            this.progress = JSON.parse(saved);
        } else {
            this.progress = { completed: [], favorites: [], notes: {} };
        }
    },

    updateHistory() {
        if (!this.currentPlaylist) return;
        const entry = {
            id: this.currentPlaylist.id,
            title: this.currentPlaylist.title,
            thumbnail: this.currentPlaylist.thumbnail,
            timestamp: Date.now()
        };
        this.history = this.history.filter(h => h.id !== entry.id);
        this.history.unshift(entry);
        if (this.history.length > 10) this.history.pop();
        localStorage.setItem('yt_tracker_history', JSON.stringify(this.history));
        UI.renderHistory();
    },

    loadHistory() {
        const saved = localStorage.getItem('yt_tracker_history');
        if (saved) this.history = JSON.parse(saved);
        UI.renderHistory();
    },

    loadTheme() {
        const theme = localStorage.getItem('yt_tracker_theme') || 'dark';
        document.documentElement.setAttribute('data-theme', theme);
    },

    toggleTheme() {
        const current = document.documentElement.getAttribute('data-theme');
        const next = current === 'dark' ? 'light' : 'dark';
        document.documentElement.setAttribute('data-theme', next);
        localStorage.setItem('yt_tracker_theme', next);
    },

    attachEventListeners() {
        document.getElementById('theme-toggle').addEventListener('click', () => this.toggleTheme());
        document.getElementById('load-btn').addEventListener('click', () => this.handleLoadPlaylist());
        document.getElementById('playlist-url').addEventListener('keypress', (e) => { if(e.key === 'Enter') this.handleLoadPlaylist() });
        
        // Search & Filters
        document.getElementById('search-input').addEventListener('input', (e) => { this.filters.search = e.target.value.toLowerCase(); UI.renderVideoGrid(); });
        document.getElementById('filter-select').addEventListener('change', (e) => { this.filters.status = e.target.value; UI.renderVideoGrid(); });
        document.getElementById('sort-select').addEventListener('change', (e) => { this.filters.sort = e.target.value; UI.renderVideoGrid(); });
        
        // Bulk Actions
        document.getElementById('mark-all-btn').addEventListener('click', () => this.bulkMark(true));
        document.getElementById('unmark-all-btn').addEventListener('click', () => this.bulkMark(false));
        
        // Reset
        document.getElementById('reset-btn').addEventListener('click', () => {
            if(confirm('Are you sure you want to reset all progress for this playlist?')) {
                this.progress = { completed: [], favorites: [], notes: {} };
                this.saveProgress();
                UI.renderVideoGrid();
                UI.updateDashboard();
                UI.showToast('Progress reset successfully.', 'success');
            }
        });

        // Import / Export
        document.getElementById('export-btn').addEventListener('click', () => this.exportData());
        document.getElementById('import-file').addEventListener('change', (e) => this.importData(e));

        // Note Modal
        document.getElementById('close-notes-btn').addEventListener('click', () => UI.closeModal());
        
        // Keyboard Shortcuts
        document.addEventListener('keydown', (e) => {
            if (e.ctrlKey && e.key === 'f') { e.preventDefault(); document.getElementById('search-input').focus(); }
        });
    },

    async handleLoadPlaylist(urlOverride = null) {
        const url = urlOverride || document.getElementById('playlist-url').value;
        const playlistId = Utils.extractPlaylistId(url);
        
        if (!playlistId) {
            return UI.showToast('Invalid YouTube Playlist URL', 'error');
        }
        if (!CONFIG.YOUTUBE_API_KEY || CONFIG.YOUTUBE_API_KEY === 'YOUR_YOUTUBE_API_KEY_HERE') {
            return UI.showToast('Please configure your YouTube API Key in config.js', 'error');
        }

        UI.toggleLoading(true);
        try {
            const playlistInfo = await API.getPlaylistInfo(playlistId);
            this.currentPlaylist = playlistInfo;
            
            const rawVideos = await API.getAllPlaylistItems(playlistId);
            this.videos = await API.getVideosDurations(rawVideos);
            
            this.loadProgress(playlistId);
            this.updateHistory();
            
            UI.toggleLoading(false);
            UI.showApp();
            UI.updateDashboard();
            UI.renderVideoGrid();
            UI.showToast('Playlist loaded successfully!', 'success');
            
        } catch (error) {
            UI.toggleLoading(false);
            UI.showToast(error.message, 'error');
        }
    },

    bulkMark(isComplete) {
        if (isComplete) {
            this.progress.completed = this.videos.map(v => v.id);
        } else {
            this.progress.completed = [];
        }
        this.saveProgress();
        UI.renderVideoGrid();
        UI.updateDashboard();
    },

    exportData() {
        if (!this.currentPlaylist) return UI.showToast('Load a playlist first', 'error');
        const dataStr = "data:text/json;charset=utf-8," + encodeURIComponent(JSON.stringify(this.progress));
        const dlAnchorElem = document.createElement('a');
        dlAnchorElem.setAttribute("href", dataStr);
        dlAnchorElem.setAttribute("download", `playlist_progress_${this.currentPlaylist.id}.json`);
        dlAnchorElem.click();
    },

    importData(event) {
        if (!this.currentPlaylist) {
            UI.showToast('Load a playlist first before importing progress', 'error');
            event.target.value = '';
            return;
        }
        const file = event.target.files[0];
        if (file) {
            const reader = new FileReader();
            reader.onload = (e) => {
                try {
                    const imported = JSON.parse(e.target.result);
                    if(imported.completed) {
                        this.progress = imported;
                        this.saveProgress();
                        UI.renderVideoGrid();
                        UI.updateDashboard();
                        UI.showToast('Progress imported successfully', 'success');
                    } else { throw new Error('Invalid Format'); }
                } catch (err) {
                    UI.showToast('Invalid JSON file', 'error');
                }
            };
            reader.readAsText(file);
        }
        event.target.value = '';
    }
};

// --- API Interactions ---
const API = {
    async getPlaylistInfo(id) {
        const res = await fetch(`${CONFIG.ENDPOINTS.PLAYLISTS}?part=snippet&id=${id}&key=${CONFIG.YOUTUBE_API_KEY}`);
        const data = await res.json();
        if (!data.items || data.items.length === 0) throw new Error('Playlist not found or is private.');
        const snippet = data.items[0].snippet;
        return {
            id,
            title: snippet.title,
            author: snippet.channelTitle,
            thumbnail: snippet.thumbnails.high?.url || snippet.thumbnails.default?.url,
            updatedAt: new Date(snippet.publishedAt).toLocaleDateString()
        };
    },

    async getAllPlaylistItems(playlistId) {
        let items = [];
        let nextPageToken = '';
        
        do {
            const url = `${CONFIG.ENDPOINTS.PLAYLIST_ITEMS}?part=snippet,contentDetails&maxResults=50&playlistId=${playlistId}&key=${CONFIG.YOUTUBE_API_KEY}${nextPageToken ? `&pageToken=${nextPageToken}` : ''}`;
            const res = await fetch(url);
            const data = await res.json();
            
            if (data.error) throw new Error(data.error.message);
            
            items = items.concat(data.items);
            nextPageToken = data.nextPageToken || '';
        } while (nextPageToken);

        // Filter out private/deleted videos
        return items.filter(item => item.snippet.title !== 'Private video' && item.snippet.title !== 'Deleted video');
    },

    async getVideosDurations(playlistItems) {
        const videos = [];
        // YouTube API allows max 50 IDs per request for videos endpoint
        for (let i = 0; i < playlistItems.length; i += 50) {
            const chunk = playlistItems.slice(i, i + 50);
            const ids = chunk.map(item => item.contentDetails.videoId).join(',');
            
            const res = await fetch(`${CONFIG.ENDPOINTS.VIDEOS}?part=contentDetails&id=${ids}&key=${CONFIG.YOUTUBE_API_KEY}`);
            const data = await res.json();
            
            chunk.forEach((item, index) => {
                const videoData = data.items.find(v => v.id === item.contentDetails.videoId);
                const durationIso = videoData ? videoData.contentDetails.duration : 'PT0S';
                videos.push({
                    index: i + index + 1,
                    id: item.contentDetails.videoId,
                    title: item.snippet.title,
                    thumbnail: item.snippet.thumbnails.maxres?.url || item.snippet.thumbnails.high?.url || item.snippet.thumbnails.default?.url,
                    durationIso: durationIso,
                    durationSec: Utils.parseISO8601Duration(durationIso)
                });
            });
        }
        return videos;
    }
};

// --- UI Rendering ---
const UI = {
    showApp() {
        document.getElementById('dashboard').classList.remove('hidden');
        document.getElementById('controls').classList.remove('hidden');
        document.getElementById('video-grid').classList.remove('hidden');
    },

    toggleLoading(show) {
        const loader = document.getElementById('loading-state');
        if (show) loader.classList.remove('hidden');
        else loader.classList.add('hidden');
    },

    showToast(message, type = 'info') {
        const container = document.getElementById('toast-container');
        const toast = document.createElement('div');
        toast.className = `toast toast-${type}`;
        
        const icon = type === 'success' ? '✅' : type === 'error' ? '❌' : 'ℹ️';
        toast.innerHTML = `<span>${icon}</span> <p>${message}</p>`;
        
        container.appendChild(toast);
        setTimeout(() => { if(toast.parentElement) toast.remove(); }, 3000);
    },

    updateDashboard() {
        const pl = AppState.currentPlaylist;
        document.getElementById('dash-title').textContent = pl.title;
        document.getElementById('dash-author').textContent = pl.author;
        document.getElementById('dash-thumb').src = pl.thumbnail;
        document.getElementById('dash-last-updated').textContent = `Loaded: ${new Date().toLocaleDateString()}`;

        // Bind top actions
        document.getElementById('open-playlist-btn').onclick = () => window.open(`https://www.youtube.com/playlist?list=${pl.id}`, '_blank');
        document.getElementById('copy-playlist-btn').onclick = () => {
            navigator.clipboard.writeText(`https://www.youtube.com/playlist?list=${pl.id}`);
            this.showToast('Playlist link copied!');
        };

        // Stats calculations
        const totalVids = AppState.videos.length;
        const completedVids = AppState.progress.completed.length;
        const percent = totalVids === 0 ? 0 : Math.round((completedVids / totalVids) * 100);
        
        let totalSec = 0;
        let compSec = 0;
        
        AppState.videos.forEach(v => {
            totalSec += v.durationSec;
            if (AppState.progress.completed.includes(v.id)) {
                compSec += v.durationSec;
            }
        });

        const remSec = totalSec - compSec;
        const avgSec = totalVids === 0 ? 0 : totalSec / totalVids;

        document.getElementById('stat-percentage').textContent = `${percent}%`;
        document.getElementById('main-progress').style.width = `${percent}%`;
        document.getElementById('stat-videos').textContent = `${completedVids} / ${totalVids}`;
        
        document.getElementById('stat-time').textContent = Utils.formatSecondsToReadable(compSec);
        document.getElementById('stat-remaining-time').textContent = Utils.formatSecondsToReadable(remSec);
        document.getElementById('stat-avg').textContent = Utils.formatSecondsToReadable(avgSec);
        
        // Estimated Finish (Assuming watching 2 hours a day)
        const daysToFinish = Math.ceil(remSec / (2 * 3600));
        const etaDate = new Date();
        etaDate.setDate(etaDate.getDate() + daysToFinish);
        document.getElementById('stat-eta').textContent = remSec === 0 ? 'Done!' : etaDate.toLocaleDateString();

        // Confetti Check
        if (percent === 100 && totalVids > 0 && !this.confettiFired) {
            Utils.fireConfetti();
            this.confettiFired = true;
        } else if (percent < 100) {
            this.confettiFired = false;
        }
    },

    renderVideoGrid() {
        const grid = document.getElementById('video-grid');
        grid.innerHTML = '';
        const template = document.getElementById('video-card-template');

        // Apply Filters & Sorting
        let displayVideos = [...AppState.videos];
        
        // Search
        if (AppState.filters.search) {
            displayVideos = displayVideos.filter(v => v.title.toLowerCase().includes(AppState.filters.search));
        }
        
        // Status Filter
        if (AppState.filters.status === 'completed') {
            displayVideos = displayVideos.filter(v => AppState.progress.completed.includes(v.id));
        } else if (AppState.filters.status === 'pending') {
            displayVideos = displayVideos.filter(v => !AppState.progress.completed.includes(v.id));
        } else if (AppState.filters.status === 'favorites') {
            displayVideos = displayVideos.filter(v => AppState.progress.favorites.includes(v.id));
        }

        // Sort
        switch (AppState.filters.sort) {
            case 'az': displayVideos.sort((a,b) => a.title.localeCompare(b.title)); break;
            case 'za': displayVideos.sort((a,b) => b.title.localeCompare(a.title)); break;
            case 'duration-asc': displayVideos.sort((a,b) => a.durationSec - b.durationSec); break;
            case 'duration-desc': displayVideos.sort((a,b) => b.durationSec - a.durationSec); break;
            default: displayVideos.sort((a,b) => a.index - b.index); // Default index
        }

        displayVideos.forEach(video => {
            const clone = template.content.cloneNode(true);
            const card = clone.querySelector('.video-card');
            
            const isCompleted = AppState.progress.completed.includes(video.id);
            const isFav = AppState.progress.favorites.includes(video.id);
            const hasNote = !!AppState.progress.notes[video.id];

            if (isCompleted) card.classList.add('completed-card');

            clone.querySelector('.card-thumb').src = video.thumbnail;
            clone.querySelector('.card-duration').textContent = Utils.formatSecondsToTime(video.durationSec);
            clone.querySelector('.card-number').textContent = `#${video.index}`;
            clone.querySelector('.card-title').textContent = video.title;
            
            const checkbox = clone.querySelector('.video-checkbox');
            checkbox.checked = isCompleted;
            
            // Events
            checkbox.addEventListener('change', (e) => {
                if(e.target.checked) {
                    AppState.progress.completed.push(video.id);
                    card.classList.add('completed-card');
                } else {
                    AppState.progress.completed = AppState.progress.completed.filter(id => id !== video.id);
                    card.classList.remove('completed-card');
                }
                AppState.saveProgress();
                this.updateDashboard();
            });

            clone.querySelector('.card-thumb-container').addEventListener('click', () => {
                window.open(`https://www.youtube.com/watch?v=${video.id}&list=${AppState.currentPlaylist.id}`, '_blank');
            });

            // Action Icons
            const favBtn = clone.querySelector('.fav-btn');
            if (isFav) favBtn.classList.add('active');
            favBtn.addEventListener('click', () => {
                if(AppState.progress.favorites.includes(video.id)) {
                    AppState.progress.favorites = AppState.progress.favorites.filter(id => id !== video.id);
                    favBtn.classList.remove('active');
                } else {
                    AppState.progress.favorites.push(video.id);
                    favBtn.classList.add('active');
                }
                AppState.saveProgress();
            });

            const copyBtn = clone.querySelector('.copy-btn');
            copyBtn.addEventListener('click', () => {
                navigator.clipboard.writeText(`https://www.youtube.com/watch?v=${video.id}`);
                this.showToast('Video link copied!');
            });

            const noteBtn = clone.querySelector('.note-btn');
            if(hasNote) noteBtn.classList.add('has-note');
            noteBtn.addEventListener('click', () => this.openNoteModal(video.id, noteBtn));

            grid.appendChild(clone);
        });

        if (displayVideos.length === 0) {
            grid.innerHTML = '<p style="grid-column: 1/-1; text-align:center; color:var(--text-secondary);">No videos match your filters.</p>';
        }
    },

    renderHistory() {
        const list = document.getElementById('history-list');
        list.innerHTML = '';
        AppState.history.forEach(item => {
            const li = document.createElement('li');
            li.className = 'history-item';
            li.innerHTML = `
                <img src="${item.thumbnail}" alt="thumb">
                <p>${item.title}</p>
            `;
            li.addEventListener('click', () => {
                document.getElementById('playlist-url').value = `https://www.youtube.com/playlist?list=${item.id}`;
                AppState.handleLoadPlaylist(`https://www.youtube.com/playlist?list=${item.id}`);
            });
            list.appendChild(li);
        });
    },

    openNoteModal(videoId, btnElem) {
        const modal = document.getElementById('notes-modal');
        const input = document.getElementById('video-note-input');
        const saveBtn = document.getElementById('save-notes-btn');
        
        input.value = AppState.progress.notes[videoId] || '';
        modal.classList.remove('hidden');
        input.focus();

        saveBtn.onclick = () => {
            const note = input.value.trim();
            if(note) {
                AppState.progress.notes[videoId] = note;
                btnElem.classList.add('has-note');
            } else {
                delete AppState.progress.notes[videoId];
                btnElem.classList.remove('has-note');
            }
            AppState.saveProgress();
            this.closeModal();
            this.showToast('Note saved!', 'success');
        };
    },

    closeModal() {
        document.getElementById('notes-modal').classList.add('hidden');
    }
};

// --- Utilities ---
const Utils = {
    extractPlaylistId(url) {
        const regExp = /[?&]list=([^#\&\?]+)/;
        const match = url.match(regExp);
        return (match && match[1]) ? match[1] : null;
    },

    parseISO8601Duration(duration) {
        const match = duration.match(/PT(\d+H)?(\d+M)?(\d+S)?/);
        if (!match) return 0;
        const hours = (parseInt(match[1]) || 0);
        const minutes = (parseInt(match[2]) || 0);
        const seconds = (parseInt(match[3]) || 0);
        return hours * 3600 + minutes * 60 + seconds;
    },

    formatSecondsToTime(seconds) {
        if(isNaN(seconds)) return "00:00";
        const h = Math.floor(seconds / 3600);
        const m = Math.floor((seconds % 3600) / 60);
        const s = Math.floor(seconds % 60);
        
        if (h > 0) return `${h}:${m.toString().padStart(2, '0')}:${s.toString().padStart(2, '0')}`;
        return `${m}:${s.toString().padStart(2, '0')}`;
    },

    formatSecondsToReadable(seconds) {
        if(isNaN(seconds)) return "0h 0m";
        const h = Math.floor(seconds / 3600);
        const m = Math.floor((seconds % 3600) / 60);
        return `${h}h ${m}m`;
    },

    fireConfetti() {
        const colors = ['#6366f1', '#10b981', '#ef4444', '#f59e0b', '#8b5cf6'];
        for(let i=0; i<150; i++) {
            const conf = document.createElement('div');
            conf.className = 'confetti';
            conf.style.left = Math.random() * 100 + 'vw';
            conf.style.backgroundColor = colors[Math.floor(Math.random() * colors.length)];
            conf.style.animationDuration = (Math.random() * 3 + 2) + 's';
            conf.style.opacity = Math.random();
            document.body.appendChild(conf);
            setTimeout(() => { if(conf.parentNode) conf.remove(); }, 5000);
        }
    }
};

// Initialize App
document.addEventListener('DOMContentLoaded', () => {
    AppState.init();
});