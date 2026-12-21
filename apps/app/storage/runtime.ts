/** Runtime detection for the Tauri desktop shell; false in the browser, iOS and Android. */
export const isTauri = typeof globalThis !== 'undefined' && '__TAURI_INTERNALS__' in globalThis;
