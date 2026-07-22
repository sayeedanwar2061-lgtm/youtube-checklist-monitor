// app.js (Loaded with type="module" in HTML)

// 1. IMPORT FIREBASE SDKs
import { initializeApp } from "https://www.gstatic.com/firebasejs/10.8.0/firebase-app.js";
import { getFirestore, doc, setDoc, getDoc, updateDoc, collection, getDocs, deleteDoc } 
from "https://www.gstatic.com/firebasejs/10.8.0/firebase-firestore.js";
import { getAuth, signInWithPopup, GoogleAuthProvider, signOut, onAuthStateChanged }
from "https://www.gstatic.com/firebasejs/10.8.0/firebase-auth.js";

// ==========================================
// 2. CONFIGURATION & FIREBASE INITIALIZATION
// ==========================================
const YOUTUBE_API_KEY = "AIzaSyDZvacqnBEb7Al4PfT2UKVb5SC8I7vvPjI";

const firebaseConfig = {
  apiKey: "AIzaSyDwjsB-WUoG0MEFGJL6986jR_DBZk8g9hE",
  authDomain: "checklist-6e974.firebaseapp.com",
  projectId: "checklist-6e974",
  storageBucket: "checklist-6e974.firebasestorage.app",
  messagingSenderId: "229432665985",
  appId: "1:229432665985:web:3e0c1c775fec1fbf162a80",
  measurementId: "G-B3RM86SDG3"
};

// Initialize Firebase & Services
const app = initializeApp(firebaseConfig);
const db = getFirestore(app);
const auth = getAuth(app);
const provider = new GoogleAuthProvider();

// ==========================================
// 3. STATE MANAGEMENT
// ==========================================
const State = {
    user: null, // Scoped authenticated user details
    playlists: [], // All saved playlists metadata
    currentPlaylist: null, // Currently viewed playlist
    currentVideos: [], // Videos of the current playlist
    filters: { search: '', status: 'all', sort: 'default' },
    viewType: 'grid' // Layout style: 'grid' or 'list'
};

// ==========================================
// 4. YOUTUBE API FETCHER
// ==========================================
const YT = {
    async getPlaylistMeta(id) {
        const url = `https://www.googleapis.com/youtube/v3/playlists?part=snippet&id=${id}&key=${YOUTUBE_API_KEY}`;
        const res = await fetch(url);
        const data = await res.json();
        if (!data.items || data.items.length === 0) throw new Error("Playlist not found or private.");
        return data.items[0].snippet;
    },

    async getAllVideos(playlistId) {
        let items = [];
        let nextPage = '';
        
        // Fetch all video IDs inside the playlist (Handles Pagination up to 50 items/page)
        do {
            const url = `https://www.googleapis.com/youtube/v3/playlistItems?part=snippet,contentDetails&maxResults=50&playlistId=${playlistId}&key=${YOUTUBE_API_KEY}${nextPage ? `&pageToken=${nextPage}` : ''}`;
            const res = await fetch(url);
            const data = await res.json();
            if (data.error) throw new Error(data.error.message);
            
            items = items.concat(data.items);
            nextPage = data.nextPageToken || '';
        } while (nextPage);

        // Filter out private/deleted videos
        items = items.filter(item => item.snippet.title !== 'Private video' && item.snippet.title !== 'Deleted video');

        // Fetch exact durations (YouTube requires a separate endpoint for this)
        const videos = [];
        for (let i = 0; i < items.length; i += 50) {
            const chunk = items.slice(i, i + 50);
            const ids = chunk.map(item => item.contentDetails.videoId).join(',');
            
            const res = await fetch(`https://www.googleapis.com/youtube/v3/videos?part=contentDetails&id=${ids}&key=${YOUTUBE_API_KEY}`);
            const data = await res.json();
            
            chunk.forEach((item, index) => {
                const videoData = data.items.find(v => v.id === item.contentDetails.videoId);
                const isoDuration = videoData ? videoData.contentDetails.duration : 'PT0S';
                const durationSec = Utils.parseISO8601Duration(isoDuration);
                
                videos.push({
                    index: i + index + 1,
                    id: item.contentDetails.videoId,
                    title: item.snippet.title,
                    thumbnail: item.snippet.thumbnails.maxres?.url || item.snippet.thumbnails.high?.url || item.snippet.thumbnails.default?.url,
                    durationStr: Utils.parseISO(isoDuration),
                    durationSec: durationSec,
                    watched: false,
                    favorite: false,
                    note: ""
                });
            });
        }
        return videos;
    }
};

