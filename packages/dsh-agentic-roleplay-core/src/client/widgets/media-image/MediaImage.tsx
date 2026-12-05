import { useState } from 'react'
import { ImageLightbox } from '../../ui/ImageLightbox.tsx'
import { Tooltip } from '../../ui/Tooltip.tsx'
import type { GalleryImage } from '../../../shared/gallery.ts'
import { imageSummary, type MediaImageLabels } from './summary.ts'
import { sizedImage, type ShownSize } from '../../image-size.ts'

export type { MediaImageLabels }

/** An image, shown as a smaller copy, that shows what its file says about it on hover and opens the original over the rest of the page when clicked. */
export function MediaImage({ src, alt, details, labels, className, onOpenClassName, shown = 'preview' }: { src: string; shown?: ShownSize; alt: string; details?: GalleryImage | undefined; labels: MediaImageLabels; className: string; onOpenClassName?: string }) {
  const [open, setOpen] = useState(false)
  const summary = imageSummary(details, labels)
  return (
    <>
      <Tooltip label={summary} side="right" delayMs={400} maxWidth={460} portal disabled={summary === ''}>
        <button type="button" className={onOpenClassName} aria-label={alt} onClick={() => { setOpen(true) }}>
          <img className={className} src={sizedImage(src, shown)} alt={alt} loading="lazy" decoding="async" />
        </button>
      </Tooltip>
      {open && <ImageLightbox src={src} alt={alt} labels={{ dialog: labels.dialog, close: labels.close }} onClose={() => { setOpen(false) }} />}
    </>
  )
}
