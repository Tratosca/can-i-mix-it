/**
 * CAN I MIX IT? - Audio Player & Playhead
 * Fix #33: AudioContext resume on user gesture
 */

/**
 * Format duration in seconds to m:ss (duplicated to avoid circular import)
 */
function formatDuration(s) {
    const m = Math.floor(s / 60);
    const sec = Math.floor(s % 60);
    return `${m}:${sec.toString().padStart(2, '0')}`;
}

/** @type {{ audioEl: HTMLAudioElement|null, objectUrl: string|null, animFrame: number|null, playing: boolean, dragging: boolean, currentPct: number }} */
const playerState = {
    audioEl: null,
    objectUrl: null,
    animFrame: null,
    playing: false,
    dragging: false,
    currentPct: 0,
};

/**
 * Cleanup existing player resources
 */
export function cleanupPlayer() {
    if (playerState.animFrame) cancelAnimationFrame(playerState.animFrame);
    if (playerState.audioEl) {
        playerState.audioEl.pause();
        playerState.audioEl.removeAttribute('src');
        playerState.audioEl.load();
        playerState.audioEl = null;
    }
    if (playerState.objectUrl) {
        URL.revokeObjectURL(playerState.objectUrl);
        playerState.objectUrl = null;
    }
    playerState.playing = false;
    playerState.dragging = false;
    playerState.animFrame = null;
}

/**
 * Initialize audio player with playhead
 * #33: Proper AudioContext handling
 *
 * @param {File} file
 * @param {number} metaDuration
 * @param {number} [specStart=0] - Time (seconds) the spectrogram left edge represents
 * @param {number} [specEnd] - Time (seconds) the spectrogram right edge represents
 */
export function initPlayer(file, metaDuration, specStart = 0, specEnd) {
    cleanupPlayer();

    playerState.objectUrl = URL.createObjectURL(file);
    playerState.audioEl = new Audio(playerState.objectUrl);
    playerState.audioEl.preload = 'auto';

    const audio = playerState.audioEl;
    const playBtn = document.querySelector('#playBtn');
    const line = document.querySelector('#spectrogramPlayhead');
    const handle = document.querySelector('#spectrogramPlayheadHandle');
    const container = document.querySelector('#spectrogramContainer');
    const timeDisplay = document.querySelector('#currentTime');

    if (!playBtn || !line || !handle || !container || !timeDisplay) return;

    function dur() {
        return (audio.duration && isFinite(audio.duration)) ? audio.duration : metaDuration;
    }

    // The spectrogram covers [specStart, specEnd] in seconds.
    // The playhead position maps audio.currentTime to this range.
    const sStart = specStart || 0;
    const sEnd = specEnd || metaDuration;
    const specDuration = sEnd - sStart;

    function setPos(px) {
        line.style.left = px + 'px';
        handle.style.left = px + 'px';
    }

    function setPct(pct) {
        playerState.currentPct = pct;
        setPos(Math.round(pct * container.offsetWidth));
    }

    /** Map audio.currentTime to spectrogram percentage */
    function timeToPct(t) {
        if (specDuration <= 0) return 0;
        return Math.max(0, Math.min(1, (t - sStart) / specDuration));
    }

    /** Map spectrogram percentage to audio time */
    function pctToTime(pct) {
        return sStart + pct * specDuration;
    }

    function syncToAudio() {
        if (playerState.dragging) return;
        setPct(timeToPct(audio.currentTime));
        timeDisplay.textContent = formatDuration(audio.currentTime);
    }

    function tick() {
        if (!playerState.playing) return;
        syncToAudio();
        playerState.animFrame = requestAnimationFrame(tick);
    }

    // Audio events as source of truth
    audio.addEventListener('play', () => {
        playerState.playing = true;
        playBtn.textContent = '\u23F8';
        playBtn.classList.add('playing');
        if (playerState.animFrame) cancelAnimationFrame(playerState.animFrame);
        playerState.animFrame = requestAnimationFrame(tick);
    });

    audio.addEventListener('pause', () => {
        playerState.playing = false;
        playBtn.textContent = '\u25B6';
        playBtn.classList.remove('playing');
        if (playerState.animFrame) { cancelAnimationFrame(playerState.animFrame); playerState.animFrame = null; }
        syncToAudio();
    });

    audio.addEventListener('ended', () => {
        playerState.playing = false;
        playBtn.textContent = '\u25B6';
        playBtn.classList.remove('playing');
        if (playerState.animFrame) { cancelAnimationFrame(playerState.animFrame); playerState.animFrame = null; }
        setPct(0);
        timeDisplay.textContent = '0:00';
        audio.currentTime = 0;
    });

    audio.addEventListener('seeked', syncToAudio);
    audio.addEventListener('timeupdate', syncToAudio);

    // #33: Play button triggers audio (user gesture)
    playBtn.addEventListener('click', () => {
        if (playerState.playing) {
            audio.pause();
        } else {
            audio.play().catch(err => {
                console.warn('Play failed:', err);
            });
        }
    });

    // Helpers
    function pctFromMouse(e) {
        const r = container.getBoundingClientRect();
        return Math.max(0, Math.min(1, (e.clientX - r.left) / r.width));
    }

    function pctFromTouch(e) {
        const r = container.getBoundingClientRect();
        const t = e.touches[0] || e.changedTouches[0];
        return Math.max(0, Math.min(1, (t.clientX - r.left) / r.width));
    }

    function seekTo(pct) {
        setPct(pct);
        audio.currentTime = pctToTime(pct);
        timeDisplay.textContent = formatDuration(audio.currentTime);
    }

    // Recalc playhead position on container resize
    if (typeof ResizeObserver !== 'undefined') {
        new ResizeObserver(() => {
            setPct(playerState.currentPct);
        }).observe(container);
    }

    // Click to seek
    let didDrag = false;
    container.addEventListener('click', (e) => {
        if (didDrag) { didDrag = false; return; }
        seekTo(pctFromMouse(e));
    });

    // Mouse drag
    handle.addEventListener('mousedown', (e) => {
        e.preventDefault(); e.stopPropagation();
        playerState.dragging = true; didDrag = false;
    });

    document.addEventListener('mousemove', (e) => {
        if (!playerState.dragging) return;
        didDrag = true;
        const pct = pctFromMouse(e);
        setPct(pct);
        timeDisplay.textContent = formatDuration(pctToTime(pct));
    });

    document.addEventListener('mouseup', (e) => {
        if (!playerState.dragging) return;
        playerState.dragging = false;
        seekTo(pctFromMouse(e));
    });

    // Touch drag
    handle.addEventListener('touchstart', (e) => {
        e.preventDefault(); e.stopPropagation();
        playerState.dragging = true;
    }, { passive: false });

    container.addEventListener('touchstart', (e) => {
        if (playerState.dragging) return;
        seekTo(pctFromTouch(e));
    }, { passive: true });

    document.addEventListener('touchmove', (e) => {
        if (!playerState.dragging) return;
        const pct = pctFromTouch(e);
        setPct(pct);
        timeDisplay.textContent = formatDuration(pctToTime(pct));
    }, { passive: true });

    document.addEventListener('touchend', () => {
        if (!playerState.dragging) return;
        playerState.dragging = false;
        seekTo(playerState.currentPct);
    });
}
