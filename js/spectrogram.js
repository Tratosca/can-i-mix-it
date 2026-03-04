/**
 * CAN I MIX IT? - Spectrogram Rendering
 * Linear frequency axis, #31 pixel-aligned rendering
 */

import { fftInPlace } from './dsp.js';

/**
 * Generate spectrogram with linear Y-axis
 * #31: Pixel-aligned column rendering
 *
 * @param {HTMLCanvasElement} canvas
 * @param {Float32Array} mono
 * @param {number} sr
 * @param {number} cutoffHz - 0 if no cutoff to display
 */
export function generateSpectrogram(canvas, mono, sr, cutoffHz) {
    const fftSize = 2048;
    const hop = fftSize >> 2;
    const nBins = fftSize >> 1;
    const totalFrames = Math.floor((mono.length - fftSize) / hop);

    // #31: Target canvas pixel width
    const maxCols = 800;
    const colStep = totalFrames > maxCols ? Math.floor(totalFrames / maxCols) : 1;
    const nCols = Math.min(totalFrames, maxCols);

    const nyquist = sr / 2;
    const maxDisplayHz = Math.min(nyquist, 22050);
    const maxBin = Math.min(nBins, Math.round(maxDisplayHz / nyquist * nBins));
    const nRows = maxBin;

    // Hann window
    const win = new Float32Array(fftSize);
    for (let i = 0; i < fftSize; i++) win[i] = 0.5 * (1 - Math.cos(2 * Math.PI * i / (fftSize - 1)));

    // Compute magnitude matrix
    const magnitudes = new Float32Array(nCols * nRows);
    let globalMax = -Infinity;

    const real = new Float64Array(fftSize);
    const imag = new Float64Array(fftSize);

    for (let col = 0; col < nCols; col++) {
        const frameIdx = col * colStep;
        const offset = frameIdx * hop;

        for (let i = 0; i < fftSize; i++) {
            real[i] = (offset + i < mono.length) ? mono[offset + i] * win[i] : 0;
            imag[i] = 0;
        }
        fftInPlace(real, imag);

        for (let bin = 0; bin < nRows; bin++) {
            const mag = 10 * Math.log10(real[bin] * real[bin] + imag[bin] * imag[bin] + 1e-30);
            magnitudes[col * nRows + bin] = mag;
            if (mag > globalMax) globalMax = mag;
        }
    }

    // Normalize to 0-1 range (120 dB dynamic range)
    const dynamicRange = 120;
    const minVal = globalMax - dynamicRange;

    // Colormap LUT (Spek-like)
    const cmapLUT = new Uint8Array(256 * 3);
    const cmapStops = [
        [0.00, 0, 0, 0],
        [0.08, 10, 0, 40],
        [0.17, 30, 0, 100],
        [0.25, 60, 0, 160],
        [0.33, 100, 0, 180],
        [0.42, 140, 0, 160],
        [0.50, 180, 0, 120],
        [0.58, 210, 20, 60],
        [0.67, 230, 60, 20],
        [0.75, 240, 120, 0],
        [0.83, 250, 180, 0],
        [0.92, 255, 230, 80],
        [1.00, 255, 255, 200],
    ];
    for (let i = 0; i < 256; i++) {
        const t = i / 255;
        let si = 0;
        for (let s = 0; s < cmapStops.length - 1; s++) {
            if (t >= cmapStops[s][0] && t <= cmapStops[s + 1][0]) { si = s; break; }
        }
        const [t0, r0, g0, b0] = cmapStops[si];
        const [t1, r1, g1, b1] = cmapStops[si + 1];
        const f = t1 > t0 ? (t - t0) / (t1 - t0) : 0;
        cmapLUT[i * 3] = Math.round(r0 + f * (r1 - r0));
        cmapLUT[i * 3 + 1] = Math.round(g0 + f * (g1 - g0));
        cmapLUT[i * 3 + 2] = Math.round(b0 + f * (b1 - b0));
    }

    // Draw to canvas
    canvas.width = nCols;
    canvas.height = nRows;
    const ctx = canvas.getContext('2d');
    const imgData = ctx.createImageData(nCols, nRows);
    const data = imgData.data;

    // Cutoff line bin (linear)
    const cutoffBin = cutoffHz > 0 ? Math.round(cutoffHz / maxDisplayHz * nRows) : -1;

    for (let col = 0; col < nCols; col++) {
        for (let row = 0; row < nRows; row++) {
            const mag = magnitudes[col * nRows + row];
            const norm = Math.max(0, Math.min(1, (mag - minVal) / dynamicRange));
            const ci = Math.round(norm * 255) * 3;

            // Flip Y: row 0 = lowest freq → bottom of image
            const pixelRow = nRows - 1 - row;
            const idx = (pixelRow * nCols + col) * 4;
            data[idx] = cmapLUT[ci];
            data[idx + 1] = cmapLUT[ci + 1];
            data[idx + 2] = cmapLUT[ci + 2];
            data[idx + 3] = 255;
        }
    }

    // Draw cutoff line
    if (cutoffBin > 0 && cutoffBin < nRows) {
        const lineCenter = nRows - 1 - cutoffBin;
        for (let dy = -2; dy <= 2; dy++) {
            const r = lineCenter + dy;
            if (r < 0 || r >= nRows) continue;
            const isCenter = Math.abs(dy) <= 1;
            for (let col = 0; col < nCols; col++) {
                if (col % 18 < 12) {
                    const idx = (r * nCols + col) * 4;
                    if (isCenter) {
                        data[idx] = 255; data[idx + 1] = 80; data[idx + 2] = 80; data[idx + 3] = 255;
                    } else {
                        data[idx] = 255; data[idx + 1] = 40; data[idx + 2] = 40; data[idx + 3] = 140;
                    }
                }
            }
        }
    }

    ctx.putImageData(imgData, 0, 0);

    // Compute the exact time range the spectrogram covers
    // First column center: fftSize/2 samples in
    // Last column center: (nCols-1)*colStep*hop + fftSize/2 samples in
    const firstSampleCenter = fftSize / 2;
    const lastSampleCenter = (nCols - 1) * colStep * hop + fftSize / 2;
    const spectrogramStartTime = firstSampleCenter / sr;
    const spectrogramEndTime = lastSampleCenter / sr;

    return { maxDisplayHz, spectrogramStartTime, spectrogramEndTime, globalMaxDb: globalMax, dynamicRangeDb: dynamicRange };
}

/**
 * Generate linear frequency axis labels
 * @param {HTMLElement} container
 * @param {number} maxDisplayHz
 */
export function generateFreqAxisLabels(container, maxDisplayHz) {
    container.innerHTML = '';

    // Evenly spaced labels
    const nLabels = 5;
    for (let i = 0; i < nLabels; i++) {
        const f = Math.round(maxDisplayHz * i / (nLabels - 1));
        const label = f === 0 ? '0 Hz' : f >= 1000 ? (f / 1000) + 'k' : f + ' Hz';

        const span = document.createElement('span');
        span.className = 'spectrogram-freq-label';
        span.textContent = label;
        container.appendChild(span);
    }
}
