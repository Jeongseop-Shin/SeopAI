'use strict';
const { contextBridge, ipcRenderer } = require('electron');

const NAMES = ['state', 'ask', 'digest', 'rooms', 'approve', 'cancel', 'blankSlip',
  'addTodos', 'setDone', 'writeTodo', 'editTodo', 'removeTodos', 'restoreTodos', 'setSlipDone', 'removeSlip', 'setLook', 'saveSettings', 'openDaou', 'logoutDaou',
  'login', 'cancelBooking', 'leave', 'follow', 'openSlip', 'version', 'checkUpdate', 'updateNow', 'testReminder',
  'msLogin', 'msCancel', 'msLogout', 'msPeople', 'msContacts', 'msCheckNow', 'inboxDone', 'inboxTodos', 'inboxSlip', 'copyText'];

const api = Object.fromEntries(NAMES.map((name) => [name, async (...args) => {
  const { value, error } = await ipcRenderer.invoke(name, ...args);
  if (error) throw new Error(error);
  return value;
}]));
api.onDaouReady = (run) => { ipcRenderer.on('daou-ready', () => run()); };
api.onFollowed = (run) => { ipcRenderer.on('followed', (_, now) => run(now)); };
api.onSlipsChanged = (run) => { ipcRenderer.on('slips-changed', () => run()); };
api.onUpdate = (run) => { ipcRenderer.on('update-ready', (_, found) => run(found)); };
api.onInbox = (run) => { ipcRenderer.on('inbox-changed', (_, news) => run(news)); };
api.onOpenInbox = (run) => { ipcRenderer.on('open-inbox', (_, id) => run(id)); };
api.onFocusInput = (run) => { ipcRenderer.on('focus-input', () => run()); };

contextBridge.exposeInMainWorld('seop', api);
