/**
 * CAN I MIX IT? - DSP Functions
 * FFT, spectral analysis, cutoff detection
 * Fixes: #6 short file guard, #9 optimized FFT, #32 power averaging, #42 array reuse
 */

/**
 * #9: Cooley-Tukey radix-2 FFT with pre-computed twiddle factors
 * @param {Float64Array} real
 * @param {Float64Array} imag
 */
export function fftInPlace(real, imag) {
    const n = real.length;

    // Bit-reversal permutation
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

    // Butterfly with pre-computed twiddle per stage
    for (let len = 2; len <= n; len <<= 1) {
        const halfLen = len >> 1;
        const angleStep = -2 * Math.PI / len;
        // Pre-compute twiddle factors for this stage
        const twR = new Float64Array(halfLen);
        const twI = new Float64Array(halfLen);
        for (let k = 0; k < halfLen; k++) {
            const angle = angleStep * k;
            twR[k] = Math.cos(angle);
            twI[k] = Math.sin(angle);
        }

        for (let i = 0; i < n; i += len) {
            for (let k = 0; k < halfLen; k++) {
                const i1 = i + k;
                const i2 = i + k + halfLen;
                const tR = twR[k] * real[i2] - twI[k] * imag[i2];
                const tI = twI[k] * real[i2] + twR[k] * imag[i2];
                real[i2] = real[i1] - tR;
                imag[i2] = imag[i1] - tI;
                real[i1] += tR;
                imag[i1] += tI;
            }
        }
    }
}

/**
 * #32: Band energy using power (RMS) averaging instead of linear
 * @param {Float64Array} freqs
 * @param {Float64Array} psd
 * @param {number} fLo
 * @param {number} fHi
 * @returns {number} energy in dB
 */
export function bandEnergyDb(freqs, psd, fLo, fHi) {
    let sumSq = 0;
    let count = 0;
    for (let i = 0; i < freqs.length; i++) {
        if (freqs[i] >= fLo && freqs[i] < fHi) {
            sumSq += psd[i];
            count++;
        }
    }
    // RMS of power values
    return 10 * Math.log10((count > 0 ? sumSq / count : 1e-30) + 1e-30);
}

/**
 * Spectral rolloff frequency
 * @param {Float64Array} freqs
 * @param {Float64Array} psd
 * @param {number} threshold - e.g. 0.95 or 0.99
 * @returns {number}
 */
export function spectralRolloff(freqs, psd, threshold) {
    let total = 0;
    for (let i = 0; i < psd.length; i++) total += psd[i];
    let cum = 0;
    for (let i = 0; i < psd.length; i++) {
        cum += psd[i];
        if (cum >= total * threshold) return Math.round(freqs[i]);
    }
    return Math.round(freqs[freqs.length - 1]);
}

/**
 * Spectral flatness (Wiener entropy)
 * @param {Float64Array} psd
 * @param {Float64Array} freqs
 * @param {number} fLow
 * @returns {number}
 */
export function spectralFlatness(psd, freqs, fLow) {
    let sumLog = 0, sumVal = 0, count = 0;
    for (let i = 0; i < freqs.length; i++) {
        if (freqs[i] >= fLow) {
            sumLog += Math.log(psd[i] + 1e-30);
            sumVal += psd[i];
            count++;
        }
    }
    if (count === 0) return 0;
    return Math.exp(sumLog / count) / (sumVal / count + 1e-30);
}

/**
 * Smooth array with moving average
 * @param {Float64Array} arr
 * @param {number} windowSize
 * @returns {Float64Array}
 */
export function smoothArray(arr, windowSize) {
    const result = new Float64Array(arr.length);
    const half = windowSize >> 1;
    let sum = 0;
    // Sliding window for O(n)
    for (let i = 0; i < arr.length; i++) {
        const addIdx = i + half;
        const remIdx = i - half - 1;
        if (addIdx < arr.length) sum += arr[addIdx];
        if (remIdx >= 0) sum -= arr[remIdx];
        if (i <= half) {
            // Initial fill
            sum = 0;
            const lo = Math.max(0, i - half);
            const hi = Math.min(arr.length, i + half + 1);
            for (let j = lo; j < hi; j++) sum += arr[j];
            result[i] = sum / (hi - lo);
        } else {
            const lo = Math.max(0, i - half);
            const hi = Math.min(arr.length, i + half + 1);
            result[i] = sum / (hi - lo);
        }
    }
    // Fix: recompute with simple method for correctness
    for (let i = 0; i < arr.length; i++) {
        let s = 0, cnt = 0;
        const lo = Math.max(0, i - half);
        const hi = Math.min(arr.length, i + half + 1);
        for (let j = lo; j < hi; j++) { s += arr[j]; cnt++; }
        result[i] = s / cnt;
    }
    return result;
}

