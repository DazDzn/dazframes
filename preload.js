const { contextBridge, ipcRenderer } = require('electron');
const inv = (c, a) => ipcRenderer.invoke(c, a);
contextBridge.exposeInMainWorld('fg', {
  version: ipcRenderer.sendSync('app-version'),
  isDev: ipcRenderer.sendSync('is-dev'),   // true only when running from source (npm start), false in the installed app
  platform: process.platform,
  tmp: 'fg://app/__tmp__/',
  device: () => inv('device:get'),
  // scanning
  probe: u => inv('scan:probe', u),
  open: a => inv('scan:open', a),
  grab: a => inv('scan:grab', a),
  sample: a => inv('scan:sample', a),
  points: a => inv('scan:points', a),
  hq: a => inv('frame:hq', a),
  full: a => inv('frame:full', a),
  perfGet: () => inv('perf:get'),
  perfSet: l => inv('perf:set', l),
  busy: b => inv('app:busy', b),
  cancel: id => inv('scan:cancel', id),
  cleanup: id => inv('scan:cleanup', id),
  // frames
  pickSave: n => inv('frame:pickSave', n),
  pickDir: () => inv('frame:pickDir'),
  download: a => inv('frame:download', a),
  reveal: p => inv('frame:reveal', p),
  copy: rel => inv('frame:copy', rel),
  // history (the 5 most recent scans of this account, stored on this computer)
  histSave: a => inv('history:save', a),
  histAddFull: a => inv('history:addFull', a),
  histList: u => inv('history:list', u),
  histDelete: a => inv('history:delete', a),
  histClear: u => inv('history:clear', u),
  // YouTube access
  ytGet: () => inv('yt:get'),
  ytSet: a => inv('yt:set', a),
  ytPickCookies: () => inv('yt:pickCookies'),
  ytTest: () => inv('yt:test'),
  ytSignIn: () => inv('yt:signin'),
  ytSignOut: () => inv('yt:signout'),
  setAuth: a => inv('auth:set', a),
  attest: api => inv('app:attest', { api }),
  ytUpdate: () => inv('yt:update'),
  // misc
  openExternal: u => inv('open', u),
  updGet: () => inv('update:get'),
  updCheck: () => inv('update:check'),
  updInstall: () => inv('update:install'),
  onUpdate: cb => ipcRenderer.on('update:state', (_, s) => cb(s)),
  onScan: cb => ipcRenderer.on('scan:event', (_, ev) => cb(ev)),
  onHq: cb => ipcRenderer.on('hq:ready', (_, ev) => cb(ev)),
});
