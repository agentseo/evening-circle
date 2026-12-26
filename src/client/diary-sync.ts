/** Chooses whose diary is open. Undefined: not known yet, so nothing is read or written. Null: a guest. */
export function useDiaryAccount(_accountId: string | null | undefined): void {}

/** Sends the diary and takes it off this device. 'unsent' erases nothing; force erases anyway. */
export async function leaveDiary(_force = false): Promise<'saved' | 'unsent'> {
  return 'saved'
}

/** After the account is deleted: erases its diary here without sending anything. */
export function dropDiary(): void {}
