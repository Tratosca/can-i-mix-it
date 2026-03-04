/**
 * CAN I MIX IT? - Web Worker for Heavy DSP
 * Fix #3: Move heavy computation off the main thread
 *
 * This worker receives audio data and performs all CPU-intensive analysis.
 * Communication via postMessage with progress updates.
 */

// Import DSP and analysis functions
// Note: Workers can't use ES modules in all browsers, so we inline the needed functions
// or use importScripts. For broad compat we'll use importScripts with module shim.

// Since workers need self-contained code, we duplicate the core functions here.
// In a build-step setup, these would be shared modules.

self.onmessage = function(e) {
    const { type, data } = e.data;

    if (type === 'analyze') {
        try {
            performAnalysis(data);
        } catch (err) {
            self.postMessage({ type: 'error', error: err.message });
        }
    }
};

function performAnalysis(data) {
    const { monoData, leftData, rightData, sr, isMono } = data;

    const mono = new Float32Array(monoData);
    const L = new Float32Array(leftData);
    const R = isMono ? L : new Float32Array(rightData);

    // Progress: 0-100 - use i18n keys resolved by main thread
    self.postMessage({ type: 'progress', pct: 40, i18nKey: 'progress.analyzingTime' });
    const timeResult = analyzeTimeDomainWorker(L, R, mono, sr);

    self.postMessage({ type: 'progress', pct: 50, i18nKey: 'progress.analyzingStereo' });
    const stereoResult = analyzeStereoWorker(L, R, mono, sr);

    self.postMessage({ type: 'progress', pct: 55, i18nKey: 'progress.analyzingLUFS' });
    const lufsResult = analyzeLUFSWorker(L, R, sr);

    self.postMessage({ type: 'progress', pct: 65, i18nKey: 'progress.analyzingFFT' });
    const spectralResult = analyzeSpectrumWorker(mono, sr);

    self.postMessage({ type: 'progress', pct: 85, i18nKey: 'progress.detectingArtifacts' });
    const artifactsResult = analyzeArtifactsWorker(mono, sr, spectralResult, L, R);

    self.postMessage({ type: 'progress', pct: 95, i18nKey: 'progress.computingVerdict' });

    self.postMessage({
        type: 'result',
        timeResult,
        stereoResult,
        lufsResult,
        spectralResult: sanitizeForTransfer(spectralResult),
        artifactsResult,
    });
}

/**
 * Remove non-transferable data (Float64Array → regular arrays for postMessage)
 */
function sanitizeForTransfer(obj) {
    const result = { ...obj };
    // Convert typed arrays to regular arrays for structured clone
    if (result.freqs) result.freqs = Array.from(result.freqs);
    if (result.psd) result.psd = Array.from(result.psd);
    return result;
}

// ═══════════════════════════════════════════════════════════════════════════════
// INLINED WORKER FUNCTIONS (duplicated from modules for Worker compatibility)
// ═══════════════════════════════════════════════════════════════════════════════

function fftInPlace(real, imag) {
    const n = real.length;
    let j = 0;
    for (let i = 0; i < n; i++) {
        if (j > i) {
            const tr = real[i]; real[i] = real[j]; real[j] = tr;
            const ti = imag[i]; imag[i] = imag[j]; imag[j] = ti;
        }
        let m = n >> 1;
        while (m >= 1 && j >= m) { j -= m; m >>= 1; }
        j += m;
    }
    for (let len = 2; len <= n; len <<= 1) {
        const halfLen = len >> 1;
        const angleStep = -2 * Math.PI / len;
        const twR = new Float64Array(halfLen);
        const twI = new Float64Array(halfLen);
        for (let k = 0; k < halfLen; k++) {
            const angle = angleStep * k;
            twR[k] = Math.cos(angle);
            twI[k] = Math.sin(angle);
        }
        for (let i = 0; i < n; i += len) {
            for (let k = 0; k < halfLen; k++) {
                const i1 = i + k, i2 = i + k + halfLen;
                const tR = twR[k] * real[i2] - twI[k] * imag[i2];
                const tI = twI[k] * real[i2] + twR[k] * imag[i2];
                real[i2] = real[i1] - tR; imag[i2] = imag[i1] - tI;
                real[i1] += tR; imag[i1] += tI;
            }
        }
    }
}

