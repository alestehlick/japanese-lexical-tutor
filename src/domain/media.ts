export function mediaUrl(filename: string): string {
  return `${import.meta.env.BASE_URL}media/${encodeURIComponent(filename)}`
}
