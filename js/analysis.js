/**
 * CAN I MIX IT? - Audio Analysis Functions
 * Fixes: #7 true peak ITU-R BS.1770, #8 fake lossless density, #13 LUFS,
 *        #15 DR TT-Meter, #22 consecutive clipping, #23 phase-aware correlation,
 *        #24 division by zero, #27 optimized loops, #40 artifact analysis,
 *        #46 edge sample interpolation, #47 configurable silence threshold
 */

/** @type {{ silenceThresholdDb: number }} */
export const CONFIG = {
    // #47: Configurable silence threshold
    silenceThresholdDb: -60,
};

/**
 * #7: ITU-R BS.1770 4x oversampled true peak
 * Uses 12-tap sinc interpolation at 4 phases
 * @param {Float32Array} samples
 * @returns {number} true peak (linear)
 */
function truePeakITU(samples) {
    const n = samples.length;
    if (n === 0) return 0;

    // 12-tap FIR coefficients for 4x oversampling (simplified sinc × Kaiser)
    // Phase 0 = original sample (trivial), phases 1-3 interpolate between samples
    const TAPS = 12;
    const HALF = TAPS >> 1;
    const coeffs = [
        // Phase 1 (1/4 sample offset)
        [-0.0125, 0.0424, -0.1167, 0.6007, 0.5322, -0.1167, 0.0424, -0.0125, 0.0035, -0.0008, 0.0001, 0.0000],
        // Phase 2 (1/2 sample offset)
        [-0.0179, 0.0651, -0.2935, 0.8274, 0.8274, -0.2935, 0.0651, -0.0179, 0.0049, -0.0011, 0.0002, 0.0000],
        // Phase 3 (3/4 sample offset)
        [-0.0125, 0.0424, -0.1167, 0.5322, 0.6007, -0.1167, 0.0424, -0.0125, 0.0035, -0.0008, 0.0001, 0.0000],
    ];

    let peak = 0;

    // #46: Include first and last samples
    for (let i = 0; i < n; i++) {
        const absVal = Math.abs(samples[i]);
        if (absVal > peak) peak = absVal;
    }

    // Interpolated phases
    for (let i = HALF; i < n - HALF; i++) {
        for (let phase = 0; phase < 3; phase++) {
            let sum = 0;
            const c = coeffs[phase];
            for (let t = 0; t < TAPS; t++) {
                sum += samples[i - HALF + t] * c[t];
            }
            const absVal = Math.abs(sum);
            if (absVal > peak) peak = absVal;
        }
    }

    return peak;
}

/**
 * Time domain analysis
 * #15: DR TT-Meter algorithm
 * #22: Consecutive clipping detection
 * #24: Safe division
 * #27: Optimized single-pass loop
 *
 * @param {Float32Array} L
 * @param {Float32Array} R
 * @param {Float32Array} mono
 * @param {number} sr
 * @returns {object}
 */
