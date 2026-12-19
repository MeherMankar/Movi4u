import { lazy, Suspense, useEffect, useRef, useState, type ChangeEvent } from "react";
import { FolderOpen, X } from "lucide-react";
import moviWasmUrl from "movi-player/movi.wasm?url";

const MoviPlayer = lazy(() => import("movi-player/react/slim").then((module) => ({ default: module.MoviPlayer })));

const VIDEO_FILE_TYPES = ".3g2,.3gp,.asf,.avi,.f4v,.flv,.m2ts,.m4v,.mkv,.mov,.mp4,.mpeg,.mpg,.mts,.ogv,.ts,.vob,.webm,.wmv,video/*";

function mediaMimeType(file: File): string {
  if (file.type.startsWith("video/")) return file.type;
  const extension = file.name.split(".").pop()?.toLowerCase() || "";
  return ({
    avi: "video/x-msvideo",
    m4v: "video/mp4",
    mkv: "video/x-matroska",
    mov: "video/quicktime",
    mp4: "video/mp4",
    mpeg: "video/mpeg",
    mpg: "video/mpeg",
    ogv: "video/ogg",
    ts: "video/mp2t",
    webm: "video/webm",
  } as Record<string, string>)[extension] || "application/octet-stream";
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "";
  const units = ["B", "KB", "MB", "GB"];
  let value = bytes;
  let idx = 0;
  while (value >= 1024 && idx < units.length - 1) {
    value /= 1024;
    idx += 1;
  }
  return `${value.toFixed(idx >= 2 ? 1 : 0)} ${units[idx]}`;
}

export default function LocalVideoPlayer() {
  const [file, setFile] = useState<File | null>(null);
  const [source, setSource] = useState("");
  const [playbackError, setPlaybackError] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);
  const dialogRef = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    if (!source) return;
    return () => URL.revokeObjectURL(source);
  }, [source]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (file && source && dialog && !dialog.open) dialog.showModal();
  }, [file, source]);

  function selectFile(event: ChangeEvent<HTMLInputElement>) {
    const selected = event.currentTarget.files?.[0] ?? null;
    event.currentTarget.value = "";
    if (selected) {
      setPlaybackError("");
      setFile(selected);
      setSource(URL.createObjectURL(selected));
    }
  }

  function closePlayer() {
    if (dialogRef.current?.open) dialogRef.current.close();
    else {
      setFile(null);
      setSource("");
    }
  }

  return (
    <>
      <input
        ref={inputRef}
        type="file"
        accept={VIDEO_FILE_TYPES}
        hidden
        onChange={selectFile}
      />
      <button
        className="m4u-header-pill"
        type="button"
        title="Play a local video file from your device"
        onClick={() => inputRef.current?.click()}
      >
        <FolderOpen size={15} aria-hidden="true" />
        <span className="m4u-hide-mobile">Local file</span>
      </button>
      <dialog
        ref={dialogRef}
        className="local-player-dialog"
        aria-labelledby="local-player-title"
        onClose={() => {
          setFile(null);
          setSource("");
          setPlaybackError("");
        }}
      >
        <div className="local-player-header">
          <div className="local-player-title-wrap">
            <h2 id="local-player-title">{file?.name || "Local video"}</h2>
            {file ? <span className="local-player-meta">{formatBytes(file.size)}</span> : null}
          </div>
          <button type="button" className="local-player-close" onClick={closePlayer} aria-label="Close local player">
            <X size={16} aria-hidden="true" />
            <span>Close</span>
          </button>
        </div>
        {file && source && (
          <Suspense fallback={<div className="local-player-loading">Loading player...</div>}>
            <MoviPlayer
              className="local-player-video"
              wasmurl={moviWasmUrl}
              controls
              thumb
              autoplay
              playsinline
              title={file.name}
              onError={() => setPlaybackError("This browser could not decode the selected file. Browser support depends on its audio and video codecs; try another browser or a player such as VLC.")}
            >
              <source src={source} type={mediaMimeType(file)} />
            </MoviPlayer>
          </Suspense>
        )}
        {playbackError && <p className="local-player-error" role="alert">{playbackError}</p>}
        <p className="local-player-note">Played directly on your device. Nothing is uploaded.</p>
      </dialog>
    </>
  );
}
