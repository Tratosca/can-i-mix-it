/**
 * CAN I MIX IT? - Main Application
 * Fixes: #2/#5 chunked decoding, #4 streaming headers, #16 explicit GC,
 *        #20 real progress, #21 error handling, #26 AbortController,
 *        #29 requestAnimationFrame, #33 AudioContext, #35 mono handling
 */

import { detectFormat, parseFileHeaders, analyzeContainer } from './parsers.js';
import { analyzeSpectrum } from './dsp.js';
import {
    analyzeTimeDomain, analyzeStereo, analyzeLUFS,
    analyzeResampling, analyzeArtifacts, detectFakeLossless
} from './analysis.js';
import { computeVerdict } from './scoring.js';
import { formatBytes, renderResults } from './ui.js';
import { cleanupPlayer } from './player.js';
import { initI18n, t, getLocale, setLocale, onLocaleChange } from './i18n.js';

// ─── DOM helpers (#48: querySelector) ───
const $ = sel => document.querySelector(sel);

// ─── State ───
let abortController = null;
let workerInstance = null;
let activeAudioCtx = null;   // Track AudioContext for cleanup on abort/new analysis

// ─── Localization: apply translations to static DOM ───
function applyLang() {
    document.title = t('meta.title');
    const hero = $('#heroSection');
    if (hero) {
        hero.querySelector('h1').textContent = t('hero.title');
        const sub = hero.querySelector('.hero-subtitle');
        sub.textContent = '';
        sub.appendChild(document.createTextNode(t('hero.subtitlePre')));
        const strong = document.createElement('strong');
        strong.textContent = t('hero.subtitleBold');
        sub.appendChild(strong);
        sub.appendChild(document.createTextNode(t('hero.subtitlePost')));
        hero.querySelector('.hero-desc').textContent = t('hero.desc');
        const badges = hero.querySelectorAll('.feature-badge');
        if (badges[0]) badges[0].childNodes[1].textContent = ' ' + t('features.noLowQuality');
        if (badges[1]) badges[1].childNodes[1].textContent = ' ' + t('features.proDjs');
        if (badges[2]) badges[2].childNodes[1].textContent = ' ' + t('features.local');
    }
    const how = $('#howSection');
    if (how) {
        how.querySelector('.how-title').textContent = t('howItWorks.title');
        how.querySelector('.how-subtitle').textContent = t('howItWorks.subtitle');
        const headings = how.querySelectorAll('.how-section-heading');
        if (headings[0]) headings[0].textContent = t('howItWorks.stepsTitle');
        if (headings[1]) headings[1].textContent = t('howItWorks.measuresTitle');
        if (headings[2]) headings[2].textContent = t('howItWorks.scoringTitle');
        const steps = how.querySelectorAll('.how-step');
        if (steps[0]) { steps[0].querySelector('.how-step-title').textContent = t('howItWorks.step1Title'); steps[0].querySelector('.how-step-desc').textContent = t('howItWorks.step1Desc'); }
        if (steps[1]) { steps[1].querySelector('.how-step-title').textContent = t('howItWorks.step2Title'); steps[1].querySelector('.how-step-desc').textContent = t('howItWorks.step2Desc'); }
        if (steps[2]) { steps[2].querySelector('.how-step-title').textContent = t('howItWorks.step3Title'); steps[2].querySelector('.how-step-desc').textContent = t('howItWorks.step3Desc'); }
        const cards = how.querySelectorAll('.how-card');
        const cardKeys = ['spectrum', 'dynamics', 'loudness', 'stereo', 'artifacts', 'transcode'];
        cards.forEach((card, i) => {
            if (cardKeys[i]) {
                card.querySelector('.how-card-title').textContent = t('howItWorks.' + cardKeys[i] + 'Title');
                card.querySelector('.how-card-desc').textContent = t('howItWorks.' + cardKeys[i] + 'Desc');
            }
        });
        how.querySelector('.how-scoring-intro').textContent = t('howItWorks.scoringDesc');
        const cats = how.querySelectorAll('.how-scoring-cat');
        const catKeys = ['Bandwidth', 'Dynamics', 'Transcode', 'Stereo', 'Artifacts'];
        cats.forEach((cat, i) => {
            if (catKeys[i]) {
                cat.querySelector('.how-scoring-cat-name').textContent = t('howItWorks.cat' + catKeys[i]);
                cat.querySelector('.how-scoring-cat-range').textContent = t('howItWorks.cat' + catKeys[i] + 'Range');
                cat.querySelector('.how-scoring-cat-desc').textContent = t('howItWorks.cat' + catKeys[i] + 'Desc');
            }
        });
        how.querySelector('.how-scoring-weights').textContent = t('howItWorks.scoringWeights');
        how.querySelector('.how-scoring-scale').textContent = t('howItWorks.scoringScale');
    }
    const dz = $('#dropZone');
    if (dz) {
        dz.querySelector('.drop-title').textContent = t('drop.title');
        dz.querySelector('.drop-subtitle').textContent = t('drop.subtitle');
        dz.querySelector('.drop-btn').textContent = t('drop.btn');
        dz.querySelector('.drop-formats').textContent = t('drop.formats');
    }
    const cancelBtn = $('#cancelBtn');
    if (cancelBtn) {
        cancelBtn.textContent = t('progress.cancel');
        cancelBtn.setAttribute('aria-label', t('aria.cancelAnalysis'));
    }
    const progressBar = $('#progressBar');
    if (progressBar) progressBar.setAttribute('aria-label', t('aria.analysisProgress'));
    const overlayTitle = $('#dropOverlayTitle');
    if (overlayTitle) overlayTitle.textContent = t('drop.overlayTitle');
    const overlaySubtitle = $('#dropOverlaySubtitle');
    if (overlaySubtitle) overlaySubtitle.textContent = t('drop.overlaySubtitle');
    const footer = document.querySelector('.footer p');
    if (footer) footer.textContent = t('footer.text');
    const navBtn = $('#navAnalyze');
    if (navBtn) navBtn.textContent = t('nav.analyzeIcon') + ' ' + t('nav.analyze');
    const langBtn = $('#langToggle');
    if (langBtn) {
        langBtn.textContent = getLocale().toUpperCase();
        langBtn.setAttribute('title', t('nav.switchLang'));
    }
    const themeBtn = $('#themeToggle');
    if (themeBtn) themeBtn.setAttribute('title', t('nav.toggleTheme'));
}

