/** How large a picture is shown: a grid's thumbnail or a reading-size preview, both smaller WebP copies made by the host. */
export type ShownSize = 'thumb' | 'preview'

/** The address of a picture's smaller copy; the host sends the original when it cannot make one. */
export function sizedImage(url: string, size: ShownSize): string {
  return `${url}${url.includes('?') ? '&' : '?'}size=${size}`
}
