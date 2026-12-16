'use strict';
const { contextBridge, ipcRenderer } = require('electron');

const NAMES = ['state', 'ask', 'digest', 'rooms', 'approve', 'cancel', 'blankSlip',
  'addTodos', 'setDone', 'writeTodo', 'editTodo', 'removeTodos', 'restoreTodos', 'setSlipDone', 'removeSlip', 'setLook', 'saveSettings', 'openDaou', 'logoutDaou',
  'login', 'cancelBooking', 'leave', 'checkLeaves', 'openSlip'];

const api = Object.fromEntries(NAMES.map((name) => [name, async (...args) => {
  const { value, error } = await ipcRenderer.invoke(name, ...args);
  if (error) throw new Error(error);
  return value;
}]));
api.onDaouReady = (run) => { ipcRenderer.on('daou-ready', () => run()); };
api.onSlipsChanged = (run) => { ipcRenderer.on('slips-changed', () => run()); };
api.onFocusInput = (run) => { ipcRenderer.on('focus-input', () => run()); };

contextBridge.exposeInMainWorld('seop', api);