function bandEnergyDb(freqs, psd, fLo, fHi) {
    let sumSq = 0, count = 0;
    for (let i = 0; i < freqs.length; i++) {
        if (freqs[i] >= fLo && freqs[i] < fHi) { sumSq += psd[i]; count++; }
    }
    return 10 * Math.log10((count > 0 ? sumSq / count : 1e-30) + 1e-30);
}

function spectralRolloff(freqs, psd, threshold) {
    let total = 0;
    for (let i = 0; i < psd.length; i++) total += psd[i];
    let cum = 0;
    for (let i = 0; i < psd.length; i++) { cum += psd[i]; if (cum >= total * threshold) return Math.round(freqs[i]); }
    return Math.round(freqs[freqs.length - 1]);
}

function spectralFlatness(psd, freqs, fLow) {
    let sumLog = 0, sumVal = 0, count = 0;
    for (let i = 0; i < freqs.length; i++) {
        if (freqs[i] >= fLow) { sumLog += Math.log(psd[i] + 1e-30); sumVal += psd[i]; count++; }
    }
    if (count === 0) return 0;
    return Math.exp(sumLog / count) / (sumVal / count + 1e-30);
}

function smoothArray(arr, windowSize) {
    const result = new Float64Array(arr.length);
    const half = windowSize >> 1;
    for (let i = 0; i < arr.length; i++) {
        let s = 0, cnt = 0;
        const lo = Math.max(0, i - half), hi = Math.min(arr.length, i + half + 1);
        for (let j = lo; j < hi; j++) { s += arr[j]; cnt++; }
        result[i] = s / cnt;
    }
    return result;
}

// ── Time Domain (worker version) ──
function analyzeTimeDomainWorker(L, R, mono, sr) {
    const n = mono.length;
    let sumSqL = 0, sumSqR = 0, sumSqM = 0, peakL = 0, peakR = 0, sumL = 0, sumR = 0;
    let clipEvents = 0, consecutiveClip = 0, totalClipSamples = 0;

    for (let i = 0; i < n; i++) {
        const lv = L[i], rv = R[i], mv = mono[i];
        sumSqL += lv * lv; sumSqR += rv * rv; sumSqM += mv * mv;
        const aL = lv < 0 ? -lv : lv; const aR = rv < 0 ? -rv : rv;
        if (aL > peakL) peakL = aL; if (aR > peakR) peakR = aR;
        sumL += lv; sumR += rv;
        const aM = mv < 0 ? -mv : mv;
        if (aM >= 0.9999) { consecutiveClip++; totalClipSamples++; }
        else { if (consecutiveClip >= 3) clipEvents++; consecutiveClip = 0; }
    }
    if (consecutiveClip >= 3) clipEvents++;

    const rmsM = n > 0 ? Math.sqrt(sumSqM / n) : 0;
    const rmsDb = 20 * Math.log10(rmsM + 1e-12);
    const peakM = Math.max(peakL, peakR);
    const peakDb = 20 * Math.log10(peakM + 1e-12);
    const crestDb = peakDb - rmsDb;
    const clipPct = n > 0 ? (totalClipSamples / n) * 100 : 0;

    // True peak (4x oversampled)
    let truePeak = peakM;
    const TAPS = 12; const HALF = 6;
    const coeffs = [
        [-0.0125, 0.0424, -0.1167, 0.6007, 0.5322, -0.1167, 0.0424, -0.0125, 0.0035, -0.0008, 0.0001, 0.0000],
        [-0.0179, 0.0651, -0.2935, 0.8274, 0.8274, -0.2935, 0.0651, -0.0179, 0.0049, -0.0011, 0.0002, 0.0000],
        [-0.0125, 0.0424, -0.1167, 0.5322, 0.6007, -0.1167, 0.0424, -0.0125, 0.0035, -0.0008, 0.0001, 0.0000],
    ];
    for (let i = 0; i < n; i++) { const a = mono[i] < 0 ? -mono[i] : mono[i]; if (a > truePeak) truePeak = a; }
    for (let i = HALF; i < n - HALF; i++) {
        for (let phase = 0; phase < 3; phase++) {
            let sum = 0; const c = coeffs[phase];
            for (let t = 0; t < TAPS; t++) sum += mono[i - HALF + t] * c[t];
            const a = sum < 0 ? -sum : sum;
            if (a > truePeak) truePeak = a;
        }
    }
    const truePeakDb = 20 * Math.log10(truePeak + 1e-12);

    // DR
    const blockSize = Math.floor(3 * sr);
    const nBlocks = Math.max(0, Math.floor(n / blockSize));
    const rmsBlocks = [], pkBlocks = [];
    for (let b = 0; b < nBlocks; b++) {
        let s = 0, pk = 0; const start = b * blockSize;
        for (let i = start; i < start + blockSize; i++) {
            s += mono[i] * mono[i]; const a = mono[i] < 0 ? -mono[i] : mono[i]; if (a > pk) pk = a;
        }
        rmsBlocks.push(Math.sqrt(s / blockSize)); pkBlocks.push(pk);
    }
    let drValue = 0;
    if (rmsBlocks.length > 0) {
        const sortedPeaks = [...pkBlocks].sort((a, b) => b - a);
        const refPeak = sortedPeaks.length >= 2 ? sortedPeaks[1] : sortedPeaks[0];
        const sortedRms = [...rmsBlocks].sort((a, b) => b - a);
        const top20Count = Math.max(1, Math.floor(sortedRms.length * 0.2));
        let rmsSum = 0;
        for (let i = 0; i < top20Count; i++) rmsSum += sortedRms[i] * sortedRms[i];
        const rmsTop = Math.sqrt(rmsSum / top20Count);
        if (rmsTop > 1e-10) drValue = Math.round(20 * Math.log10(refPeak / rmsTop));
    }

    const silenceThresh = Math.pow(10, -60 / 20);
    let silentCount = 0;
    for (let i = 0; i < n; i++) { const a = mono[i] < 0 ? -mono[i] : mono[i]; if (a < silenceThresh) silentCount++; }

    return {
        rmsDb, peakDb, truePeakDb, crestDb, clipEvents, clipSamples: totalClipSamples, clipPct,
        drValue, dcL: n > 0 ? sumL / n : 0, dcR: n > 0 ? sumR / n : 0,
        silenceRatio: n > 0 ? (silentCount / n) * 100 : 0, N: n, duration: n / sr,
    };
}

