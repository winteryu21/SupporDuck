import { describe, expect, it } from 'vitest'
import sharp from 'sharp'
import { inspectImageOutput } from './file-storage.ts'

describe('inspectImageOutput', () => {
  it('records actual dimensions and format without altering the image', async () => {
    const png = await sharp({
      create: {
        width: 32,
        height: 48,
        channels: 4,
        background: { r: 0, g: 0, b: 0, alpha: 0 },
      },
    }).png().toBuffer()

    await expect(inspectImageOutput(png, '1024x1232', 'jpeg')).resolves.toEqual({
      width: 32,
      height: 48,
      format: 'png',
      warningCodes: ['OUTPUT_SIZE_MISMATCH', 'OUTPUT_FORMAT_MISMATCH'],
    })
  })

  it('does not flag an auto-size request', async () => {
    const png = await sharp({
      create: {
        width: 16,
        height: 16,
        channels: 3,
        background: { r: 255, g: 255, b: 255 },
      },
    }).png().toBuffer()

    const inspected = await inspectImageOutput(png, 'auto', 'png')
    expect(inspected.warningCodes).toEqual([])
  })
})
