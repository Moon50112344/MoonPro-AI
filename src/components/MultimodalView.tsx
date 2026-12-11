import React, { useEffect, useState } from 'react';
import { ExternalLink, Film, Globe, Image as ImageIcon, Mic, Search, Video, Volume2 } from 'lucide-react';
import type {
  ActiveMediaJobInfo,
  CapabilitySnapshot,
  GeneratedAssetRecord,
  MediaDependencyStatus,
  UploadedFileRecord,
} from '../types/moonpro';
import { apiRequest, ApiError } from '../utils/api';
import { AuthenticatedMediaAsset, InlineMediaJobCard } from './AuthenticatedMediaAsset';

interface MultimodalViewProps {
  snapshot: CapabilitySnapshot | null;
}

interface JobInfo {
  id: string;
  jobType: string;
  status: string;
  progress: number;
  result?: {
    durationSeconds?: number | null;
    width?: number | null;
    height?: number | null;
    codec?: string | null;
    hasAudio?: boolean;
    frames?: Array<{ index: number; fileName: string; relativePath: string }>;
    frameAnalyses?: Array<{ frame: string; description: string }>;
    note?: string;
  } | null;
  errorMessage?: string | null;
}

export const MultimodalView: React.FC<MultimodalViewProps> = ({ snapshot }) => {
  const [files, setFiles] = useState<UploadedFileRecord[]>([]);
  const [selectedImageId, setSelectedImageId] = useState('');
  const [visionQuestion, setVisionQuestion] = useState('Describe this image and transcribe any visible text.');
  const [visionResult, setVisionResult] = useState<string | null>(null);
  const [ocrLoading, setOcrLoading] = useState(false);

  const [selectedVideoId, setSelectedVideoId] = useState('');
  const [videoJob, setVideoJob] = useState<JobInfo | null>(null);

  const [imgGenPrompt, setImgGenPrompt] = useState('');
  const [imgGenJob, setImgGenJob] = useState<ActiveMediaJobInfo | null>(null);
  const [imgGenSubmitting, setImgGenSubmitting] = useState(false);

  const [vidGenPrompt, setVidGenPrompt] = useState('');
  const [vidDurationMode, setVidDurationMode] = useState<'10' | '30' | '60' | 'custom'>('10');
  const [vidCustomDuration, setVidCustomDuration] = useState('15');
  const [vidGenJob, setVidGenJob] = useState<ActiveMediaJobInfo | null>(null);
  const [vidGenSubmitting, setVidGenSubmitting] = useState(false);

  const [webQuery, setWebQuery] = useState('');
  const [webUrl, setWebUrl] = useState('');
  const [searchResults, setSearchResults] = useState<Array<{ title: string; url: string; snippet: string }>>([]);
  const [extractedSource, setExtractedSource] = useState<{
    url: string;
    title: string;
    textContent: string;
    retrievedAt: string;
  } | null>(null);

  const [generatedMedia, setGeneratedMedia] = useState<GeneratedAssetRecord[]>([]);
  const [mediaDepStatus, setMediaDepStatus] = useState<MediaDependencyStatus | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const loadFiles = async () => {
    const [fRes, aRes, mRes] = await Promise.all([
      apiRequest<{ files: UploadedFileRecord[] }>('/api/files'),
      apiRequest<{ assets: GeneratedAssetRecord[] }>('/api/multimodal/assets').catch(() => ({ assets: [] })),
      apiRequest<{ dependencyStatus?: MediaDependencyStatus }>('/api/multimodal/capabilities').catch(() => ({
        dependencyStatus: undefined,
      })),
    ]);
    setFiles(fRes.files);
    setGeneratedMedia(aRes.assets);
    if (mRes.dependencyStatus) {
      setMediaDepStatus(mRes.dependencyStatus);
    }
  };

  useEffect(() => {
    void loadFiles();
  }, []);

  const capOf = (id: string) => snapshot?.capabilities.find((c) => c.id === id);

  const handleUploadMedia = async (list: FileList | null) => {
    if (!list || list.length === 0) return;
    setErrorMsg(null);
    const form = new FormData();
    for (const f of Array.from(list)) form.append('files', f);
    try {
      const res = await apiRequest<{ files: UploadedFileRecord[] }>('/api/files/upload', {
        method: 'POST',
        body: form,
      });
      await loadFiles();
      const first = res.files[0];
      if (first) {
        if (first.mimeType.startsWith('image/')) setSelectedImageId(first.id);
        if (first.mimeType.startsWith('video/')) setSelectedVideoId(first.id);
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Media upload failed.');
    }
  };

  const handleAnalyzeImage = async () => {
    if (!selectedImageId) return;
    setErrorMsg(null);
    setVisionResult(null);
    try {
      const res = await apiRequest<{ result: { analysis: string } }>('/api/multimodal/vision/analyze', {
        method: 'POST',
        body: JSON.stringify({ fileId: selectedImageId, question: visionQuestion }),
      });
      setVisionResult(res.result.analysis);
    } catch (err) {
      setErrorMsg(err instanceof ApiError ? err.message : 'Vision analysis unavailable.');
    }
  };

  const handleExtractOcr = async () => {
    if (!selectedImageId) return;
    setErrorMsg(null);
    setVisionResult(null);
    setOcrLoading(true);
    try {
      const res = await apiRequest<{ result: { text: string; charCount: number; lineCount: number } }>(
        '/api/multimodal/ocr',
        {
          method: 'POST',
          body: JSON.stringify({ fileId: selectedImageId }),
        }
      );
      setVisionResult(res.result.text ? res.result.text : 'No readable printed text detected in this image.');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'OCR extraction failed.');
    } finally {
      setOcrLoading(false);
    }
  };

  const handleAnalyzeVideo = async () => {
    if (!selectedVideoId) return;
    setErrorMsg(null);
    try {
      const res = await apiRequest<{ job: JobInfo }>('/api/multimodal/video/analyze', {
        method: 'POST',
        body: JSON.stringify({ fileId: selectedVideoId, maxFrames: 4 }),
      });
      setVideoJob(res.job);
      const poll = setInterval(async () => {
        const jRes = await apiRequest<{ job: JobInfo }>(`/api/multimodal/jobs/${res.job.id}`);
        setVideoJob(jRes.job);
        if (jRes.job.status === 'completed' || jRes.job.status === 'failed' || jRes.job.status === 'cancelled') {
          clearInterval(poll);
        }
      }, 1000);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Video job failed.');
    }
  };

  const handleGenerateImage = async (e: React.FormEvent) => {
    e.preventDefault();
    const prompt = imgGenPrompt.trim();
    if (!prompt || imgGenSubmitting) return;
    setErrorMsg(null);
    setImgGenSubmitting(true);
    try {
      const res = await apiRequest<{ job: ActiveMediaJobInfo }>('/api/multimodal/image/generate', {
        method: 'POST',
        body: JSON.stringify({ prompt, aiVersion: 'moonpro-1.0.1' }),
      });
      setImgGenJob(res.job);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to start image generation.');
    } finally {
      setImgGenSubmitting(false);
    }
  };

  const handleGenerateVideo = async (e: React.FormEvent) => {
    e.preventDefault();
    const prompt = vidGenPrompt.trim();
    if (!prompt || vidGenSubmitting) return;

    const rawSec = vidDurationMode === 'custom' ? Number(vidCustomDuration) : Number(vidDurationMode);
    if (!Number.isFinite(rawSec) || rawSec <= 0 || rawSec > 3600) {
      setErrorMsg('Video duration must be between 1 and 3600 seconds (60 minutes).');
      return;
    }

    setErrorMsg(null);
    setVidGenSubmitting(true);
    try {
      const res = await apiRequest<{ job: ActiveMediaJobInfo }>('/api/multimodal/video/generate', {
        method: 'POST',
        body: JSON.stringify({
          prompt,
          durationSeconds: Math.round(rawSec),
          aiVersion: 'moonpro-1.0.1',
        }),
      });
      setVidGenJob(res.job);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to start video generation.');
    } finally {
      setVidGenSubmitting(false);
    }
  };

  const handleWebSearch = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setSearchResults([]);
    try {
      const res = await apiRequest<{ results: Array<{ title: string; url: string; snippet: string }> }>(
        '/api/research/search',
        {
          method: 'POST',
          body: JSON.stringify({ query: webQuery }),
        }
      );
      setSearchResults(res.results);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Web search failed.');
    }
  };

  const handleWebFetch = async (targetUrl?: string) => {
    const u = targetUrl || webUrl;
    if (!u.trim()) return;
    setErrorMsg(null);
    try {
      const res = await apiRequest<{
        source: { url: string; title: string; textContent: string; retrievedAt: string };
      }>('/api/research/fetch', {
        method: 'POST',
        body: JSON.stringify({ url: u.trim() }),
      });
      setExtractedSource(res.source);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to extract webpage.');
    }
  };

  const imageFiles = files.filter((f) => /\.(png|jpe?g|webp|gif)$/i.test(f.originalName));
  const videoFiles = files.filter((f) => /\.(mp4|mov|mkv|webm)$/i.test(f.originalName));

  const visionCap = capOf('vision_understanding');
  const ocrCap = capOf('ocr');
  const imgGenCap = capOf('image_generation');
  const vidCap = capOf('video_understanding');
  const vidGenCap = capOf('video_generation');
  const sttCap = capOf('speech_recognition');
  const ttsCap = capOf('speech_synthesis');

  return (
    <div className="flex-1 overflow-y-auto p-6 bg-[var(--mp-bg)] text-[var(--mp-text)]">
      <div className="max-w-6xl mx-auto space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-[var(--mp-border)] pb-4">
          <div>
            <h1 className="font-display text-2xl font-bold text-white">Multimodal, Voice & Web Research</h1>
            <p className="text-xs text-slate-400 mt-1">
              Every service displays its real hardware and local model status. Unavailable services remain disabled instead of simulating output.
            </p>
          </div>
          <label className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-[#3b82f6] hover:bg-[#2563eb] text-white text-xs font-semibold cursor-pointer shrink-0">
            <span>Upload Image / Video / Audio</span>
            <input
              type="file"
              accept="image/*,video/*,audio/*"
              multiple
              className="hidden"
              onChange={(e) => void handleUploadMedia(e.target.files)}
            />
          </label>
        </div>

        {errorMsg && (
          <div role="alert" className="rounded-lg border border-red-500/40 bg-red-500/10 p-3 text-xs text-red-200 mp-alert-enter">
            {errorMsg}
          </div>
        )}

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          {/* Image Understanding */}
          <div className="rounded-xl border border-slate-800 bg-[#111827] p-5 space-y-3 mp-card-hover">
            <div className="flex items-center justify-between">
              <h2 className="font-display text-base font-semibold text-white flex items-center gap-2">
                <ImageIcon className="w-4 h-4 text-[#60a5fa]" />
                <span>Image Understanding (Local VLM)</span>
              </h2>
              <span className="font-mono text-xs text-slate-400">{visionCap?.status || 'checking'}</span>
            </div>
            <p className="text-xs text-slate-400">{visionCap?.reason}</p>

            <select
              value={selectedImageId}
              onChange={(e) => setSelectedImageId(e.target.value)}
              aria-label="Select uploaded image"
              className="w-full px-3 py-2 rounded-lg bg-[#0b1120] border border-slate-700 text-xs text-white"
            >
              <option value="">Select uploaded image...</option>
              {imageFiles.map((f) => (
                <option key={f.id} value={f.id}>{f.originalName}</option>
              ))}
            </select>
            <input
              type="text"
              value={visionQuestion}
              onChange={(e) => setVisionQuestion(e.target.value)}
              aria-label="Vision prompt"
              className="w-full px-3 py-2 rounded-lg bg-[#0b1120] border border-slate-700 text-xs text-white"
            />
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              <button
                type="button"
                disabled={!selectedImageId || ocrLoading || (ocrCap && ocrCap.status !== 'available')}
                onClick={handleExtractOcr}
                className="w-full py-2 px-3 rounded-lg bg-[#3b82f6] hover:bg-[#2563eb] disabled:bg-slate-800 disabled:text-slate-500 text-white text-xs font-semibold mp-interactive-btn"
              >
                {ocrLoading ? 'Extracting Text...' : 'Extract Text (OCR)'}
              </button>
              <button
                type="button"
                disabled={!selectedImageId || visionCap?.status !== 'available'}
                onClick={handleAnalyzeImage}
                className="w-full py-2 px-3 rounded-lg bg-slate-800 hover:bg-slate-700 disabled:bg-slate-800/60 disabled:text-slate-500 text-white text-xs font-semibold"
              >
                {visionCap?.status === 'available' ? 'Analyze Scene (VLM)' : 'Scene Vision Unavailable'}
              </button>
            </div>
            {visionResult !== null && (
              <div className="p-3 rounded-lg bg-[#0b1120] border border-slate-800 text-xs text-slate-200 whitespace-pre-wrap">
                {visionResult}
              </div>
            )}
          </div>

          {/* Video Understanding (Real ffmpeg frame extraction) */}
          <div className="rounded-xl border border-slate-800 bg-[#111827] p-5 space-y-3 mp-card-hover">
            <div className="flex items-center justify-between">
              <h2 className="font-display text-base font-semibold text-white flex items-center gap-2">
                <Film className="w-4 h-4 text-[#60a5fa]" />
                <span>Video Understanding (ffmpeg + VLM)</span>
              </h2>
              <span className="font-mono text-xs text-slate-400">{vidCap?.status || 'checking'}</span>
            </div>
            <p className="text-xs text-slate-400">{vidCap?.reason}</p>

            <select
              value={selectedVideoId}
              onChange={(e) => setSelectedVideoId(e.target.value)}
              aria-label="Select uploaded video"
              className="w-full px-3 py-2 rounded-lg bg-[#0b1120] border border-slate-700 text-xs text-white"
            >
              <option value="">Select uploaded video...</option>
              {videoFiles.map((f) => (
                <option key={f.id} value={f.id}>{f.originalName}</option>
              ))}
            </select>
            <button
              type="button"
              disabled={!selectedVideoId || vidCap?.status === 'service_offline'}
              onClick={handleAnalyzeVideo}
              className="w-full py-2 rounded-lg bg-[#3b82f6] hover:bg-[#2563eb] disabled:bg-slate-800 disabled:text-slate-500 text-white text-xs font-semibold"
            >
              Extract Metadata & Video Frames
            </button>

            {videoJob && (
              <div className="p-3 rounded-lg bg-[#0b1120] border border-slate-800 text-xs space-y-2">
                <div className="flex justify-between font-mono">
                  <span>Job {videoJob.id.slice(0, 8)}</span>
                  <span>{videoJob.status} ({videoJob.progress}%)</span>
                </div>
                {videoJob.errorMessage && <p className="text-red-300">{videoJob.errorMessage}</p>}
                {videoJob.result && (
                  <div className="space-y-2">
                    <p className="text-slate-300">{videoJob.result.note}</p>
                    <p className="font-mono text-slate-400 tabular-nums">
                      {videoJob.result.width || '?'}x{videoJob.result.height || '?'} · {videoJob.result.codec || 'unknown'} · {videoJob.result.durationSeconds ?? '?'}s
                    </p>
                    <div className="grid grid-cols-2 gap-2">
                      {(videoJob.result.frames || []).map((fr) => (
                        <img
                          key={fr.fileName}
                          src={`/api/multimodal/video/frame?path=${encodeURIComponent(fr.relativePath)}`}
                          alt={`Extracted video frame ${fr.index}`}
                          className="rounded border border-slate-800 w-full h-24 object-cover"
                        />
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Image & Video Generation (MoonPro 1.0.1 Real Local Engines) */}
          <div className="rounded-xl border border-slate-800 bg-[#111827] p-5 space-y-4">
            <h2 className="font-display text-base font-semibold text-white flex items-center gap-2">
              <Video className="w-4 h-4 text-[#60a5fa]" />
              <span>Local Image & Video Generation (MoonPro 1.0.1)</span>
            </h2>

            <form onSubmit={handleGenerateImage} className="space-y-2 pb-4 border-b border-slate-800">
              <div className="flex justify-between text-xs">
                <span className="font-medium text-slate-200">Image Generation (MoonPro 1.0.1)</span>
                <span
                  className={`font-mono ${imgGenCap?.status === 'available' ? 'text-emerald-400' : 'text-amber-400'}`}
                >
                  {imgGenCap?.status || 'checking'}
                </span>
              </div>
              <p className="text-xs text-slate-400">{imgGenCap?.reason}</p>
              {mediaDepStatus?.stage === 'failed' && mediaDepStatus.diagnostics && (
                <div
                  role="status"
                  data-testid="media-diagnostics-panel"
                  className="rounded-lg border border-amber-500/35 bg-amber-500/10 p-2.5 text-[11px] text-amber-200 space-y-1"
                >
                  <div className="font-semibold text-amber-100">
                    Media Environment Diagnostics ({mediaDepStatus.diagnostics.osDistro} · {mediaDepStatus.diagnostics.osArch})
                  </div>
                  <div className="font-mono text-[10px] text-amber-200/90 break-words">
                    User: {mediaDepStatus.diagnostics.currentUser} (UID {mediaDepStatus.diagnostics.effectiveUid ?? '?'}) · APT:{' '}
                    {mediaDepStatus.diagnostics.aptAvailable
                      ? mediaDepStatus.diagnostics.hasInstallPrivileges
                        ? 'privileged'
                        : 'no-privilege'
                      : 'unavailable'}{' '}
                    · Missing: {mediaDepStatus.diagnostics.missingDependency.join(', ') || 'none'}
                  </div>
                </div>
              )}
              <div className="flex gap-2">
                <input
                  type="text"
                  value={imgGenPrompt}
                  onChange={(e) => setImgGenPrompt(e.target.value)}
                  disabled={imgGenCap?.status !== 'available' || imgGenSubmitting}
                  placeholder="Describe the image to generate..."
                  aria-label="Image generation prompt"
                  className="flex-1 px-3 py-2 rounded-lg bg-[#0b1120] border border-slate-700 text-xs text-white placeholder-slate-500 disabled:opacity-50"
                />
                <button
                  type="submit"
                  disabled={imgGenCap?.status !== 'available' || !imgGenPrompt.trim() || imgGenSubmitting}
                  className="px-3.5 py-2 rounded-lg bg-[#3b82f6] hover:bg-[#2563eb] disabled:bg-slate-800 disabled:text-slate-500 text-white text-xs font-semibold mp-interactive-btn"
                >
                  {imgGenSubmitting ? 'Starting...' : 'Generate Image'}
                </button>
              </div>
              {imgGenJob && (
                <InlineMediaJobCard
                  initialJob={imgGenJob}
                  onJobFinished={() => void loadFiles()}
                />
              )}
            </form>

            <form onSubmit={handleGenerateVideo} className="space-y-2.5">
              <div className="flex justify-between text-xs">
                <span className="font-medium text-slate-200">Video Generation (MoonPro 1.0.1)</span>
                <span
                  className={`font-mono ${vidGenCap?.status === 'available' ? 'text-emerald-400' : 'text-amber-400'}`}
                >
                  {vidGenCap?.status || 'checking'}
                </span>
              </div>
              <p className="text-xs text-slate-400">{vidGenCap?.reason}</p>

              <div className="flex flex-wrap items-center gap-1.5 text-xs">
                <span className="text-slate-400 mr-1">Duration:</span>
                {(['10', '30', '60'] as const).map((preset) => (
                  <button
                    key={preset}
                    type="button"
                    onClick={() => setVidDurationMode(preset)}
                    className={`px-2.5 py-1 rounded-md border font-mono text-[11px] transition-colors ${
                      vidDurationMode === preset
                        ? 'bg-[#3b82f6] border-[#3b82f6] text-white font-semibold'
                        : 'bg-[#0b1120] border-slate-700 text-slate-300 hover:border-slate-500'
                    }`}
                  >
                    {preset}s
                  </button>
                ))}
                <button
                  type="button"
                  onClick={() => setVidDurationMode('custom')}
                  className={`px-2.5 py-1 rounded-md border text-[11px] transition-colors ${
                    vidDurationMode === 'custom'
                      ? 'bg-[#3b82f6] border-[#3b82f6] text-white font-semibold'
                      : 'bg-[#0b1120] border-slate-700 text-slate-300 hover:border-slate-500'
                  }`}
                >
                  Custom
                </button>
                {vidDurationMode === 'custom' && (
                  <div className="inline-flex items-center gap-1.5">
                    <input
                      type="number"
                      min={1}
                      max={3600}
                      value={vidCustomDuration}
                      onChange={(e) => setVidCustomDuration(e.target.value)}
                      aria-label="Custom video duration seconds"
                      className="w-24 px-2.5 py-1 rounded-md bg-[#0b1120] border border-slate-700 text-xs text-white font-mono tabular-nums"
                    />
                    <span className="text-[11px] text-slate-400">sec (max 3600)</span>
                  </div>
                )}
              </div>

              <div className="flex gap-2">
                <input
                  type="text"
                  value={vidGenPrompt}
                  onChange={(e) => setVidGenPrompt(e.target.value)}
                  disabled={vidGenCap?.status !== 'available' || vidGenSubmitting}
                  placeholder="Describe the video scene to generate..."
                  aria-label="Video generation prompt"
                  className="flex-1 px-3 py-2 rounded-lg bg-[#0b1120] border border-slate-700 text-xs text-white placeholder-slate-500 disabled:opacity-50"
                />
                <button
                  type="submit"
                  disabled={vidGenCap?.status !== 'available' || !vidGenPrompt.trim() || vidGenSubmitting}
                  className="px-3.5 py-2 rounded-lg bg-[#3b82f6] hover:bg-[#2563eb] disabled:bg-slate-800 disabled:text-slate-500 text-white text-xs font-semibold mp-interactive-btn"
                >
                  {vidGenSubmitting ? 'Starting...' : 'Generate Video'}
                </button>
              </div>
              {vidGenJob && (
                <InlineMediaJobCard
                  initialJob={vidGenJob}
                  onJobFinished={() => void loadFiles()}
                />
              )}
            </form>
          </div>

          {/* Local Voice Subsystem */}
          <div className="rounded-xl border border-slate-800 bg-[#111827] p-5 space-y-4">
            <h2 className="font-display text-base font-semibold text-white flex items-center gap-2">
              <Mic className="w-4 h-4 text-[#60a5fa]" />
              <span>Voice Subsystem (Whisper & Piper)</span>
            </h2>
            <div className="space-y-3 text-xs">
              <div className="p-3 rounded-lg bg-[#0b1120] border border-slate-800">
                <div className="flex justify-between font-medium text-slate-200">
                  <span className="flex items-center gap-1.5"><Mic className="w-3.5 h-3.5" /> Speech-to-Text (Whisper)</span>
                  <span className="font-mono text-slate-400">{sttCap?.status || 'model_not_installed'}</span>
                </div>
                <p className="mt-1 text-slate-400">{sttCap?.reason}</p>
              </div>
              <div className="p-3 rounded-lg bg-[#0b1120] border border-slate-800">
                <div className="flex justify-between font-medium text-slate-200">
                  <span className="flex items-center gap-1.5"><Volume2 className="w-3.5 h-3.5" /> Text-to-Speech (Piper)</span>
                  <span className="font-mono text-slate-400">{ttsCap?.status || 'model_not_installed'}</span>
                </div>
                <p className="mt-1 text-slate-400">{ttsCap?.reason}</p>
              </div>
            </div>
          </div>
        </div>

        {/* Web Research Subsystem */}
        <div className="rounded-xl border border-slate-800 bg-[#111827] p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="font-display text-base font-semibold text-white flex items-center gap-2">
              <Globe className="w-4 h-4 text-[#60a5fa]" />
              <span>Web Research & Public Citation Extractor</span>
            </h2>
            <span className="text-xs text-slate-400">SSRF-Protected · No Private/Localhost Fetches</span>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <form onSubmit={handleWebSearch} className="flex gap-2">
              <input
                type="search"
                value={webQuery}
                onChange={(e) => setWebQuery(e.target.value)}
                placeholder="Search public web..."
                aria-label="Web search query"
                className="flex-1 px-3 py-2 rounded-lg bg-[#0b1120] border border-slate-700 text-xs text-white"
              />
              <button
                type="submit"
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-[#3b82f6] hover:bg-[#2563eb] text-white text-xs font-semibold"
              >
                <Search className="w-3.5 h-3.5" />
                <span>Search</span>
              </button>
            </form>

            <div className="flex gap-2">
              <input
                type="url"
                value={webUrl}
                onChange={(e) => setWebUrl(e.target.value)}
                placeholder="https://example.org/article"
                aria-label="Public webpage URL"
                className="flex-1 px-3 py-2 rounded-lg bg-[#0b1120] border border-slate-700 text-xs text-white"
              />
              <button
                type="button"
                onClick={() => handleWebFetch()}
                className="px-3.5 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-white text-xs font-medium"
              >
                Extract Text
              </button>
            </div>
          </div>

          {searchResults.length > 0 && (
            <div className="space-y-2">
              {searchResults.map((r, i) => (
                <div key={i} className="p-3 rounded-lg bg-[#0b1120] border border-slate-800 text-xs flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <a href={r.url} target="_blank" rel="noopener noreferrer" className="font-semibold text-[#60a5fa] hover:underline inline-flex items-center gap-1">
                      <span>{r.title}</span>
                      <ExternalLink className="w-3 h-3" />
                    </a>
                    <p className="mt-1 text-slate-400">{r.snippet}</p>
                  </div>
                  <button
                    type="button"
                    onClick={() => handleWebFetch(r.url)}
                    className="px-2.5 py-1 rounded bg-slate-800 hover:bg-slate-700 text-slate-200 shrink-0"
                  >
                    Read
                  </button>
                </div>
              ))}
            </div>
          )}

          {extractedSource && (
            <div className="p-4 rounded-lg bg-[#0b1120] border border-slate-800 text-xs space-y-2">
              <div className="flex items-center justify-between">
                <span className="font-semibold text-white">{extractedSource.title}</span>
                <span className="font-mono text-slate-400">Retrieved {new Date(extractedSource.retrievedAt).toLocaleTimeString()}</span>
              </div>
              <a href={extractedSource.url} target="_blank" rel="noopener noreferrer" className="text-[#60a5fa] underline break-all">
                {extractedSource.url}
              </a>
              <p className="text-slate-300 whitespace-pre-wrap max-h-56 overflow-y-auto leading-relaxed">
                {extractedSource.textContent}
              </p>
            </div>
          )}
        </div>

        {/* Generated Media Gallery / History */}
        <div className="rounded-xl border border-slate-800 bg-[#111827] p-5 space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="font-display text-base font-semibold text-white">Generated Media History</h2>
            <span className="text-xs font-mono text-slate-400">{generatedMedia.length} item(s)</span>
          </div>
          {generatedMedia.length === 0 ? (
            <p className="text-xs text-slate-400">
              No local generated images, videos, or audio clips yet. Outputs generated when local engines are active appear here.
            </p>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4 text-xs">
              {generatedMedia.map((item) => (
                <AuthenticatedMediaAsset key={item.id} asset={item} />
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
