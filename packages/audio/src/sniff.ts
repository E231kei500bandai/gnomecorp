/**
 * Container detection from magic bytes.
 *
 * The client-declared MIME type and the file extension are both ignored. A community
 * artist uploads whatever their DAW exported, often with a wrong or missing
 * extension, and an ".mp3" that is really an AAC stream or an FL Studio project is
 * routine rather than adversarial. This is the same house rule as the ad platform's
 * image sniffing in apps/pay/src/lib/ads/creative.ts: structural, bounds-checked,
 * dependency-free, and it fails closed on anything it does not recognise.
 *
 * Detection answers one question only: is this a container we accept. What codec is
 * actually inside is ffprobe's job, and its answer is the authoritative one. An .m4a
 * brand says nothing about ALAC versus AAC, so nothing here pretends otherwise.
 *
 * Rejections carry a specific message. Telling a composer "unsupported format" when
 * they sent a project file teaches them nothing, and project files are the single
 * most common bad upload.
 */

export type Container =
  | "wav"
  | "rf64"
  | "bw64"
  | "aiff"
  | "aifc"
  | "flac"
  | "ogg"
  | "mp4"
  | "caf"
  | "mp3"
  | "adts";

export type CodecHint = "pcm" | "flac" | "vorbis" | "opus" | "mp3" | "aac" | "alac" | "unknown";

export interface SniffAccept {
  ok: true;
  container: Container;
  /** Best structural guess. ffprobe overrides it. */
  codecHint: CodecHint;
  /** Byte offset where the audio payload begins, past any ID3v2 tag. */
  audioStart: number;
}

export interface SniffReject {
  ok: false;
  /** Machine-readable, so the review queue can report which category rejects most. */
  code: string;
  /** Shown to the artist verbatim, at the point of failure. */
  message: string;
}

export type SniffResult = SniffAccept | SniffReject;

/** Bytes needed for a confident answer. The uploader sniffs the first chunk only. */
export const SNIFF_BYTES = 64 * 1024;

const enc = new TextEncoder();

function ascii(b: Uint8Array, offset: number, text: string): boolean {
  const want = enc.encode(text);
  if (offset + want.length > b.length) return false;
  for (let i = 0; i < want.length; i++) {
    if (b[offset + i] !== want[i]) return false;
  }
  return true;
}

function bytesAt(b: Uint8Array, offset: number, want: readonly number[]): boolean {
  if (offset + want.length > b.length) return false;
  for (let i = 0; i < want.length; i++) {
    if (b[offset + i] !== want[i]) return false;
  }
  return true;
}

/**
 * Length of a leading ID3v2 tag, or 0 when there is none.
 *
 * An ID3v2 tag can sit in front of an MP3, a FLAC, or even a WAV. Classifying on the
 * tag rather than the payload turns an ID3-prefixed FLAC into an "MP3", which then
 * gets the wrong master-retention branch. The length is syncsafe: seven bits per
 * byte, high bit always clear.
 */
export function id3Length(b: Uint8Array): number {
  if (!ascii(b, 0, "ID3")) return 0;
  if (b.length < 10) return 0;
  const size =
    ((b[6] & 0x7f) << 21) | ((b[7] & 0x7f) << 14) | ((b[8] & 0x7f) << 7) | (b[9] & 0x7f);
  const footer = (b[5] & 0x10) !== 0 ? 10 : 0;
  return 10 + size + footer;
}

/** Codec inside an Ogg container, read from the first page's payload at offset 28. */
function oggCodec(b: Uint8Array, base: number): CodecHint | "speex" | null {
  const at = base + 28;
  if (bytesAt(b, at, [0x01, 0x76, 0x6f, 0x72, 0x62, 0x69, 0x73])) return "vorbis";
  if (ascii(b, at, "OpusHead")) return "opus";
  if (bytesAt(b, at, [0x7f, 0x46, 0x4c, 0x41, 0x43])) return "flac";
  if (ascii(b, at, "Speex   ")) return "speex";
  return null;
}

