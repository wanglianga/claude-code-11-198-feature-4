import { useEffect, useMemo, useRef, useState } from 'react';
import { loadCaptionBundle } from './api';
import { buildWebVtt, decodeVttText } from './vtt';
import {
  EDITIONS,
  SLOTS_PER_ZONE,
  ZONES,
  type CueSlot,
  type Edition,
  type SupplementCue,
} from './types';

type LoadState =
  | { status: 'loading' }
  | { status: 'ready'; rows: CueSlot[]; supplements: SupplementCue[] }
  | { status: 'error'; message: string };

interface ActiveCue {
  id: string;
  start: number;
  end: number;
  text: string;
}

interface VttAsset {
  url: string;
  bytes: number;
  elapsedMs: number;
  cueCount: number;
}

export default function App() {
  const [edition, setEdition] = useState<Edition>('A');
  const [zone, setZone] = useState<number>(0);
  const [state, setState] = useState<LoadState>({ status: 'loading' });

  const viewKey = `${edition}-${zone}`;

  // 每个视图只发起一次公开资料请求：原话槽位 + 获准补充，列表与播放器共用。
  useEffect(() => {
    let cancelled = false;
    setState({ status: 'loading' });
    loadCaptionBundle(edition, zone)
      .then(({ slots, supplements }) => {
        if (!cancelled) setState({ status: 'ready', rows: slots, supplements });
      })
      .catch(() => {
        if (!cancelled) setState({ status: 'error', message: '字幕暂不可用，请稍后重试' });
      });
    return () => {
      cancelled = true;
    };
  }, [edition, zone]);

  const rows = state.status === 'ready' ? state.rows : [];
  const supplements = state.status === 'ready' ? state.supplements : [];
  const publishedCount = useMemo(() => rows.filter((r) => r.text !== '').length, [rows]);
  const zoneLabel = ZONES.find((z) => z.value === zone)?.label ?? '';

  return (
    <main data-ready={state.status === 'ready' ? viewKey : ''}>
      <header className="ribbon">
        <h1>公开听证记录 · 字幕发行</h1>
        <p>历史 A 版与当前 B 版 · 交通 / 照明 / 无障碍三个议程，每议程 32 个原编号时段</p>
      </header>

      <nav aria-label="版次与议程选择">
        <label>
          发布版
          <select
            id="edition"
            value={edition}
            onChange={(event) => setEdition(event.target.value as Edition)}
          >
            {EDITIONS.map((ed) => (
              <option key={ed} value={ed}>
                {ed} 版
              </option>
            ))}
          </select>
        </label>
        <label>
          议程
          <select id="zone" value={zone} onChange={(event) => setZone(Number(event.target.value))}>
            {ZONES.map((z) => (
              <option key={z.value} value={z.value}>
                {z.label}
              </option>
            ))}
          </select>
        </label>
      </nav>

      <p className="status" role="status">
        {state.status === 'loading' && '等待字幕'}
        {state.status === 'error' && state.message}
        {state.status === 'ready' &&
          `${edition} 版 · ${zoneLabel}：公开 ${publishedCount} 条，留空 ${
            SLOTS_PER_ZONE - publishedCount
          } 条，共 ${SLOTS_PER_ZONE} 个原编号时段；获准补充 ${supplements.length} 条`}
      </p>

      <ol id="captions" aria-busy={state.status === 'loading'}>
        {rows.map((slot) => (
          <li
            key={slot.id}
            data-id={slot.id}
            data-start={slot.start}
            data-end={slot.end}
            className={slot.text === '' ? 'cue cue-blank' : 'cue'}
          >
            <div className="cue-meta">
              <span className="cue-id">第 {slot.id} 条</span>
              <time>
                {slot.start}–{slot.end} 秒
              </time>
            </div>
            {slot.text === '' ? (
              <p className="cue-empty">本时段无公开字幕</p>
            ) : (
              <p className="cue-text">{slot.text}</p>
            )}
          </li>
        ))}
      </ol>

      {state.status === 'ready' && (
        <CaptionPlayer
          key={viewKey}
          edition={edition}
          zone={zone}
          rows={rows}
          supplements={supplements}
        />
      )}
    </main>
  );
}

