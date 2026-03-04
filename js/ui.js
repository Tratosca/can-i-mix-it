/**
 * CAN I MIX IT? - UI / DOM Construction
 * Fixes: #1 XSS prevention (no innerHTML with user data), #37 createElement,
 *        #43 ARIA attributes
 */

import { generateSpectrogram, generateFreqAxisLabels } from './spectrogram.js';
import { initPlayer } from './player.js';
import { t } from './i18n.js';

// ─── Confetti burst colors ───
const CONFETTI_COLORS = ['#22c55e', '#4ade80', '#3b82f6', '#60a5fa', '#06b6d4', '#f59e0b', '#fbbf24', '#ec4899', '#a855f7', '#c084fc', '#ffffff'];

/**
 * Launch a full-screen fountain confetti from the given element.
 * Particle count and speed scale logarithmically with the score (1–100).
 *   score 100 → ~600 particles, fast burst
 *   score  50 → ~200 particles, moderate
 *   score  85 → ~400 particles (threshold for club-ready)
 * @param {HTMLElement} origin - element to burst from (score ring)
 * @param {number} score - quality score 0–100
 */
function launchConfetti(origin, score) {
    const rect = origin.getBoundingClientRect();
    const cx = rect.left + rect.width / 2;
    const cy = rect.top + rect.height / 2;
    const vh = window.innerHeight;

    // Logarithmic scaling: log(score+1)/log(101) gives 0→1
    const intensity = Math.log(Math.max(score, 1) + 1) / Math.log(101);
    // Particle count: 60 at score 1, ~600 at score 100
    const totalTarget = Math.round(60 + 540 * intensity);
    // Speed multiplier: higher score = faster, snappier burst
    const speedMul = 0.5 + intensity * 0.8;
    // Duration: shorter at high scores (snappier), longer at low
    const durBase = 3.0 - intensity * 1.0; // 3.0s at low → 2.0s at high
    const durRange = 1.0 + intensity * 0.5;

    const w1 = Math.round(totalTarget * 0.5);
    const w2 = Math.round(totalTarget * 0.3);
    const w3 = totalTarget - w1 - w2;
    let totalSpawned = 0;

    function spawn(count, delayBase) {
        totalSpawned += count;
        const vw = window.innerWidth;
        for (let i = 0; i < count; i++) {
            // Full 360° explosion, biased slightly upward
            const angle = Math.random() * Math.PI * 2;
            const speed = (0.4 + Math.random() * 0.9) * speedMul;
            const vx = Math.cos(angle) * speed;
            const vy = Math.sin(angle) * speed;

            // Wide horizontal spread: cover the full viewport width
            const driftX = vx * vw * 0.6;
            // Vertical: upward component strong, downward weaker
            const launchY = Math.min(vy, vy * 0.3) * vh * 0.6 - Math.random() * vh * 0.15;
            const gravity = vh * (0.8 + Math.random() * 0.5);

            const rot = Math.random() * 1080 - 540;
            const size = 7 + Math.random() * 10;
            const shape = Math.random();
            let w, h, radius;
            if (shape < 0.33) { w = size; h = size; radius = '50%'; }
            else if (shape < 0.66) { w = size; h = size * 0.4; radius = '2px'; }
            else { w = size * 0.35; h = size; radius = '2px'; }

            const dur = durBase + Math.random() * durRange;
            const delay = delayBase + Math.random() * 0.4;
            const color = CONFETTI_COLORS[Math.floor(Math.random() * CONFETTI_COLORS.length)];

            const wrapper = document.createElement('div');
            wrapper.className = 'confetti-drift';
            wrapper.style.cssText = `
                left:${cx}px;top:${cy}px;
                --drift-x:${driftX}px;
                animation-duration:${dur}s;
                animation-delay:${delay}s;
            `;

            const p = document.createElement('div');
            p.className = 'confetti-particle';
            p.style.cssText = `
                width:${w}px;height:${h}px;
                background:${color};
                border-radius:${radius};
                --launch-y:${launchY}px;
                --gravity:${gravity}px;
                --rot:${rot}deg;
                animation-duration:${dur}s;
                animation-delay:${delay}s;
            `;

            wrapper.appendChild(p);
            document.body.appendChild(wrapper);
            wrapper.addEventListener('animationend', () => wrapper.remove());
        }
    }

    spawn(w1, 0);
    spawn(w2, 0.3 / speedMul);
    spawn(w3, 0.7 / speedMul);
}

/**
 * Format bytes to human-readable string
 * @param {number} bytes
 * @returns {string}
 */
export function formatBytes(bytes) {
    if (bytes < 1024) return bytes + ' B';
    if (bytes < 1048576) return (bytes / 1024).toFixed(1) + ' KB';
    return (bytes / 1048576).toFixed(1) + ' MB';
}