// ==========================================
// 5. FIRESTORE DATABASE MANAGER (USER SCOPED)
// ==========================================
const DB = {
    // Stores the whole playlist (meta + video array) under user subcollection.
    async savePlaylist(playlistId, meta, videos) {
        if (!State.user) throw new Error("Authenticated user not found.");
        const payload = {
            id: playlistId,
            title: meta.title,
            channel: meta.channelTitle,
            thumbnail: meta.thumbnails.high?.url || meta.thumbnails.default?.url,
            totalVideos: videos.length,
            videos: videos,
            lastUpdated: new Date().toISOString()
        };
        await setDoc(doc(db, "users", State.user.uid, "playlists", playlistId), payload);
        return payload;
    },

    async loadAllPlaylists() {
        if (!State.user) return [];
        const querySnapshot = await getDocs(collection(db, "users", State.user.uid, "playlists"));
        const data = [];
        querySnapshot.forEach((doc) => data.push(doc.data()));
        return data;
    },

    async getPlaylist(playlistId) {
        if (!State.user) return null;
        const docSnap = await getDoc(doc(db, "users", State.user.uid, "playlists", playlistId));
        return docSnap.exists() ? docSnap.data() : null;
    },

    async updateProgress(playlistId, videosArray) {
        if (!State.user) return;
        await updateDoc(doc(db, "users", State.user.uid, "playlists", playlistId), { videos: videosArray });
    },

    async deletePlaylist(playlistId) {
        if (!State.user) return;
        await deleteDoc(doc(db, "users", State.user.uid, "playlists", playlistId));
    }
};

