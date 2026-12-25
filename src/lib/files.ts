import fs from 'node:fs/promises'
import path from 'node:path'
import {constants} from 'node:fs'

// Reserve the name atomically, including when two downloads finish together.
export async function publish(source: string, target: string) {
  const {dir, name, ext} = path.parse(target)
  for (let n = 1; ; n++) {
    const dest = n === 1 ? target : path.join(dir, `${name} (${n})${ext}`)
    try {
      try {
        await fs.link(source, dest)
      } catch (error) {
        if (!['ENOTSUP', 'EPERM', 'EXDEV', 'ENOSYS'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error
        await fs.copyFile(source, dest, constants.COPYFILE_EXCL)
      }
      return dest
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
    }
  }
}
