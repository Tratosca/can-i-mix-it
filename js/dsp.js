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
 * #32: Band energy using power (RMS) averaging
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
    return 10 * Math.log10((count > 0 ? sumSq / count : 1e-30) + 1e-30);
}

/**
 * Spectral rolloff frequency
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
 */
export function smoothArray(arr, windowSize) {
    const result = new Float64Array(arr.length);
    const half = windowSize >> 1;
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
 */
export function analyzeSpectrum(mono, sr) {
    const n = mono.length;
    const fftSize = 32768;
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

    const win = new Float32Array(fftSize);
    let winEnergySum = 0;
    for (let i = 0; i < fftSize; i++) {
        win[i] = 0.5 * (1 - Math.cos(2 * Math.PI * i / (fftSize - 1)));
        winEnergySum += win[i] * win[i];
    }
    const winNorm = 1.0 / winEnergySum;

    const real = new Float64Array(fftSize);
    const imag = new Float64Array(fftSize);
    const framePsds = [];

    for (let f = 0; f < nFrames; f++) {
        const frameIdx = f * frameStep;
        const offset = frameIdx * hop;
        for (let i = 0; i < fftSize; i++) {
            real[i] = (offset + i < sigLen) ? signal[offset + i] * win[i] : 0;
            imag[i] = 0;
        }
        fftInPlace(real, imag);

        const framePsd = new Float64Array(nBins);
        for (let i = 0; i < nBins; i++) {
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

    // --- NEW: cutoff detection on average PSD ---
    function detectCutoff(freqs, psd) {
        const fMin = 15000;
        let startIdx = 0;
        while (startIdx < freqs.length && freqs[startIdx] < fMin) startIdx++;
        let totalEnergy = 0;
        for (let i = startIdx; i < freqs.length; i++) totalEnergy += psd[i];
        let cumEnergy = 0;
        let cutoff = nyquist;
        for (let i = startIdx; i < freqs.length; i++) {
            cumEnergy += psd[i];
            if (cumEnergy / totalEnergy >= 0.99) { // 99% cumulative
                cutoff = freqs[i];
                break;
            }
        }
        return cutoff;
    }
    const effectiveCutoff = detectCutoff(freqs, psd);

    // Free framePsds
    framePsds.length = 0;

    const eTotal = bandEnergyDb(freqs, psd, 20, nyquist);
    const e16k = nyquist > 16000 ? bandEnergyDb(freqs, psd, 16000, nyquist) : eTotal;
    const e18k = nyquist > 18000 ? bandEnergyDb(freqs, psd, 18000, nyquist) : eTotal;
    const e20k = nyquist > 20000 ? bandEnergyDb(freqs, psd, 20000, nyquist) : eTotal;

    const roll95 = spectralRolloff(freqs, psd, 0.95);
    const roll99 = spectralRolloff(freqs, psd, 0.99);

    const flatGlobalDb = 10 * Math.log10(spectralFlatness(psd, freqs, 20) + 1e-30);
    const flatHfDb = 10 * Math.log10(spectralFlatness(psd, freqs, 10000) + 1e-30);

    let sumFP = 0, sumP = 0, sumFP200 = 0, sumP200 = 0;
    for (let i = 0; i < nBins; i++) {
        if (freqs[i] >= 20) { sumFP += freqs[i] * psd[i]; sumP += psd[i]; }
        if (freqs[i] >= 200) { sumFP200 += freqs[i] * psd[i]; sumP200 += psd[i]; }
    }
    const centroid = sumFP / (sumP + 1e-30);
    const centroidMidHigh = sumFP200 / (sumP200 + 1e-30);

    return {
        cutoffGrad: 0,
        cutoffVote: 0,
        effectiveCutoff,
        wallSteepness: 0,
        gradIsWall: false,
        hfDrop16: eTotal - e16k, hfDrop18: eTotal - e18k, hfDrop20: eTotal - e20k,
        roll95, roll99, flatGlobalDb, flatHfDb,
        centroid, centroidMidHigh,
        bandEnergies, maxBandE, bands, freqs, psd
    };
}