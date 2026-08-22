import { describe, expect, it } from "vitest";

import { contentTypeFor, id3Length, isLosslessCodec, sniffAudio } from "./sniff";

/** Build a buffer from an ordered list of [offset, bytes] placements. */
function buf(size: number, ...parts: [number, string | number[]][]): Uint8Array {
  const b = new Uint8Array(size);
  for (const [offset, data] of parts) {
    const bytes = typeof data === "string" ? [...data].map((c) => c.charCodeAt(0)) : data;
    b.set(bytes, offset);
  }
  return b;
}

const ok = (r: ReturnType<typeof sniffAudio>) => {
  if (!r.ok) throw new Error(`expected accept, got reject: ${r.code} ${r.message}`);
  return r;
};

const rejected = (r: ReturnType<typeof sniffAudio>) => {
  if (r.ok) throw new Error(`expected reject, got ${r.container}`);
  return r;
};

describe("accepted containers", () => {
  it("detects the RIFF family", () => {
    expect(ok(sniffAudio(buf(64, [0, "RIFF"], [8, "WAVE"]))).container).toBe("wav");
    expect(ok(sniffAudio(buf(64, [0, "RF64"], [8, "WAVE"]))).container).toBe("rf64");
    expect(ok(sniffAudio(buf(64, [0, "BW64"], [8, "WAVE"]))).container).toBe("bw64");
  });

  it("detects AIFF and AIFF-C separately", () => {
    expect(ok(sniffAudio(buf(64, [0, "FORM"], [8, "AIFF"]))).container).toBe("aiff");
    expect(ok(sniffAudio(buf(64, [0, "FORM"], [8, "AIFC"]))).container).toBe("aifc");
  });

  it("detects FLAC and CAF", () => {
    expect(ok(sniffAudio(buf(64, [0, "fLaC"]))).container).toBe("flac");
    expect(ok(sniffAudio(buf(64, [0, "caff"]))).container).toBe("caf");
  });

  it("reads the codec out of an Ogg page", () => {
    const vorbis = buf(64, [0, "OggS"], [28, [0x01, 0x76, 0x6f, 0x72, 0x62, 0x69, 0x73]]);
    const opus = buf(64, [0, "OggS"], [28, "OpusHead"]);
    const oggflac = buf(64, [0, "OggS"], [28, [0x7f, 0x46, 0x4c, 0x41, 0x43]]);
    expect(ok(sniffAudio(vorbis)).codecHint).toBe("vorbis");
    expect(ok(sniffAudio(opus)).codecHint).toBe("opus");
    expect(ok(sniffAudio(oggflac)).codecHint).toBe("flac");
  });

  it("accepts the MP4 brands a DAW actually writes", () => {
    for (const brand of ["M4A ", "M4B ", "mp42", "isom", "iso2", "dash", "qt  "]) {
      expect(ok(sniffAudio(buf(64, [4, "ftyp"], [8, brand]))).container).toBe("mp4");
    }
  });

  it("does not claim to know what is inside an m4a", () => {
    // ALAC and AAC share the M4A brand. Only ffprobe can tell them apart, so the
    // sniffer must not guess: guessing here would pick the wrong archive branch.
    expect(ok(sniffAudio(buf(64, [4, "ftyp"], [8, "M4A "]))).codecHint).toBe("unknown");
  });
});

describe("the MPEG sync word", () => {
  it("separates MP3 from raw ADTS AAC on the layer bits", () => {
    // 0xFB has layer bits set (MPEG-1 Layer III). 0xF1 has them clear (ADTS AAC).
    expect(ok(sniffAudio(buf(64, [0, [0xff, 0xfb, 0x90, 0x00]]))).container).toBe("mp3");
    expect(ok(sniffAudio(buf(64, [0, [0xff, 0xf1, 0x50, 0x80]]))).container).toBe("adts");
  });

  it("rejects a reserved MPEG version rather than guessing", () => {
    expect(rejected(sniffAudio(buf(64, [0, [0xff, 0xea, 0x00, 0x00]]))).code).toBe("mpeg_reserved");
  });
});

