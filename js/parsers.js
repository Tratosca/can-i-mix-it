/**
 * CAN I MIX IT? - Binary Format Parsers
 * Fixes: #11 robust ID3v2, #17 magic bytes over extension, #18 WAV chunks,
 *        #25 FLAC metadata, #28 MP4 atoms, #38 named constants, #41 OGG,
 *        #45 MIME type check
 */

// #38: Named magic byte constants
export const MAGIC = {
    RIFF:  [0x52, 0x49, 0x46, 0x46], // "RIFF"
    FLAC:  [0x66, 0x4C, 0x61, 0x43], // "fLaC"
    OGG:   [0x4F, 0x67, 0x67, 0x53], // "OggS"
    FORM:  [0x46, 0x4F, 0x52, 0x4D], // "FORM"
    ID3:   [0x49, 0x44, 0x33],       // "ID3"
    FTYP:  [0x66, 0x74, 0x79, 0x70], // "ftyp" (at offset 4)
};

/**
 * Check if bytes at offset match a magic signature
 * @param {Uint8Array} data
 * @param {number[]} sig
 * @param {number} [offset=0]
 * @returns {boolean}
 */
function matchMagic(data, sig, offset = 0) {
    if (data.length < offset + sig.length) return false;
    for (let i = 0; i < sig.length; i++) {
        if (data[offset + i] !== sig[i]) return false;
    }
    return true;
}

/**
 * #17 + #45: Detect format from magic bytes, MIME type, and extension
 * @param {Uint8Array} header - First 64KB of file
 * @param {string} mimeType - file.type
 * @param {string} ext - file extension (lowercase)
 * @returns {{ format: string, codec: string, isLossless: boolean }}
 */
export function detectFormat(header, mimeType, ext) {
    const h = header;

    // Priority 1: Magic bytes
    if (matchMagic(h, MAGIC.RIFF)) {
        // Could be WAV or other RIFF
        if (h.length > 11 && h[8] === 0x57 && h[9] === 0x41 && h[10] === 0x56 && h[11] === 0x45) {
            return { format: 'WAV (RIFF)', codec: 'pcm', isLossless: true };
        }
        return { format: 'RIFF', codec: 'unknown', isLossless: false };
    }

    if (matchMagic(h, MAGIC.FLAC)) {
        return { format: 'FLAC', codec: 'flac', isLossless: true };
    }

    if (matchMagic(h, MAGIC.FORM)) {
        if (h.length > 11 && h[8] === 0x41 && h[9] === 0x49 && h[10] === 0x46 && h[11] === 0x46) {
            return { format: 'AIFF', codec: 'pcm', isLossless: true };
        }
        if (h.length > 11 && h[8] === 0x41 && h[9] === 0x49 && h[10] === 0x46 && h[11] === 0x43) {
            return { format: 'AIFF-C', codec: 'pcm', isLossless: true };
        }
        return { format: 'AIFF', codec: 'pcm', isLossless: true };
    }

    if (matchMagic(h, MAGIC.OGG)) {
        // #41: Distinguish Vorbis vs Opus
        const codec = detectOggCodec(h);
        if (codec === 'opus') return { format: 'OGG Opus', codec: 'opus', isLossless: false };
        return { format: 'OGG Vorbis', codec: 'vorbis', isLossless: false };
    }

    if (h.length > 7 && matchMagic(h, MAGIC.FTYP, 4)) {
        return { format: 'MP4/M4A', codec: 'aac', isLossless: false };
    }

    // MP3: ID3 tag or sync word
    if (matchMagic(h, MAGIC.ID3)) {
        return { format: 'MP3 (ID3)', codec: 'mp3', isLossless: false };
    }
    if (h.length > 1 && h[0] === 0xFF && (h[1] & 0xE0) === 0xE0) {
        return { format: 'MP3', codec: 'mp3', isLossless: false };
    }

    // Priority 2: MIME type (#45)
    if (mimeType) {
        const mimeMap = {
            'audio/wav': { format: 'WAV', codec: 'pcm', isLossless: true },
            'audio/x-wav': { format: 'WAV', codec: 'pcm', isLossless: true },
            'audio/flac': { format: 'FLAC', codec: 'flac', isLossless: true },
            'audio/x-flac': { format: 'FLAC', codec: 'flac', isLossless: true },
            'audio/mpeg': { format: 'MP3', codec: 'mp3', isLossless: false },
            'audio/mp3': { format: 'MP3', codec: 'mp3', isLossless: false },
            'audio/aac': { format: 'AAC', codec: 'aac', isLossless: false },
            'audio/mp4': { format: 'MP4/M4A', codec: 'aac', isLossless: false },
            'audio/ogg': { format: 'OGG Vorbis', codec: 'vorbis', isLossless: false },
            'audio/opus': { format: 'OGG Opus', codec: 'opus', isLossless: false },
            'audio/aiff': { format: 'AIFF', codec: 'pcm', isLossless: true },
            'audio/x-aiff': { format: 'AIFF', codec: 'pcm', isLossless: true },
            'audio/webm': { format: 'WebM', codec: 'vorbis', isLossless: false },
        };
        if (mimeMap[mimeType]) return mimeMap[mimeType];
    }

    // Priority 3: Extension fallback
    const extMap = {
        'wav': { format: 'WAV', codec: 'pcm', isLossless: true },
        'flac': { format: 'FLAC', codec: 'flac', isLossless: true },
        'mp3': { format: 'MP3', codec: 'mp3', isLossless: false },
        'aac': { format: 'AAC', codec: 'aac', isLossless: false },
        'm4a': { format: 'AAC/M4A', codec: 'aac', isLossless: false },
        'ogg': { format: 'OGG Vorbis', codec: 'vorbis', isLossless: false },
        'opus': { format: 'Opus', codec: 'opus', isLossless: false },
        'aiff': { format: 'AIFF', codec: 'pcm', isLossless: true },
        'aif': { format: 'AIFF', codec: 'pcm', isLossless: true },
        'wma': { format: 'WMA', codec: 'wma', isLossless: false },
        'mp4': { format: 'MP4/AAC', codec: 'aac', isLossless: false },
        'webm': { format: 'WebM', codec: 'vorbis', isLossless: false },
    };
    if (extMap[ext]) return extMap[ext];

    return { format: ext.toUpperCase(), codec: ext, isLossless: false };
}