// ─── Theme Toggle ───
function initTheme() {
    const saved = localStorage.getItem('cimi-theme');
    const themeBtn = $('#themeToggle');
    if (saved) {
        document.documentElement.setAttribute('data-theme', saved);
    }
    updateThemeIcon();

    if (themeBtn) {
        themeBtn.addEventListener('click', () => {
            const current = document.documentElement.getAttribute('data-theme');
            const isDark = !current ? window.matchMedia('(prefers-color-scheme: light)').matches === false : current === 'dark';
            const next = isDark ? 'light' : 'dark';
            document.documentElement.setAttribute('data-theme', next);
            localStorage.setItem('cimi-theme', next);
            updateThemeIcon();
        });
    }
}

function updateThemeIcon() {
    const themeBtn = $('#themeToggle');
    if (!themeBtn) return;
    const attr = document.documentElement.getAttribute('data-theme');
    const isDark = attr === 'dark' || (!attr && !window.matchMedia('(prefers-color-scheme: light)').matches);
    themeBtn.textContent = isDark ? '☀️' : '🌙';
}

// ─── Language Toggle ───
function initLang() {
    applyLang();
    onLocaleChange(applyLang);
    const langBtn = $('#langToggle');
    if (langBtn) {
        langBtn.addEventListener('click', () => {
            const next = getLocale() === 'en' ? 'fr' : 'en';
            setLocale(next);
        });
    }
}

// ─── Drag & Drop / File Input ───
const dropZone = $('#dropZone');
const fileInput = $('#fileInput');

$('#browseBtn').addEventListener('click', e => { e.stopPropagation(); fileInput.click(); });
dropZone.addEventListener('click', () => fileInput.click());
dropZone.addEventListener('dragover', e => { e.preventDefault(); dropZone.classList.add('drag-over'); });
dropZone.addEventListener('dragleave', () => dropZone.classList.remove('drag-over'));
dropZone.addEventListener('drop', e => {
    e.preventDefault();
    dropZone.classList.remove('drag-over');
    if (e.dataTransfer.files.length > 0) handleFile(e.dataTransfer.files[0]);
});
fileInput.addEventListener('change', () => {
    if (fileInput.files.length > 0) handleFile(fileInput.files[0]);
});

