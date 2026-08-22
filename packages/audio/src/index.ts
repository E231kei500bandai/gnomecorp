/**
 * The audio pipeline as pure Node functions: no Prisma, no Next, no database. The
 * radio worker calls renderAsset() with file paths and does all the I/O itself.
 */

export {
  type AudioFailure,
  type AudioResult,
  type DeterministicCode,
  type RunOptions,
  type RunResult,
  type TransientCode,
  ANALYSIS_SPEED,
  ENCODE_SPEED,
  MAX_AUDIO_QUEUE,
  PEAKS_SPEED,
  PROBE_TIMEOUT_MS,
  audioSlotDepth,
  deterministic,
  failureFor,
  ffmpegPath,
  ffmpegVersion,
  ffprobePath,
  isFailure,
  runFfmpeg,
  runFfprobe,
  runProcess,
  tail,
  timeoutFor,
  transient,
  withAudioSlot,
} from "./ffmpeg";

export {
  type CodecHint,
  type Container,
  type SniffAccept,
  type SniffReject,
  type SniffResult,
  SNIFF_BYTES,
  contentTypeFor,
  id3Length,
  isLosslessCodec,
  sniffAudio,
} from "./sniff";

export {
  type ProbeResult,
  MAX_MUSIC_MS,
  MAX_OTHER_MS,
  checkDuration,
  durationCapMs,
  probe,
} from "./probe";

export {
  type AnalyseOptions,
  type AnalyseResult,
  type LoudnessTarget,
  type MeasuredLoudness,
  type SilenceSpan,
  DEFAULT_TARGET,
  analyse,
  cuesFrom,
  measureLoudness,
  parseLoudnormJson,
  parseSilences,
  toMeasured,
} from "./analyse";

export {
  type AirOptions,
  type AirRendition,
  type ClampedMeasured,
  type GainPlan,
  type MasterArchive,
  type RenderOptions,
  type RenderedAsset,
  AIR_AAC_BITRATE,
  AIR_AAC_RATE,
  AIR_OPUS_BITRATE,
  AIR_OPUS_RATE,
  MAX_PLAYOUT_BOOST_DB,
  PIPELINE_VERSION,
  archiveMaster,
  clampMeasured,
  planGain,
  renderAir,
  renderAsset,
  sha256File,
} from "./encode";

export {
  type PeaksOptions,
  type PeaksResult,
  PEAKS_BUCKET,
  PEAKS_RATE,
  audibleRange,
  renderPeaks,
} from "./peaks";