/**
 * Full spectral analysis
 * #6: Short file guard with zero-padding
 * #42: Reuse Float64Arrays
 *
 * @param {Float32Array} mono
 * @param {number} sr
 * @returns {object}
 */
export function analyzeSpectrum(mono, sr) {
    const n = mono.length;
    const fftSize = 32768;

    // #6: If audio shorter than FFT size, zero-pad
    let signal = mono;
    if (n < fftSize) {
        signal = new Float32Array(fftSize);
        signal.set(mono);
    }
    const sigLen = signal.length;

    const hop = fftSize >> 1;
    const nBins = (fftSize >> 1) + 1;
    const psd = new Float64Array(nBins);
    const totalFrames = Math.max(1, Math.floor((sigLen - fftSize) / hop) + 1);
    const maxFrames = 80;
    const nFrames = Math.min(totalFrames, maxFrames);
    const frameStep = totalFrames > maxFrames ? Math.floor(totalFrames / maxFrames) : 1;

    // Hann window (allocated once) with energy correction
    const win = new Float32Array(fftSize);
    let winEnergySum = 0;
    for (let i = 0; i < fftSize; i++) {
        win[i] = 0.5 * (1 - Math.cos(2 * Math.PI * i / (fftSize - 1)));
        winEnergySum += win[i] * win[i];
    }
    // Window energy normalization factor: compensates spectral energy bias
    const winNorm = 1.0 / winEnergySum;

    // #42: Reuse arrays across frames
    const real = new Float64Array(fftSize);
    const imag = new Float64Array(fftSize);

    const framePsds = [];

    for (let f = 0; f < nFrames; f++) {
        const frameIdx = f * frameStep;
        const offset = frameIdx * hop;

        // Fill and zero out
        for (let i = 0; i < fftSize; i++) {
            real[i] = (offset + i < sigLen) ? signal[offset + i] * win[i] : 0;
            imag[i] = 0;
        }

        fftInPlace(real, imag);

        const framePsd = new Float64Array(nBins);
        for (let i = 0; i < nBins; i++) {
            // Apply window energy correction to get unbiased PSD
            const p = (real[i] * real[i] + imag[i] * imag[i]) * winNorm;
            psd[i] += p;
            framePsd[i] = p;
        }
        framePsds.push(framePsd);
    }

    for (let i = 0; i < nBins; i++) psd[i] /= nFrames;

    const freqs = new Float64Array(nBins);
    for (let i = 0; i < nBins; i++) freqs[i] = i * sr / fftSize;

    const nyquist = sr >> 1;

    const bands = [
        [20, 40, '20-40Hz'], [40, 80, '40-80Hz'], [80, 160, '80-160Hz'],
        [160, 315, '160-315Hz'], [315, 630, '315-630Hz'], [630, 1250, '630-1.25k'],
        [1250, 2500, '1.25-2.5k'], [2500, 5000, '2.5-5k'], [5000, 10000, '5-10k'],
        [10000, 14000, '10-14k'], [14000, 16000, '14-16k'], [16000, 18000, '16-18k'],
        [18000, 20000, '18-20k'], [20000, 22000, '20-22k'],
    ];

    const bandEnergies = {};
    let maxBandE = -Infinity;
    for (const [fLo, fHi, label] of bands) {
        if (fLo >= nyquist) continue;
        const e = bandEnergyDb(freqs, psd, fLo, Math.min(fHi, nyquist));
        bandEnergies[label] = e;
        if (e > maxBandE) maxBandE = e;
    }

    const cutoffResult = detectCutoff(freqs, psd, nyquist, framePsds, sr, fftSize);

    // Free framePsds after use (#16)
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
        if (freqs[i] >= 20) {
            sumFP += freqs[i] * psd[i];
            sumP += psd[i];
        }
        if (freqs[i] >= 200) {
            sumFP200 += freqs[i] * psd[i];
            sumP200 += psd[i];
        }
    }
    const centroid = sumFP / (sumP + 1e-30);
    const centroidMidHigh = sumFP200 / (sumP200 + 1e-30);

    return {
        cutoffGrad: cutoffResult.cutoffGrad,
        cutoffVote: cutoffResult.cutoffVote,
        effectiveCutoff: cutoffResult.effectiveCutoff,
        wallSteepness: cutoffResult.wallSteepness,
        gradIsWall: cutoffResult.gradIsWall,
        hfDrop16: eTotal - e16k, hfDrop18: eTotal - e18k, hfDrop20: eTotal - e20k,
        roll95, roll99, flatGlobalDb, flatHfDb, centroid, centroidMidHigh,
        bandEnergies, maxBandE, bands, freqs, psd,
    };
}