// ── Stereo (worker version) ──
function analyzeStereoWorker(L, R, mono, sr) {
    if (L === R || L.length === 0) {
        return { corr: 1, corrHf: 1, corrSub: 1, msRatioDb: -100, lrBalanceDb: 0, energyDiffRatio: 0, pseudoMono: true, pseudoStereoSuspect: false };
    }
    const n = L.length;
    let meanL = 0, meanR = 0;
    for (let i = 0; i < n; i++) { meanL += L[i]; meanR += R[i]; }
    if (n === 0) return { corr: 0, corrHf: 0, corrSub: 1, msRatioDb: -100, lrBalanceDb: 0, energyDiffRatio: 0, pseudoMono: false, pseudoStereoSuspect: false };
    meanL /= n; meanR /= n;

    let sumLR = 0, sumL2 = 0, sumR2 = 0, sumM2 = 0, sumS2 = 0, sumD2 = 0, sumLsq = 0, sumRsq = 0;
    for (let i = 0; i < n; i++) {
        const lv = L[i] - meanL, rv = R[i] - meanR;
        sumLR += lv * rv; sumL2 += lv * lv; sumR2 += rv * rv;
        const m = (L[i] + R[i]) * 0.5, s = (L[i] - R[i]) * 0.5, d = L[i] - R[i];
        sumM2 += m * m; sumS2 += s * s; sumD2 += d * d;
        sumLsq += L[i] * L[i]; sumRsq += R[i] * R[i];
    }

    const denom = Math.sqrt(sumL2 * sumR2);
    const corr = denom > 1e-10 ? Math.max(-1, Math.min(1, sumLR / denom)) : 0;
    const rmsM = Math.sqrt(sumM2 / n), rmsS = Math.sqrt(sumS2 / n), rmsDiff = Math.sqrt(sumD2 / n);
    const msRatioDb = rmsM > 1e-10 ? 20 * Math.log10((rmsS + 1e-12) / rmsM) : -100;
    const rmsL = Math.sqrt(sumLsq / n), rmsR = Math.sqrt(sumRsq / n);
    const lrBalanceDb = rmsR > 1e-10 ? 20 * Math.log10((rmsL + 1e-12) / rmsR) : 0;
    const energyDiffRatio = rmsM > 1e-10 ? rmsDiff / rmsM : 0;
    const pseudoMono = corr > 0.999 && energyDiffRatio < 0.001;
    const pseudoStereoSuspect = corr > 0.95;

    // Sub bass mono compliance: correlation in 20-120Hz band
    let corrSub = 1;
    if (sr >= 500) {
        const fc = 120;
        const w0 = 2 * Math.PI * fc / sr;
        const cosW = Math.cos(w0);
        const alpha = Math.sin(w0) / (2 * 0.707);
        const a0 = 1 + alpha;
        const b0_lp = ((1 - cosW) / 2) / a0;
        const b1_lp = (1 - cosW) / a0;
        const b2_lp = ((1 - cosW) / 2) / a0;
        const a1_lp = (-2 * cosW) / a0;
        const a2_lp = (1 - alpha) / a0;

        let x1L = 0, x2L = 0, y1L = 0, y2L = 0;
        let x1R = 0, x2R = 0, y1R = 0, y2R = 0;
        let subLR = 0, subL2 = 0, subR2 = 0;

        for (let i = 0; i < n; i++) {
            const yL = b0_lp*L[i]+b1_lp*x1L+b2_lp*x2L-a1_lp*y1L-a2_lp*y2L;
            x2L=x1L; x1L=L[i]; y2L=y1L; y1L=yL;
            const yR = b0_lp*R[i]+b1_lp*x1R+b2_lp*x2R-a1_lp*y1R-a2_lp*y2R;
            x2R=x1R; x1R=R[i]; y2R=y1R; y1R=yR;
            subLR+=yL*yR; subL2+=yL*yL; subR2+=yR*yR;
        }
        const subDenom = Math.sqrt(subL2 * subR2);
        if (subDenom > 1e-10) corrSub = Math.max(-1, Math.min(1, subLR / subDenom));
    }

    return { corr, corrHf: corr, corrSub, msRatioDb, lrBalanceDb, energyDiffRatio, pseudoMono, pseudoStereoSuspect };
}

