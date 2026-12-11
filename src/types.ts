/** 公开字幕槽位：仅含可公开发布的字段，留空槽位 text 为空字符串。 */
export interface CueSlot {
  id: number;
  start: number;
  end: number;
  text: string;
}

/** 获准的同刻补充说明：与原话槽位独立计时，允许与相邻原话时段重叠。 */
export interface SupplementCue {
  id: string;
  parent: number;
  start: number;
  end: number;
  text: string;
}

export interface CaptionLayout {
  split: boolean;
  zones: number[];
}

export type Edition = 'A' | 'B';

export const EDITIONS: Edition[] = ['A', 'B'];

export const ZONES: { value: number; label: string }[] = [
  { value: 0, label: '交通' },
  { value: 1, label: '照明' },
  { value: 2, label: '无障碍' },
];

export const SLOTS_PER_ZONE = 32;
