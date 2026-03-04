/**
 * CAN I MIX IT? - Scoring & Verdict
 * Score = 100 − penalties.  Weights baked directly into point values.
 *
 * Category budgets (sum = 100):
 *   BANDWIDTH  0-40   cutoff + HF drop
 *   DYNAMICS   0-20   DR, clipping, true peak
 *   TRANSCODE  0-20   spectral wall, mismatch, upsampling, fake lossless
 *   STEREO     0-15   sub phase, mono duplicate, suspect stereo
 *   ARTIFACTS  0-5    pre-echo, noise floor, blockiness
 */

import { t } from './i18n.js';

const CAT_CAPS = { BANDWIDTH: 40, DYNAMICS: 20, TRANSCODE: 20, STEREO: 15, ARTIFACTS: 5 };

/**
 * Estimate quality label from cutoff frequency
 */
export function estimateQualityLabel(cutoff) {
    if (cutoff <= 0) return { label: t('quality.undetermined'), equiv: t('quality.undeterminedEquiv') };
    if (cutoff >= 20000) return { label: t('quality.excellent'), equiv: t('quality.excellentEquiv') };
    if (cutoff >= 18000) return { label: t('quality.veryGood'), equiv: t('quality.veryGoodEquiv') };
    if (cutoff >= 16000) return { label: t('quality.good'), equiv: t('quality.goodEquiv') };
    if (cutoff >= 14000) return { label: t('quality.average'), equiv: t('quality.averageEquiv') };
    if (cutoff >= 11000) return { label: t('quality.poor'), equiv: t('quality.poorEquiv') };
    if (cutoff >= 8000) return { label: t('quality.bad'), equiv: t('quality.badEquiv') };
    return { label: t('quality.veryBad'), equiv: t('quality.veryBadEquiv') };
}

/**
 * Compute verdict with penalties
 */