/**
 * Format duration in seconds to m:ss
 * @param {number} s
 * @returns {string}
 */
export function formatDuration(s) {
    const m = Math.floor(s / 60);
    const sec = Math.floor(s % 60);
    return `${m}:${sec.toString().padStart(2, '0')}`;
}

/**
 * Create a DOM element with attributes and children (safe, no innerHTML)
 * #1: XSS-safe element creation
 *
 * @param {string} tag
 * @param {object} [attrs]
 * @param {Array<string|Node>} [children]
 * @returns {HTMLElement}
 */
function el(tag, attrs = {}, children = []) {
    const elem = document.createElement(tag);
    for (const [key, val] of Object.entries(attrs)) {
        if (key === 'className') elem.className = val;
        else if (key === 'textContent') elem.textContent = val;
        else if (key === 'style' && typeof val === 'object') {
            Object.assign(elem.style, val);
        } else if (key.startsWith('on')) {
            elem.addEventListener(key.slice(2).toLowerCase(), val);
        } else if (key.startsWith('aria-') || key === 'role' || key === 'title') {
            elem.setAttribute(key, val);
        } else {
            elem.setAttribute(key, val);
        }
    }
    for (const child of children) {
        if (typeof child === 'string') {
            elem.appendChild(document.createTextNode(child));
        } else if (child instanceof Node) {
            elem.appendChild(child);
        }
    }
    return elem;
}

/**
 * Create an info item (label + value)
 * @param {string} label
 * @param {string} value
 * @param {object} [valueStyle]
 * @returns {HTMLElement}
 */
function infoItem(label, value, valueStyle = {}, penaltyBadge = null) {
    const children = [
        el('div', { className: 'info-item-label', textContent: label }),
        el('div', { className: 'info-item-value', textContent: value, style: valueStyle }),
    ];
    if (penaltyBadge) {
        children.push(penaltyBadge);
    }
    return el('div', { className: 'info-item' }, children);
}

/**
 * Create a penalty badge element for inline display
 * @param {object[]} penalties - All penalties from verdict
 * @param {string} key - The penalty key to match
 * @returns {HTMLElement|null}
 */
function penBadge(penalties, id) {
    const p = penalties.find(p => p.id === id);
    if (!p) return null;
    const color = p.sev === 'crit' ? '#ef4444' : '#eab308';
    const ptsLabel = p.pts === Infinity ? '−∞' : '\u2212' + p.pts + ' ' + t('results.pts');
    return el('span', {
        className: 'penalty-badge',
        textContent: ptsLabel,
        title: p.detail,
        style: { color, fontSize: '0.7rem', fontWeight: '700', marginLeft: '6px', padding: '1px 5px', borderRadius: '4px', background: color + '20' }
    });
}

/**
 * Render all analysis results into the results section
 * #1: All user data inserted via textContent (XSS-safe)
 * #43: ARIA attributes for accessibility
 *
 * @param {File} file
 * @param {object} meta
 * @param {object} timeR
 * @param {object} stereoR
 * @param {object} spectralR
 * @param {object} resampR
 * @param {object} artifactsR
 * @param {object} lufsR
 * @param {object} verdict
 * @param {Float32Array} mono
 * @param {number} sr
 * @param {Function} resetFn
 */