export function analyzeTimeDomain(L, R, mono, sr) {
    const n = mono.length;

    let sumSqL = 0, sumSqR = 0, sumSqM = 0;
    let peakL = 0, peakR = 0;
    let sumL = 0, sumR = 0;

    // #22: Count consecutive clipped samples (3+ consecutive = 1 clip event)
    let clipEvents = 0;
    let consecutiveClip = 0;
    let totalClipSamples = 0;

    // #27: Single pass, minimize Math.abs calls
    for (let i = 0; i < n; i++) {
        const lv = L[i], rv = R[i], mv = mono[i];
        sumSqL += lv * lv;
        sumSqR += rv * rv;
        sumSqM += mv * mv;

        const aL = lv < 0 ? -lv : lv;
        const aR = rv < 0 ? -rv : rv;
        if (aL > peakL) peakL = aL;
        if (aR > peakR) peakR = aR;
        sumL += lv;
        sumR += rv;

        // Clipping: check if sample is at/near max
        const aM = mv < 0 ? -mv : mv;
        if (aM >= 0.9999) {
            consecutiveClip++;
            totalClipSamples++;
        } else {
            if (consecutiveClip >= 3) clipEvents++;
            consecutiveClip = 0;
        }
    }
    // Don't forget trailing clip
    if (consecutiveClip >= 3) clipEvents++;

    // #24: Safe division
    const rmsM = n > 0 ? Math.sqrt(sumSqM / n) : 0;
    const rmsDb = 20 * Math.log10(rmsM + 1e-12);
    const peakM = Math.max(peakL, peakR);
    const peakDb = 20 * Math.log10(peakM + 1e-12);
    const crestDb = peakDb - rmsDb;
    const clipPct = n > 0 ? (totalClipSamples / n) * 100 : 0;

    // #7: True peak (ITU-R BS.1770)
    const truePeak = truePeakITU(mono);
    const truePeakDb = 20 * Math.log10(truePeak + 1e-12);

    // #15: DR TT-Meter algorithm
    // Per 3s block: compute peak and RMS
    // DR = 20 * log10( (2nd highest peak) / RMS_of_loudest_20% )
    const blockSize = Math.floor(3 * sr);
    const nBlocks = Math.max(0, Math.floor(n / blockSize));
    const rmsBlocks = [];
    const pkBlocks = [];

    for (let b = 0; b < nBlocks; b++) {
        let s = 0, pk = 0; // s is JS number (Float64), safe for long blocks
        const start = b * blockSize;
        const end = start + blockSize;
        for (let i = start; i < end; i++) {
            const v = mono[i];
            s += v * v;
            const a = v < 0 ? -v : v;
            if (a > pk) pk = a;
        }
        rmsBlocks.push(Math.sqrt(s / blockSize));
        pkBlocks.push(pk);
    }

    let drValue = 0;
    if (rmsBlocks.length > 0) {
        // Sort peaks descending, take 2nd highest (or highest if only 1)
        const sortedPeaks = [...pkBlocks].sort((a, b) => b - a);
        const refPeak = sortedPeaks.length >= 2 ? sortedPeaks[1] : sortedPeaks[0];

        // RMS of loudest 20% blocks
        const sortedRms = [...rmsBlocks].sort((a, b) => b - a);
        const top20Count = Math.max(1, Math.floor(sortedRms.length * 0.2));
        let rmsSum = 0;
        for (let i = 0; i < top20Count; i++) rmsSum += sortedRms[i] * sortedRms[i];
        const rmsTop = Math.sqrt(rmsSum / top20Count);

        // #24: Safe division
        if (rmsTop > 1e-10) {
            drValue = Math.round(20 * Math.log10(refPeak / rmsTop));
        }
    }

    // #47: Configurable silence threshold
    const silenceThresh = Math.pow(10, CONFIG.silenceThresholdDb / 20);
    let silentCount = 0;
    for (let i = 0; i < n; i++) {
        const a = mono[i] < 0 ? -mono[i] : mono[i];
        if (a < silenceThresh) silentCount++;
    }

    return {
        rmsDb, peakDb, truePeakDb, crestDb,
        clipEvents, clipSamples: totalClipSamples, clipPct,
        drValue,
        dcL: n > 0 ? sumL / n : 0,
        dcR: n > 0 ? sumR / n : 0,
        silenceRatio: n > 0 ? (silentCount / n) * 100 : 0,
        N: n, duration: n / sr,
    };
}

/**
 * Stereo analysis
 * #23: Phase-aware correlation
 * #24: Safe division with epsilon guards
 *
 * @param {Float32Array} L
 * @param {Float32Array} R
 * @param {Float32Array} mono
 * @param {number} sr
 * @returns {object}
 */