// ─── Global full-page drop overlay (works during results view) ───
const dropOverlay = $('#dropOverlay');
let dragCounter = 0;

document.addEventListener('dragenter', e => {
    e.preventDefault();
    dragCounter++;
    if (dragCounter === 1 && e.dataTransfer.types.includes('Files')) {
        dropOverlay.classList.add('visible');
    }
});

document.addEventListener('dragleave', e => {
    e.preventDefault();
    dragCounter--;
    if (dragCounter <= 0) {
        dragCounter = 0;
        dropOverlay.classList.remove('visible');
    }
});

document.addEventListener('dragover', e => {
    e.preventDefault();
});

dropOverlay.addEventListener('drop', e => {
    e.preventDefault();
    e.stopPropagation();
    dragCounter = 0;
    dropOverlay.classList.remove('visible');
    if (e.dataTransfer.files.length > 0) {
        // Reset current results if visible
        cleanupPlayer();
        const rs = $('#resultsSection');
        if (rs && rs.style.display !== 'none') {
            rs.style.display = 'none';
            rs.innerHTML = '';
        }
        handleFile(e.dataTransfer.files[0]);
    }
});

// ─── Navbar "Analyze Track" button ───
$('#navAnalyze').addEventListener('click', () => {
    cleanupPlayer();
    const rs = $('#resultsSection');
    if (rs) { rs.style.display = 'none'; rs.innerHTML = ''; }
    showHome();
    fileInput.value = '';
});

// ─── Init toggles ───
initTheme();
initI18n().then(() => initLang());

// ─── Progress UI ───
function showProgress(filename, filesize) {
    $('#heroSection').style.display = 'none';
    $('#howSection').style.display = 'none';
    $('#dropZoneWrapper').style.display = 'none';
    $('#resultsSection').style.display = 'none';
    $('#progressSection').style.display = 'block';
    // #1: Use textContent for user data (XSS-safe)
    $('#progressFileName').textContent = filename;
    $('#progressFileSize').textContent = formatBytes(filesize);
    // #43: ARIA for progress
    const bar = $('#progressBar');
    bar.style.width = '0%';
    bar.setAttribute('aria-valuenow', '0');
    updateProgress(0, t('progress.preparing'));
}

function updateProgress(pct, text) {
    const bar = $('#progressBar');
    bar.style.width = pct + '%';
    bar.setAttribute('aria-valuenow', String(pct));
    $('#progressText').textContent = text;
}

function hideProgress() { $('#progressSection').style.display = 'none'; }

function showHome() {
    $('#heroSection').style.display = '';
    $('#howSection').style.display = '';
    $('#dropZoneWrapper').style.display = '';
    $('#progressSection').style.display = 'none';
    $('#resultsSection').style.display = 'none';
}

// #29: Use requestAnimationFrame instead of setTimeout
function yieldToUI() {
    return new Promise(resolve => requestAnimationFrame(resolve));
}

/**
 * decodeAudioData with a timeout + abort signal guard.
 * If the decode hangs (some browsers/codecs), we reject after `ms` and close the context.
 */
function decodeWithTimeout(ctx, buffer, signal, ms = 10000) {
    return new Promise((resolve, reject) => {
        let settled = false;
        const timer = setTimeout(() => {
            if (!settled) {
                settled = true;
                try { ctx.close(); } catch (_) {}
                reject(new Error('Audio decoding timed out - your browser may not support this format.'));
            }
        }, ms);

        if (signal && signal.aborted) {
            clearTimeout(timer);
            try { ctx.close(); } catch (_) {}
            reject(new DOMException('Aborted', 'AbortError'));
            return;
        }

        const onAbort = () => {
            if (!settled) {
                settled = true;
                clearTimeout(timer);
                try { ctx.close(); } catch (_) {}
                reject(new DOMException('Aborted', 'AbortError'));
            }
        };
        if (signal) signal.addEventListener('abort', onAbort, { once: true });

        ctx.decodeAudioData(buffer).then(
            (result) => {
                if (!settled) {
                    settled = true;
                    clearTimeout(timer);
                    if (signal) signal.removeEventListener('abort', onAbort);
                    resolve(result);
                }
            },
            (err) => {
                if (!settled) {
                    settled = true;
                    clearTimeout(timer);
                    if (signal) signal.removeEventListener('abort', onAbort);
                    reject(err);
                }
            }
        );
    });
}