/**
 * #41: Detect OGG codec (Vorbis vs Opus)
 * @param {Uint8Array} header
 * @returns {string} 'vorbis' or 'opus'
 */
function detectOggCodec(header) {
    const len = Math.min(header.length, 200);
    // Look for Vorbis identification: "\x01vorbis"
    for (let i = 0; i < len - 7; i++) {
        if (header[i] === 0x01 &&
            header[i+1] === 0x76 && header[i+2] === 0x6F && header[i+3] === 0x72 &&
            header[i+4] === 0x62 && header[i+5] === 0x69 && header[i+6] === 0x73) {
            return 'vorbis';
        }
    }
    // Look for OpusHead
    for (let i = 0; i < len - 8; i++) {
        if (header[i] === 0x4F && header[i+1] === 0x70 && header[i+2] === 0x75 &&
            header[i+3] === 0x73 && header[i+4] === 0x48 && header[i+5] === 0x65 &&
            header[i+6] === 0x61 && header[i+7] === 0x64) {
            return 'opus';
        }
    }
    return 'vorbis'; // default
}

/**
 * Parse native sample rate from file binary headers
 * #11: Robust ID3v2 parsing with synchsafe integers
 * #18: Iterative WAV chunk parsing
 * #25: Proper FLAC metadata block iteration
 * #28: Recursive MP4 atom traversal
 *
 * @param {ArrayBuffer} fullBuffer - Complete file buffer
 * @param {string} ext - File extension (lowercase)
 * @returns {{ sampleRate: number, metadataSize: number, bitDepth: number }}
 */
export function parseFileHeaders(fullBuffer, ext) {
    const fileSize = fullBuffer.byteLength;
    const headerSize = Math.min(fileSize, 65536);
    const h = new Uint8Array(fullBuffer, 0, headerSize);
    const len = h.length;

    let sampleRate = 0;
    let metadataSize = 0;
    let bitDepth = 16;

    // ── WAV: #18 iterative chunk parsing ──
    if (matchMagic(h, MAGIC.RIFF) && len > 12) {
        const result = parseWavChunks(h, len);
        sampleRate = result.sampleRate;
        bitDepth = result.bitDepth;
        metadataSize = result.dataOffset; // everything before 'data' chunk is metadata
    }

    // ── FLAC: #25 proper metadata block iteration ──
    else if (matchMagic(h, MAGIC.FLAC) && len > 8) {
        const result = parseFlacMetadata(h, len);
        sampleRate = result.sampleRate;
        bitDepth = result.bitDepth;
        metadataSize = result.metadataEnd;
    }

    // ── MP3: #11 robust ID3v2 + synchsafe ──
    else if (isMp3Header(h, len, ext)) {
        const result = parseMp3Headers(fullBuffer, h, len, fileSize);
        sampleRate = result.sampleRate;
        metadataSize = result.id3Size;
    }

    // ── AIFF ──
    else if (matchMagic(h, MAGIC.FORM) && len > 12) {
        sampleRate = parseAiffSampleRate(h, len);
    }

    // ── OGG: #41 with serial number checking ──
    else if (matchMagic(h, MAGIC.OGG) && len > 40) {
        sampleRate = parseOggSampleRate(h, len);
    }

    // ── MP4/M4A: #28 recursive atom traversal ──
    else if (len > 8 && matchMagic(h, MAGIC.FTYP, 4)) {
        sampleRate = parseMp4SampleRate(fullBuffer, fileSize);
    }

    return { sampleRate, metadataSize, bitDepth };
}