export function renderResults(file, meta, timeR, stereoR, spectralR, resampR, artifactsR, lufsR, verdict, mono, sr, resetFn) {
    const rs = document.querySelector('#resultsSection');
    if (!rs) return;
    rs.style.display = 'block';
    rs.innerHTML = ''; // Clear previous results (safe: no user data)

    const s100 = verdict.score100;
    let scoreColor;
    if (s100 >= 80) scoreColor = '#22c55e';
    else if (s100 >= 60) scoreColor = '#eab308';
    else if (s100 >= 40) scoreColor = '#f97316';
    else scoreColor = '#ef4444';

    const ringOffset = 502 - (502 * (s100 / 100));
    const clubIcons = { pass: '\u2705', warning: '\u26A0\uFE0F', fail: '\u274C' };
    const clubTexts = { pass: t('results.clubReady'), warning: t('results.clubCaution'), fail: t('results.clubFail') };

    // ── Warnings ──
    if (verdict.warnings && verdict.warnings.length > 0) {
        for (const w of verdict.warnings) {
            rs.appendChild(el('div', { className: 'warning-banner', 'aria-live': 'polite' }, [
                el('span', { textContent: '\u26A0\uFE0F' }),
                el('span', { textContent: w }),
            ]));
        }
    }

    const pens = verdict.penalties;

    // ── Score Card ──
    const scoreCard = el('div', {
        className: 'score-card animate-in',
        role: 'region',
        'aria-label': t('aria.qualityScore', { score: s100 })
    });

    scoreCard.appendChild(el('div', { className: 'score-label', textContent: t('results.scoreLabel') }));

    // SVG ring
    const ringContainer = el('div', { className: 'score-ring-container' });
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('class', 'score-ring');
    svg.setAttribute('viewBox', '0 0 180 180');
    const bgCircle = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
    bgCircle.setAttribute('class', 'score-ring-bg');
    bgCircle.setAttribute('cx', '90'); bgCircle.setAttribute('cy', '90'); bgCircle.setAttribute('r', '80');
    const fillCircle = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
    fillCircle.setAttribute('class', 'score-ring-fill');
    fillCircle.id = 'scoreRingFill';
    fillCircle.setAttribute('cx', '90'); fillCircle.setAttribute('cy', '90'); fillCircle.setAttribute('r', '80');
    fillCircle.setAttribute('stroke', scoreColor);
    fillCircle.style.strokeDashoffset = '502';
    svg.appendChild(bgCircle);
    svg.appendChild(fillCircle);
    ringContainer.appendChild(svg);

    const scoreValue = el('div', { className: 'score-value' }, [
        el('div', { className: 'score-number', textContent: String(s100), style: { color: scoreColor } }),
        el('div', { className: 'score-max', textContent: t('results.scoreMax') }),
    ]);
    ringContainer.appendChild(scoreValue);
    scoreCard.appendChild(ringContainer);

    scoreCard.appendChild(el('div', { className: 'score-verdict', textContent: verdict.verdictText, style: { color: scoreColor } }));
    scoreCard.appendChild(el('div', { className: 'score-detail', textContent: verdict.verdictDetail }));
    scoreCard.appendChild(el('div', { className: 'score-badges' }, [
        el('div', {
            className: 'club-badge ' + verdict.clubCompliance,
            textContent: clubIcons[verdict.clubCompliance] + ' ' + clubTexts[verdict.clubCompliance]
        }),
        el('div', { className: 'score-equiv', textContent: '🎧 ' + t('results.estimated') + ' ' + verdict.qualityEquiv }),
    ]));

    rs.appendChild(scoreCard);

    // Confetti burst when score is green (≥80) - originates from the score ring, intensity depends on score
    if (s100 >= 80) {
        requestAnimationFrame(() => {
            launchConfetti(ringContainer, s100);
        });
    }

    // ── Filename Card ──
    const fnCard = el('div', {
        className: 'info-card filename-card animate-in delay-1',
        role: 'region',
        'aria-label': file.name
    });
    fnCard.appendChild(el('div', {
        className: 'filename-card-title',
        textContent: '🎵 ' + file.name,
        title: file.name,
    }));
    rs.appendChild(fnCard);

    // ── File Info Card ──
    const fileCard = el('div', { className: 'info-card animate-in delay-1', role: 'region', 'aria-label': t('cards.fileInfo') });
    fileCard.appendChild(el('div', { className: 'info-card-header' }, [
        el('span', { className: 'info-card-icon', textContent: '\uD83D\uDCCB' }),
        el('span', { className: 'info-card-title', textContent: t('cards.fileInfo') }),
    ]));

    const fileGrid = el('div', { className: 'info-grid' }, [
        infoItem(t('fields.format'), meta.format),
        infoItem(t('fields.sampleRate'), (meta.sampleRate / 1000).toFixed(1) + ' kHz'),
        infoItem(t('fields.channels'), meta.channels === 2 ? t('fields.stereo') : meta.channels === 1 ? t('fields.mono') : meta.channels + 'ch'),
        infoItem(t('fields.duration'), formatDuration(meta.duration)),
        infoItem(t('fields.fileSize'), formatBytes(meta.sizeBytes)),
        infoItem(t('fields.bitrate'), meta.bitrateReal + ' kbps'),
        infoItem(t('fields.bitDepth'), meta.bitDepth + '-bit'),
    ]);
    fileCard.appendChild(fileGrid);
    rs.appendChild(fileCard);

    // ── Spectrum Bars Card ──
    const nyquist = meta.sampleRate >> 1;
    const specCard = el('div', { className: 'spectrum-card animate-in delay-2', role: 'region', 'aria-label': t('cards.spectrum') });
    specCard.appendChild(el('div', { className: 'info-card-header' }, [
        el('span', { className: 'info-card-icon', textContent: '\uD83D\uDCCA' }),
        el('span', { className: 'info-card-title', textContent: t('cards.spectrum') }),
    ]));

    const barsContainer = el('div', { className: 'spectrum-bars' });
    for (const [fLo, fHi, label] of spectralR.bands) {
        if (fLo >= nyquist) continue;
        const e = spectralR.bandEnergies[label];
        if (e === undefined) continue;
        const norm = e - spectralR.maxBandE;
        const heightPct = Math.max(2, Math.min(100, ((norm + 80) / 80) * 100));
        let barColor;
        if (fLo >= 16000 && norm < -50) barColor = '#ef4444';
        else if (fLo >= 14000 && norm < -40) barColor = '#eab308';
        else if (norm > -20) barColor = '#3B82F6';
        else if (norm > -40) barColor = '#2563EB';
        else barColor = '#1E293B';

        const wrapper = el('div', { className: 'spectrum-bar-wrapper' });
        wrapper.appendChild(el('div', {
            className: 'spectrum-bar',
            title: label + ': ' + norm.toFixed(1) + ' dBr',
            style: { height: heightPct + '%', background: barColor }
        }));
        wrapper.appendChild(el('div', { className: 'spectrum-bar-label', textContent: label }));
        barsContainer.appendChild(wrapper);
    }
    specCard.appendChild(barsContainer);

    const specGridItems = [
        infoItem(t('fields.effectiveCutoff'), spectralR.effectiveCutoff + ' Hz',
            { color: spectralR.effectiveCutoff < 17000 ? '#ef4444' : spectralR.effectiveCutoff < 19000 ? '#eab308' : '#22c55e' },
            penBadge(pens, 'spectralCutoff') || penBadge(pens, 'spectralWall') || penBadge(pens, 'cutoffMismatch')),
        infoItem(t('fields.wallSteepness'), spectralR.wallSteepness.toFixed(1) + ' dB/kHz'),
        infoItem(t('fields.rolloff95'), spectralR.roll95 + ' Hz'),
        infoItem(t('fields.spectralCentroid'), Math.round(spectralR.centroid) + ' Hz'),
        infoItem(t('fields.centroidMidHigh'), Math.round(spectralR.centroidMidHigh || spectralR.centroid) + ' Hz'),
    ];
    if ((meta.sampleRate >> 1) >= 16000) {
        specGridItems.push(infoItem(t('fields.hfDrop'), spectralR.hfDrop16.toFixed(1) + ' dB',
            { color: spectralR.hfDrop16 > 60 ? '#ef4444' : spectralR.hfDrop16 > 45 ? '#eab308' : '#22c55e' },
            penBadge(pens, 'hfDrop')));
    }
    const specGrid = el('div', { className: 'info-grid', style: { marginTop: '16px' } }, specGridItems);
    specCard.appendChild(specGrid);
    rs.appendChild(specCard);

    // ── Spectrogram Card ──
    const spectrogramCard = el('div', { className: 'spectrogram-card animate-in delay-2', role: 'region', 'aria-label': t('cards.spectrogram') });
    spectrogramCard.appendChild(el('div', { className: 'info-card-header' }, [
        el('span', { className: 'info-card-icon', textContent: '\uD83C\uDF08' }),
        el('span', { className: 'info-card-title', textContent: t('cards.spectrogram') }),
    ]));

    const spectrogramContainer = el('div', { className: 'spectrogram-container', id: 'spectrogramContainer' });
    spectrogramContainer.style.height = '350px';
    const canvas = el('canvas', { id: 'spectrogramCanvas' });
    spectrogramContainer.appendChild(canvas);
    spectrogramContainer.appendChild(el('div', { className: 'spectrogram-playhead', id: 'spectrogramPlayhead' }));
    spectrogramContainer.appendChild(el('div', { className: 'spectrogram-playhead-handle', id: 'spectrogramPlayheadHandle' }));
    spectrogramContainer.appendChild(el('div', { className: 'spectrogram-freq-axis', id: 'spectrogramFreqAxis' }));

    spectrogramCard.appendChild(spectrogramContainer);

    // ── Resize handles on the card ──
    const hBottom = el('div', { className: 'spec-resize spec-resize-bottom' });
    const hLeft = el('div', { className: 'spec-resize spec-resize-left' });
    const hRight = el('div', { className: 'spec-resize spec-resize-right' });
    spectrogramCard.appendChild(hBottom);
    spectrogramCard.appendChild(hLeft);
    spectrogramCard.appendChild(hRight);

    let resizeAxis = null; // 'v' or 'h'
    let resizeSide = null; // 'left' or 'right' for h
    let resizeStart = 0;
    let resizeStartDim = 0;
    let didResize = false;

    function beginResize(axis, side) {
        return (e) => {
            e.preventDefault();
            e.stopPropagation();
            resizeAxis = axis;
            resizeSide = side;
            didResize = false;
            const ev = e.touches ? e.touches[0] : e;
            resizeStart = axis === 'v' ? ev.clientY : ev.clientX;
            resizeStartDim = axis === 'v' ? spectrogramContainer.offsetHeight : spectrogramCard.offsetWidth;
        };
    }

    // Bottom: vertical resize
    hBottom.addEventListener('mousedown', beginResize('v', null));
    hBottom.addEventListener('touchstart', beginResize('v', null), { passive: false });

    // Sides: horizontal resize (symmetric expansion)
    hLeft.addEventListener('mousedown', beginResize('h', 'left'));
    hLeft.addEventListener('touchstart', beginResize('h', 'left'), { passive: false });
    hRight.addEventListener('mousedown', beginResize('h', 'right'));
    hRight.addEventListener('touchstart', beginResize('h', 'right'), { passive: false });

    function onResizeMove(e) {
        if (!resizeAxis) return;
        didResize = true;
        const ev = e.touches ? e.touches[0] : e;
        if (resizeAxis === 'v') {
            const maxH = Math.min(600, window.innerHeight - spectrogramContainer.getBoundingClientRect().top - 16);
            const newH = Math.max(100, Math.min(maxH, resizeStartDim + (ev.clientY - resizeStart)));
            spectrogramContainer.style.height = newH + 'px';
        } else {
            // Delta is outward from the card edge
            const delta = resizeSide === 'left' ? (resizeStart - ev.clientX) : (ev.clientX - resizeStart);
            const newW = Math.max(300, resizeStartDim + delta * 2);
            const maxW = window.innerWidth - 32;
            const clampedW = Math.min(newW, maxW);
            const parentW = spectrogramCard.parentElement.offsetWidth;
            if (clampedW > parentW) {
                const overflow = clampedW - parentW;
                spectrogramCard.style.marginLeft = -(overflow / 2) + 'px';
                spectrogramCard.style.marginRight = -(overflow / 2) + 'px';
                spectrogramCard.style.width = clampedW + 'px';
            } else {
                spectrogramCard.style.marginLeft = '';
                spectrogramCard.style.marginRight = '';
                spectrogramCard.style.width = '';
            }
        }
    }

    function onResizeEnd() {
        if (resizeAxis) {
            const wasV = resizeAxis === 'v';
            resizeAxis = null;
            resizeSide = null;
            if (didResize && wasV) {
                spectrogramContainer.addEventListener('click', (ev) => {
                    ev.stopImmediatePropagation();
                }, { once: true, capture: true });
            }
        }
    }

    document.addEventListener('mousemove', onResizeMove);
    document.addEventListener('touchmove', onResizeMove, { passive: true });
    document.addEventListener('mouseup', onResizeEnd);
    document.addEventListener('touchend', onResizeEnd);

    // Transport
    const transport = el('div', { className: 'spectrogram-transport' });
    transport.appendChild(el('button', {
        className: 'transport-btn', id: 'playBtn', title: t('aria.playPause'),
        textContent: '\u25B6', 'aria-label': t('aria.playPause')
    }));
    const timeSpan = el('span', { className: 'transport-time' }, [
        el('span', { id: 'currentTime', textContent: '0:00' }),
        document.createTextNode(' / ' + formatDuration(meta.duration)),
    ]);
    transport.appendChild(timeSpan);
    spectrogramCard.appendChild(transport);

    // Time axis
    const timeAxis = el('div', { className: 'spectrogram-axis' }, [
        el('span', { textContent: '0:00' }),
        el('span', { textContent: formatDuration(meta.duration / 4) }),
        el('span', { textContent: formatDuration(meta.duration / 2) }),
        el('span', { textContent: formatDuration(meta.duration * 3 / 4) }),
        el('span', { textContent: formatDuration(meta.duration) }),
    ]);
    spectrogramCard.appendChild(timeAxis);

    // Legend with dB scale - wrap gradient bar + dB labels in a shared container
    const scaleCol = el('div', { className: 'spectrogram-legend-scale' }, [
        el('div', { className: 'spectrogram-gradient-bar' }),
    ]);
    const dbScaleRow = el('div', { className: 'spectrogram-db-scale' });
    scaleCol.appendChild(dbScaleRow);

    const legend = el('div', { className: 'spectrogram-legend' }, [
        el('span', { textContent: t('spectrogram.quiet') }),
        scaleCol,
        el('span', { textContent: t('spectrogram.loud') }),
    ]);
    if (spectralR.effectiveCutoff < (meta.sampleRate / 2 - 1000)) {
        legend.appendChild(el('span', {
            textContent: '--- ' + t('spectrogram.cutoff') + ' ' + spectralR.effectiveCutoff + ' Hz',
            style: { color: '#ef4444', marginLeft: '12px' }
        }));
    }
    spectrogramCard.appendChild(legend);
    rs.appendChild(spectrogramCard);

    // ── Dynamics Card ──
    const dynCard = el('div', { className: 'info-card animate-in delay-3', role: 'region', 'aria-label': t('cards.dynamics') });
    dynCard.appendChild(el('div', { className: 'info-card-header' }, [
        el('span', { className: 'info-card-icon', textContent: '\uD83D\uDD0A' }),
        el('span', { className: 'info-card-title', textContent: t('cards.dynamics') }),
    ]));
    dynCard.appendChild(el('div', { className: 'info-grid' }, [
        infoItem(t('fields.dynamicRange'), 'DR ' + timeR.drValue,
            { color: timeR.drValue < 7 ? '#ef4444' : timeR.drValue < 11 ? '#eab308' : '#22c55e' },
            penBadge(pens, 'dynamicRange')),
        infoItem(t('fields.lra'), lufsR.lra != null ? lufsR.lra.toFixed(1) + ' LU' : 'N/A',
            lufsR.lra != null ? { color: lufsR.lra < 4 ? '#ef4444' : lufsR.lra < 8 ? '#eab308' : '#22c55e' } : { color: 'var(--text-dim)' }),
        infoItem(t('fields.rmsLevel'), timeR.rmsDb.toFixed(1) + ' dB'),
        infoItem(t('fields.peakLevel'), timeR.peakDb.toFixed(1) + ' dB'),
        infoItem(t('fields.truePeak'), timeR.truePeakDb.toFixed(1) + ' dBTP',
            { color: timeR.truePeakDb > 0 ? '#ef4444' : '#22c55e' },
            penBadge(pens, 'truePeak')),
        infoItem(t('fields.crestFactor'), timeR.crestDb.toFixed(1) + ' dB'),
        infoItem(t('fields.clipping'), timeR.clipEvents > 0 ? timeR.clipEvents + ' ' + t('fields.clippingEvents') : t('fields.clippingNone'),
            { color: timeR.clipEvents > 0 ? '#ef4444' : '#22c55e' },
            penBadge(pens, 'clipping')),
        infoItem(t('fields.lufsIntegrated'), lufsR.integrated.toFixed(1) + ' LUFS'),
        infoItem(t('fields.lufsShortTerm'), lufsR.shortTermMax.toFixed(1) + ' LUFS'),
    ]));
    rs.appendChild(dynCard);

    // ── Stereo Card ──
    const stereoCard = el('div', { className: 'info-card animate-in delay-3', role: 'region', 'aria-label': t('cards.stereo') });
    stereoCard.appendChild(el('div', { className: 'info-card-header' }, [
        el('span', { className: 'info-card-icon', textContent: '\uD83C\uDFA8' }),
        el('span', { className: 'info-card-title', textContent: t('cards.stereo') }),
    ]));
    stereoCard.appendChild(el('div', { className: 'info-grid' }, [
        infoItem(t('fields.correlation'), stereoR.corr.toFixed(3)),
        infoItem(t('fields.hfCorrelation'), stereoR.corrHf.toFixed(3),
            { color: stereoR.corrHf > 0.98 ? '#eab308' : '#22c55e' },
            penBadge(pens, 'suspectStereo')),
        infoItem(t('fields.subCorrelation'), (stereoR.corrSub != null ? stereoR.corrSub.toFixed(3) : 'N/A'),
            { color: (stereoR.corrSub != null && stereoR.corrSub < 0.8) ? '#ef4444' : (stereoR.corrSub != null && stereoR.corrSub < 0.95) ? '#eab308' : '#22c55e' },
            penBadge(pens, 'subPhase')),
        infoItem(t('fields.msRatio'), stereoR.msRatioDb.toFixed(1) + ' dB'),
        infoItem(t('fields.lrBalance'), stereoR.lrBalanceDb.toFixed(2) + ' dB'),
        infoItem(t('fields.monoDuplicate'), stereoR.pseudoMono ? t('fields.yes') : t('fields.no'),
            { color: stereoR.pseudoMono ? '#ef4444' : '#22c55e' },
            penBadge(pens, 'monoDuplicate')),
    ]));
    rs.appendChild(stereoCard);

    // ── Artifacts & Transcode Card ──
    const artCard = el('div', { className: 'info-card animate-in delay-4', role: 'region', 'aria-label': t('cards.artifacts') });
    artCard.appendChild(el('div', { className: 'info-card-header' }, [
        el('span', { className: 'info-card-icon', textContent: '\uD83D\uDD0D' }),
        el('span', { className: 'info-card-title', textContent: t('cards.artifacts') }),
    ]));
    const artGridItems = [
        infoItem(t('fields.preEcho'), artifactsR.preEchoEvents + ' (' + t('fields.preEchoScore') + ' ' + (artifactsR.preEchoScore || 0) + ')',
            { color: (artifactsR.preEchoScore || 0) > 30 ? '#ef4444' : (artifactsR.preEchoScore || 0) > 10 ? '#eab308' : '#22c55e' },
            penBadge(pens, 'preEcho')),
        infoItem(t('fields.residualFloor'), artifactsR.noiseFloorDb.toFixed(1) + ' dB',
            { color: artifactsR.noiseFloorDb > -20 ? '#ef4444' : '#22c55e' },
            penBadge(pens, 'noiseFloor')),
        infoItem(t('fields.blockiness'), (artifactsR.blockinessScore * 100).toFixed(0) + '%',
            { color: artifactsR.blockinessScore > 0.3 ? '#eab308' : '#22c55e' },
            penBadge(pens, 'blockiness')),
    ];
    if (resampR.upsampled) {
        artGridItems.push(infoItem(t('fields.upsampling'), t('fields.upsamplingDetected', { ratio: resampR.cutoffRatio.toFixed(2) }),
            { color: '#ef4444' },
            penBadge(pens, 'upsampling')));
    } else {
        artGridItems.push(infoItem(t('fields.upsampling'), t('fields.upsamplingNone'), { color: '#22c55e' }));
    }
    const fakePen = pens.find(p => p.id === 'fakeLossless');
    if (fakePen) {
        artGridItems.push(infoItem(t('fields.fakeLossless'), t('fields.yes'),
            { color: '#ef4444' },
            penBadge(pens, 'fakeLossless')));
    } else if (meta.format === 'WAV' || meta.format === 'FLAC' || meta.format === 'AIFF') {
        artGridItems.push(infoItem(t('fields.fakeLossless'), t('fields.no'), { color: '#22c55e' }));
    }
    artCard.appendChild(el('div', { className: 'info-grid' }, artGridItems));
    rs.appendChild(artCard);

    // ── Penalties Card ──
    const penCard = el('div', {
        className: 'penalties-card animate-in delay-4',
        role: 'region',
        'aria-label': t('cards.penalties')
    });
    penCard.appendChild(el('div', { className: 'info-card-header' }, [
        el('span', { className: 'info-card-icon', textContent: '\u2696\uFE0F' }),
        el('span', { className: 'info-card-title', textContent: t('cards.penalties') + ' (' + (verdict.score100 === 0 && verdict.totalPts >= 100 ? '−∞' : '\u2212' + verdict.totalPts + ' ' + t('results.pts')) + ')' }),
    ]));

    if (verdict.penalties.length > 0) {
        const cats = {};
        for (const p of verdict.penalties) {
            if (!cats[p.cat]) cats[p.cat] = [];
            cats[p.cat].push(p);
        }
        for (const [cat, items] of Object.entries(cats)) {
            const catPts = items.reduce((s, i) => i.pts === Infinity ? Infinity : s + i.pts, 0);
            const catPtsLabel = catPts === Infinity ? '−∞' : catPts + ' ' + t('results.pts');
            const catDiv = el('div', { className: 'penalty-category' });
            catDiv.appendChild(el('div', { className: 'penalty-cat-header' }, [
                el('span', { className: 'penalty-cat-name', textContent: cat }),
                el('span', { className: 'penalty-cat-pts', textContent: catPtsLabel }),
            ]));

            for (const p of items) {
                const ptsText = p.pts === Infinity ? '−∞' : '\u2212' + p.pts;
                catDiv.appendChild(el('div', { className: 'penalty-item' }, [
                    el('span', { className: 'penalty-icon', textContent: p.sev === 'crit' ? '\uD83D\uDD34' : '\uD83D\uDFE1' }),
                    el('span', { className: 'penalty-key', textContent: p.key }),
                    el('span', { className: 'penalty-pts ' + p.sev, textContent: ptsText }),
                    el('span', { className: 'penalty-detail', textContent: p.detail }),
                ]));
            }
            penCard.appendChild(catDiv);
        }
    } else {
        penCard.appendChild(el('div', {
            style: { textAlign: 'center', padding: '16px', color: 'var(--green)' },
            textContent: t('penalties.noPenalties')
        }));
    }
    rs.appendChild(penCard);

    // ── Export JSON Button ──
    rs.appendChild(el('button', {
        className: 'export-json-btn animate-in delay-4',
        textContent: t('results.exportJson'),
        onClick: () => {
            const report = {
                version: '2.0',
                date: new Date().toISOString(),
                file: { name: file.name, size: meta.sizeBytes, format: meta.format, sampleRate: meta.sampleRate, channels: meta.channels, bitDepth: meta.bitDepth, duration: meta.duration, bitrate: meta.bitrateReal },
                spectrum: { effectiveCutoff: spectralR.effectiveCutoff, wallSteepness: spectralR.wallSteepness, rolloff95: spectralR.roll95, centroid: Math.round(spectralR.centroid), centroidMidHigh: Math.round(spectralR.centroidMidHigh || spectralR.centroid), hfDrop16: +spectralR.hfDrop16.toFixed(1) },
                dynamics: { drValue: timeR.drValue, lra: lufsR.lra != null ? lufsR.lra : null, rmsDb: +timeR.rmsDb.toFixed(1), peakDb: +timeR.peakDb.toFixed(1), truePeakDb: +timeR.truePeakDb.toFixed(1), crestDb: +timeR.crestDb.toFixed(1), clipEvents: timeR.clipEvents, lufsIntegrated: lufsR.integrated, lufsShortTermMax: lufsR.shortTermMax },
                stereo: { correlation: +stereoR.corr.toFixed(3), hfCorrelation: +stereoR.corrHf.toFixed(3), subCorrelation: stereoR.corrSub != null ? +stereoR.corrSub.toFixed(3) : null, msRatioDb: +stereoR.msRatioDb.toFixed(1), lrBalanceDb: +stereoR.lrBalanceDb.toFixed(2), pseudoMono: stereoR.pseudoMono },
                artifacts: { preEchoEvents: artifactsR.preEchoEvents, preEchoScore: artifactsR.preEchoScore || 0, residualFloorDb: +artifactsR.noiseFloorDb.toFixed(1), blockinessScore: +artifactsR.blockinessScore.toFixed(2), upsampled: resampR.upsampled, upsamplingRatio: resampR.upsampled ? +resampR.cutoffRatio.toFixed(2) : null },
                verdict: { score100: verdict.score100, score5: verdict.score5, totalPenalties: verdict.totalPts, clubCompliance: verdict.clubCompliance, qualityLabel: verdict.qualityLabel, qualityEquiv: verdict.qualityEquiv, penalties: verdict.penalties.map(p => ({ category: p.cat, key: p.key, points: p.pts === Infinity ? '∞' : p.pts, severity: p.sev, detail: p.detail })) },
                methodology: { fftSize: 32768, fftWindow: 'Hann', truePeakOversampling: '4x', loudnessStandard: 'EBU R128 / ITU-R BS.1770-4', drMethod: 'Peak/RMS (TT DR)', lraMethod: 'EBU R128 LRA' }
            };
            const blob = new Blob([JSON.stringify(report, null, 2)], { type: 'application/json' });
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = file.name.replace(/\.[^.]+$/, '') + '_analysis.json';
            a.click();
            URL.revokeObjectURL(url);
        },
        'aria-label': t('aria.exportJson')
    }));

    // ── New Analysis Button ──
    rs.appendChild(el('button', {
        className: 'new-analysis-btn animate-in delay-4',
        textContent: t('results.newAnalysisIcon') + ' ' + t('results.newAnalysis'),
        onClick: resetFn,
        'aria-label': t('aria.newAnalysis')
    }));

    // ── Animate + Draw spectrogram ──
    requestAnimationFrame(() => {
        requestAnimationFrame(() => {
            // Animate score ring
            if (fillCircle) fillCircle.style.strokeDashoffset = ringOffset;

            // Generate spectrogram
            let specResult = null;
            if (canvas && mono && sr) {
                const cutoff = spectralR.effectiveCutoff < (sr / 2 - 1000) ? spectralR.effectiveCutoff : 0;
                specResult = generateSpectrogram(canvas, mono, sr, cutoff);

                // Frequency axis labels
                const freqAxis = document.querySelector('#spectrogramFreqAxis');
                if (freqAxis && specResult) {
                    generateFreqAxisLabels(freqAxis, specResult.maxDisplayHz);
                }

                // Populate dB scale
                if (specResult && dbScaleRow) {
                    const maxDb = Math.round(specResult.globalMaxDb);
                    const minDb = maxDb - specResult.dynamicRangeDb;
                    const steps = [minDb, Math.round(minDb + specResult.dynamicRangeDb * 0.25), Math.round(minDb + specResult.dynamicRangeDb * 0.5), Math.round(minDb + specResult.dynamicRangeDb * 0.75), maxDb];
                    for (const db of steps) {
                        dbScaleRow.appendChild(el('span', { textContent: db + ' dB' }));
                    }
                }
            }

            // Init audio player with spectrogram time range for accurate sync
            initPlayer(file, meta.duration, specResult ? specResult.spectrogramStartTime : 0, specResult ? specResult.spectrogramEndTime : meta.duration);
        });
    });
}