// ── LUFS (worker version) ──
function analyzeLUFSWorker(L, R, sr) {
    const n = L.length;
    if (n === 0) return { integrated: -70, shortTermMax: -70 };

    const kL = applyKWeighting(L, sr);
    const kR = L === R ? kL : applyKWeighting(R, sr);

    const blockSize400 = Math.floor(0.4 * sr);
    const blockSize3s = Math.floor(3 * sr);
    const hop = Math.floor(0.1 * sr);
    const momentary = [], shortTerm = [];

    for (let i = 0; i + blockSize400 <= n; i += hop) {
        let sL = 0, sR = 0;
        for (let j = i; j < i + blockSize400; j++) { sL += kL[j] * kL[j]; sR += kR[j] * kR[j]; }
        momentary.push(-0.691 + 10 * Math.log10((sL + sR) / (2 * blockSize400) + 1e-30));
    }
    for (let i = 0; i + blockSize3s <= n; i += hop) {
        let sL = 0, sR = 0;
        for (let j = i; j < i + blockSize3s; j++) { sL += kL[j] * kL[j]; sR += kR[j] * kR[j]; }
        shortTerm.push(-0.691 + 10 * Math.log10((sL + sR) / (2 * blockSize3s) + 1e-30));
    }

    const aboveAbs = momentary.filter(l => l > -70);
    if (aboveAbs.length === 0) return { integrated: -70, shortTermMax: -70 };
    const ungatedAvg = aboveAbs.reduce((s, l) => s + Math.pow(10, l / 10), 0) / aboveAbs.length;
    const relGate = 10 * Math.log10(ungatedAvg + 1e-30) - 10;
    const aboveRel = aboveAbs.filter(l => l > relGate);
    let integrated = -70;
    if (aboveRel.length > 0) {
        const gatedAvg = aboveRel.reduce((s, l) => s + Math.pow(10, l / 10), 0) / aboveRel.length;
        integrated = 10 * Math.log10(gatedAvg + 1e-30);
    }
    const shortTermMax = shortTerm.length > 0 ? Math.max(...shortTerm) : -70;

    // EBU R128 Loudness Range (LRA)
    // Guard: files < 10s produce unreliable LRA (too few 3s blocks)
    const duration = n / sr;
    let lra = duration < 10 ? null : 0;
    if (lra !== null && shortTerm.length > 0) {
        const stAboveAbs = shortTerm.filter(l => l > -70);
        if (stAboveAbs.length > 0) {
            const stUngatedAvg = stAboveAbs.reduce((s, l) => s + Math.pow(10, l / 10), 0) / stAboveAbs.length;
            const stRelGate = 10 * Math.log10(stUngatedAvg + 1e-30) - 20;
            const stAboveRel = stAboveAbs.filter(l => l > stRelGate);
            if (stAboveRel.length >= 2) {
                stAboveRel.sort((a, b) => a - b);
                const p10 = stAboveRel[Math.floor(stAboveRel.length * 0.10)];
                const p95 = stAboveRel[Math.floor(stAboveRel.length * 0.95)];
                lra = Math.round((p95 - p10) * 10) / 10;
            }
        }
    }

    return { integrated: Math.round(integrated * 10) / 10, shortTermMax: Math.round(shortTermMax * 10) / 10, lra };
}