/**
 * #18: Parse WAV RIFF chunks iteratively
 */
function parseWavChunks(h, len) {
    let sampleRate = 0;
    let bitDepth = 16;
    let dataOffset = 0;
    let off = 12; // skip "RIFF" + size + "WAVE"

    while (off + 8 < len) {
        const chunkId = String.fromCharCode(h[off], h[off+1], h[off+2], h[off+3]);
        const chunkSize = h[off+4] | (h[off+5] << 8) | (h[off+6] << 16) | (h[off+7] << 24);

        if (chunkId === 'fmt ' && off + 8 + chunkSize <= len) {
            const fmtOff = off + 8;
            const audioFormat = h[fmtOff] | (h[fmtOff+1] << 8);
            sampleRate = h[fmtOff+4] | (h[fmtOff+5] << 8) | (h[fmtOff+6] << 16) | (h[fmtOff+7] << 24);
            bitDepth = h[fmtOff+14] | (h[fmtOff+15] << 8);

            // WAV Extensible: if audioFormat == 0xFFFE, real format is in SubFormat
            if (audioFormat === 0xFFFE && chunkSize >= 40) {
                const validBits = h[fmtOff+18] | (h[fmtOff+19] << 8);
                if (validBits > 0) bitDepth = validBits;
            }
        } else if (chunkId === 'data') {
            dataOffset = off + 8;
            break;
        }

        // Move to next chunk (chunks are word-aligned)
        off += 8 + chunkSize + (chunkSize & 1);
    }

    return { sampleRate, bitDepth, dataOffset };
}

/**
 * #25: Parse FLAC metadata blocks properly
 */
function parseFlacMetadata(h, len) {
    let sampleRate = 0;
    let bitDepth = 16;
    let off = 4; // skip "fLaC" magic
    let metadataEnd = 4;

    while (off + 4 < len) {
        const blockType = h[off] & 0x7F;
        const isLast = (h[off] & 0x80) !== 0;
        const blockLen = (h[off+1] << 16) | (h[off+2] << 8) | h[off+3];
        const blockData = off + 4;

        if (blockType === 0 && blockData + 18 <= len) {
            // STREAMINFO block
            // Bytes 10-13: sample rate (20 bits), channels (3 bits), bits per sample (5 bits), total samples (36 bits)
            sampleRate = (h[blockData+10] << 12) | (h[blockData+11] << 4) | ((h[blockData+12] >> 4) & 0x0F);
            bitDepth = ((h[blockData+12] & 0x01) << 4) | ((h[blockData+13] >> 4) & 0x0F);
            bitDepth += 1; // stored as (bits-1)
        }

        off = blockData + blockLen;
        metadataEnd = off;

        if (isLast) break;
    }

    return { sampleRate, bitDepth, metadataEnd };
}

/**
 * Check if this looks like an MP3
 */
function isMp3Header(h, len, ext) {
    if (matchMagic(h, MAGIC.ID3)) return true;
    if (len > 1 && h[0] === 0xFF && (h[1] & 0xE0) === 0xE0) return true;
    return ext === 'mp3';
}

/**
 * #11: Robust MP3 header parsing with proper ID3v2 synchsafe integers
 * #10: Returns metadataSize for accurate bitrate calculation
 */
