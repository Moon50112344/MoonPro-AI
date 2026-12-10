import React, { useEffect, useState } from 'react';
import { AlertTriangle, Check, Download, Film, Image as ImageIcon, Loader2, Maximize2, X } from 'lucide-react';
import type { ActiveMediaJobInfo, GeneratedAssetRecord } from '../types/moonpro';
import { apiRequest, downloadAuthenticatedFile, fetchAuthenticatedBlobUrl } from '../utils/api';

interface AuthenticatedMediaAssetProps {
  asset: GeneratedAssetRecord;
}

export function isMediaAssetRecord(asset: GeneratedAssetRecord): boolean {
  if (asset.assetType === 'image' || asset.assetType === 'video' || asset.assetType === 'audio') {
    return true;
  }
  return /\.(png|jpe?g|webp|gif|mp4|webm|mov|mp3|wav|ogg)$/i.test(asset.fileName);
}

export const AuthenticatedMediaAsset: React.FC<AuthenticatedMediaAssetProps> = ({ asset }) => {
  const [blobUrl, setBlobUrl] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [downloading, setDownloading] = useState(false);
  const [lightboxOpen, setLightboxOpen] = useState(false);

  const isVideo =
    asset.assetType === 'video' ||
    asset.mimeType?.startsWith('video/') ||
    /\.(mp4|webm|mov)$/i.test(asset.fileName);
  const isAudio =
    asset.assetType === 'audio' ||
    asset.mimeType?.startsWith('audio/') ||
    /\.(mp3|wav|ogg)$/i.test(asset.fileName);

  useEffect(() => {
    const controller = new AbortController();
    let activeObjectUrl: string | null = null;
    setLoadError(null);

    const url = asset.previewUrl || asset.downloadUrl;
    void fetchAuthenticatedBlobUrl(url, controller.signal)
      .then((objUrl) => {
        activeObjectUrl = objUrl;
        setBlobUrl(objUrl);
      })
      .catch((err) => {
        if (err instanceof DOMException && err.name === 'AbortError') return;
        setLoadError(err instanceof Error ? err.message : 'Unable to load generated media.');
      });

    return () => {
      controller.abort();
      if (activeObjectUrl) {
        URL.revokeObjectURL(activeObjectUrl);
      }
    };
  }, [asset.id, asset.previewUrl, asset.downloadUrl]);

  const handleDownload = async () => {
    setDownloading(true);
    try {
      await downloadAuthenticatedFile(asset.downloadUrl, asset.fileName);
    } finally {
      setDownloading(false);
    }
  };

  const durationSeconds =
    typeof asset.metadata?.durationSeconds === 'number'
      ? Math.round(asset.metadata.durationSeconds)
      : undefined;

  return (
    <>
      <div
        data-testid={`media-asset-card-${asset.id}`}
        className="rounded-xl border border-slate-700/80 bg-[#0b1120] overflow-hidden"
      >
        <div className="px-3 py-2 border-b border-slate-800/80 flex items-center justify-between gap-2 text-xs">
          <div className="flex items-center gap-2 min-w-0">
            {isVideo ? (
              <Film className="w-3.5 h-3.5 text-[#60a5fa] shrink-0" aria-hidden="true" />
            ) : (
              <ImageIcon className="w-3.5 h-3.5 text-[#60a5fa] shrink-0" aria-hidden="true" />
            )}
            <span className="font-medium text-slate-200 truncate">{asset.fileName}</span>
            {durationSeconds !== undefined && (
              <span className="px-1.5 py-0.5 rounded bg-slate-800 text-[10px] font-mono text-slate-300 shrink-0 tabular-nums">
                {durationSeconds}s
              </span>
            )}
            <span className="text-[10px] font-mono text-slate-400 shrink-0 tabular-nums">
              {Math.max(1, Math.round(asset.sizeBytes / 1024))} KB
            </span>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            {!isVideo && !isAudio && blobUrl && (
              <button
                type="button"
                onClick={() => setLightboxOpen(true)}
                aria-label={`Expand ${asset.fileName}`}
                className="p-1.5 rounded-md bg-slate-800/80 hover:bg-slate-700 text-slate-300 hover:text-white transition-colors"
              >
                <Maximize2 className="w-3.5 h-3.5" />
              </button>
            )}
            <button
              type="button"
              onClick={() => void handleDownload()}
              disabled={downloading}
              aria-label={`Download ${asset.fileName}`}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-[#3b82f6] hover:bg-[#2563eb] disabled:opacity-50 text-white text-[11px] font-semibold transition-colors"
            >
              <Download className="w-3 h-3" />
              <span>{downloading ? 'Saving...' : 'Download'}</span>
            </button>
          </div>
        </div>

        <div className="p-2.5 flex items-center justify-center bg-[#070b14]">
          {loadError ? (
            <div className="py-6 px-4 text-xs text-amber-300 flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0" />
              <span>{loadError}</span>
            </div>
          ) : !blobUrl ? (
            <div className="py-8 flex items-center gap-2 text-xs text-slate-400">
              <Loader2 className="w-4 h-4 animate-spin text-[#60a5fa]" />
              <span>Loading preview...</span>
            </div>
          ) : isVideo ? (
            <video
              src={blobUrl}
              controls
              playsInline
              preload="metadata"
              data-testid={`generated-video-player-${asset.id}`}
              className="w-full max-h-[360px] rounded-lg bg-black"
            />
          ) : isAudio ? (
            <audio src={blobUrl} controls className="w-full" />
          ) : (
            <img
              src={blobUrl}
              alt={String(asset.metadata?.prompt || asset.fileName)}
              data-testid={`generated-image-preview-${asset.id}`}
              className="max-w-full max-h-[380px] rounded-lg object-contain cursor-zoom-in"
              onClick={() => setLightboxOpen(true)}
            />
          )}
        </div>
      </div>

      {lightboxOpen && blobUrl && !isVideo && !isAudio && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={`Preview ${asset.fileName}`}
          className="fixed inset-0 z-50 bg-black/85 backdrop-blur-sm flex items-center justify-center p-4"
          onClick={() => setLightboxOpen(false)}
        >
          <div
            className="relative max-w-4xl max-h-[90vh] flex flex-col items-center gap-3"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="w-full flex items-center justify-between text-xs text-slate-200">
              <span className="font-medium truncate">{asset.fileName}</span>
              <button
                type="button"
                onClick={() => setLightboxOpen(false)}
                aria-label="Close image preview"
                className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-white"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <img
              src={blobUrl}
              alt={String(asset.metadata?.prompt || asset.fileName)}
              className="max-w-full max-h-[80vh] rounded-xl border border-slate-700 object-contain"
            />
          </div>
        </div>
      )}
    </>
  );
};

