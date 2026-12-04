globalThis.self = globalThis;
if (!globalThis.navigator) globalThis.navigator = { userAgent: 'Mozilla/5.0 (Macintosh) node' };
const { default: FLVDemuxer } = await import('../src/demux/flv-demuxer.js');
const { default: MP4Remuxer } = await import('../src/remux/mp4-remuxer.js');
const { default: Log } = await import('../src/utils/logger.js');
Log.ENABLE_ERROR = false;
Log.ENABLE_INFO = false;
Log.ENABLE_WARN = false;
Log.ENABLE_DEBUG = false;
Log.ENABLE_VERBOSE = false;

function u32(n) {
    return [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
}
function tag(type, ts, body) {
    const size = body.length;
    const header = [
        type,
        (size >> 16) & 255, (size >> 8) & 255, size & 255,
        (ts >> 16) & 255, (ts >> 8) & 255, ts & 255, (ts >> 24) & 255,
        0, 0, 0
    ];
    const prev = 11 + size;
    return Uint8Array.from([...header, ...body, ...u32(prev)]);
}
function amfString(s) {
    const bytes = Array.from(new TextEncoder().encode(s));
    return [2, (bytes.length >> 8) & 255, bytes.length & 255, ...bytes];
}
function amfNumber(n) {
    const buf = new ArrayBuffer(8);
    new DataView(buf).setFloat64(0, n, false);
    return [0, ...new Uint8Array(buf)];
}
function onMeta(rate) {
    const name = amfString('onMetaData');
    const body = [
        3,
        ...amfString('audiosamplerate').slice(1),
        ...amfNumber(rate),
        0, 0, 9
    ];
    return [...name, ...body];
}
function flv(parts) {
    const chunks = [Uint8Array.from([0x46, 0x4c, 0x56, 0x01, 0x04, 0, 0, 0, 0x09, 0, 0, 0, 0])];
    for (const p of parts) chunks.push(p);
    let n = 0;
    for (const c of chunks) n += c.length;
    const out = new Uint8Array(n);
    let o = 0;
    for (const c of chunks) { out.set(c, o); o += c.length; }
    return out.buffer;
}
function audioBody(format, payload) {
    const spec = (format << 4) | 0; // 5.5kHz, 8-bit, mono
    return Uint8Array.from([spec, ...payload]);
}
function fileOf(format, first) {
    const payload = new Uint8Array(160);
    payload[0] = first;
    for (let i = 1; i < 160; i++) payload[i] = (first + i) & 255;
    return flv([
        tag(18, 0, onMeta(8000)),
        tag(8, 0, audioBody(format, payload)),
        tag(8, 20, audioBody(format, payload))
    ]);
}
function aacFile() {
    const spec = (10 << 4) | (3 << 2) | (1 << 1) | 1; // AAC, 44.1k, 16-bit, stereo
    const asc = [0x12, 0x10];
    const raw = new Uint8Array(16);
    raw[0] = 0x21;
    return flv([
        tag(8, 0, Uint8Array.from([spec, 0, ...asc])),
        tag(8, 23, Uint8Array.from([spec, 1, ...raw]))
    ]);
}
function entryName(buf) {
    const u = new Uint8Array(buf);
    const names = ['mp4a', 'alaw', 'ulaw', '.mp3', 'sowt', 'twos'];
    for (const name of names) {
        const b = Array.from(name).map((c) => c.charCodeAt(0));
        for (let i = 0; i + b.length <= u.length; i++) {
            let ok = true;
            for (let j = 0; j < b.length; j++) if (u[i + j] !== b[j]) ok = false;
            if (ok) return name;
        }
    }
    return 'none';
}
function run(name, buffer) {
    const probe = FLVDemuxer.probe(buffer);
    const demux = new FLVDemuxer(probe, {});
    const remux = new MP4Remuxer({});
    const errors = [];
    let meta = null;
    let init = null;
    const samples = [];
    demux.onError = (t, info) => errors.push(String(info));
    demux.onMediaInfo = (mi) => { meta = mi; };
    demux.onTrackMetadata = () => {};
    demux.onDataAvailable = () => {};
    remux.onInitSegment = (type, seg) => { if (type === 'audio') init = seg.data; };
    remux.onMediaSegment = () => {};
    try {
        remux.bindDataSource(demux);
        const passMeta = demux.onTrackMetadata;
        demux.onTrackMetadata = (type, track) => {
            if (type === 'audio') meta = Object.assign({}, meta, track);
            passMeta(type, track);
        };
        const passData = demux.onDataAvailable;
        demux.onDataAvailable = (audio, video) => {
            for (const s of audio.samples) samples.push({ dts: s.dts, unit: s.unit });
            passData(audio, video);
        };
        demux.parseChunks(buffer, 0);
    } catch (e) {
        errors.push(String(e && e.message || e));
    }
    const rate = meta && meta.audioSampleRate != null ? meta.audioSampleRate : '-';
    const ch = meta
        ? (meta.audioChannelCount != null ? meta.audioChannelCount : (meta.channelCount != null ? meta.channelCount : '-'))
        : '-';
    const codec = (meta && (meta.audioCodec || meta.originalCodec || meta.codec)) || '-';
    const entry = init ? entryName(init) : 'none';
    const dts = samples.map((s) => s.dts).join(',');
    const len = samples.length ? samples[0].unit.byteLength : 0;
    const b0 = samples.length ? '0x' + samples[0].unit[0].toString(16) : '-';
    console.log([name, errors[0] || 'ok', 'rate', rate, 'ch', ch, 'codec', codec, 'entry', entry, 'n', samples.length, 'len', len, 'dts', dts || '-', 'b0', b0].join(' '));
}
run('courtyard', fileOf(7, 0xD5));
run('recorder', fileOf(8, 0xFF));
run('talkback', aacFile());