// ==========================================
// 6. UI MANAGER & LOGIC
// ==========================================
const UI = {
    progressChart: null,
    durationChart: null,

    init() {
        const theme = localStorage.getItem('yt_theme') || 'dark';
        document.documentElement.setAttribute('data-theme', theme);
        
        // Load target hours limit setting
        const savedHours = localStorage.getItem('yt_study_hours') || '1.0';
        document.getElementById('study-hours-input').value = savedHours;

        this.bindEvents();
        this.setupAuthListener();
        this.setupScrollListener();
    },

    setupAuthListener() {
        onAuthStateChanged(auth, async (user) => {
            if (user) {
                State.user = user;
                
                // Show core app, hide login overlay
                document.getElementById('login-view').classList.add('hidden');
                document.getElementById('app-container').classList.remove('hidden');
                
                // Set profile picture and username in sidebar
                document.getElementById('user-avatar').src = user.photoURL || 'https://lh3.googleusercontent.com/a/default-user';
                document.getElementById('user-name').textContent = user.displayName || 'Google User';
                
                this.showLoader("Loading your playlists...");
                try {
                    State.playlists = await DB.loadAllPlaylists();
                    this.showDashboard();
                } catch(e) {
                    this.showToast("Failed to connect to database.", "error");
                } finally {
                    this.hideLoader();
                }
            } else {
                State.user = null;
                State.playlists = [];
                State.currentPlaylist = null;
                State.currentVideos = [];
                
                // Show login overlay, hide core app
                document.getElementById('login-view').classList.remove('hidden');
                document.getElementById('app-container').classList.add('hidden');
            }
        });
    },

    setupScrollListener() {
        // Sticky Header Collapse animation on scroll
        window.addEventListener('scroll', () => {
            const header = document.querySelector('.playlist-header');
            const plView = document.getElementById('playlist-view');
            if (!header || plView.classList.contains('hidden')) return;

            // Offset top check is larger on mobile (60px top bar)
            const threshold = window.innerWidth <= 768 ? 10 : 80;
            if (window.scrollY > threshold) {
                header.classList.add('shrink-header');
            } else {
                header.classList.remove('shrink-header');
            }
        });
    },

    bindEvents() {
        // Mobile Hamburger menu drawer toggling
        document.getElementById('mobile-menu-btn').onclick = (e) => {
            e.stopPropagation();
            document.getElementById('sidebar-menu-content').classList.toggle('open');
        };

        // Close sidebar menu drawer on document click (outside drawer)
        document.addEventListener('click', (e) => {
            const menu = document.getElementById('sidebar-menu-content');
            const toggleBtn = document.getElementById('mobile-menu-btn');
            if (menu && menu.classList.contains('open') && !menu.contains(e.target) && e.target !== toggleBtn) {
                menu.classList.remove('open');
            }
        });

        // Auth Triggers
        document.getElementById('login-btn').onclick = async () => {
            this.showLoader("Signing in...");
            try {
                await signInWithPopup(auth, provider);
                this.showToast("Signed in successfully!");
            } catch (err) {
                this.showToast("Authentication Failed: " + err.message, "error");
            } finally {
                this.hideLoader();
            }
        };

        document.getElementById('signout-btn').onclick = async () => {
            this.showLoader("Signing out...");
            try {
                await signOut(auth);
                this.showToast("Signed out successfully.");
            } catch (err) {
                this.showToast("Signout Failed: " + err.message, "error");
            } finally {
                this.hideLoader();
            }
        };

        // Theme Toggle
        document.getElementById('theme-toggle').onclick = () => {
            const current = document.documentElement.getAttribute('data-theme');
            const next = current === 'dark' ? 'light' : 'dark';
            document.documentElement.setAttribute('data-theme', next);
            localStorage.setItem('yt_theme', next);
            
            // Re-render charts to adjust text colors
            const analyticsCard = document.getElementById('analytics-card');
            if (analyticsCard.classList.contains('active')) {
                this.renderCharts();
            }
        };

        // Navigation
        document.getElementById('nav-home').onclick = () => this.showDashboard();
        
        // Sidebar New Playlist Modal Trigger
        document.getElementById('btn-new-playlist').onclick = () => {
            const modal = document.getElementById('import-modal');
            modal.classList.remove('hidden');
            document.getElementById('playlist-url').focus();
            
            // Auto close mobile drawer
            document.getElementById('sidebar-menu-content').classList.remove('open');
        };

        // Close Import Modal Helpers
        const closeImportModal = () => {
            document.getElementById('import-modal').classList.add('hidden');
        };
        document.getElementById('close-import-btn').onclick = closeImportModal;
        document.getElementById('import-modal').onclick = (e) => {
            if (e.target === document.getElementById('import-modal')) {
                closeImportModal();
            }
        };
        
        // Import Playlist Submission
        document.getElementById('import-btn').onclick = async () => {
            const url = document.getElementById('playlist-url').value;
            const id = Utils.extractID(url);
            if (!id) return this.showToast("Invalid YouTube URL", "error");
            
            this.showLoader("Checking Database...");
            try {
                let plData = await DB.getPlaylist(id);
                
                if (!plData) {
                    this.showLoader("Fetching metadata from YouTube...");
                    const meta = await YT.getPlaylistMeta(id);
                    this.showLoader(`Importing videos (Total: ${meta.title})...`);
                    const videos = await YT.getAllVideos(id);
                    plData = await DB.savePlaylist(id, meta, videos);
                    State.playlists.push(plData);
                }
                
                document.getElementById('playlist-url').value = '';
                closeImportModal();
                this.openPlaylist(plData);
                this.showToast("Playlist Loaded!");
            } catch (err) {
                this.showToast(err.message, "error");
            } finally {
                this.hideLoader();
            }
        };

        // Search & Filters inputs
        document.getElementById('search-input').oninput = (e) => { 
            State.filters.search = e.target.value.toLowerCase(); 
            this.renderVideos(); 
        };
        document.getElementById('filter-select').onchange = (e) => { 
            State.filters.status = e.target.value; 
            this.renderVideos(); 
        };
        document.getElementById('sort-select').onchange = (e) => {
            State.filters.sort = e.target.value;
            this.renderVideos();
        };

        // Grid/List toggle handlers
        document.getElementById('btn-view-grid').onclick = () => {
            State.viewType = 'grid';
            document.getElementById('btn-view-grid').classList.add('active-view');
            document.getElementById('btn-view-list').classList.remove('active-view');
            this.renderVideos();
        };
        document.getElementById('btn-view-list').onclick = () => {
            State.viewType = 'list';
            document.getElementById('btn-view-list').classList.add('active-view');
            document.getElementById('btn-view-grid').classList.remove('active-view');
            this.renderVideos();
        };

        // Daily study input listener
        document.getElementById('study-hours-input').oninput = (e) => {
            localStorage.setItem('yt_study_hours', e.target.value);
            if (State.currentPlaylist) {
                this.updateAnalytics();
            }
        };

        // Collapsible Analytics Toggle
        document.getElementById('analytics-toggle-header').onclick = () => {
            const card = document.getElementById('analytics-card');
            const body = document.getElementById('analytics-content');
            const isActive = card.classList.toggle('active');
            
            if (isActive) {
                body.classList.remove('hidden');
                this.renderCharts();
            } else {
                body.classList.add('hidden');
            }
        };

        // Playlist control buttons
        document.getElementById('btn-delete-pl').onclick = async () => {
            if(confirm("Delete this playlist permanently from your portal?")) {
                await DB.deletePlaylist(State.currentPlaylist.id);
                State.playlists = State.playlists.filter(p => p.id !== State.currentPlaylist.id);
                this.showDashboard();
                this.showToast("Playlist deleted.");
            }
        };

        document.getElementById('btn-sync').onclick = async () => {
            this.showLoader("Syncing with YouTube...");
            try {
                const newVideos = await YT.getAllVideos(State.currentPlaylist.id);
                
                // Map existing progress to synced list
                const progressMap = {};
                State.currentVideos.forEach(v => { 
                    progressMap[v.id] = { 
                        watched: v.watched, 
                        favorite: v.favorite || false,
                        note: v.note || ""
                    }; 
                });
                
                newVideos.forEach(v => {
                    if (progressMap[v.id] !== undefined) {
                        v.watched = progressMap[v.id].watched;
                        v.favorite = progressMap[v.id].favorite;
                        v.note = progressMap[v.id].note;
                    }
                });

                await DB.savePlaylist(State.currentPlaylist.id, {
                    title: State.currentPlaylist.title,
                    channelTitle: State.currentPlaylist.channel,
                    thumbnails: { default: { url: State.currentPlaylist.thumbnail } }
                }, newVideos);

                State.currentPlaylist.videos = newVideos;
                State.currentVideos = newVideos;
                
                this.renderVideos();
                this.updateHeaderStats();
                this.updateAnalytics();
                this.showToast("Sync complete!");
            } catch(e) {
                this.showToast("Sync failed: " + e.message, "error");
            } finally {
                this.hideLoader();
            }
        };

        // Bulk Actions
        document.getElementById('btn-mark-all').onclick = async () => {
            if (State.currentVideos.length === 0) return;
            const displayed = this.getFilteredVideos();
            if (displayed.length === 0) return;

            if (confirm(`Mark all ${displayed.length} displayed videos as completed?`)) {
                const displayIds = new Set(displayed.map(v => v.id));
                State.currentVideos.forEach(v => {
                    if (displayIds.has(v.id)) v.watched = true;
                });
                this.saveProgressChanges("All marked complete!");
            }
        };

        document.getElementById('btn-clear-all').onclick = async () => {
            if (State.currentVideos.length === 0) return;
            const displayed = this.getFilteredVideos();
            if (displayed.length === 0) return;

            if (confirm(`Reset progress for all ${displayed.length} displayed videos?`)) {
                const displayIds = new Set(displayed.map(v => v.id));
                State.currentVideos.forEach(v => {
                    if (displayIds.has(v.id)) v.watched = false;
                });
                this.saveProgressChanges("Progress cleared!");
            }
        };
    },

    async saveProgressChanges(toastMsg) {
        this.updateHeaderStats();
        this.updateAnalytics();
        this.renderVideos();
        try {
            await DB.updateProgress(State.currentPlaylist.id, State.currentVideos);
            if (toastMsg) this.showToast(toastMsg);
        } catch(err) {
            this.showToast("Failed to save changes to Firestore", "error");
        }
    },

    showDashboard() {
        document.getElementById('dashboard-view').classList.remove('hidden');
        document.getElementById('playlist-view').classList.add('hidden');
        
        const grid = document.getElementById('dashboard-grid');
        const sidebar = document.getElementById('sidebar-playlist-list');
        grid.innerHTML = '';
        sidebar.innerHTML = '';

        State.playlists.forEach(pl => {
            const completed = pl.videos.filter(v => v.watched).length;
            const percent = pl.videos.length === 0 ? 0 : Math.round((completed / pl.videos.length) * 100);

            // Sidebar Item
            const li = document.createElement('li');
            li.textContent = pl.title;
            li.onclick = () => this.openPlaylist(pl);
            if (State.currentPlaylist && State.currentPlaylist.id === pl.id) {
                li.className = 'active-playlist';
            }
            sidebar.appendChild(li);

            // Dashboard Card
            const card = document.createElement('div');
            card.className = 'pl-card glass';
            card.innerHTML = `
                <img src="${pl.thumbnail}" alt="Thumb">
                <h3>${pl.title}</h3>
                <div style="font-size: 0.85rem; color: var(--text-secondary); margin-bottom: 8px;">${completed} / ${pl.videos.length} Videos</div>
                <div class="progress-bar-container">
                    <div class="progress-bar" style="width: ${percent}%"></div>
                </div>
            `;
            card.onclick = () => this.openPlaylist(pl);
            grid.appendChild(card);
        });

        // Close mobile menu drawer if open
        document.getElementById('sidebar-menu-content').classList.remove('open');
    },

    openPlaylist(plData) {
        State.currentPlaylist = plData;
        State.currentVideos = plData.videos;
        
        document.getElementById('dashboard-view').classList.add('hidden');
        document.getElementById('playlist-view').classList.remove('hidden');
        
        document.getElementById('pl-title').textContent = plData.title;
        document.getElementById('pl-channel').textContent = plData.channel;
        document.getElementById('pl-thumb').src = plData.thumbnail;
        
        // Reset Filters UI
        document.getElementById('search-input').value = '';
        document.getElementById('filter-select').value = 'all';
        document.getElementById('sort-select').value = 'default';
        State.filters = { search: '', status: 'all', sort: 'default' };

        // Highlight active playlist item in sidebar
        const sidebarItems = document.querySelectorAll('#sidebar-playlist-list li');
        sidebarItems.forEach(li => {
            if (li.textContent === plData.title) {
                li.className = 'active-playlist';
            } else {
                li.className = '';
            }
        });

        // Ensure analytics drawer is closed when opening new playlist to avoid lag
        document.getElementById('analytics-card').classList.remove('active');
        document.getElementById('analytics-content').classList.add('hidden');

        // Scroll back to top on playlist switch to reset sticky header shrink effect
        window.scrollTo({ top: 0 });
        const header = document.querySelector('.playlist-header');
        if (header) header.classList.remove('shrink-header');

        // Close mobile drawer on playlist select
        document.getElementById('sidebar-menu-content').classList.remove('open');

        this.updateHeaderStats();
        this.updateAnalytics();
        this.renderVideos();
    },

    updateHeaderStats() {
        const total = State.currentVideos.length;
        const comp = State.currentVideos.filter(v => v.watched).length;
        const pct = total === 0 ? 0 : Math.round((comp/total)*100);
        
        document.getElementById('pl-total').textContent = total;
        document.getElementById('pl-completed-count').textContent = comp;
        document.getElementById('pl-percentage').textContent = pct;
        document.getElementById('pl-progress-bar').style.width = `${pct}%`;

        // Calculate durations in seconds
        let totalSec = 0;
        let completedSec = 0;
        State.currentVideos.forEach(v => {
            if (v.durationSec === undefined) {
                v.durationSec = Utils.parseDurationStrToSec(v.durationStr);
            }
            totalSec += (v.durationSec || 0);
            if (v.watched) completedSec += (v.durationSec || 0);
        });

        const remainingSec = totalSec - completedSec;

        // Render durations in header stats chips
        document.getElementById('pl-total-hours').textContent = Utils.formatSecondsToReadable(totalSec);
        document.getElementById('pl-completed-hours').textContent = Utils.formatSecondsToReadable(completedSec);
        document.getElementById('pl-remaining-hours').textContent = Utils.formatSecondsToReadable(remainingSec);
    },

    updateAnalytics() {
        const videos = State.currentVideos;
        
        let totalSec = 0;
        let completedSec = 0;
        
        videos.forEach(v => {
            // Restore durationSec if missing (backward compatibility)
            if (v.durationSec === undefined) {
                v.durationSec = Utils.parseDurationStrToSec(v.durationStr);
            }
            totalSec += (v.durationSec || 0);
            if (v.watched) completedSec += (v.durationSec || 0);
        });
        
        const remainingSec = totalSec - completedSec;
        const avgSec = videos.length === 0 ? 0 : Math.round(totalSec / videos.length);
        
        document.getElementById('stat-total-duration').textContent = Utils.formatSecondsToReadable(totalSec);
        document.getElementById('stat-completed-duration').textContent = Utils.formatSecondsToReadable(completedSec);
        document.getElementById('stat-remaining-duration').textContent = Utils.formatSecondsToReadable(remainingSec);
        document.getElementById('stat-avg-duration').textContent = Utils.formatSecondsToReadable(avgSec);
        
        // Calculate ETA completion
        const targetInput = document.getElementById('study-hours-input');
        const targetHours = parseFloat(targetInput.value) || 1.0;
        
        if (remainingSec <= 0) {
            document.getElementById('stat-eta').textContent = "Done!";
        } else {
            const dailySec = targetHours * 3600;
            const daysRequired = Math.ceil(remainingSec / dailySec);
            const etaDate = new Date();
            etaDate.setDate(etaDate.getDate() + daysRequired);
            
            document.getElementById('stat-eta').textContent = etaDate.toLocaleDateString(undefined, {
                year: 'numeric',
                month: 'short',
                day: 'numeric'
            });
        }

        // Redraw charts if drawer is open
        const card = document.getElementById('analytics-card');
        if (card.classList.contains('active')) {
            this.renderCharts();
        }
    },

    renderCharts() {
        const videos = State.currentVideos;
        
        let totalSec = 0;
        let completedSec = 0;
        let short = 0; // < 5m
        let medium = 0; // 5-15m
        let long = 0; // 15-30m
        let deep = 0; // > 30m

        videos.forEach(v => {
            const sec = v.durationSec || 0;
            totalSec += sec;
            if (v.watched) completedSec += sec;

            const mins = sec / 60;
            if (mins < 5) short++;
            else if (mins < 15) medium++;
            else if (mins < 30) long++;
            else deep++;
        });

        const remainingSec = totalSec - completedSec;

        // Theme-responsive options
        const isDark = document.documentElement.getAttribute('data-theme') === 'dark';
        const textSec = isDark ? '#94a3b8' : '#64748b';
        const primaryColor = isDark ? '#818cf8' : '#4f46e5';
        const gridColor = isDark ? 'rgba(255,255,255,0.08)' : 'rgba(0,0,0,0.05)';

        // 1. Doughnut chart
        const doughnutCtx = document.getElementById('progress-doughnut-chart').getContext('2d');
        if (this.progressChart) this.progressChart.destroy();
        
        this.progressChart = new Chart(doughnutCtx, {
            type: 'doughnut',
            data: {
                labels: ['Completed Time', 'Remaining Time'],
                datasets: [{
                    data: [completedSec / 60, remainingSec / 60], // in minutes
                    backgroundColor: [primaryColor, 'rgba(128,128,128,0.2)'],
                    borderWidth: 0
                }]
            },
            options: {
                responsive: true,
                maintainAspectRatio: false,
                plugins: {
                    legend: {
                        position: 'bottom',
                        labels: { color: textSec, font: { family: 'Inter', size: 11, weight: '500' } }
                    },
                    tooltip: {
                        callbacks: {
                            label: function(context) {
                                const val = context.raw;
                                const hrs = Math.floor(val / 60);
                                const mins = Math.round(val % 60);
                                return ` ${context.label}: ${hrs}h ${mins}m`;
                            }
                        }
                    }
                }
            }
        });

        // 2. Bar chart
        const barCtx = document.getElementById('duration-bar-chart').getContext('2d');
        if (this.durationChart) this.durationChart.destroy();

        this.durationChart = new Chart(barCtx, {
            type: 'bar',
            data: {
                labels: ['< 5m', '5-15m', '15-30m', '> 30m'],
                datasets: [{
                    label: 'Videos Count',
                    data: [short, medium, long, deep],
                    backgroundColor: 'rgba(168, 85, 247, 0.7)',
                    borderRadius: 6,
                    borderWidth: 0
                }]
            },
            options: {
                responsive: true,
                maintainAspectRatio: false,
                scales: {
                    x: {
                        grid: { display: false },
                        ticks: { color: textSec, font: { family: 'Inter' } }
                    },
                    y: {
                        grid: { color: gridColor },
                        ticks: { color: textSec, stepSize: 1, font: { family: 'Inter' } }
                    }
                },
                plugins: {
                    legend: { display: false }
                }
            }
        });
    },

    getFilteredVideos() {
        return State.currentVideos.filter(v => {
            if (State.filters.search && !v.title.toLowerCase().includes(State.filters.search)) return false;
            if (State.filters.status === 'completed' && !v.watched) return false;
            if (State.filters.status === 'pending' && v.watched) return false;
            if (State.filters.status === 'favorites' && !v.favorite) return false;
            return true;
        });
    },

    renderVideos() {
        const grid = document.getElementById('video-grid');
        grid.innerHTML = '';
        const tpl = document.getElementById('video-card-template');

        // Apply View Class
        if (State.viewType === 'list') {
            grid.classList.add('list-layout');
        } else {
            grid.classList.remove('list-layout');
        }

        // Apply Filters
        let display = this.getFilteredVideos();

        // Apply Sorting
        const sortMode = State.filters.sort;
        if (sortMode === 'az') {
            display.sort((a,b) => a.title.localeCompare(b.title));
        } else if (sortMode === 'za') {
            display.sort((a,b) => b.title.localeCompare(a.title));
        } else if (sortMode === 'duration-asc') {
            display.sort((a,b) => (a.durationSec || 0) - (b.durationSec || 0));
        } else if (sortMode === 'duration-desc') {
            display.sort((a,b) => (b.durationSec || 0) - (a.durationSec || 0));
        } else {
            display.sort((a,b) => a.index - b.index);
        }

        if (display.length === 0) {
            grid.innerHTML = '<div style="grid-column: 1/-1; text-align: center; padding: 40px; color: var(--text-secondary)">No videos found matching filters.</div>';
            return;
        }

        display.forEach((vid) => {
            const clone = tpl.content.cloneNode(true);
            const card = clone.querySelector('.video-card');
            
            clone.querySelector('.card-thumb').src = vid.thumbnail;
            clone.querySelector('.card-title').textContent = vid.title;
            clone.querySelector('.card-number').textContent = `#${vid.index}`;
            clone.querySelector('.card-duration').textContent = vid.durationStr;
            
            const checkbox = clone.querySelector('.video-checkbox');
            checkbox.checked = vid.watched;
            if(vid.watched) card.classList.add('completed-card');

            // Handle Progress Checkbox
            checkbox.onchange = async (e) => {
                const isChecked = e.target.checked;
                const targetIdx = State.currentVideos.findIndex(x => x.id === vid.id);
                State.currentVideos[targetIdx].watched = isChecked;
                
                if(isChecked) card.classList.add('completed-card');
                else card.classList.remove('completed-card');
                
                this.saveProgressChanges();
            };

            // Favorite/Star button
            const starBtn = clone.querySelector('.btn-star');
            if (vid.favorite) starBtn.classList.add('active-star');
            starBtn.onclick = async (e) => {
                e.stopPropagation();
                vid.favorite = !vid.favorite;
                starBtn.classList.toggle('active-star', vid.favorite);
                this.saveProgressChanges(vid.favorite ? "Added to Starred" : "Removed from Starred");
            };

            // Notes Editor button
            const noteBtn = clone.querySelector('.btn-note');
            if (vid.note && vid.note.trim().length > 0) noteBtn.classList.add('active-note');
            noteBtn.onclick = (e) => {
                e.stopPropagation();
                this.openNotesModal(vid, noteBtn);
            };

            // Copy Link button
            const copyBtn = clone.querySelector('.btn-copy');
            copyBtn.onclick = (e) => {
                e.stopPropagation();
                navigator.clipboard.writeText(`https://www.youtube.com/watch?v=${vid.id}`)
                    .then(() => this.showToast("Link copied to clipboard"))
                    .catch(() => this.showToast("Copy failed", "error"));
            };

            // Play Trigger (Thumbnail Click)
            clone.querySelector('.card-thumb-container').onclick = () => {
                window.open(`https://www.youtube.com/watch?v=${vid.id}&list=${State.currentPlaylist.id}`, '_blank');
            };

            grid.appendChild(clone);
        });
    },

    openNotesModal(vid, noteBtn) {
        const modal = document.getElementById('notes-modal');
        const textarea = document.getElementById('video-note-input');
        const preview = document.getElementById('video-note-preview');
        const saveBtn = document.getElementById('save-notes-btn');
        const closeBtn = document.getElementById('close-notes-btn');
        const modalBodySplit = modal.querySelector('.modal-body-split');
        const tabWrite = document.getElementById('tab-write');
        const tabPreview = document.getElementById('tab-preview');

        // Reset Mobile Tabs state (Editor active by default)
        modalBodySplit.className = 'modal-body-split show-editor';
        tabWrite.className = 'modal-tab-btn active-tab';
        tabPreview.className = 'modal-tab-btn';

        // Load existing note content
        textarea.value = vid.note || '';

        // Live Preview handler
        const renderPreview = () => {
            const text = textarea.value;
            if (text.trim().length > 0) {
                preview.innerHTML = marked.parse(text);
            } else {
                preview.innerHTML = '<p style="color: var(--text-secondary); font-style: italic;">No content yet. Start typing on the left!</p>';
            }
        };

        renderPreview();
        textarea.oninput = renderPreview;
        
        modal.classList.remove('hidden');
        textarea.focus();

        // Bind Mobile Tab switching click events
        tabWrite.onclick = () => {
            modalBodySplit.className = 'modal-body-split show-editor';
            tabWrite.className = 'modal-tab-btn active-tab';
            tabPreview.className = 'modal-tab-btn';
        };

        tabPreview.onclick = () => {
            modalBodySplit.className = 'modal-body-split show-preview';
            tabPreview.className = 'modal-tab-btn active-tab';
            tabWrite.className = 'modal-tab-btn';
            renderPreview(); // Update preview when showing tab
        };

        const closeModal = () => {
            modal.classList.add('hidden');
            textarea.oninput = null;
            saveBtn.onclick = null;
            closeBtn.onclick = null;
            modal.onclick = null;
            tabWrite.onclick = null;
            tabPreview.onclick = null;
        };

        closeBtn.onclick = closeModal;
        modal.onclick = (e) => { if (e.target === modal) closeModal(); };

        saveBtn.onclick = async () => {
            const noteText = textarea.value;
            vid.note = noteText;
            
            if (noteText.trim().length > 0) {
                noteBtn.classList.add('active-note');
            } else {
                noteBtn.classList.remove('active-note');
            }

            closeModal();
            this.showLoader("Saving notes...");
            try {
                await DB.updateProgress(State.currentPlaylist.id, State.currentVideos);
                this.showToast("Notes updated!");
            } catch(e) {
                this.showToast("Failed to save notes", "error");
            } finally {
                this.hideLoader();
            }
        };
    },

    showLoader(text) {
        document.getElementById('loader-text').textContent = text;
        document.getElementById('loader').classList.remove('hidden');
    },
    hideLoader() {
        document.getElementById('loader').classList.add('hidden');
    },
    showToast(msg, type="info") {
        const container = document.getElementById('toast-container');
        const div = document.createElement('div');
        div.className = 'toast';
        div.textContent = `${type === 'error' ? '❌' : '✅'} ${msg}`;
        container.appendChild(div);
        setTimeout(() => div.remove(), 3000);
    }
};