interface InlineMediaJobCardProps {
  initialJob: ActiveMediaJobInfo;
  onJobFinished?: (job: ActiveMediaJobInfo) => void;
}

export const InlineMediaJobCard: React.FC<InlineMediaJobCardProps> = ({ initialJob, onJobFinished }) => {
  const [job, setJob] = useState<ActiveMediaJobInfo>(initialJob);
  const [cancelling, setCancelling] = useState(false);

  useEffect(() => {
    setJob(initialJob);
  }, [initialJob.id]);

  useEffect(() => {
    if (job.status === 'completed' || job.status === 'failed' || job.status === 'cancelled') {
      return;
    }

    let stopped = false;
    const poll = async () => {
      try {
        const res = await apiRequest<{ job: ActiveMediaJobInfo }>(`/api/multimodal/jobs/${job.id}`);
        if (stopped) return;
        setJob((prev) => ({ ...prev, ...res.job }));
        if (
          res.job.status === 'completed' ||
          res.job.status === 'failed' ||
          res.job.status === 'cancelled'
        ) {
          onJobFinished?.(res.job);
        }
      } catch {
        // retry on next tick
      }
    };

    void poll();
    const timer = setInterval(() => {
      void poll();
    }, 1500);

    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, [job.id, job.status]);

  const handleCancel = async () => {
    setCancelling(true);
    try {
      await apiRequest(`/api/multimodal/jobs/${job.id}/cancel`, { method: 'POST' });
      const res = await apiRequest<{ job: ActiveMediaJobInfo }>(`/api/multimodal/jobs/${job.id}`);
      setJob((prev) => ({ ...prev, ...res.job }));
    } catch {
      // ignore if job finished right before cancel
    } finally {
      setCancelling(false);
    }
  };

  const asset = job.result?.asset || job.result?.assets?.[0];
  const isRunning = job.status === 'queued' || job.status === 'running';

  return (
    <div
      data-testid={`media-job-card-${job.id}`}
      className="mt-3 rounded-xl border border-slate-700/80 bg-[#0b1120] p-3.5 space-y-2.5 text-xs"
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          {isRunning ? (
            <Loader2 className="w-4 h-4 text-[#60a5fa] animate-spin shrink-0" aria-hidden="true" />
          ) : job.status === 'completed' ? (
            <Check className="w-4 h-4 text-emerald-400 shrink-0" aria-hidden="true" />
          ) : (
            <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0" aria-hidden="true" />
          )}
          <span className="font-semibold text-white truncate">
            {job.jobType === 'video_generation' ? 'MoonPro 1.0.1 Video Generation' : 'MoonPro 1.0.1 Image Generation'}
          </span>
          {job.durationSeconds && (
            <span className="px-1.5 py-0.5 rounded bg-slate-800 text-[10px] font-mono text-slate-300 tabular-nums shrink-0">
              {job.durationSeconds}s
            </span>
          )}
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <span className="font-mono text-[11px] text-slate-300 tabular-nums">
            {job.status} · {job.progress}%
          </span>
          {isRunning && (
            <button
              type="button"
              onClick={() => void handleCancel()}
              disabled={cancelling}
              className="px-2.5 py-1 rounded-md bg-red-600/85 hover:bg-red-500 disabled:opacity-50 text-white text-[11px] font-semibold"
            >
              {cancelling ? 'Cancelling...' : 'Cancel'}
            </button>
          )}
        </div>
      </div>

      {isRunning && (
        <div className="h-1.5 w-full rounded-full bg-slate-800 overflow-hidden">
          <div
            className="h-full rounded-full mp-progress-fill mp-progress-active"
            style={{ width: `${Math.max(6, Math.min(100, job.progress || 5))}%` }}
          />
        </div>
      )}

      {job.status === 'failed' && job.errorMessage && (
        <div className="text-red-300 bg-red-500/10 border border-red-500/30 rounded-lg px-3 py-2">
          {job.errorMessage}
        </div>
      )}

      {job.status === 'cancelled' && (
        <div className="text-amber-300 bg-amber-500/10 border border-amber-500/30 rounded-lg px-3 py-2">
          {job.jobType === 'video_generation' ? 'Video' : 'Image'} generation was cancelled.
        </div>
      )}

      {job.status === 'completed' && asset && <AuthenticatedMediaAsset asset={asset} />}
    </div>
  );
};
