"use client";

import { useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Button, Card, EmptyState } from "@/components/ui";
import { Icon } from "@/components/icons";

type Video = { id: string; name: string; byteSize: number; src: string; updatedAt: string; usedBy: string[] };

const MAX_MB = 16;

export function VideoLibrary({ videos, onDelete }: { videos: Video[]; onDelete: (id: string) => Promise<void> }) {
  const router = useRouter();
  const input = useRef<HTMLInputElement>(null);
  const [replaceId, setReplaceId] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [progress, setProgress] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [, startTransition] = useTransition();

  const pick = (id: string | null) => {
    setReplaceId(id);
    setError(null);
    input.current?.click();
  };

  const upload = async (file: File | undefined) => {
    if (input.current) input.current.value = "";
    if (!file) return;
    // Checked again on the server; this only saves a 16 MB upload that would be refused.
    if (file.type !== "video/mp4") return setError("Upload an MP4 video.");
    if (file.size > MAX_MB * 1024 * 1024) return setError(`WhatsApp videos must be ${MAX_MB} MB or smaller.`);
    setBusy(replaceId ?? "new");
    setProgress(0);
    try {
      const form = new FormData();
      form.append("file", file);
      if (replaceId) form.append("replaceId", replaceId);
      // XMLHttpRequest, not fetch: fetch cannot report upload progress.
      const { ok, json } = await new Promise<{ ok: boolean; json: { error?: string } }>((resolve, reject) => {
        const xhr = new XMLHttpRequest();
        xhr.open("POST", "/api/whatsapp/media");
        xhr.upload.onprogress = (e) => e.lengthComputable && setProgress(Math.round((e.loaded / e.total) * 100));
        xhr.onload = () => {
          let body = {};
          try {
            body = JSON.parse(xhr.responseText);
          } catch {}
          resolve({ ok: xhr.status >= 200 && xhr.status < 300, json: body });
        };
        xhr.onerror = () => reject(new Error("Upload failed — check the internet connection and try again."));
        xhr.send(form);
      });
      if (!ok) throw new Error(json.error ?? "Upload failed");
      router.refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Upload failed");
    } finally {
      setBusy(null);
    }
  };

  const remove = (v: Video) => {
    if (!confirm(`Delete "${v.name}"?`)) return;
    setError(null);
    startTransition(async () => {
      try {
        await onDelete(v.id);
        router.refresh();
      } catch (e) {
        setError(e instanceof Error ? e.message : "Could not delete");
      }
    });
  };

  return (
    <div className="space-y-3">
      <input
        ref={input}
        type="file"
        accept="video/mp4"
        className="hidden"
        aria-label="Choose an MP4 video"
        onChange={(e) => upload(e.target.files?.[0])}
      />
      <div className="flex items-center gap-3">
        <Button onClick={() => pick(null)} disabled={!!busy} variant="primary">
          <Icon.Plus size={14} /> {busy === "new" ? `Uploading… ${progress}%` : "Upload video"}
        </Button>
        <span className="text-[12px] text-slate-500">MP4, up to {MAX_MB} MB.</span>
      </div>
      {busy && (
        <div className="max-w-md">
          {/* A styled div, not <progress>: Chrome ignores accent colours on it and draws it green. */}
          <div role="progressbar" aria-label="Upload progress" aria-valuemin={0} aria-valuemax={100} aria-valuenow={progress} className="w-full h-2 rounded-full bg-slate-200 overflow-hidden">
            <div className="h-full bg-brand-red transition-[width] duration-200" style={{ width: `${progress}%` }} />
          </div>
          <div className="text-[12px] text-slate-500" aria-live="polite">
            {progress < 100 ? `Uploading… ${progress}%` : "Saving…"}
          </div>
        </div>
      )}
      {error && (
        <div role="alert" className="text-xs text-red-600">
          {error}
        </div>
      )}

      {videos.length === 0 ? (
        <EmptyState
          title="No videos yet"
          sub="Upload the videos to send after a quotation, then pick them on the steps of a sequence."
        />
      ) : (
        <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-3">
          {videos.map((v) => (
            <Card key={v.id}>
              <video src={v.src} controls preload="metadata" className="w-full rounded-lg bg-black aspect-video" />
              <div className="mt-2 text-[13px] font-bold text-ink truncate" title={v.name}>
                {v.name}
              </div>
              <div className="text-[11px] text-slate-500">
                {(v.byteSize / 1024 / 1024).toFixed(1)} MB · updated {new Date(v.updatedAt).toLocaleDateString("en-IN")}
              </div>
              <div className="text-[11px] text-slate-500 mt-1">
                {v.usedBy.length ? `Used by: ${v.usedBy.join(", ")}` : "Not used by any sequence"}
              </div>
              <div className="flex gap-2 mt-2">
                <Button onClick={() => pick(v.id)} disabled={!!busy} variant="secondary" size="sm">
                  {busy === v.id ? `Uploading… ${progress}%` : "Replace"}
                </Button>
                <Button onClick={() => remove(v)} disabled={!!busy || v.usedBy.length > 0} variant="secondary" size="sm">
                  <Icon.Trash size={13} /> Delete
                </Button>
              </div>
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}