// ==========================================
// 7. UTILITIES
// ==========================================
const Utils = {
    extractID(url) {
        const match = url.match(/[?&]list=([^#\&\?]+)/);
        return match ? match[1] : null;
    },
    
    parseISO(duration) {
        const match = duration.match(/PT(\d+H)?(\d+M)?(\d+S)?/);
        if(!match) return "0:00";
        const h = match[1] ? parseInt(match[1]) : 0;
        const m = match[2] ? parseInt(match[2]) : 0;
        const s = match[3] ? parseInt(match[3]) : 0;
        if(h > 0) return `${h}:${m.toString().padStart(2,'0')}:${s.toString().padStart(2,'0')}`;
        return `${m}:${s.toString().padStart(2,'0')}`;
    },

    parseISO8601Duration(duration) {
        const match = duration.match(/PT(\d+H)?(\d+M)?(\d+S)?/);
        if (!match) return 0;
        const hours = (parseInt(match[1]) || 0);
        const minutes = (parseInt(match[2]) || 0);
        const seconds = (parseInt(match[3]) || 0);
        return hours * 3600 + minutes * 60 + seconds;
    },

    formatSecondsToReadable(seconds) {
        if (isNaN(seconds) || seconds <= 0) return "0m";
        const h = Math.floor(seconds / 3600);
        const m = Math.round((seconds % 3600) / 60);
        if (h > 0) return `${h}h ${m}m`;
        return `${m}m`;
    },

    parseDurationStrToSec(str) {
        if (!str) return 0;
        const parts = str.split(':').map(Number);
        if (parts.length === 3) {
            return parts[0] * 3600 + parts[1] * 60 + parts[2];
        } else if (parts.length === 2) {
            return parts[0] * 60 + parts[1];
        }
        return 0;
    }
};

// Start App
window.onload = () => UI.init();