export function analyzeStereo(L, R, mono, sr) {
    if (L === R || L.length === 0) {
        return {
            corr: 1, corrHf: 1, corrSub: 1, msRatioDb: -100, lrBalanceDb: 0,
            energyDiffRatio: 0, pseudoMono: true, pseudoStereoSuspect: false
        };
    }

    const n = L.length;
    let meanL = 0, meanR = 0;
    for (let i = 0; i < n; i++) { meanL += L[i]; meanR += R[i]; }

    // #24: Safe division
    if (n === 0) {
        return {
            corr: 0, corrHf: 0, corrSub: 1, msRatioDb: -100, lrBalanceDb: 0,
            energyDiffRatio: 0, pseudoMono: false, pseudoStereoSuspect: false
        };
    }

    meanL /= n;
    meanR /= n;

    let sumLR = 0, sumL2 = 0, sumR2 = 0;
    let sumM2 = 0, sumS2 = 0, sumD2 = 0;
    let sumLsq = 0, sumRsq = 0;

    for (let i = 0; i < n; i++) {
        const lv = L[i] - meanL;
        const rv = R[i] - meanR;
        sumLR += lv * rv;
        sumL2 += lv * lv;
        sumR2 += rv * rv;
        const m = (L[i] + R[i]) * 0.5;
        const s = (L[i] - R[i]) * 0.5;
        const d = L[i] - R[i];
        sumM2 += m * m;
        sumS2 += s * s;
        sumD2 += d * d;
        sumLsq += L[i] * L[i];
        sumRsq += R[i] * R[i];
    }

    // #24: Proper epsilon guard
    const denom = Math.sqrt(sumL2 * sumR2);
    const corr = denom > 1e-10 ? Math.max(-1, Math.min(1, sumLR / denom)) : 0;

    const rmsM = Math.sqrt(sumM2 / n);
    const rmsS = Math.sqrt(sumS2 / n);
    const rmsDiff = Math.sqrt(sumD2 / n);

    const msRatioDb = rmsM > 1e-10 ? 20 * Math.log10((rmsS + 1e-12) / rmsM) : -100;

    const rmsL = Math.sqrt(sumLsq / n);
    const rmsR = Math.sqrt(sumRsq / n);
    const lrBalanceDb = rmsR > 1e-10 ? 20 * Math.log10((rmsL + 1e-12) / rmsR) : 0;

    const energyDiffRatio = rmsM > 1e-10 ? rmsDiff / rmsM : 0;

    const pseudoMono = corr > 0.999 && energyDiffRatio < 0.001;
    const pseudoStereoSuspect = corr > 0.95;

    // #23: Simple windowed cross-correlation for phase detection
    let corrHf = corr;
    // Quick HF correlation: use only samples with high energy (above RMS)
    const threshold = rmsM * 0.5;
    let hfLR = 0, hfL2 = 0, hfR2 = 0, hfCount = 0;
    for (let i = 0; i < n; i++) {
        const m = (L[i] + R[i]) * 0.5;
        const absM = m < 0 ? -m : m;
        if (absM > threshold) {
            hfLR += L[i] * R[i];
            hfL2 += L[i] * L[i];
            hfR2 += R[i] * R[i];
            hfCount++;
        }
    }
    if (hfCount > 100) {
        const hfDenom = Math.sqrt(hfL2 * hfR2);
        if (hfDenom > 1e-10) {
            corrHf = Math.max(-1, Math.min(1, hfLR / hfDenom));
        }
    }

    // Sub bass mono compliance: correlation in 20-120Hz band
    // Critical for club systems where sub must be mono-compatible
    let corrSub = 1; // default mono-safe
    if (sr >= 500) { // need reasonable sample rate
        // Simple 2nd-order Butterworth-style LPF at 120Hz for sub extraction
        const fc = 120;
        const w0 = 2 * Math.PI * fc / sr;
        const cosW = Math.cos(w0);
        const alpha = Math.sin(w0) / (2 * 0.707); // Q = 0.707
        const a0 = 1 + alpha;
        const b0_lp = ((1 - cosW) / 2) / a0;
        const b1_lp = (1 - cosW) / a0;
        const b2_lp = ((1 - cosW) / 2) / a0;
        const a1_lp = (-2 * cosW) / a0;
        const a2_lp = (1 - alpha) / a0;

        // Filter L and R to extract sub band
        let x1L = 0, x2L = 0, y1L = 0, y2L = 0;
        let x1R = 0, x2R = 0, y1R = 0, y2R = 0;
        let subLR = 0, subL2 = 0, subR2 = 0;

        for (let i = 0; i < n; i++) {
            const yL = b0_lp * L[i] + b1_lp * x1L + b2_lp * x2L - a1_lp * y1L - a2_lp * y2L;
            x2L = x1L; x1L = L[i]; y2L = y1L; y1L = yL;

            const yR = b0_lp * R[i] + b1_lp * x1R + b2_lp * x2R - a1_lp * y1R - a2_lp * y2R;
            x2R = x1R; x1R = R[i]; y2R = y1R; y1R = yR;

            subLR += yL * yR;
            subL2 += yL * yL;
            subR2 += yR * yR;
        }

        const subDenom = Math.sqrt(subL2 * subR2);
        if (subDenom > 1e-10) {
            corrSub = Math.max(-1, Math.min(1, subLR / subDenom));
        }
    }

    return { corr, corrHf, corrSub, msRatioDb, lrBalanceDb, energyDiffRatio, pseudoMono, pseudoStereoSuspect };
}

