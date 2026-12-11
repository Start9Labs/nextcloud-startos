import { storeJson } from '../fileModels/store.json'
import { sdk } from '../sdk'

export const seedFiles = sdk.setupOnInit(async (effects, kind) => {
  await storeJson.merge(effects, {})
  if (kind !== 'restore') return

  // Restoring Nextcloud must not replay permission changes to shared volumes.
  await storeJson.update(effects, (store) => {
    if (!store?.actions.pending.sharedVolumePermissions) return null
    const pending = { ...store.actions.pending }
    delete pending.sharedVolumePermissions
    return { ...store, actions: { ...store.actions, pending } }
  })
})
