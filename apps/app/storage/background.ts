/** Web has no background task API; the open tab syncs on focus and after local writes instead. */
export async function registerBackgroundSync(): Promise<void> {}