/**
 * #13: LUFS metering (EBU R128)
 * K-weighting filter + gated loudness measurement
 *
 * @param {Float32Array} L
 * @param {Float32Array} R
 * @param {number} sr
 * @returns {{ integrated: number, shortTermMax: number }}
 */
export function analyzeLUFS(L, R, sr) {
    const n = L.length;
    if (n === 0) return { integrated: -70, shortTermMax: -70 };

    // K-weighting: stage 1 (high shelf) + stage 2 (high pass)
    // Coefficients for 48kHz (approximated for other rates)
    const kL = applyKWeighting(L, sr);
    const kR = L === R ? kL : applyKWeighting(R, sr);

    // 400ms blocks for momentary, 3s blocks for short-term
    const blockSize400 = Math.floor(0.4 * sr);
    const blockSize3s = Math.floor(3 * sr);
    const hop = Math.floor(0.1 * sr); // 100ms hop

    const momentaryLoudness = [];
    const shortTermLoudness = [];

    // Momentary (400ms)
    for (let i = 0; i + blockSize400 <= n; i += hop) {
        let sumL = 0, sumR = 0;
        for (let j = i; j < i + blockSize400; j++) {
            sumL += kL[j] * kL[j];
            sumR += kR[j] * kR[j];
        }
        const meanSq = (sumL + sumR) / (2 * blockSize400);
        const lufs = -0.691 + 10 * Math.log10(meanSq + 1e-30);
        momentaryLoudness.push(lufs);
    }

    // Short-term (3s)
    for (let i = 0; i + blockSize3s <= n; i += hop) {
        let sumL = 0, sumR = 0;
        for (let j = i; j < i + blockSize3s; j++) {
            sumL += kL[j] * kL[j];
            sumR += kR[j] * kR[j];
        }
        const meanSq = (sumL + sumR) / (2 * blockSize3s);
        const lufs = -0.691 + 10 * Math.log10(meanSq + 1e-30);
        shortTermLoudness.push(lufs);
    }

    // Gated measurement (EBU R128)
    // Step 1: Absolute gate at -70 LUFS
    const aboveAbsGate = momentaryLoudness.filter(l => l > -70);
    if (aboveAbsGate.length === 0) return { integrated: -70, shortTermMax: -70 };

    // Step 2: Relative gate at -10 LUFS below ungated average
    const ungatedAvg = aboveAbsGate.reduce((s, l) => s + Math.pow(10, l / 10), 0) / aboveAbsGate.length;
    const relGate = 10 * Math.log10(ungatedAvg + 1e-30) - 10;

    const aboveRelGate = aboveAbsGate.filter(l => l > relGate);
    let integrated = -70;
    if (aboveRelGate.length > 0) {
        const gatedAvg = aboveRelGate.reduce((s, l) => s + Math.pow(10, l / 10), 0) / aboveRelGate.length;
        integrated = 10 * Math.log10(gatedAvg + 1e-30);
    }

    const shortTermMax = shortTermLoudness.length > 0
        ? Math.max(...shortTermLoudness)
        : -70;

    // EBU R128 Loudness Range (LRA)
    // Uses short-term (3s) loudness values with absolute + relative gating
    // LRA = difference between 10th and 95th percentile of gated distribution
    // Guard: files < 10s produce unreliable LRA (too few 3s blocks)
    const duration = n / sr;
    let lra = duration < 10 ? null : 0;
    if (lra !== null && shortTermLoudness.length > 0) {
        // Absolute gate at -70 LUFS
        const stAboveAbs = shortTermLoudness.filter(l => l > -70);
        if (stAboveAbs.length > 0) {
            // Relative gate: -20 LU below ungated power average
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

    return {
        integrated: Math.round(integrated * 10) / 10,
        shortTermMax: Math.round(shortTermMax * 10) / 10,
        lra,
    };
}

/**
 * Apply K-weighting filter (simplified biquad cascade)
 * Stage 1: High shelf (+4dB at high frequencies)
 * Stage 2: High pass (roll off below 100Hz)
 */
function applyKWeighting(samples, sr) {
    const n = samples.length;
    // Float64 output for accumulation precision on long files (>30min)
    const out = new Float64Array(n);

    // Pre-computed coefficients approximated for common sample rates
    // Based on ITU-R BS.1770-4 filter specifications
    let b0_hs, b1_hs, b2_hs, a1_hs, a2_hs;
    let b0_hp, b1_hp, b2_hp, a1_hp, a2_hp;

    if (sr === 48000) {
        // High shelf
        b0_hs = 1.53512485958697; b1_hs = -2.69169618940638; b2_hs = 1.19839281085285;
        a1_hs = -1.69065929318241; a2_hs = 0.73248077421585;
        // High pass
        b0_hp = 1.0; b1_hp = -2.0; b2_hp = 1.0;
        a1_hp = -1.99004745483398; a2_hp = 0.99007225036621;
    } else if (sr === 44100) {
        b0_hs = 1.53090320998312; b1_hs = -2.65091884521144; b2_hs = 1.16906607702266;
        a1_hs = -1.66363809478068; a2_hs = 0.71265785693832;
        b0_hp = 1.0; b1_hp = -2.0; b2_hp = 1.0;
        a1_hp = -1.98916967823500; a2_hp = 0.98919184898701;
    } else {
        // Approximate for other rates using bilinear transform
        // Simplified: just use a gentle approximation
        b0_hs = 1.53; b1_hs = -2.67; b2_hs = 1.18;
        a1_hs = -1.68; a2_hs = 0.72;
        b0_hp = 1.0; b1_hp = -2.0; b2_hp = 1.0;
        a1_hp = -1.99; a2_hp = 0.99;
    }

    // Denormal flush: prevent CPU slowdown on near-silence signals
    const DNF = 1e-15;

    // Stage 1: High shelf (Float64 for accumulation precision)
    const stage1 = new Float64Array(n);
    let x1_hs = 0, x2_hs = 0, y1_hs = 0, y2_hs = 0;
    for (let i = 0; i < n; i++) {
        const x = samples[i];
        let y = b0_hs * x + b1_hs * x1_hs + b2_hs * x2_hs - a1_hs * y1_hs - a2_hs * y2_hs;
        if (y > -DNF && y < DNF) y = 0; // flush denormals
        x2_hs = x1_hs; x1_hs = x;
        y2_hs = y1_hs; y1_hs = y;
        stage1[i] = y;
    }

    // Stage 2: High pass
    let x1_hp = 0, x2_hp = 0, y1_hp = 0, y2_hp = 0;
    for (let i = 0; i < n; i++) {
        const x = stage1[i];
        let y = b0_hp * x + b1_hp * x1_hp + b2_hp * x2_hp - a1_hp * y1_hp - a2_hp * y2_hp;
        if (y > -DNF && y < DNF) y = 0; // flush denormals
        x2_hp = x1_hp; x1_hp = x;
        y2_hp = y1_hp; y1_hp = y;
        out[i] = y;
    }

    return out;
}

/**
 * Resampling detection
 * @param {object} spectral
 * @param {object} meta
 * @returns {object}
 */
export function analyzeResampling(spectral, meta) {
    const sr = meta.sampleRate;
    const cutoff = spectral.effectiveCutoff;
    const hasWall = spectral.gradIsWall;
    const expectedCutoff = { 44100: 22050, 48000: 24000, 88200: 44100, 96000: 48000 }[sr] || (sr >> 1);
    const cutoffRatio = cutoff > 0 ? cutoff / expectedCutoff : 1.0;
    const probableSourceSr = cutoff > 0 ? cutoff * 2 : sr;
    const stdSrs = [8000, 11025, 16000, 22050, 32000, 44100, 48000];
    const closestSourceSr = stdSrs.reduce((p, c) =>
        Math.abs(c - probableSourceSr) < Math.abs(p - probableSourceSr) ? c : p);

    return { upsampled: cutoffRatio < 0.85 && hasWall, cutoffRatio, probableSourceSr, closestSourceSr };
}

/**
 * Artifact detection with blockiness analysis, BS.1770-style noise floor
 * @param {Float32Array} mono
 * @param {number} sr
 * @param {object} spectral
 * @param {Float32Array} L - left channel for K-weighted noise floor
 * @param {Float32Array} R - right channel for K-weighted noise floor
 * @returns {object}
 */
export function analyzeArtifacts(mono, sr, spectral, L, R) {
    const n = mono.length;

    // Pre-echo detection - intensity-weighted score
    const envWin = Math.max(4, Math.floor(0.003 * sr));
    const envHop = Math.max(1, Math.floor(0.002 * sr));
    const nFrames = Math.min(Math.floor((n - envWin) / envHop), 10000);

    const env = new Float32Array(nFrames);
    for (let f = 0; f < nFrames; f++) {
        const off = f * envHop;
        let sum = 0;
        for (let i = off; i < off + envWin && i < n; i++) sum += mono[i] * mono[i];
        env[f] = Math.sqrt(sum / envWin);
    }

    let preEchoEvents = 0;
    let preEchoIntensity = 0; // Sum of intensity-weighted events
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
                // Intensity = ratio of pre-echo energy to background
                const ratio = avg / (prePre + 1e-12);
                preEchoIntensity += Math.min(ratio, 20); // cap at 20x
            }
        }
    }
    // Weighted score: 0-100, combining count and intensity
    const preEchoScore = nFrames > 0
        ? Math.min(100, Math.round((preEchoIntensity / Math.max(1, nFrames)) * 1000))
        : 0;

    // Residual energy floor - BS.1770-style K-weighted gated measurement
    // Apply K-weighting then use LUFS-style absolute + relative gating
    let noiseFloorDb = -120;
    const blk = Math.floor(0.4 * sr); // 400ms blocks (BS.1770 momentary)
    const nBlks = Math.floor(n / blk);

    if (nBlks > 0 && L && R) {
        const kL = applyKWeighting(L, sr);
        const kR = L === R ? kL : applyKWeighting(R, sr);

        const blockLoudness = [];
        for (let b = 0; b < nBlks; b++) {
            const start = b * blk;
            let sumL = 0, sumR = 0;
            for (let j = start; j < start + blk; j++) {
                sumL += kL[j] * kL[j];
                sumR += kR[j] * kR[j];
            }
            const meanSq = (sumL + sumR) / (2 * blk);
            blockLoudness.push(-0.691 + 10 * Math.log10(meanSq + 1e-30));
        }

        // Absolute gate: -70 LUFS
        const aboveAbs = blockLoudness.filter(l => l > -70);
        if (aboveAbs.length > 0) {
            // Relative gate: -10 LU below ungated average
            const ungatedPow = aboveAbs.reduce((s, l) => s + Math.pow(10, l / 10), 0) / aboveAbs.length;
            const relGate = 10 * Math.log10(ungatedPow + 1e-30) - 10;

            // Noise floor = median of blocks BELOW relative gate
            const belowGate = blockLoudness.filter(l => l > -70 && l < relGate);
            if (belowGate.length >= 2) {
                belowGate.sort((a, b) => a - b);
                noiseFloorDb = belowGate[Math.floor(belowGate.length * 0.5)];
            } else {
                // Fallback: lowest 5% of all above-absolute blocks
                const sorted = [...aboveAbs].sort((a, b) => a - b);
                noiseFloorDb = sorted[Math.floor(sorted.length * 0.05)];
            }
        }
    } else {
        // Fallback without L/R: use raw mono blocks
        const blkFb = Math.floor(0.1 * sr);
        const blockRmsDb = [];
        for (let i = 0; i < n - blkFb; i += blkFb) {
            let sum = 0;
            for (let j = i; j < i + blkFb; j++) sum += mono[j] * mono[j];
            blockRmsDb.push(20 * Math.log10(Math.sqrt(sum / blkFb) + 1e-12));
        }
        blockRmsDb.sort((a, b) => a - b);
        if (blockRmsDb.length > 0) {
            noiseFloorDb = blockRmsDb[Math.floor(blockRmsDb.length * 0.05)];
        }
    }

    // #40: Blockiness detection - look for comb-filtering artifacts
    // typical of low-bitrate MPEG encoding around 16kHz
    let blockinessScore = 0;
    if (spectral && spectral.psd && spectral.freqs) {
        const freqs = spectral.freqs;
        const psd = spectral.psd;

        // Look for spectral notches (comb-like pattern) in 12-16kHz range
        let notchCount = 0;
        let checkCount = 0;
        for (let i = 2; i < psd.length - 2; i++) {
            if (freqs[i] >= 12000 && freqs[i] <= 16000) {
                checkCount++;
                const localAvg = (psd[i - 2] + psd[i - 1] + psd[i + 1] + psd[i + 2]) / 4;
                if (localAvg > 1e-30 && psd[i] < localAvg * 0.25) {
                    notchCount++;
                }
            }
        }
        if (checkCount > 10) {
            blockinessScore = notchCount / checkCount;
        }
    }

    return { preEchoEvents, preEchoScore, noiseFloorDb, blockinessScore };
}