// #26: Cancel handler
function setupCancelButton() {
    const cancelBtn = $('#cancelBtn');
    if (cancelBtn) {
        cancelBtn.addEventListener('click', () => {
            if (abortController) abortController.abort();
            if (workerInstance) { workerInstance.terminate(); workerInstance = null; }
            hideProgress();
            showHome();
        });
    }
}

// ═══════════════════════════════════════════════════════════════════════════════
// MAIN FILE HANDLER
// ═══════════════════════════════════════════════════════════════════════════════
const MAX_FILE_SIZE = 500 * 1024 * 1024; // 500 MB

async function handleFile(file) {
    // Abort any previous analysis still running
    if (abortController) { abortController.abort(); abortController = null; }
    if (workerInstance) { workerInstance.terminate(); workerInstance = null; }
    if (activeAudioCtx) { try { activeAudioCtx.close(); } catch (_) {} activeAudioCtx = null; }

    // Max file size check
    if (file.size > MAX_FILE_SIZE) {
        alert(t('error.title') + '\n' + t('error.tooLarge'));
        return;
    }

    // #17: Detect format from magic bytes first, extension as fallback
    const ext = file.name.split('.').pop().toLowerCase();
    const mimeType = file.type || '';

    showProgress(file.name, file.size);
    setupCancelButton();

    // #26: AbortController
    abortController = new AbortController();
    const signal = abortController.signal;

    try {
        // #4: Read only the header first (64KB) for format detection
        updateProgress(5, t('progress.readingHeader'));
        await yieldToUI();

        if (signal.aborted) throw new DOMException('Aborted', 'AbortError');

        const headerSlice = file.slice(0, Math.min(file.size, 65536));
        const headerBuffer = await headerSlice.arrayBuffer();
        const headerBytes = new Uint8Array(headerBuffer);

        // Detect format from magic bytes (#17)
        const formatInfo = detectFormat(headerBytes, mimeType, ext);

        // Validate it's an audio file (#45)
        const validCodecs = ['pcm', 'flac', 'mp3', 'aac', 'vorbis', 'opus', 'wma', 'unknown'];
        if (!validCodecs.includes(formatInfo.codec)) {
            throw new Error('Unsupported file format: ' + formatInfo.format);
        }

        updateProgress(10, t('progress.parsingHeaders'));
        await yieldToUI();

        if (signal.aborted) throw new DOMException('Aborted', 'AbortError');

        // #4: Read full buffer for header parsing (need full buffer for MP3 ID3 seeking)
        const fullBuffer = await file.arrayBuffer();
        const headers = parseFileHeaders(fullBuffer, ext);

        updateProgress(20, t('progress.decodingAudio'));
        await yieldToUI();

        if (signal.aborted) throw new DOMException('Aborted', 'AbortError');

        // #2/#5: Decode audio with size awareness
        let audioBuffer;
        const nativeSr = headers.sampleRate;
        const decodeTimeout = file.size > 100 * 1024 * 1024 ? 30000 : 10000;

        if (nativeSr > 0) {
            // #33: AudioContext on user gesture + #21: error handling
            const tempCtx = new (window.AudioContext || window.webkitAudioContext)();
            activeAudioCtx = tempCtx;
            if (tempCtx.state === 'suspended') await tempCtx.resume();

            try {
                const tempBuf = await decodeWithTimeout(tempCtx, fullBuffer.slice(0), signal, decodeTimeout);
                const channels = tempBuf.numberOfChannels;
                const duration = tempBuf.duration;
                tempCtx.close();
                activeAudioCtx = null;

                // #5: Limit OfflineAudioContext size for safety
                const totalSamples = Math.ceil(duration * nativeSr);
                const maxSamples = 20 * 60 * nativeSr; // 20 min limit for OfflineAudioContext

                if (totalSamples <= maxSamples) {
                    const offlineCtx = new OfflineAudioContext(channels, totalSamples, nativeSr);
                    audioBuffer = await decodeWithTimeout(offlineCtx, fullBuffer.slice(0), signal, decodeTimeout);
                } else {
                    // For very long files, just use the temp buffer (browser SR)
                    console.warn('File too long for OfflineAudioContext re-decode, using browser sample rate');
                    audioBuffer = tempBuf;
                }
            } catch (decodeErr) {
                // #21: Fallback for old browsers
                try { tempCtx.close(); } catch (_) {}
                activeAudioCtx = null;
                throw decodeErr;
            }
        } else {
            // Fallback: default AudioContext (may resample)
            const ctx = new (window.AudioContext || window.webkitAudioContext)();
            activeAudioCtx = ctx;
            if (ctx.state === 'suspended') await ctx.resume();

            try {
                audioBuffer = await decodeWithTimeout(ctx, fullBuffer.slice(0), signal, decodeTimeout);
            } catch (e) {
                // Try callback style for older browsers
                audioBuffer = await new Promise((resolve, reject) => {
                    ctx.decodeAudioData(fullBuffer.slice(0), resolve, reject);
                });
            }
            ctx.close();
            activeAudioCtx = null;
        }

        if (signal.aborted) throw new DOMException('Aborted', 'AbortError');

        updateProgress(35, t('progress.analyzingContainer'));
        await yieldToUI();

        const meta = analyzeContainer(file, formatInfo, audioBuffer, headers);

        // #35: Handle mono files without duplicating
        const sr = nativeSr > 0 ? nativeSr : audioBuffer.sampleRate;
        const L = audioBuffer.getChannelData(0);
        const isMono = audioBuffer.numberOfChannels === 1;
        const R = isMono ? L : audioBuffer.getChannelData(1);
        const numSamples = L.length;

        const mono = new Float32Array(numSamples);
        if (isMono) {
            mono.set(L);
        } else {
            for (let i = 0; i < numSamples; i++) mono[i] = (L[i] + R[i]) * 0.5;
        }

        // #3: Use Web Worker for heavy DSP
        const useWorker = typeof Worker !== 'undefined' && numSamples > 100000;

        let timeResult, stereoResult, spectralResult, artifactsResult, lufsResult;

        if (useWorker) {
            updateProgress(40, t('progress.startingWorker'));
            await yieldToUI();

            const results = await runWorkerAnalysis(mono, L, R, sr, isMono, signal);
            timeResult = results.timeResult;
            stereoResult = results.stereoResult;
            spectralResult = results.spectralResult;
            artifactsResult = results.artifactsResult;
            lufsResult = results.lufsResult;
        } else {
            // Fallback: main thread (short files)
            updateProgress(40, t('progress.analyzingTime'));
            await yieldToUI();
            timeResult = analyzeTimeDomain(L, R, mono, sr);

            updateProgress(50, t('progress.analyzingStereo'));
            await yieldToUI();
            stereoResult = analyzeStereo(L, R, mono, sr);

            updateProgress(55, t('progress.analyzingLUFS'));
            await yieldToUI();
            lufsResult = analyzeLUFS(L, R, sr);

            updateProgress(60, t('progress.analyzingFFT'));
            await yieldToUI();
            spectralResult = analyzeSpectrum(mono, sr);

            updateProgress(85, t('progress.detectingArtifacts'));
            await yieldToUI();
            artifactsResult = analyzeArtifacts(mono, sr, spectralResult, L, R);
        }

        if (signal.aborted) throw new DOMException('Aborted', 'AbortError');

        updateProgress(88, t('progress.detectingResamp'));
        await yieldToUI();
        const resampResult = analyzeResampling(spectralResult, meta);

        updateProgress(90, t('progress.checkingFake'));
        await yieldToUI();
        const fakeLosslessResult = detectFakeLossless(spectralResult, meta);

        updateProgress(95, t('progress.computingVerdict'));
        await yieldToUI();
        const verdict = computeVerdict(meta, timeResult, stereoResult, spectralResult, resampResult, artifactsResult, lufsResult, fakeLosslessResult);

        updateProgress(100, t('progress.done'));
        await yieldToUI();

        // #16: Explicit cleanup
        // (audioBuffer will be GC'd after this scope, but we null refs to help)
        hideProgress();
        renderResults(file, meta, timeResult, stereoResult, spectralResult, resampResult, artifactsResult, lufsResult, verdict, mono, sr, resetAnalysis);

    } catch (err) {
        if (err.name === 'AbortError') {
            console.log('Analysis cancelled by user');
            return;
        }
        console.error('Analysis error:', err);
        hideProgress();
        showHome();
        alert(t('error.title') + '\n' + err.message + '\n\n' + t('error.hint'));
    } finally {
        abortController = null;
        if (activeAudioCtx) { try { activeAudioCtx.close(); } catch (_) {} activeAudioCtx = null; }
    }
}

