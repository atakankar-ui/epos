// The bridge: the only things the screen is allowed to ask the Windows program for.
import { contextBridge, ipcRenderer } from 'electron'
import type { LocalApi } from '../shared/local'
import type { DisplayApi, HardwareApi } from '../shared/hardware'
import type { UpdatesApi } from '../shared/updates'
import type { EquipmentApi } from '../shared/equipment'
import type { BackupApi } from '../shared/backup'
import type { LookupApi } from '../shared/lookup'

const local: LocalApi = {
  getState: () => ipcRenderer.invoke('local:getState'),
  bind: (binding) => ipcRenderer.invoke('local:bind', binding),
  unbind: () => ipcRenderer.invoke('local:unbind'),
  getProducts: () => ipcRenderer.invoke('local:getProducts'),
  replaceProducts: (products) => ipcRenderer.invoke('local:replaceProducts', products),
  saveSale: (draft, logs) => ipcRenderer.invoke('local:saveSale', draft, logs),
  pendingSales: (limit, force) => ipcRenderer.invoke('local:pendingSales', limit, force),
  markSynced: (id) => ipcRenderer.invoke('local:markSynced', id),
  markRefused: (id, reason) => ipcRenderer.invoke('local:markRefused', id, reason),
  getStaff: () => ipcRenderer.invoke('local:getStaff'),
  setStaff: (staff) => ipcRenderer.invoke('local:setStaff', staff),
  logAudit: (row) => ipcRenderer.invoke('local:logAudit', row),
  saveRefund: (draft, log) => ipcRenderer.invoke('local:saveRefund', draft, log),
  cardRefundedHere: (saleId, onlyUnsent) => ipcRenderer.invoke('local:cardRefundedHere', saleId, onlyUnsent),
  findSale: (receiptNo) => ipcRenderer.invoke('local:findSale', receiptNo),
  recentSales: (limit) => ipcRenderer.invoke('local:recentSales', limit),
  refundedHere: (saleId, onlyUnsent) => ipcRenderer.invoke('local:refundedHere', saleId, onlyUnsent),
  pendingOther: (limit, onlyDayOpens, force) => ipcRenderer.invoke('local:pendingOther', limit, onlyDayOpens, force),
  currentDay: () => ipcRenderer.invoke('local:currentDay'),
  openDay: (input) => ipcRenderer.invoke('local:openDay', input),
  closeDay: (input, log) => ipcRenderer.invoke('local:closeDay', input, log),
  dayData: (dayId) => ipcRenderer.invoke('local:dayData', dayId),
  listDays: (limit) => ipcRenderer.invoke('local:listDays', limit),
  topProductIds: (limit) => ipcRenderer.invoke('local:topProductIds', limit),
  getButtons: () => ipcRenderer.invoke('local:getButtons'),
  setButtons: (buttons) => ipcRenderer.invoke('local:setButtons', buttons),
  getOffers: () => ipcRenderer.invoke('local:getOffers'),
  setOffers: (offers) => ipcRenderer.invoke('local:setOffers', offers),
  getPacks: () => ipcRenderer.invoke('local:getPacks'),
  setPacks: (packs) => ipcRenderer.invoke('local:setPacks', packs),
  getScale: () => ipcRenderer.invoke('local:getScale'),
  setScale: (format) => ipcRenderer.invoke('local:setScale', format),
  getParked: () => ipcRenderer.invoke('local:getParked'),
  setParked: (parked) => ipcRenderer.invoke('local:setParked', parked),
  upsertProduct: (product) => ipcRenderer.invoke('local:upsertProduct', product),
  dayForRepair: (dayId) => ipcRenderer.invoke('local:dayForRepair', dayId),
  markOtherSynced: (id) => ipcRenderer.invoke('local:markOtherSynced', id),
  markOtherRefused: (id, reason) => ipcRenderer.invoke('local:markOtherRefused', id, reason),
}

const hardware: HardwareApi = {
  getConfig: () => ipcRenderer.invoke('hardware:getConfig'),
  setConfig: (config) => ipcRenderer.invoke('hardware:setConfig', config),
  patchConfig: (patch) => ipcRenderer.invoke('hardware:patchConfig', patch),
  listPorts: () => ipcRenderer.invoke('hardware:listPorts'),
  listPrinters: () => ipcRenderer.invoke('hardware:listPrinters'),
  afterSale: (saleId) => ipcRenderer.invoke('hardware:afterSale', saleId),
  printReceipt: (saleId, copy, gift) => ipcRenderer.invoke('hardware:printReceipt', saleId, copy, gift),
  receiptText: (saleId, gift) => ipcRenderer.invoke('hardware:receiptText', saleId, gift),
  testPrint: () => ipcRenderer.invoke('hardware:testPrint'),
  printLines: (lines) => ipcRenderer.invoke('hardware:printLines', lines),
  testDrawer: () => ipcRenderer.invoke('hardware:testDrawer'),
  openDrawer: () => ipcRenderer.invoke('hardware:testDrawer'),
  afterRefund: (refundId) => ipcRenderer.invoke('hardware:afterRefund', refundId),
  printRefund: (refundId) => ipcRenderer.invoke('hardware:printRefund', refundId),
  setShopDetails: (details) => ipcRenderer.invoke('hardware:setShopDetails', details),
  getShopDetails: () => ipcRenderer.invoke('hardware:getShopDetails'),
}

const display: DisplayApi = {
  show: (view) => ipcRenderer.invoke('display:show', view),
  list: () => ipcRenderer.invoke('display:list'),
  identify: (displayId) => ipcRenderer.invoke('display:identify', displayId),
  test: () => ipcRenderer.invoke('display:test'),
  status: () => ipcRenderer.invoke('display:status'),
}

const equipment: EquipmentApi = {
  get: () => ipcRenderer.invoke('equipment:get'),
  save: (check) => ipcRenderer.invoke('equipment:save', check),
  report: (link) => ipcRenderer.invoke('equipment:report', link),
  saveReport: (link) => ipcRenderer.invoke('equipment:saveReport', link),
}

const backup: BackupApi = {
  status: () => ipcRenderer.invoke('backup:status'),
  now: () => ipcRenderer.invoke('backup:now'),
  chooseCopy: (clear) => ipcRenderer.invoke('backup:chooseCopy', clear),
  pickRestore: () => ipcRenderer.invoke('backup:pickRestore'),
  restore: (file, typed) => ipcRenderer.invoke('backup:restore', file, typed),
}

const lookup: LookupApi = {
  name: (barcode, token) => ipcRenderer.invoke('lookup:name', barcode, token),
}

const updates: UpdatesApi = {
  status: () => ipcRenderer.invoke('updates:status'),
  check: () => ipcRenderer.invoke('updates:check'),
  install: () => ipcRenderer.invoke('updates:install'),
}

const till = {
  appInfo: (): Promise<{ version: string; platform: string; startProblem: string | null }> => ipcRenderer.invoke('app:info'),
  local,
  hardware,
  display,
  equipment,
  backup,
  updates,
  lookup,
}

contextBridge.exposeInMainWorld('till', till)

export type TillBridge = typeof till