export function computeVerdict(meta, timeR, stereoR, spectralR, resampR, artifactsR, lufsR, fakeLosslessR) {
    const penalties = [];
    const cutoff = spectralR.effectiveCutoff;
    const hasWall = spectralR.gradIsWall;
    const codec = meta.codec;
    const brD = meta.bitrateDeclared;
    const sr = meta.sampleRate;
    const nyquist = sr >> 1;

    // ═══════════════════════════════════════════════════════════════════════
    // A. BANDWIDTH (0–40 pts)
    // Deal-breaker: no HF content = not mixable.
    // Steep cliff at 16 kHz per DJ requirements.
    // ═══════════════════════════════════════════════════════════════════════
    let bwPts = 0;
    let forceZero = false;   // cutoff < 11 kHz → score = 0
    if (cutoff > 0) {
        if      (cutoff >= 20000) bwPts = 0;
        else if (cutoff >= 19000) bwPts = Math.round(3  * (20000 - cutoff) / 1000);
        else if (cutoff >= 18000) bwPts = 3  + Math.round(7  * (19000 - cutoff) / 1000);
        else if (cutoff >= 17000) bwPts = 10 + Math.round(10 * (18000 - cutoff) / 1000);
        else if (cutoff >= 16000) bwPts = 20 + Math.round(12 * (17000 - cutoff) / 1000);
        else if (cutoff >= 14000) bwPts = 32 + Math.round(3  * (16000 - cutoff) / 1000);
        else if (cutoff >= 11000) bwPts = 38 + Math.round(2  * (14000 - cutoff) / 3000);
        else { bwPts = Infinity; forceZero = true; }
    }
    if (bwPts > 0) {
        penalties.push({
            cat: 'BANDWIDTH', id: 'spectralCutoff', key: t('penaltyKeys.spectralCutoff'), pts: bwPts,
            sev: bwPts >= 20 ? 'crit' : 'warn',
            detail: t('penaltyDetails.cutoffAt', { freq: cutoff })
        });
    }

    // HF energy drop above 16 kHz (moved from ARTIFACTS - it's a bandwidth issue)
    if (nyquist >= 16000 && spectralR.hfDrop16 > 60) {
        penalties.push({
            cat: 'BANDWIDTH', id: 'hfDrop', key: t('penaltyKeys.hfDrop'), pts: 5, sev: 'crit',
            detail: t('penaltyDetails.hfDropDetail', { value: spectralR.hfDrop16.toFixed(0) })
        });
    } else if (nyquist >= 16000 && spectralR.hfDrop16 > 45) {
        penalties.push({
            cat: 'BANDWIDTH', id: 'hfDrop', key: t('penaltyKeys.hfDrop'), pts: 2, sev: 'warn',
            detail: t('penaltyDetails.hfDropDetail', { value: spectralR.hfDrop16.toFixed(0) })
        });
    }

    // ═══════════════════════════════════════════════════════════════════════
    // B. DYNAMICS (0–20 pts)
    // ═══════════════════════════════════════════════════════════════════════
    const dr = timeR.drValue;
    let drPts = 0;
    if      (dr < 4)  drPts = 10;
    else if (dr < 6)  drPts = 7;
    else if (dr < 8)  drPts = 4;
    else if (dr < 10) drPts = 1;
    if (drPts > 0) {
        penalties.push({
            cat: 'DYNAMICS', id: 'dynamicRange', key: t('penaltyKeys.dynamicRange'), pts: drPts,
            sev: drPts >= 7 ? 'crit' : 'warn',
            detail: t('penaltyDetails.drEquals', { value: dr })
        });
    }

    let clipPts = 0;
    if      (timeR.clipEvents > 20) clipPts = 8;
    else if (timeR.clipEvents > 10) clipPts = 6;
    else if (timeR.clipEvents > 5)  clipPts = 4;
    else if (timeR.clipEvents > 1)  clipPts = 2;
    else if (timeR.clipEvents > 0)  clipPts = 1;
    if (clipPts > 0) {
        penalties.push({
            cat: 'DYNAMICS', id: 'clipping', key: t('penaltyKeys.clipping'), pts: clipPts,
            sev: clipPts >= 4 ? 'crit' : 'warn',
            detail: t('penaltyDetails.clipEvents', { events: timeR.clipEvents, samples: timeR.clipSamples })
        });
    }

    let tpPts = 0;
    if      (timeR.truePeakDb > 3) tpPts = 4;
    else if (timeR.truePeakDb > 1) tpPts = 2;
    else if (timeR.truePeakDb > 0) tpPts = 1;
    if (tpPts > 0) {
        penalties.push({
            cat: 'DYNAMICS', id: 'truePeak', key: t('penaltyKeys.truePeak'), pts: tpPts,
            sev: tpPts >= 2 ? 'crit' : 'warn',
            detail: t('penaltyDetails.dBTP', { value: timeR.truePeakDb.toFixed(1) })
        });
    }

    // ═══════════════════════════════════════════════════════════════════════
    // C. TRANSCODE (0–20 pts, capped)
    // ═══════════════════════════════════════════════════════════════════════
    let expectedCutoffFmt;
    if (codec === 'mp3') {
        expectedCutoffFmt = brD <= 96 ? 11000 : brD <= 128 ? 15500 : brD <= 192 ? 16500 : brD <= 256 ? 19000 : 20000;
    } else if (codec === 'aac' || codec === 'm4a') {
        expectedCutoffFmt = brD <= 96 ? 14000 : brD <= 128 ? 15500 : brD <= 192 ? 17500 : brD <= 256 ? 19500 : 20500;
    } else if (codec === 'vorbis' || codec === 'opus') {
        expectedCutoffFmt = brD <= 128 ? 16000 : brD <= 192 ? 18000 : 20000;
    } else {
        expectedCutoffFmt = nyquist;
    }

    const cutoffBelowExpected = cutoff > 0 && cutoff < (expectedCutoffFmt - 1500);
    if (cutoffBelowExpected && hasWall) {
        penalties.push({
            cat: 'TRANSCODE', id: 'spectralWall', key: t('penaltyKeys.spectralWall'), pts: 10, sev: 'crit',
            detail: t('penaltyDetails.wallAt', { cutoff, expected: expectedCutoffFmt })
        });
    } else if (cutoffBelowExpected) {
        penalties.push({
            cat: 'TRANSCODE', id: 'cutoffMismatch', key: t('penaltyKeys.cutoffMismatch'), pts: 4, sev: 'warn',
            detail: t('penaltyDetails.cutoffBelow', { cutoff, expected: expectedCutoffFmt })
        });
    }

    if (resampR.upsampled) {
        penalties.push({
            cat: 'TRANSCODE', id: 'upsampling', key: t('penaltyKeys.upsampling'), pts: 6, sev: 'crit',
            detail: t('penaltyDetails.ratio', { value: resampR.cutoffRatio.toFixed(2) })
        });
    }

    if (fakeLosslessR.isFakeLossless) {
        penalties.push({
            cat: 'TRANSCODE', id: 'fakeLossless', key: t('penaltyKeys.fakeLossless'), pts: 12, sev: 'crit',
            detail: fakeLosslessR.reason
        });
    }

    // ═══════════════════════════════════════════════════════════════════════
    // D. STEREO (0–15 pts)
    // Sub-bass phase is critical for club PA systems
    // ═══════════════════════════════════════════════════════════════════════
    if (stereoR.pseudoMono) {
        penalties.push({
            cat: 'STEREO', id: 'monoDuplicate', key: t('penaltyKeys.monoDuplicate'), pts: 3, sev: 'warn',
            detail: t('penaltyDetails.monoDuplicated')
        });
    } else if (stereoR.pseudoStereoSuspect) {
        penalties.push({
            cat: 'STEREO', id: 'suspectStereo', key: t('penaltyKeys.suspectStereo'), pts: 2, sev: 'warn',
            detail: t('penaltyDetails.highHfCorr')
        });
    }

    if (stereoR.corrSub != null && !stereoR.pseudoMono) {
        let subPts = 0;
        if      (stereoR.corrSub < 0.3)  subPts = 12;
        else if (stereoR.corrSub < 0.5)  subPts = 8;
        else if (stereoR.corrSub < 0.7)  subPts = 5;
        else if (stereoR.corrSub < 0.85) subPts = 2;
        if (subPts > 0) {
            penalties.push({
                cat: 'STEREO', id: 'subPhase', key: t('penaltyKeys.subPhase'), pts: subPts,
                sev: subPts >= 5 ? 'crit' : 'warn',
                detail: subPts >= 5
                    ? t('penaltyDetails.subPhaseCrit', { value: stereoR.corrSub.toFixed(2) })
                    : t('penaltyDetails.subPhaseWarn', { value: stereoR.corrSub.toFixed(2) })
            });
        }
    }

    // ═══════════════════════════════════════════════════════════════════════
    // E. ARTIFACTS (0–5 pts)
    // ═══════════════════════════════════════════════════════════════════════
    const peScore = artifactsR.preEchoScore || 0;
    if (peScore > 30 || artifactsR.preEchoEvents > 50) {
        penalties.push({
            cat: 'ARTIFACTS', id: 'preEcho', key: t('penaltyKeys.preEcho'), pts: 2, sev: 'crit',
            detail: t('penaltyDetails.preEchoDetail', { events: artifactsR.preEchoEvents, score: peScore })
        });
    } else if (peScore > 10 || artifactsR.preEchoEvents > 20) {
        penalties.push({
            cat: 'ARTIFACTS', id: 'preEcho', key: t('penaltyKeys.preEcho'), pts: 1, sev: 'warn',
            detail: t('penaltyDetails.preEchoDetail', { events: artifactsR.preEchoEvents, score: peScore })
        });
    }

    if (artifactsR.noiseFloorDb > -20) {
        penalties.push({
            cat: 'ARTIFACTS', id: 'noiseFloor', key: t('penaltyKeys.noiseFloor'), pts: 2, sev: 'warn',
            detail: t('penaltyDetails.noiseFloorDb', { value: artifactsR.noiseFloorDb.toFixed(1) })
        });
    }

    if (artifactsR.blockinessScore > 0.3) {
        penalties.push({
            cat: 'ARTIFACTS', id: 'blockiness', key: t('penaltyKeys.blockiness'), pts: 1, sev: 'warn',
            detail: t('penaltyDetails.blockinessScore', { value: (artifactsR.blockinessScore * 100).toFixed(0) })
        });
    }

    // ═══════════════════════════════════════════════════════════════════════
    // FINAL SCORE = 100 − capped penalties
    // ═══════════════════════════════════════════════════════════════════════
    const rawPts = forceZero ? Infinity : penalties.reduce((s, p) => s + p.pts, 0);

    // Cap each category to its budget
    const catTotals = {};
    for (const p of penalties) {
        if (p.pts === Infinity) { catTotals[p.cat] = Infinity; continue; }
        catTotals[p.cat] = (catTotals[p.cat] || 0) + p.pts;
    }
    let totalPts = 0;
    for (const [cat, total] of Object.entries(catTotals)) {
        if (total === Infinity) { totalPts = 100; break; }
        totalPts += Math.min(total, CAT_CAPS[cat] || total);
    }
    totalPts = Math.min(100, totalPts);

    const score100 = forceZero ? 0 : Math.max(0, 100 - totalPts);
    const score5 = +(score100 / 20).toFixed(1);

    let verdictText, verdictDetail, clubCompliance;
    if      (score100 >= 85) { verdictText = t('verdict.excellent'); verdictDetail = t('verdict.excellentDetail'); clubCompliance = 'pass'; }
    else if (score100 >= 70) { verdictText = t('verdict.good');      verdictDetail = t('verdict.goodDetail');      clubCompliance = 'pass'; }
    else if (score100 >= 55) { verdictText = t('verdict.acceptable'); verdictDetail = t('verdict.acceptableDetail'); clubCompliance = 'warning'; }
    else if (score100 >= 35) { verdictText = t('verdict.poor');      verdictDetail = t('verdict.poorDetail');      clubCompliance = 'fail'; }
    else                     { verdictText = t('verdict.veryPoor');  verdictDetail = t('verdict.veryPoorDetail');  clubCompliance = 'fail'; }

    const { label: qualityLabel, equiv: qualityEquiv } = estimateQualityLabel(cutoff);
    if (cutoffBelowExpected && hasWall) verdictDetail += ' ' + t('verdict.transcodeDetected');

    const warnings = [];
    if (!meta.nativeSrDetected) {
        warnings.push(t('verdict.warnBrowserSr'));
    }

    return {
        score100, score5, totalPts, rawPts, penalties, verdictText, verdictDetail, clubCompliance,
        qualityLabel, qualityEquiv, expectedCutoffFmt, warnings
    };
}
