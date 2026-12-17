// The bridge for the customer-facing screen. It can do one thing: be told what to show.
// It has no way to reach the till's own storage, the printer or anything else.
import { contextBridge, ipcRenderer } from 'electron'
import type { CustomerView } from '../shared/customerView'

contextBridge.exposeInMainWorld('customer', {
  onView: (show: (view: CustomerView) => void): void => {
    ipcRenderer.on('customer:view', (_event, view: CustomerView) => show(view))
    ipcRenderer.send('customer:ready') // ask for whatever should be showing right now
  },
})
