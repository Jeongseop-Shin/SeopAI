'use strict';
const { contextBridge, ipcRenderer } = require('electron');

const NAMES = ['state', 'ask', 'digest', 'rooms', 'approve', 'cancel', 'blankSlip',
  'keepSlip', 'keepInput', 'chatLoad', 'chatAdd', 'chatEdit', 'chatNew', 'chatList', 'chatOpen', 'chatRemove',
  'addTodos', 'setDone', 'writeTodo', 'editTodo', 'removeTodos', 'restoreTodos', 'setSlipDone', 'removeSlip', 'setLook', 'saveSettings', 'openDaou', 'openAway', 'logoutDaou', 'openGen', 'browseGen',
  'login', 'cancelBooking', 'leave', 'follow', 'openSlip', 'version', 'checkUpdate', 'updateNow', 'testReminder',
  'msLogin', 'msCancel', 'msLogout', 'msPeople', 'msContacts', 'msCheckNow', 'inboxDone', 'inboxTodos', 'inboxSlip', 'copyText',
  'serverConnect', 'serverForget', 'serverLook', 'serverUsage', 'openServer',
  'gitConnect', 'gitForget', 'gitLook', 'gitDetail', 'gitOpen', 'gitPull',
  'meetState', 'meetMic', 'meetModel', 'meetStart', 'meetPause', 'meetStop', 'meetRoll', 'meetAsk', 'meetGet', 'meetRedo', 'meetRename', 'meetRemove', 'meetTodos', 'meetRemoveLine'];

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
api.onOpenPage = (run) => { ipcRenderer.on('open-page', (_, page) => run(page)); };
/** 비서가 지금 무엇을 찾아보는지 */
api.onAskStep = (run) => { ipcRenderer.on('ask-step', (_, text) => run(text)); };
api.onFocusInput = (run) => { ipcRenderer.on('focus-input', () => run()); };
api.onMeet = (run) => { ipcRenderer.on('meet', (_, event) => run(event)); };
/** 마이크 소리 0.1초 (Float32Array, 16kHz) */
api.meetAudio = (chunk) => { ipcRenderer.send('meet-audio', chunk); };

api.platform = process.platform; // 'win32' | 'darwin'. 안내 문구와 단축키 표시를 OS에 맞춘다

contextBridge.exposeInMainWorld('seop', api);