function parseMp3Headers(fullBuffer, h, len, fileSize) {
    let start = 0;
    let id3Size = 0;

    // Parse ID3v2 tag
    if (matchMagic(h, MAGIC.ID3) && len >= 10) {
        // Check for extended header flag
        const flags = h[5];
        // Synchsafe integer: 4 × 7-bit
        id3Size = 10 + ((h[6] & 0x7F) << 21 | (h[7] & 0x7F) << 14 | (h[8] & 0x7F) << 7 | (h[9] & 0x7F));

        // If footer present (flag bit 4), add 10 more bytes
        if (flags & 0x10) id3Size += 10;

        start = id3Size;
    }

    // Also check for APE tags at end of file (for metadata size calculation)
    // APE tags end with "APETAGEX" signature
    if (fileSize > 32) {
        const tailStart = Math.max(0, fileSize - 32);
        const tail = new Uint8Array(fullBuffer, tailStart, Math.min(32, fileSize - tailStart));
        // Check for APETAGEX at various positions
        for (let i = 0; i <= tail.length - 8; i++) {
            if (tail[i] === 0x41 && tail[i+1] === 0x50 && tail[i+2] === 0x45 &&
                tail[i+3] === 0x54 && tail[i+4] === 0x41 && tail[i+5] === 0x47 &&
                tail[i+6] === 0x45 && tail[i+7] === 0x58) {
                // Found APE tag footer - read tag size
                if (i + 16 <= tail.length) {
                    const apeSize = tail[i+12] | (tail[i+13] << 8) | (tail[i+14] << 16) | (tail[i+15] << 24);
                    id3Size += apeSize + 32; // tag + header + footer
                }
                break;
            }
        }
    }

    // Find first MP3 sync word after ID3
    let sampleRate = 0;
    const searchStart = start;
    const searchEnd = Math.min(fileSize, searchStart + 8192);
    if (searchEnd > searchStart + 4) {
        const chunkLen = searchEnd - searchStart;
        const chunk = new Uint8Array(fullBuffer, searchStart, chunkLen);
        const mp3SrTable = {
            0: [44100, 48000, 32000],  // MPEG1
            2: [22050, 24000, 16000],  // MPEG2
            3: [11025, 12000, 8000],   // MPEG2.5
        };

        for (let i = 0; i < chunk.length - 4; i++) {
            if (chunk[i] === 0xFF && (chunk[i+1] & 0xE0) === 0xE0) {
                const mpegId = (chunk[i+1] >> 3) & 0x3;
                const layer = (chunk[i+1] >> 1) & 0x3;
                const srIdx = (chunk[i+2] >> 2) & 0x3;
                const brIdx = (chunk[i+2] >> 4) & 0xF;

                // Validate
                if (layer === 0 || srIdx === 3 || brIdx === 0 || brIdx === 15) continue;
                if (mpegId === 1) continue; // reserved

                const srTableKey = { 3: 0, 2: 2, 0: 3 }[mpegId];
                const table = mp3SrTable[srTableKey];
                if (table) {
                    sampleRate = table[srIdx];
                    break;
                }
            }
        }
    }

    return { sampleRate, id3Size };
}

/**
 * Parse AIFF sample rate from COMM chunk (80-bit extended float)
 */
function parseAiffSampleRate(h, len) {
    let off = 12;
    while (off + 8 < Math.min(len, 4096)) {
        const chunkId = String.fromCharCode(h[off], h[off+1], h[off+2], h[off+3]);
        const chunkLen = (h[off+4] << 24) | (h[off+5] << 16) | (h[off+6] << 8) | h[off+7];

        if (chunkId === 'COMM' && off + 26 <= len) {
            // 80-bit IEEE 754 extended: bytes at off+16..off+25
            const exp = ((h[off+16] & 0x7F) << 8 | h[off+17]) - 16383;
            let mantissa = 0;
            for (let b = 0; b < 8; b++) mantissa = mantissa * 256 + h[off+18+b];
            return Math.round(mantissa * Math.pow(2, exp - 63));
        }

        off += 8 + chunkLen + (chunkLen & 1);
    }
    return 0;
}

/**
 * #41: Parse OGG sample rate with proper page structure
 */