const MP4_AUDIO_BRANDS = ["M4A ", "M4B ", "mp42", "mp41", "isom", "iso2", "dash", "qt  "] as const;

interface RejectRule {
  code: string;
  message: string;
  test: (b: Uint8Array) => boolean;
}

/**
 * Known-bad uploads, each with the fix. Checked before acceptance, because a couple
 * of these (notably the zlib-compressed project formats) could otherwise fall through
 * to a generic failure much later in the pipeline.
 */
const REJECTS: RejectRule[] = [
  {
    code: "flp_project",
    message: "That is an FL Studio project file. Export the track to WAV or MP3 first.",
    test: (b) => ascii(b, 0, "FLhd"),
  },
  {
    code: "midi",
    message: "That is a MIDI file. It carries notes, not audio. Render it to WAV or MP3 first.",
    test: (b) => ascii(b, 0, "MThd"),
  },
  {
    code: "zip_bundle",
    message: "That is a zip or a Logic bundle. Send the exported audio file, not the project.",
    test: (b) => bytesAt(b, 0, [0x50, 0x4b, 0x03, 0x04]) || bytesAt(b, 0, [0x50, 0x4b, 0x05, 0x06]),
  },
  {
    code: "gzip_project",
    message: "That looks like an Ableton project. Export the track to WAV or MP3 first.",
    test: (b) => bytesAt(b, 0, [0x1f, 0x8b]),
  },
  {
    code: "zlib_project",
    message: "That is an LMMS project file. Export the track to WAV or MP3 first.",
    // zlib streams start 0x78 with a valid check: (CMF<<8 | FLG) must be a multiple of 31.
    test: (b) => b.length >= 2 && b[0] === 0x78 && ((b[0] << 8) | b[1]) % 31 === 0,
  },
  {
    code: "it_module",
    message: "That is an Impulse Tracker module. Render it to WAV or MP3 first.",
    test: (b) => ascii(b, 0, "IMPM"),
  },
  {
    code: "xm_module",
    message: "That is a tracker module. Render it to WAV or MP3 first.",
    test: (b) => ascii(b, 0, "Extended Module: "),
  },
  {
    code: "s3m_module",
    message: "That is a Scream Tracker module. Render it to WAV or MP3 first.",
    test: (b) => ascii(b, 44, "SCRM"),
  },
  {
    code: "wavpack",
    message: "WavPack is not supported. Export as WAV or FLAC.",
    test: (b) => ascii(b, 0, "wvpk"),
  },
  {
    code: "monkeys_audio",
    message: "Monkey's Audio is not supported. Export as WAV or FLAC.",
    test: (b) => ascii(b, 0, "MAC ") || ascii(b, 0, "MACF"),
  },
  {
    code: "wma",
    message: "WMA is not supported. Export as WAV, MP3, or FLAC.",
    test: (b) =>
      bytesAt(b, 0, [0x30, 0x26, 0xb2, 0x75, 0x8e, 0x66, 0xcf, 0x11, 0xa6, 0xd9, 0x00, 0xaa, 0x00, 0x62, 0xce, 0x6c]),
  },
  {
    code: "drm_protected",
    message: "That file is DRM protected and cannot be used.",
    test: (b) => ascii(b, 4, "ftyp") && ascii(b, 8, "M4P "),
  },
  {
    code: "speex",
    message: "Speex is a voice codec. Export the music as WAV, MP3, or FLAC.",
    test: (b) => ascii(b, 0, "OggS") && oggCodec(b, 0) === "speex",
  },
  {
    code: "video",
    message: "That is a video file. Export the audio on its own as WAV, MP3, or FLAC.",
    test: (b) => bytesAt(b, 0, [0x1a, 0x45, 0xdf, 0xa3]) || (ascii(b, 4, "ftyp") && ascii(b, 8, "avc1")),
  },
  {
    code: "pdf",
    message: "That is a PDF. Send the exported audio file.",
    test: (b) => ascii(b, 0, "%PDF"),
  },
];

/**
 * Classify an upload. `b` should be at least the first few kilobytes; SNIFF_BYTES is
 * the amount the uploader actually buffers before deciding.
 */
