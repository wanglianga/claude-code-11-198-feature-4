import type { CueSlot, SupplementCue } from './types';

interface VttCue {
  id: string;
  start: number;
  end: number;
  text: string;
}

/** 秒数 → WebVTT 时间戳 HH:MM:SS.mmm（毫秒取整，输出确定）。 */
export function formatTimestamp(seconds: number): string {
  const ms = Math.round(seconds * 1000);
  const pad = (value: number, width = 2) => String(value).padStart(width, '0');
  const hours = Math.floor(ms / 3_600_000);
  const minutes = Math.floor((ms % 3_600_000) / 60_000);
  const secs = Math.floor((ms % 60_000) / 1000);
  return `${pad(hours)}:${pad(minutes)}:${pad(secs)}.${pad(ms % 1000, 3)}`;
}

/**
 * WebVTT 文本转义。原话中作为文字读出的 &、<、> 必须转义，
 * 浏览器解析后才会把它们作为字面字符显示，而不是当成标签/实体解析。
 */
export function escapeVttText(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/**
 * 活动字幕面板解码：VTTCue.text 取回的是含实体的源文本，
 * 原生字幕渲染由浏览器解码；自定义面板需自行还原为字面字符。
 * 单趟扫描匹配实体，避免 &amp;lt; 一类嵌套串被二次解码。
 */
export function decodeVttText(text: string): string {
  return text.replace(/&(amp|lt|gt);/g, (_match, name: string) =>
    name === 'amp' ? '&' : name === 'lt' ? '<' : '>',
  );
}

/**
 * 由公开 JSON 合成独立可用的 WebVTT：
 *   - 留空槽位不产生 cue（对应时段播放器无字幕）；
 *   - 获准补充说明作为独立 cue 保留各自起止，允许与原话时段重叠；
 *   - 按开始/结束/编号排序，输出确定，可重复构建字节一致。
 */
export function buildWebVtt(slots: CueSlot[], supplements: SupplementCue[]): string {
  const cues: VttCue[] = [
    ...slots
      .filter((slot) => slot.text !== '')
      .map((slot) => ({ id: String(slot.id), start: slot.start, end: slot.end, text: slot.text })),
    ...supplements.map((item) => ({ id: item.id, start: item.start, end: item.end, text: item.text })),
  ];
  cues.sort(
    (a, b) =>
      a.start - b.start ||
      a.end - b.end ||
      (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  );
  const body = cues
    .map((cue) => `${cue.id}\n${formatTimestamp(cue.start)} --> ${formatTimestamp(cue.end)}\n${escapeVttText(cue.text)}`)
    .join('\n\n');
  return `WEBVTT\n\n${body}\n`;
}