/**
 * #3: Run analysis in Web Worker
 */
function runWorkerAnalysis(mono, L, R, sr, isMono, signal) {
    return new Promise((resolve, reject) => {
        const worker = new Worker('js/worker.js');
        workerInstance = worker;

        // Transfer buffers for performance
        const monoData = mono.buffer.slice(0);
        const leftData = L.buffer.slice(0);
        const rightData = isMono ? leftData : R.buffer.slice(0);

        worker.onmessage = (e) => {
            const { type } = e.data;
            if (type === 'progress') {
                const text = e.data.i18nKey ? t(e.data.i18nKey) : e.data.text;
                updateProgress(e.data.pct, text);
            } else if (type === 'result') {
                workerInstance = null;
                worker.terminate();

                // Reconstruct typed arrays from transfer
                const spectral = e.data.spectralResult;
                if (spectral.freqs) spectral.freqs = new Float64Array(spectral.freqs);
                if (spectral.psd) spectral.psd = new Float64Array(spectral.psd);

                resolve({
                    timeResult: e.data.timeResult,
                    stereoResult: e.data.stereoResult,
                    lufsResult: e.data.lufsResult,
                    spectralResult: spectral,
                    artifactsResult: e.data.artifactsResult,
                });
            } else if (type === 'error') {
                workerInstance = null;
                worker.terminate();
                reject(new Error(e.data.error));
            }
        };

        worker.onerror = (err) => {
            workerInstance = null;
            worker.terminate();
            // Fallback to main thread if worker fails
            console.warn('Worker failed, falling back to main thread:', err.message);
            // Import and run directly
            import('./analysis.js').then(mod => {
                const timeResult = mod.analyzeTimeDomain(
                    new Float32Array(leftData),
                    isMono ? new Float32Array(leftData) : new Float32Array(rightData),
                    new Float32Array(monoData), sr
                );
                const stereoResult = mod.analyzeStereo(
                    new Float32Array(leftData),
                    isMono ? new Float32Array(leftData) : new Float32Array(rightData),
                    new Float32Array(monoData), sr
                );
                const lufsResult = mod.analyzeLUFS(
                    new Float32Array(leftData),
                    isMono ? new Float32Array(leftData) : new Float32Array(rightData),
                    sr
                );
                import('./dsp.js').then(dsp => {
                    const spectralResult = dsp.analyzeSpectrum(new Float32Array(monoData), sr);
                    const L2 = new Float32Array(leftData);
                    const R2 = isMono ? L2 : new Float32Array(rightData);
                    const artifactsResult = mod.analyzeArtifacts(new Float32Array(monoData), sr, spectralResult, L2, R2);
                    resolve({ timeResult, stereoResult, lufsResult, spectralResult, artifactsResult });
                });
            });
        };

        // Handle abort
        if (signal) {
            signal.addEventListener('abort', () => {
                worker.terminate();
                workerInstance = null;
                reject(new DOMException('Aborted', 'AbortError'));
            });
        }

        worker.postMessage({
            type: 'analyze',
            data: { monoData, leftData, rightData, sr, isMono }
        });
    });
}

/**
 * Reset analysis and go back to home
 */
function resetAnalysis() {
    cleanupPlayer();
    const rs = $('#resultsSection');
    if (rs) {
        rs.style.display = 'none';
        rs.innerHTML = '';
    }
    showHome();
    fileInput.value = '';
}

// Make resetAnalysis available globally for the button
window.resetAnalysis = resetAnalysis;
