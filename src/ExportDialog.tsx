import { useRef, useState } from "react";
import { cancelExport, exportVideo } from "./backend";
import { type Project, SIZES, formatTime, totalLength } from "./project";
import { Dialog, Segments, message } from "./ui";

export function ExportDialog({ project, close, notify }: { project: Project; close: () => void; notify: (text: string) => void }) {
  const [scale, setScale] = useState(1);
  const [fps, setFps] = useState(30);
  const [crf, setCrf] = useState(20);
  const [progress, setProgress] = useState<{ stage: string; fraction: number } | null>(null);
  const [error, setError] = useState("");
  const stopped = useRef(false);
  const [w, h] = SIZES[project.aspect].map((n) => Math.round((n * scale) / 2) * 2);

  const cancel = () => { stopped.current = true; cancelExport(); };
  const run = async () => {
    setError("");
    stopped.current = false;
    try {
      if (await exportVideo(project, { scale, fps, crf }, (stage, fraction) => setProgress({ stage, fraction }), () => stopped.current)) {
        notify("Exported your video.");
        close();
      }
    } catch (e) {
      setError(message(e));
    } finally {
      setProgress(null);
    }
  };

  if (progress) {
    return (
      <Dialog title="Exporting video" close={() => { cancel(); close(); }}>
        <progress value={progress.fraction} max={1} />
        <p className="hint">{progress.stage}, {Math.round(progress.fraction * 100)}%</p>
        <div className="actions"><button onClick={cancel}>Cancel export</button></div>
      </Dialog>
    );
  }
  return (
    <Dialog key="options" title="Export video" close={close}>
      <div className="stack">
        <div><h3>Resolution</h3><Segments label="Resolution" value={scale} options={[[2 / 3, "720p"], [1, "1080p"], [2, "4K"]]} onChange={setScale} /></div>
        <div><h3>Frames per second</h3><Segments label="Frames per second" value={fps} options={[[24, "24"], [30, "30"], [60, "60"]]} onChange={setFps} /></div>
        <div><h3>Quality</h3><Segments label="Quality" value={crf} options={[[26, "Smaller file"], [20, "Balanced"], [16, "Best"]]} onChange={setCrf} /></div>
      </div>
      <p className="hint">{w} × {h} MP4, {formatTime(totalLength(project))} long</p>
      {error && <p className="error" role="alert">{error}</p>}
      <div className="actions">
        <button onClick={close}>Cancel</button>
        <button className="primary" onClick={run}>Choose where to save</button>
      </div>
    </Dialog>
  );
}
