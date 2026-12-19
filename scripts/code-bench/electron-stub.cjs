// Faux module « electron » pour faire tourner l'agent du mode Code hors de l'application (banc de mesure, étape 590).
const os = require('node:os')
const path = require('node:path')
module.exports = {
  app: { getPath: () => path.join(os.tmpdir(), 'jaris-code-bench-app'), isPackaged: false, getVersion: () => '0.0.0', getName: () => 'Jaris', on: () => {} },
  BrowserWindow: class { static getAllWindows() { return [] } },
  ipcMain: { on: () => {}, handle: () => {} },
  shell: {}, net: {}, protocol: {}, session: {}, safeStorage: { isEncryptionAvailable: () => false }, powerMonitor: { on: () => {} },
  screen: {}, nativeTheme: {}, dialog: {}, globalShortcut: {}, Notification: class {}
}
