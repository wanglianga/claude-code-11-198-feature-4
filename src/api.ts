import type { CaptionLayout, CueSlot, SupplementCue, Edition } from './types';

/**
 * 前端只读取公开目录 captions/ 下的静态 JSON。
 * 公开文件本身已在发布管线中完成资格过滤与内审剥离，
 * 这里不做任何二次拼装，也不存在内部字段可供渲染。
 */
const base = `${import.meta.env.BASE_URL}captions/`;

async function fetchJson<T>(url: string): Promise<T> {
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`HTTP ${response.status}`);
  }
  return (await response.json()) as T;
}

export async function loadLayout(): Promise<CaptionLayout> {
  return fetchJson<CaptionLayout>(`${base}layout.json`);
}

/** 读取某版某议程的 32 个原编号槽位（含留空位置）。 */
export async function loadZone(edition: Edition, zone: number): Promise<CueSlot[]> {
  const layout = await loadLayout();
  const suffix = layout.split ? `-${zone}` : '';
  return fetchJson<CueSlot[]>(`${base}${edition}${suffix}.json`);
}

/** 读取某版某议程获准的同刻补充说明（无获准条目时为空数组）。 */
export async function loadSupplements(edition: Edition, zone: number): Promise<SupplementCue[]> {
  const layout = await loadLayout();
  const suffix = layout.split ? `-${zone}` : '';
  return fetchJson<SupplementCue[]>(`${base}${edition}${suffix}-supplements.json`);
}

/**
 * 一次布局查询并行取回某议程的原话槽位与获准补充，
 * 供独立播放器合成 WebVTT，避免重复请求 layout.json。
 */
export async function loadCaptionBundle(
  edition: Edition,
  zone: number,
): Promise<{ slots: CueSlot[]; supplements: SupplementCue[] }> {
  const layout = await loadLayout();
  const suffix = layout.split ? `-${zone}` : '';
  const [slots, supplements] = await Promise.all([
    fetchJson<CueSlot[]>(`${base}${edition}${suffix}.json`),
    fetchJson<SupplementCue[]>(`${base}${edition}${suffix}-supplements.json`),
  ]);
  return { slots, supplements };
}