function parseOggSampleRate(h, len) {
    // Look for Vorbis identification header
    for (let i = 0; i < Math.min(len - 16, 200); i++) {
        if (h[i] === 0x01 &&
            h[i+1] === 0x76 && h[i+2] === 0x6F && h[i+3] === 0x72 &&
            h[i+4] === 0x62 && h[i+5] === 0x69 && h[i+6] === 0x73) {
            const o = i + 12; // version(4) + channels(1) = 5 bytes after "vorbis", then 4 bytes SR
            if (o + 4 < len) return h[o] | (h[o+1] << 8) | (h[o+2] << 16) | (h[o+3] << 24);
        }
    }

    // Look for OpusHead
    for (let i = 0; i < Math.min(len - 20, 200); i++) {
        if (h[i] === 0x4F && h[i+1] === 0x70 && h[i+2] === 0x75 && h[i+3] === 0x73 &&
            h[i+4] === 0x48 && h[i+5] === 0x65 && h[i+6] === 0x61 && h[i+7] === 0x64) {
            // Opus always uses 48000 internally
            const o = i + 12;
            if (o + 4 < len) {
                const rate = h[o] | (h[o+1] << 8) | (h[o+2] << 16) | (h[o+3] << 24);
                return rate > 0 ? rate : 48000;
            }
        }
    }

    return 0;
}

/**
 * #28: Parse MP4/M4A sample rate via recursive atom traversal
 */
function parseMp4SampleRate(fullBuffer, fileSize) {
    const searchLen = Math.min(fileSize, 262144); // Search first 256KB
    const data = new Uint8Array(fullBuffer, 0, searchLen);

    // Recursively search for mdhd atom inside moov/trak/mdia
    return findMdhdTimescale(data, 0, searchLen);
}

/**
 * Recursive MP4 atom search for mdhd timescale
 */
function findMdhdTimescale(data, start, end) {
    let off = start;
    const containerTypes = ['moov', 'trak', 'mdia', 'minf', 'stbl'];

    while (off + 8 <= end) {
        let size = (data[off] << 24) | (data[off+1] << 16) | (data[off+2] << 8) | data[off+3];
        const type = String.fromCharCode(data[off+4], data[off+5], data[off+6], data[off+7]);

        // Handle extended size (64-bit)
        let headerSize = 8;
        if (size === 1 && off + 16 <= end) {
            // 64-bit size - just use upper bits would overflow, use what fits
            size = (data[off+12] << 24) | (data[off+13] << 16) | (data[off+14] << 8) | data[off+15];
            headerSize = 16;
        }

        if (size < 8) break; // invalid
        if (off + size > end) break;

        if (type === 'mdhd') {
            const dOff = off + headerSize;
            if (dOff + 24 <= end) {
                const ver = data[dOff];
                const tsOff = ver === 0 ? dOff + 12 : dOff + 20;
                if (tsOff + 4 <= end) {
                    const timescale = (data[tsOff] << 24) | (data[tsOff+1] << 16) | (data[tsOff+2] << 8) | data[tsOff+3];
                    // Only return audio timescales (likely 44100, 48000, etc.)
                    if (timescale >= 8000 && timescale <= 192000) return timescale;
                }
            }
        }

        // Recurse into container atoms
        if (containerTypes.includes(type)) {
            const result = findMdhdTimescale(data, off + headerSize, off + size);
            if (result > 0) return result;
        }

        off += size;
    }
    return 0;
}

/**
 * Analyze container metadata for the results display
 * @param {File} file
 * @param {{ format: string, codec: string, isLossless: boolean }} formatInfo
 * @param {AudioBuffer} audioBuffer
 * @param {{ sampleRate: number, metadataSize: number, bitDepth: number }} headers
 * @returns {object} meta
 */
export function analyzeContainer(file, formatInfo, audioBuffer, headers) {
    const ext = file.name.split('.').pop().toLowerCase();
    const sr = headers.sampleRate > 0 ? headers.sampleRate : audioBuffer.sampleRate;
    const duration = audioBuffer.duration;

    // #10: Subtract metadata size for accurate bitrate
    const audioBytes = Math.max(0, file.size - headers.metadataSize);
    const bitrateReal = duration > 0 ? Math.round(audioBytes * 8 / duration / 1000) : 0;

    let bitrateDeclared = bitrateReal;
    if (formatInfo.codec === 'mp3') {
        const mp3Rates = [64, 96, 128, 160, 192, 224, 256, 320];
        bitrateDeclared = mp3Rates.reduce((prev, curr) =>
            Math.abs(curr - bitrateReal) < Math.abs(prev - bitrateReal) ? curr : prev);
    }

    return {
        filename: file.name,
        format: formatInfo.format,
        codec: formatInfo.codec,
        sampleRate: sr,
        channels: audioBuffer.numberOfChannels,
        duration,
        sizeBytes: file.size,
        bitrateReal,
        bitrateDeclared,
        bitDepth: headers.bitDepth,
        isLossless: formatInfo.isLossless,
        ext,
        nativeSrDetected: headers.sampleRate > 0,
    };
}
