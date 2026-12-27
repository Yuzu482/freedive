import {rmSync} from 'node:fs'

// Only this package's generated output. A removed module must not ship on repack.
rmSync(new URL('./dist', import.meta.url), {recursive: true, force: true})