function CaptionPlayer({
  edition,
  zone,
  rows,
  supplements,
}: {
  edition: Edition;
  zone: number;
  rows: CueSlot[];
  supplements: SupplementCue[];
}) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const [asset, setAsset] = useState<VttAsset | null>(null);
  const [seekTime, setSeekTime] = useState(0.25);
  const [currentTime, setCurrentTime] = useState(0);
  const [activeCues, setActiveCues] = useState<ActiveCue[]>([]);

  // 由公开 JSON 在浏览器本地合成 WebVTT（字面 & < > 已转义，补充与原句保留各自时段）。
  useEffect(() => {
    const started = performance.now();
    const vtt = buildWebVtt(rows, supplements);
    const blob = new Blob([vtt], { type: 'text/vtt;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    setAsset({
      url,
      bytes: blob.size,
      elapsedMs: Math.round((performance.now() - started) * 100) / 100,
      cueCount: rows.filter((r) => r.text !== '').length + supplements.length,
    });
    return () => URL.revokeObjectURL(url);
  }, [rows, supplements]);

  // 接入浏览器原生 TextTrack：cuechange 时读取原生活动 cue，活动字幕与原生渲染同源。
  useEffect(() => {
    const video = videoRef.current;
    if (!video || !asset) return;
    const sync = () => {
      setCurrentTime(video.currentTime);
      const track = video.textTracks[0];
      if (!track) return;
      if (track.mode === 'disabled') track.mode = 'showing';
      const cues = Array.from(track.activeCues ?? []) as (TextTrackCue & VTTCue)[];
      setActiveCues(
        cues.map((cue) => ({
          id: cue.id,
          start: cue.startTime,
          end: cue.endTime,
          text: decodeVttText(cue.text),
        })),
      );
    };
    const events = ['timeupdate', 'seeked', 'seeking', 'cuechange', 'loadedmetadata'];
    for (const event of events) video.addEventListener(event, sync);
    const track = video.textTracks[0];
    track?.addEventListener('cuechange', sync);
    sync();
    return () => {
      for (const event of events) video.removeEventListener(event, sync);
      track?.removeEventListener('cuechange', sync);
    };
  }, [asset]);

  const seek = () => {
    const video = videoRef.current;
    if (video) {
      video.currentTime = seekTime;
      setCurrentTime(seekTime);
    }
  };

  const fileName = `${edition}-${zone}.vtt`;

  return (
    <section className="player" aria-label="独立字幕播放器">
      <h2>独立播放器 · 可下载 WebVTT</h2>
      {asset && (
        <div className="vtt-meta" id="vtt-meta">
          <span id="vtt-name">{fileName}</span>
          <span id="vtt-bytes">{asset.bytes} 字节</span>
          <span id="vtt-wait">生成等待 {asset.elapsedMs} 毫秒</span>
          <span id="vtt-cues">{asset.cueCount} 条 cue</span>
          <a id="download" href={asset.url} download={fileName}>
            下载 {fileName}
          </a>
        </div>
      )}

      <div className="seek-bar">
        <label>
          定位秒数
          <input
            id="seek-time"
            type="number"
            step="0.25"
            value={seekTime}
            onChange={(event) => setSeekTime(Number(event.target.value))}
          />
        </label>
        <button id="seek" type="button" onClick={seek}>
          定位
        </button>
        <output id="current-time">{currentTime.toFixed(2)} 秒</output>
      </div>

      <video
        id="replay"
        ref={videoRef}
        controls
        preload="metadata"
        src="./replay.wav"
      >
        {asset && (
          <track
            key={asset.url}
            kind="captions"
            src={asset.url}
            srcLang="zh"
            label="公开字幕"
            default
          />
        )}
      </video>

      <div id="active-captions" data-time={currentTime.toFixed(3)}>
        {activeCues.length === 0 ? (
          <p className="caption-blank" id="caption-blank">
            本时段无公开字幕
          </p>
        ) : (
          <ul>
            {activeCues.map((cue) => (
              <li
                key={cue.id}
                className="active-cue"
                data-id={cue.id}
                data-start={cue.start}
                data-end={cue.end}
              >
                {cue.text}
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}
