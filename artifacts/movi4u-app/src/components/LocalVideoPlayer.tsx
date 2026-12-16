import { useEffect, useRef, useState, type ChangeEvent } from "react";

const VIDEO_FILE_TYPES = ".3g2,.3gp,.asf,.avi,.f4v,.flv,.m2ts,.m4v,.mkv,.mov,.mp4,.mpeg,.mpg,.mts,.ogv,.ts,.vob,.webm,.wmv,video/*";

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
        className="discover-local-file"
        type="button"
        onClick={() => inputRef.current?.click()}
      >
        Local file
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
          <h2 id="local-player-title">{file?.name || "Local video"}</h2>
          <button type="button" onClick={closePlayer} aria-label="Close local player">Close</button>
        </div>
        {file && source && (
          <video
            className="local-player-video"
            src={source}
            controls
            autoPlay
            playsInline
            aria-label={`Play ${file.name}`}
            onError={() => setPlaybackError("This browser could not decode the selected file. Browser support depends on its audio and video codecs; try another browser or a player such as VLC.")}
          />
        )}
        {playbackError && <p className="local-player-error" role="alert">{playbackError}</p>}
        <p className="local-player-note">Played locally from your device. The file is not uploaded.</p>
      </dialog>
    </>
  );
}