function applyKWeighting(samples, sr) {
    const n = samples.length;
    // Float64 output for accumulation precision on long files (>30min)
    const out = new Float64Array(n);
    let b0h, b1h, b2h, a1h, a2h, b0p, b1p, b2p, a1p, a2p;
    if (sr === 48000) {
        b0h=1.53512485958697; b1h=-2.69169618940638; b2h=1.19839281085285; a1h=-1.69065929318241; a2h=0.73248077421585;
        b0p=1.0; b1p=-2.0; b2p=1.0; a1p=-1.99004745483398; a2p=0.99007225036621;
    } else if (sr === 44100) {
        b0h=1.53090320998312; b1h=-2.65091884521144; b2h=1.16906607702266; a1h=-1.66363809478068; a2h=0.71265785693832;
        b0p=1.0; b1p=-2.0; b2p=1.0; a1p=-1.98916967823500; a2p=0.98919184898701;
    } else {
        b0h=1.53; b1h=-2.67; b2h=1.18; a1h=-1.68; a2h=0.72;
        b0p=1.0; b1p=-2.0; b2p=1.0; a1p=-1.99; a2p=0.99;
    }
    // Denormal flush: prevent CPU slowdown on near-silence signals
    const DNF = 1e-15;
    // Stage 1: High shelf (Float64 intermediary)
    const s1 = new Float64Array(n);
    let x1h=0,x2h=0,y1h=0,y2h=0;
    for(let i=0;i<n;i++){const x=samples[i];let y=b0h*x+b1h*x1h+b2h*x2h-a1h*y1h-a2h*y2h;if(y>-DNF&&y<DNF)y=0;x2h=x1h;x1h=x;y2h=y1h;y1h=y;s1[i]=y;}
    // Stage 2: High pass
    let x1p=0,x2p=0,y1p=0,y2p=0;
    for(let i=0;i<n;i++){const x=s1[i];let y=b0p*x+b1p*x1p+b2p*x2p-a1p*y1p-a2p*y2p;if(y>-DNF&&y<DNF)y=0;x2p=x1p;x1p=x;y2p=y1p;y1p=y;out[i]=y;}
    return out;
}