/**
 * #8: Fake lossless detection via spectral density analysis
 * Analyzes if content above the cutoff is real musical content or just noise
 *
 * @param {object} spectral - Spectral analysis results
 * @param {object} meta - Container metadata
 * @returns {{ isFakeLossless: boolean, reason: string }}
 */
export function detectFakeLossless(spectral, meta) {
    if (!meta.isLossless) return { isFakeLossless: false, reason: '' };

    const cutoff = spectral.effectiveCutoff;
    const nyquist = meta.sampleRate >> 1;

    // If no cutoff detected, not fake
    if (cutoff >= nyquist - 500) return { isFakeLossless: false, reason: '' };

    // Hard cutoff with steep wall in a lossless container = definite transcode
    if (spectral.gradIsWall && cutoff < 20000) {
        return {
            isFakeLossless: true,
            reason: `Spectral wall at ${cutoff} Hz in ${meta.format} container`
        };
    }

    // Check density above cutoff: real content has varied energy, artifacts are flat
    if (spectral.freqs && spectral.psd) {
        const freqs = spectral.freqs;
        const psd = spectral.psd;

        let aboveCutoffEnergy = 0;
        let belowCutoffEnergy = 0;
        let aboveCount = 0;
        let belowCount = 0;

        for (let i = 0; i < freqs.length; i++) {
            if (freqs[i] >= cutoff && freqs[i] < nyquist) {
                aboveCutoffEnergy += psd[i];
                aboveCount++;
            } else if (freqs[i] >= 1000 && freqs[i] < cutoff) {
                belowCutoffEnergy += psd[i];
                belowCount++;
            }
        }

        if (belowCount > 0 && aboveCount > 0) {
            const avgAbove = aboveCutoffEnergy / aboveCount;
            const avgBelow = belowCutoffEnergy / belowCount;
            const dropDb = 10 * Math.log10((avgBelow + 1e-30) / (avgAbove + 1e-30));

            // More than 40dB drop above cutoff = likely transcoded
            if (dropDb > 40) {
                return {
                    isFakeLossless: true,
                    reason: `${dropDb.toFixed(0)}dB energy drop above ${cutoff} Hz`
                };
            }
        }
    }

    return { isFakeLossless: false, reason: '' };
}
