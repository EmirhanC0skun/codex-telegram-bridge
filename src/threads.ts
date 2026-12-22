export interface TitleMetadata { id: string; name?: string; preview?: string }
export function shortThreadId(id: string): string { return id.length <= 16 ? id : id.slice(-8); }
export function threadTitle(thread: TitleMetadata): string {
  return thread.name?.trim() || thread.preview?.trim() || `Başlıksız sohbet · ${shortThreadId(thread.id)}`;
}
export function clipText(text: string, limit: number): string {
  if (!Number.isInteger(limit) || limit < 1) throw new Error('invalid_title_limit');
  if (text.length <= limit) return text;
  let result = '';
  for (const point of text) { if (result.length + point.length > limit - 1) break; result += point; }
  return result + '…';
}
export function searchKey(text: string): string { return text.normalize('NFC').toLocaleLowerCase('tr-TR'); }
export function updatedLabel(seconds?: number): string {
  if (seconds === undefined || !Number.isFinite(seconds)) return 'zaman belirtilmedi';
  const date = new Date(seconds * 1000);
  if (!Number.isFinite(date.getTime())) return 'zaman belirtilmedi';
  return new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Istanbul', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(date) + ' TSİ';
}
