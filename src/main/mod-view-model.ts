// The vendored mod-view model, loaded as text and run once so the same file
// serves the browser view and main (it is a plain script that sets
// module.exports under Node). Nothing from it is re-implemented here.
import modelSource from '../renderer/mod-view/model.js?raw'

interface ModViewModel {
  MOD_TYPES: string[]
  PROFILE_VERSION: number
  parseMeta(text: string): object
  parseBadging(text: string): { permissions: string[] }
}

const holder: { exports: unknown } = { exports: {} }
new Function('module', modelSource)(holder)
export const modViewModel = holder.exports as ModViewModel
