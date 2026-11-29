// A product picture is a static path (seeded: /products/001.svg) or an uploaded data: URL.
export const productImg = (p) => (p && p.image) || '/products/default.svg'

// Resize + compress a user-picked photo to a small JPEG data URL (keeps the DB and offline cache light).
export function fileToDataUrl(file, max = 360, quality = 0.72) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file)
    const img = new Image()
    img.onload = () => {
      const k = Math.min(1, max / Math.max(img.width, img.height))
      const c = document.createElement('canvas')
      c.width = Math.round(img.width * k)
      c.height = Math.round(img.height * k)
      const g = c.getContext('2d')
      g.fillStyle = '#fff'
      g.fillRect(0, 0, c.width, c.height)
      g.drawImage(img, 0, 0, c.width, c.height)
      URL.revokeObjectURL(url)
      resolve(c.toDataURL('image/jpeg', quality))
    }
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('That file is not a readable image')) }
    img.src = url
  })
}
