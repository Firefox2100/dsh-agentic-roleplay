import { readFile } from 'node:fs/promises'
import { crc32, deflateSync } from 'node:zlib'

/** A part of a picture, in fractions of its width and height from its top left. */
export interface Box { x: number; y: number; width: number; height: number }

export const MAX_BOXES = 8

/** Why boxes cannot mark a part of a picture, or nothing when they can. */
export function boxesProblem(boxes: unknown): string | undefined {
  if (!Array.isArray(boxes) || boxes.length === 0 || boxes.length > MAX_BOXES) return `mark 1 to ${MAX_BOXES} parts of the picture`
  for (const box of boxes as Record<string, unknown>[]) {
    const values = ['x', 'y', 'width', 'height'].map(key => box?.[key])
    if (values.some(value => typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1)) return 'each part is x, y, width and height, as fractions of the picture from 0 to 1'
    if ((box['width'] as number) === 0 || (box['height'] as number) === 0) return 'a part has no size'
  }
  return undefined
}

/** The width and height a PNG file declares. */
export async function pngSize(file: string): Promise<{ width: number; height: number }> {
  const head = (await readFile(file)).subarray(0, 24)
  if (head.toString('latin1', 12, 16) !== 'IHDR') throw new Error(`${file} is not a PNG picture`)
  return { width: head.readUInt32BE(16), height: head.readUInt32BE(20) }
}

function chunk(type: string, data: Buffer): Buffer {
  const head = Buffer.alloc(8)
  head.writeUInt32BE(data.length, 0)
  head.write(type, 4, 'latin1')
  const sum = Buffer.alloc(4)
  sum.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])) >>> 0, 0)
  return Buffer.concat([head, data, sum])
}

/** A grey PNG of the picture's size, white inside the boxes (to be drawn again) and black elsewhere (kept). */
export function maskPng(size: { width: number; height: number }, boxes: readonly Box[]): Uint8Array {
  const { width, height } = size
  const rows = Buffer.alloc((width + 1) * height)
  for (const box of boxes) {
    const left = Math.max(0, Math.floor(box.x * width))
    const top = Math.max(0, Math.floor(box.y * height))
    const right = Math.min(width, Math.ceil((box.x + box.width) * width))
    const bottom = Math.min(height, Math.ceil((box.y + box.height) * height))
    for (let y = top; y < bottom; y += 1) rows.fill(255, y * (width + 1) + 1 + left, y * (width + 1) + 1 + right)
  }
  const header = Buffer.alloc(13)
  header.writeUInt32BE(width, 0)
  header.writeUInt32BE(height, 4)
  header[8] = 8
  header[9] = 0
  return new Uint8Array(Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', header), chunk('IDAT', deflateSync(rows)), chunk('IEND', Buffer.alloc(0))]))
}