// ── Spectrum (worker version) ──
function analyzeSpectrumWorker(mono, sr) {
    const n = mono.length;
    const fftSize = 32768;
    let signal = mono;
    if (n < fftSize) { signal = new Float32Array(fftSize); signal.set(mono); }
    const sigLen = signal.length;

    const hop = fftSize >> 1;
    const nBins = (fftSize >> 1) + 1;
    const psd = new Float64Array(nBins);
    const totalFrames = Math.max(1, Math.floor((sigLen - fftSize) / hop) + 1);
    const maxFrames = 80;
    const nFrames = Math.min(totalFrames, maxFrames);
    const frameStep = totalFrames > maxFrames ? Math.floor(totalFrames / maxFrames) : 1;

    const win = new Float32Array(fftSize);
    let winEnergySum = 0;
    for (let i = 0; i < fftSize; i++) { win[i] = 0.5 * (1 - Math.cos(2 * Math.PI * i / (fftSize - 1))); winEnergySum += win[i] * win[i]; }
    const winNorm = 1.0 / winEnergySum;

    const real = new Float64Array(fftSize);
    const imag = new Float64Array(fftSize);
    const framePsds = [];

    for (let f = 0; f < nFrames; f++) {
        const offset = f * frameStep * hop;
        for (let i = 0; i < fftSize; i++) { real[i] = (offset+i < sigLen) ? signal[offset+i]*win[i] : 0; imag[i] = 0; }
        fftInPlace(real, imag);
        const fp = new Float64Array(nBins);
        for (let i = 0; i < nBins; i++) { const p = (real[i]*real[i]+imag[i]*imag[i])*winNorm; psd[i]+=p; fp[i]=p; }
        framePsds.push(fp);

        if (f % 10 === 0) {
            self.postMessage({ type: 'progress', pct: 65 + Math.round(f / nFrames * 15), i18nKey: 'progress.analyzingFFT' });
        }
    }
    for (let i = 0; i < nBins; i++) psd[i] /= nFrames;

    const freqs = new Float64Array(nBins);
    for (let i = 0; i < nBins; i++) freqs[i] = i * sr / fftSize;
    const nyquist = sr >> 1;

    const bands = [
        [20,40,'20-40Hz'],[40,80,'40-80Hz'],[80,160,'80-160Hz'],[160,315,'160-315Hz'],
        [315,630,'315-630Hz'],[630,1250,'630-1.25k'],[1250,2500,'1.25-2.5k'],[2500,5000,'2.5-5k'],
        [5000,10000,'5-10k'],[10000,14000,'10-14k'],[14000,16000,'14-16k'],[16000,18000,'16-18k'],
        [18000,20000,'18-20k'],[20000,22000,'20-22k'],
    ];
    const bandEnergies = {}; let maxBandE = -Infinity;
    for (const [fLo,fHi,label] of bands) {
        if (fLo >= nyquist) continue;
        const e = bandEnergyDb(freqs, psd, fLo, Math.min(fHi, nyquist));
        bandEnergies[label] = e;
        if (e > maxBandE) maxBandE = e;
    }

    const cutoffResult = detectCutoffWorker(freqs, psd, nyquist, framePsds, sr, fftSize);
    framePsds.length = 0;

    const eTotal = bandEnergyDb(freqs, psd, 20, nyquist);
    const e16k = nyquist > 16000 ? bandEnergyDb(freqs, psd, 16000, nyquist) : eTotal;
    const e18k = nyquist > 18000 ? bandEnergyDb(freqs, psd, 18000, nyquist) : eTotal;
    const e20k = nyquist > 20000 ? bandEnergyDb(freqs, psd, 20000, nyquist) : eTotal;
    const roll95 = spectralRolloff(freqs, psd, 0.95);
    const roll99 = spectralRolloff(freqs, psd, 0.99);
    const flatGlobalDb = 10 * Math.log10(spectralFlatness(psd, freqs, 20) + 1e-30);
    const flatHfDb = 10 * Math.log10(spectralFlatness(psd, freqs, 10000) + 1e-30);

    // Spectral centroid - dual: full (≥20Hz) and mid/high (≥200Hz)
    let sumFP = 0, sumP = 0, sumFP200 = 0, sumP200 = 0;
    for (let i = 0; i < nBins; i++) {
        if (freqs[i] >= 20) { sumFP += freqs[i] * psd[i]; sumP += psd[i]; }
        if (freqs[i] >= 200) { sumFP200 += freqs[i] * psd[i]; sumP200 += psd[i]; }
    }
    const centroid = sumFP / (sumP + 1e-30);
    const centroidMidHigh = sumFP200 / (sumP200 + 1e-30);

    return {
        cutoffGrad: cutoffResult.cutoffGrad, cutoffVote: cutoffResult.cutoffVote,
        effectiveCutoff: cutoffResult.effectiveCutoff, wallSteepness: cutoffResult.wallSteepness,
        gradIsWall: cutoffResult.gradIsWall,
        hfDrop16: eTotal-e16k, hfDrop18: eTotal-e18k, hfDrop20: eTotal-e20k,
        roll95, roll99, flatGlobalDb, flatHfDb, centroid, centroidMidHigh,
        bandEnergies, maxBandE, bands, freqs, psd,
    };
}

