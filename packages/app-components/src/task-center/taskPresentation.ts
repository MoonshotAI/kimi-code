export function taskDate(value: number, locale?: string, timeZone?: string, compact = false) {
  return new Intl.DateTimeFormat(locale?.startsWith('zh') ? 'zh-CN' : locale || 'en-US', {
    ...(compact ? { month: 'short', day: 'numeric' } : { year: 'numeric', month: 'short', day: 'numeric', second: '2-digit', timeZoneName: 'short' }),
    hour: '2-digit', minute: '2-digit', hour12: false, timeZone,
  }).format(value);
}

export function taskHeading(prompt: string) {
  const parts = prompt.trim().split(/\n|(?<=[。！？.!?])\s+/);
  return { title: parts[0] || prompt, summary: parts.slice(1).join(' ') };
}