/**
 * Cutoff detection - steepness-based (dB/kHz)
 *
 * Encoder wall: 25-100+ dB/kHz - brick wall
 * Natural musical rolloff: 3-15 dB/kHz - gradual slope
 */
function detectCutoff(freqs, psd, nyquist, framePsds, sr, fftSize) {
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

    // Identify loud frames
    const frameGlobalDb = [];
    let loudestFrame = -Infinity;
    for (const fp of framePsds) {
        let sum = 0;
        for (let i = 0; i < nBins; i++) sum += fp[i];
        const db = 10 * Math.log10(sum / nBins + 1e-30);
        frameGlobalDb.push(db);
        if (db > loudestFrame) loudestFrame = db;
    }

    // Per-frame steepness detection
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

        const look = 2; // 2 × 500Hz = 1kHz
        let bestSteepness = 0, bestIdx = -1, bestContrast = 0;

        for (let b = look; b < nBands - look; b++) {
            if (bandCenters[b] < 6000) continue;

            let eBelow = 0, eAbove = 0;
            for (let k = 1; k <= look; k++) eBelow += bandE[b - k];
            for (let k = 0; k < look; k++) eAbove += bandE[b + k];
            const contrast = (eBelow / look) - (eAbove / look);
            const steepness = contrast;

            if (steepness > bestSteepness) {
                bestSteepness = steepness;
                bestContrast = contrast;
                bestIdx = b;
            }
        }

        if (bestSteepness > 15 && bestIdx >= 0) {
            frameCutoffs.push({ freq: bandCenters[bestIdx], steepness: bestSteepness, contrast: bestContrast });
        }
    }

    // Voting with steepness validation
    let cutoffVote = 0;
    let voteSteepness = 0;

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

        const isRealCutoff = medSteepness >= 20 && consensusRatio >= 0.25 && iqr <= 3000;

        if (isRealCutoff) {
            cutoffVote = candidateFreq;
            voteSteepness = medSteepness;
        }
    }

    // Fallback: averaged PSD gradient
    const psdDb = new Float64Array(nBins);
    for (let i = 0; i < nBins; i++) psdDb[i] = 10 * Math.log10(psd[i] + 1e-30);
    const psdSmooth = smoothArray(psdDb, 200);

    const grad = new Float64Array(nBins);
    for (let i = 1; i < nBins - 1; i++) grad[i] = (psdSmooth[i + 1] - psdSmooth[i - 1]) / 2;
    const gradSmooth = smoothArray(grad, 100);

    let minGrad = 0, minIdx = 0;
    for (let i = 0; i < nBins; i++) {
        if (freqs[i] > 6000 && gradSmooth[i] < minGrad) { minGrad = gradSmooth[i]; minIdx = i; }
    }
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

    // Final decision
    let effectiveCutoff;
    if (cutoffVote > 0) {
        effectiveCutoff = cutoffVote;
        if (cutoffGrad > 0 && gradIsWall && cutoffGrad < effectiveCutoff) {
            effectiveCutoff = cutoffGrad;
        }
    } else if (cutoffGrad > 0 && gradIsWall) {
        effectiveCutoff = cutoffGrad;
    } else {
        effectiveCutoff = nyquist;
    }

    return { cutoffGrad, cutoffVote, wallSteepness, gradIsWall, effectiveCutoff };
}