function detectCutoffWorker(freqs, psd, nyquist, framePsds, sr, fftSize) {
    const nBins = psd.length;
    const freqRes = sr / fftSize;
    const bandW = 500;
    const bandCenters = [];
    for (let fc = 2000; fc <= nyquist - bandW; fc += bandW) bandCenters.push(fc);
    const nBands = bandCenters.length;
    const bandRanges = bandCenters.map(fc => ({
        lo: Math.max(0, Math.round(fc / freqRes)),
        hi: Math.min(nBins - 1, Math.round((fc + bandW) / freqRes))
    }));

    const frameGlobalDb = [];
    let loudestFrame = -Infinity;
    for (const fp of framePsds) {
        let sum = 0;
        for (let i = 0; i < nBins; i++) sum += fp[i];
        const db = 10 * Math.log10(sum / nBins + 1e-30);
        frameGlobalDb.push(db);
        if (db > loudestFrame) loudestFrame = db;
    }

    const frameCutoffs = [];
    for (let f = 0; f < framePsds.length; f++) {
        if (frameGlobalDb[f] < loudestFrame - 20) continue;
        const fp = framePsds[f];
        const bandE = new Float64Array(nBands);
        for (let b = 0; b < nBands; b++) {
            let sum = 0, cnt = 0;
            for (let i = bandRanges[b].lo; i <= bandRanges[b].hi; i++) { sum += fp[i]; cnt++; }
            bandE[b] = 10 * Math.log10(cnt > 0 ? sum / cnt + 1e-30 : 1e-30);
        }
        const look = 2;
        let bestSteepness = 0, bestIdx = -1, bestContrast = 0;
        for (let b = look; b < nBands - look; b++) {
            if (bandCenters[b] < 6000) continue;
            let eBelow = 0, eAbove = 0;
            for (let k = 1; k <= look; k++) eBelow += bandE[b - k];
            for (let k = 0; k < look; k++) eAbove += bandE[b + k];
            const contrast = (eBelow / look) - (eAbove / look);
            if (contrast > bestSteepness) { bestSteepness = contrast; bestContrast = contrast; bestIdx = b; }
        }
        if (bestSteepness > 15 && bestIdx >= 0) {
            frameCutoffs.push({ freq: bandCenters[bestIdx], steepness: bestSteepness, contrast: bestContrast });
        }
    }

    let cutoffVote = 0, voteSteepness = 0;
    if (frameCutoffs.length >= 3) {
        const sortedFreqs = frameCutoffs.map(v => v.freq).sort((a, b) => a - b);
        const candidateFreq = sortedFreqs[Math.floor(sortedFreqs.length * 0.25)];
        const nearVotes = frameCutoffs.filter(v => Math.abs(v.freq - candidateFreq) <= 1000);
        const consensusRatio = nearVotes.length / frameCutoffs.length;
        const steepnesses = nearVotes.map(v => v.steepness).sort((a, b) => a - b);
        const medSteepness = steepnesses[Math.floor(steepnesses.length / 2)] || 0;
        const q1 = sortedFreqs[Math.floor(sortedFreqs.length * 0.25)];
        const q3 = sortedFreqs[Math.floor(sortedFreqs.length * 0.75)];
        const iqr = q3 - q1;
        if (medSteepness >= 20 && consensusRatio >= 0.25 && iqr <= 3000) {
            cutoffVote = candidateFreq; voteSteepness = medSteepness;
        }
    }

    const psdDb = new Float64Array(nBins);
    for (let i = 0; i < nBins; i++) psdDb[i] = 10 * Math.log10(psd[i] + 1e-30);
    const psdSmooth = smoothArray(psdDb, 200);
    const grad = new Float64Array(nBins);
    for (let i = 1; i < nBins - 1; i++) grad[i] = (psdSmooth[i + 1] - psdSmooth[i - 1]) / 2;
    const gradSmooth = smoothArray(grad, 100);
    let minGrad = 0, minIdx = 0;
    for (let i = 0; i < nBins; i++) { if (freqs[i] > 6000 && gradSmooth[i] < minGrad) { minGrad = gradSmooth[i]; minIdx = i; } }
    const cutoffGrad = freqs[minIdx] > 6000 ? Math.round(freqs[minIdx]) : 0;

    let wallSteepness = 0;
    if (cutoffGrad > 6000) {
        const winBins = Math.max(1, Math.round(500 / freqRes));
        const lo = Math.max(0, minIdx - winBins);
        const hi = Math.min(nBins - 1, minIdx + winBins);
        const span = (freqs[hi] - freqs[lo]) / 1000;
        if (span > 0) wallSteepness = Math.abs(psdSmooth[lo] - psdSmooth[hi]) / span;
    }
    const gradIsWall = wallSteepness >= 25;

    let effectiveCutoff;
    if (cutoffVote > 0) {
        effectiveCutoff = cutoffVote;
        if (cutoffGrad > 0 && gradIsWall && cutoffGrad < effectiveCutoff) effectiveCutoff = cutoffGrad;
    } else if (cutoffGrad > 0 && gradIsWall) {
        effectiveCutoff = cutoffGrad;
    } else {
        effectiveCutoff = nyquist;
    }

    return { cutoffGrad, cutoffVote, wallSteepness, gradIsWall, effectiveCutoff };
}