describe("ID3v2 in front of a payload", () => {
  it("computes the syncsafe tag length including a footer", () => {
    // size 0x0000_0201 syncsafe -> (2 << 7) | 1 = 257, plus the 10 byte header.
    expect(id3Length(buf(32, [0, "ID3"], [3, [0x04, 0x00, 0x00]], [6, [0, 0, 0x02, 0x01]]))).toBe(267);
    // Footer flag (0x10) adds another 10.
    expect(id3Length(buf(32, [0, "ID3"], [3, [0x04, 0x00, 0x10]], [6, [0, 0, 0x02, 0x01]]))).toBe(277);
    expect(id3Length(buf(32, [0, "fLaC"]))).toBe(0);
  });

  it("classifies an ID3-prefixed FLAC as FLAC, not as MP3", () => {
    // A 20 byte tag (size 10 syncsafe) then the real payload. Getting this wrong sends
    // a lossless master down the lossy archive branch.
    const b = buf(128, [0, "ID3"], [3, [0x04, 0x00, 0x00]], [6, [0, 0, 0, 10]], [20, "fLaC"]);
    const r = ok(sniffAudio(b));
    expect(r.container).toBe("flac");
    expect(r.audioStart).toBe(20);
  });

  it("classifies an ID3-prefixed MP3 as MP3", () => {
    const b = buf(128, [0, "ID3"], [3, [0x04, 0x00, 0x00]], [6, [0, 0, 0, 10]], [20, [0xff, 0xfb, 0x90, 0x00]]);
    expect(ok(sniffAudio(b)).container).toBe("mp3");
  });
});

describe("rejections teach the artist what to do", () => {
  const cases: [string, Uint8Array][] = [
    ["flp_project", buf(64, [0, "FLhd"])],
    ["midi", buf(64, [0, "MThd"])],
    ["zip_bundle", buf(64, [0, [0x50, 0x4b, 0x03, 0x04]])],
    ["gzip_project", buf(64, [0, [0x1f, 0x8b, 0x08, 0x00]])],
    ["zlib_project", buf(64, [0, [0x78, 0x9c, 0x00, 0x00]])],
    ["it_module", buf(64, [0, "IMPM"])],
    ["xm_module", buf(64, [0, "Extended Module: "])],
    ["s3m_module", buf(64, [44, "SCRM"])],
    ["wavpack", buf(64, [0, "wvpk"])],
    ["monkeys_audio", buf(64, [0, "MAC "])],
    ["drm_protected", buf(64, [4, "ftyp"], [8, "M4P "])],
    ["speex", buf(64, [0, "OggS"], [28, "Speex   "])],
    ["pdf", buf(64, [0, "%PDF"])],
    [
      "wma",
      buf(64, [0, [0x30, 0x26, 0xb2, 0x75, 0x8e, 0x66, 0xcf, 0x11, 0xa6, 0xd9, 0x00, 0xaa, 0x00, 0x62, 0xce, 0x6c]]),
    ],
    ["video", buf(64, [0, [0x1a, 0x45, 0xdf, 0xa3]])],
  ];

  for (const [code, bytes] of cases) {
    it(`rejects ${code} with a specific message`, () => {
      const r = rejected(sniffAudio(bytes));
      expect(r.code).toBe(code);
      expect(r.message.length).toBeGreaterThan(20);
      // Every rejection has to say what to do next, not just that it failed.
      expect(r.message).toMatch(/Export|Render|Send|cannot be used/);
    });
  }

  it("rejects an unrecognised file without crashing on short input", () => {
    expect(rejected(sniffAudio(new Uint8Array(4))).code).toBe("too_short");
    expect(rejected(sniffAudio(buf(64, [0, "NOPE"]))).code).toBe("unknown");
  });

  it("is bounds safe on a truncated header", () => {
    for (let n = 0; n < 48; n++) {
      expect(() => sniffAudio(new Uint8Array(n))).not.toThrow();
    }
  });
});

describe("helpers", () => {
  it("maps containers to content types", () => {
    expect(contentTypeFor("flac")).toBe("audio/flac");
    expect(contentTypeFor("mp4")).toBe("audio/mp4");
    expect(contentTypeFor("rf64")).toBe("audio/wav");
  });

  it("knows which sources are worth archiving as FLAC", () => {
    for (const c of ["pcm_s16le", "pcm_f32le", "flac", "alac"]) expect(isLosslessCodec(c)).toBe(true);
    for (const c of ["mp3", "aac", "vorbis", "opus"]) expect(isLosslessCodec(c)).toBe(false);
  });
});