export function sniffAudio(b: Uint8Array): SniffResult {
  if (b.length < 12) {
    return { ok: false, code: "too_short", message: "That file is too small to be audio." };
  }

  for (const rule of REJECTS) {
    if (rule.test(b)) return { ok: false, code: rule.code, message: rule.message };
  }

  // An ID3v2 tag can front several containers. Everything below classifies on the
  // payload, so a tagged FLAC is a FLAC.
  const skip = id3Length(b);
  const base = skip > 0 && skip < b.length ? skip : 0;

  const accept = (container: Container, codecHint: CodecHint): SniffAccept => ({
    ok: true,
    container,
    codecHint,
    audioStart: base,
  });

  if (ascii(b, base, "RIFF") && ascii(b, base + 8, "WAVE")) return accept("wav", "pcm");
  if (ascii(b, base, "RF64") && ascii(b, base + 8, "WAVE")) return accept("rf64", "pcm");
  if (ascii(b, base, "BW64") && ascii(b, base + 8, "WAVE")) return accept("bw64", "pcm");
  if (ascii(b, base, "FORM") && ascii(b, base + 8, "AIFF")) return accept("aiff", "pcm");
  if (ascii(b, base, "FORM") && ascii(b, base + 8, "AIFC")) return accept("aifc", "pcm");
  if (ascii(b, base, "fLaC")) return accept("flac", "flac");
  if (ascii(b, base, "caff")) return accept("caf", "unknown");

  if (ascii(b, base, "OggS")) {
    const codec = oggCodec(b, base);
    if (codec === "speex" || codec === null) {
      return { ok: false, code: "ogg_unknown", message: "That Ogg file does not carry a supported audio codec." };
    }
    return accept("ogg", codec);
  }

  if (ascii(b, base + 4, "ftyp")) {
    const brand = String.fromCharCode(b[base + 8], b[base + 9], b[base + 10], b[base + 11]);
    if ((MP4_AUDIO_BRANDS as readonly string[]).includes(brand)) return accept("mp4", "unknown");
    return {
      ok: false,
      code: "mp4_brand",
      message: "That MP4 is not an audio file we can read. Export as WAV, MP3, or FLAC.",
    };
  }

  // MPEG sync word. The layer bits are what separate an MPEG audio layer from a raw
  // ADTS AAC stream, and both share the sync word, so classifying on the sync word
  // alone silently mislabels every renamed AAC file.
  if (b.length > base + 1 && b[base] === 0xff && (b[base + 1] & 0xe0) === 0xe0) {
    const layerBits = b[base + 1] & 0x06;
    const versionBits = (b[base + 1] & 0x18) >> 3;
    if (versionBits === 1) {
      return { ok: false, code: "mpeg_reserved", message: "That file's audio header is malformed." };
    }
    return layerBits === 0 ? accept("adts", "aac") : accept("mp3", "mp3");
  }

  return {
    ok: false,
    code: "unknown",
    message: "That is not an audio file we recognise. Export as WAV, FLAC, MP3, or M4A.",
  };
}

/** Content type for a container, used when storing the original master verbatim. */
export function contentTypeFor(container: Container): string {
  switch (container) {
    case "wav":
    case "rf64":
    case "bw64":
      return "audio/wav";
    case "aiff":
    case "aifc":
      return "audio/aiff";
    case "flac":
      return "audio/flac";
    case "ogg":
      return "audio/ogg";
    case "mp4":
      return "audio/mp4";
    case "caf":
      return "audio/x-caf";
    case "mp3":
      return "audio/mpeg";
    case "adts":
      return "audio/aac";
  }
}

/**
 * True when the source is lossless and therefore worth re-encoding to FLAC for the
 * archive. A lossy source is kept verbatim: FLAC of a 320 kbps MP3 is larger than the
 * MP3 and recovers nothing that was already thrown away.
 */
export function isLosslessCodec(codec: string): boolean {
  return codec.startsWith("pcm_") || codec === "flac" || codec === "alac";
}