// ── Artifacts (worker version) ──
function analyzeArtifactsWorker(mono, sr, spectral, L, R) {
    const n = mono.length;
    const envWin = Math.max(4, Math.floor(0.003 * sr));
    const envHop = Math.max(1, Math.floor(0.002 * sr));
    const nFrames = Math.min(Math.floor((n - envWin) / envHop), 10000);
    const env = new Float32Array(nFrames);
    for (let f = 0; f < nFrames; f++) {
        const off = f * envHop; let sum = 0;
        for (let i = off; i < off + envWin && i < n; i++) sum += mono[i] * mono[i];
        env[f] = Math.sqrt(sum / envWin);
    }

    // Pre-echo detection - intensity-weighted
    let preEchoEvents = 0;
    let preEchoIntensity = 0;
    const lookback = 15;
    for (let i = lookback + 1; i < nFrames; i++) {
        let avg = 0;
        for (let j = i - lookback; j < i; j++) avg += env[j];
        avg /= lookback;
        if (avg > 1e-10 && env[i] / (avg + 1e-12) > 6.0) {
            let prePre = 0;
            const ppStart = Math.max(0, i - 2 * lookback);
            for (let j = ppStart; j < i - lookback; j++) prePre += env[j];
            prePre /= (i - lookback - ppStart || 1);
            if (avg > prePre * 2.0 && prePre > 1e-10) {
                preEchoEvents++;
                const ratio = avg / (prePre + 1e-12);
                preEchoIntensity += Math.min(ratio, 20);
            }
        }
    }
    const preEchoScore = nFrames > 0
        ? Math.min(100, Math.round((preEchoIntensity / Math.max(1, nFrames)) * 1000))
        : 0;

    // Residual energy floor - BS.1770-style K-weighted gated measurement
    let noiseFloorDb = -120;
    const blk = Math.floor(0.4 * sr);
    const nBlks = Math.floor(n / blk);

    if (nBlks > 0 && L && R) {
        const kL = applyKWeighting(L, sr);
        const kR = L === R ? kL : applyKWeighting(R, sr);
        const blockLoudness = [];
        for (let b = 0; b < nBlks; b++) {
            const start = b * blk;
            let sumL = 0, sumR = 0;
            for (let j = start; j < start + blk; j++) { sumL += kL[j] * kL[j]; sumR += kR[j] * kR[j]; }
            blockLoudness.push(-0.691 + 10 * Math.log10((sumL + sumR) / (2 * blk) + 1e-30));
        }
        const aboveAbs = blockLoudness.filter(l => l > -70);
        if (aboveAbs.length > 0) {
            const ungatedPow = aboveAbs.reduce((s, l) => s + Math.pow(10, l / 10), 0) / aboveAbs.length;
            const relGate = 10 * Math.log10(ungatedPow + 1e-30) - 10;
            const belowGate = blockLoudness.filter(l => l > -70 && l < relGate);
            if (belowGate.length >= 2) {
                belowGate.sort((a, b) => a - b);
                noiseFloorDb = belowGate[Math.floor(belowGate.length * 0.5)];
            } else {
                const sorted = [...aboveAbs].sort((a, b) => a - b);
                noiseFloorDb = sorted[Math.floor(sorted.length * 0.05)];
            }
        }
    } else {
        const blkFb = Math.floor(0.1 * sr);
        const blockRmsDb = [];
        for (let i = 0; i < n - blkFb; i += blkFb) {
            let sum = 0;
            for (let j = i; j < i + blkFb; j++) sum += mono[j] * mono[j];
            blockRmsDb.push(20 * Math.log10(Math.sqrt(sum / blkFb) + 1e-12));
        }
        blockRmsDb.sort((a, b) => a - b);
        if (blockRmsDb.length > 0) noiseFloorDb = blockRmsDb[Math.floor(blockRmsDb.length * 0.05)];
    }

    let blockinessScore = 0;
    if (spectral && spectral.psd && spectral.freqs) {
        const freqs = spectral.freqs;
        const psd = spectral.psd;
        let notchCount = 0, checkCount = 0;
        for (let i = 2; i < psd.length - 2; i++) {
            if (freqs[i] >= 12000 && freqs[i] <= 16000) {
                checkCount++;
                const localAvg = (psd[i-2]+psd[i-1]+psd[i+1]+psd[i+2])/4;
                if (localAvg > 1e-30 && psd[i] < localAvg * 0.25) notchCount++;
            }
        }
        if (checkCount > 10) blockinessScore = notchCount / checkCount;
    }

    return { preEchoEvents, preEchoScore, noiseFloorDb, blockinessScore };
}
